import {
  BOT_SOUL_MAX_CHARS,
  BotError,
  BotId,
  type BotMemoryCounts,
  type BotMemoryDeleteInput,
  type BotMemoryDeleteResult,
  type BotMemoryFact,
  type BotMemoryListInput,
  type BotMemoryListResult,
  type BotMemoryScope,
  type BotMemorySource,
  type BotMemoryTier,
  type BotMemoryWriteInput,
  type BotMemoryWriteResult,
  IsoDateTime,
  ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as BotStore from "./BotStore.ts";
import {
  computeBotMemoryFactId,
  formatMonthKey,
  formatUtcDate,
  isSafeBotPathSegment,
  isSafeMonthKey,
  normalizeMemoryFactContent,
  parseMemoryMarkdown,
  resolveWithinBotsRoot,
  serializeMemoryMarkdown,
} from "./botMemoryFormat.ts";
import { checkBotMemorySecretGuard } from "./botMemorySecretGuard.ts";

interface MemoryEntryRow {
  readonly fact_id: string;
  readonly owner_bot_id: string;
  readonly scope: string;
  readonly tier: string;
  readonly date: string;
  readonly content: string;
  readonly source: string;
  readonly thread_id: string | null;
  readonly file_path: string;
  readonly updated_at: string;
}

export interface BotSoulSnapshot {
  readonly soul: string;
  readonly updatedAt: IsoDateTime | null;
}

export interface BotMemoryRecallInput {
  readonly botId: BotId;
  readonly query: string;
  readonly scope?: "all" | "agent" | "user";
  readonly limit?: number;
}

function storageError(operation: string, cause: unknown): BotError {
  return new BotError({
    code: "storage_error",
    message: `BotMemoryService ${operation} failed: ${String(cause)}`,
  });
}

function isPlatformNotFound(cause: unknown): boolean {
  return (
    Predicate.isObject(cause) &&
    Predicate.hasProperty(cause, "reason") &&
    Predicate.isObject(cause.reason) &&
    Predicate.hasProperty(cause.reason, "_tag") &&
    cause.reason._tag === "NotFound"
  );
}

function isSqlFtsUnavailable(cause: unknown): boolean {
  return (
    Predicate.isObject(cause) &&
    Predicate.hasProperty(cause, "reason") &&
    Predicate.isObject(cause.reason) &&
    Predicate.hasProperty(cause.reason, "cause") &&
    Predicate.isObject(cause.reason.cause) &&
    Predicate.hasProperty(cause.reason.cause, "errcode") &&
    cause.reason.cause.errcode === 1
  );
}

const CJK_RUN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CJK_CHAR_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Extracts normalized search tokens supporting both Latin/numeric words and CJK scripts
 * (emitting full runs plus 2-character bigrams so partial CJK queries rank accurately).
 */
function tokenizeRecallQuery(raw: string): ReadonlyArray<string> {
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  const push = (token: string) => {
    if (token.length === 0 || seen.has(token)) return;
    seen.add(token);
    tokens.push(token);
  };

  for (const part of normalized.split(/\s+/)) {
    const cleaned = part.replace(/[^\p{L}\p{N}_-]+/gu, "");
    if (cleaned.length === 0) continue;
    const cjkRuns = cleaned.match(CJK_RUN_PATTERN);
    if (cjkRuns === null) {
      push(cleaned);
      continue;
    }
    const nonCjkParts = cleaned.split(CJK_RUN_PATTERN).filter((segment) => segment.length > 0);
    for (const segment of nonCjkParts) {
      push(segment);
    }
    for (const run of cjkRuns) {
      push(run);
      const chars = Array.from(run);
      if (chars.length >= 2) {
        for (let index = 0; index < chars.length - 1; index += 1) {
          push(`${chars[index]}${chars[index + 1]}`);
        }
      }
    }
  }
  return tokens.slice(0, 24);
}

/** Converts a user/agent free-text query into a safe FTS5 MATCH expression (OR prefix tokens). */
export function buildFtsMatchQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/[^\p{L}\p{N}_-]+/gu, ""))
    .filter((token) => token.length > 0 && !CJK_CHAR_PATTERN.test(token))
    .slice(0, 12);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(" OR ");
}

/** Scores a candidate memory row by phrase match, token coverage, tier, and ownership. */
function scoreMemoryRecallCandidate(input: {
  readonly content: string;
  readonly queryLower: string;
  readonly tokens: ReadonlyArray<string>;
  readonly tier: string;
  readonly scope: string;
  readonly isOwnBot: boolean;
}): number {
  const contentLower = input.content.toLowerCase();
  if (input.queryLower.length === 0) {
    return (input.tier === "profile" ? 2 : 0) + (input.isOwnBot ? 0.5 : 0);
  }
  const exactSubstring = contentLower.includes(input.queryLower);
  let matchedTokens = 0;
  for (const token of input.tokens) {
    if (contentLower.includes(token)) {
      matchedTokens += 1;
    }
  }
  if (!exactSubstring && matchedTokens === 0) return 0;

  const totalTokens = Math.max(1, input.tokens.length);
  const coverageScore = (matchedTokens / totalTokens) * 10;
  const allMatchedBonus = matchedTokens === input.tokens.length && input.tokens.length > 1 ? 4 : 0;
  const exactBonus = exactSubstring ? 12 : 0;
  const tierBonus = input.tier === "profile" ? 2 : 0;
  const ownershipBonus = input.scope === "agent" && input.isOwnBot ? 0.5 : 0;
  return exactBonus + coverageScore + allMatchedBonus + tierBonus + ownershipBonus;
}

function rowToFact(row: MemoryEntryRow, botNames: ReadonlyMap<BotId, string>): BotMemoryFact {
  const ownerBotId = BotId.make(row.owner_bot_id);
  const ownerBotName = botNames.get(ownerBotId);
  return {
    id: row.fact_id,
    scope: row.scope === "user" ? "user" : "agent",
    tier: row.tier === "log" ? "log" : "profile",
    date: row.date,
    content: row.content,
    source: row.source === "agent" ? "agent" : "user",
    ownerBotId,
    ...(ownerBotName !== undefined ? { ownerBotName } : {}),
    ...(row.thread_id !== null ? { threadId: ThreadId.make(row.thread_id) } : {}),
  };
}

export class BotMemoryService extends Context.Service<
  BotMemoryService,
  {
    readonly botsRootDir: string;
    readonly readSoul: (botId: BotId) => Effect.Effect<BotSoulSnapshot, BotError>;
    readonly writeSoul: (
      botId: BotId,
      soul: string,
    ) => Effect.Effect<{ readonly soul: string; readonly updatedAt: IsoDateTime }, BotError>;
    readonly list: (input: BotMemoryListInput) => Effect.Effect<BotMemoryListResult, BotError>;
    readonly writeFact: (
      input: BotMemoryWriteInput,
    ) => Effect.Effect<BotMemoryWriteResult, BotError>;
    readonly deleteFact: (
      input: BotMemoryDeleteInput,
    ) => Effect.Effect<BotMemoryDeleteResult, BotError>;
    readonly recall: (
      input: BotMemoryRecallInput,
    ) => Effect.Effect<ReadonlyArray<BotMemoryFact>, BotError>;
    readonly getCounts: (botId: BotId) => Effect.Effect<BotMemoryCounts, BotError>;
    readonly deleteBotFiles: (botId: BotId) => Effect.Effect<void, BotError>;
    readonly syncBotFromDisk?: (botId: BotId) => Effect.Effect<void, BotError>;
  }
>()("t3/bots/BotMemoryService") {}

export const layer = Layer.effect(
  BotMemoryService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const random = yield* SecureRandom.SecureRandom;
    const botStore = yield* BotStore.BotStore;
    const fileLocks = yield* KeyedLock.make<string>();

    const botsRootDir = path.resolve(config.stateDir, "bots");

    const assertBotIdSegment = Effect.fn("BotMemoryService.assertBotIdSegment")(function* (
      botId: BotId,
    ) {
      if (!isSafeBotPathSegment(botId)) {
        return yield* new BotError({
          code: "invalid_input",
          message: `Invalid bot identifier '${botId}'.`,
        });
      }
      return botId;
    });

    /**
     * Resolves a path by canonicalizing its nearest existing ancestor via `realPath` and
     * re-attaching any not-yet-created trailing segments (handles macOS `/var` -> `/private/var`
     * even before `botsRootDir` exists on disk).
     */
    const canonicalizePath = Effect.fn("BotMemoryService.canonicalizePath")(function* (
      targetPath: string,
    ) {
      const resolvedTarget = path.resolve(targetPath);
      const missingSegments: string[] = [];
      let probe = resolvedTarget;
      while (true) {
        const real = yield* fileSystem.realPath(probe).pipe(
          Effect.asSome,
          Effect.catchIf(isPlatformNotFound, () => Effect.succeedNone),
          Effect.mapError((cause) => storageError("canonicalizePath.realPath", cause)),
        );
        if (Option.isSome(real)) {
          return missingSegments.length === 0
            ? real.value
            : path.resolve(real.value, ...missingSegments.reverse());
        }
        const parent = path.dirname(probe);
        if (parent === probe) return resolvedTarget;
        missingSegments.push(path.basename(probe));
        probe = parent;
      }
    });

    /**
     * Resolves a target path inside `botsRootDir` and verifies canonical realPath containment
     * so neither traversal segments nor symlinks can escape `botsRootDir`.
     */
    const resolveContainedPath = Effect.fn("BotMemoryService.resolveContainedPath")(function* (
      ...segments: ReadonlyArray<string>
    ) {
      const lexicalTarget = resolveWithinBotsRoot(path, botsRootDir, ...segments);
      if (lexicalTarget === null) {
        return yield* new BotError({
          code: "invalid_input",
          message: "Bot storage path escapes the managed bots root.",
        });
      }
      const [canonicalRoot, canonicalTarget] = yield* Effect.all([
        canonicalizePath(botsRootDir),
        canonicalizePath(lexicalTarget),
      ]);
      if (!isWithinRoot(path, canonicalTarget, canonicalRoot)) {
        return yield* new BotError({
          code: "invalid_input",
          message: "Bot storage target resolves outside the managed bots root.",
        });
      }
      return canonicalTarget;
    });

    const writeAtomicString = Effect.fn("BotMemoryService.writeAtomicString")(function* (
      targetPath: string,
      content: string,
    ) {
      const dir = path.dirname(targetPath);
      yield* fileSystem
        .makeDirectory(dir, { recursive: true })
        .pipe(Effect.mapError((cause) => storageError("writeAtomicString.mkdir", cause)));
      const suffix = (yield* random.uuidV4()).slice(0, 8);
      const tmpPath = `${targetPath}.tmp-${suffix}`;
      yield* fileSystem
        .writeFileString(tmpPath, content)
        .pipe(Effect.mapError((cause) => storageError("writeAtomicString.write", cause)));
      yield* fileSystem.rename(tmpPath, targetPath).pipe(
        Effect.tapError(() => fileSystem.remove(tmpPath, { force: true }).pipe(Effect.ignore)),
        Effect.mapError((cause) => storageError("writeAtomicString.rename", cause)),
      );
    });

    const readOptionalString = Effect.fn("BotMemoryService.readOptionalString")(function* (
      targetPath: string,
    ) {
      return yield* fileSystem.readFileString(targetPath).pipe(
        Effect.asSome,
        Effect.catchIf(isPlatformNotFound, () => Effect.succeedNone),
        Effect.mapError((cause) => storageError("readOptionalString", cause)),
      );
    });

    const soulPathFor = (botId: BotId) =>
      assertBotIdSegment(botId).pipe(Effect.flatMap((id) => resolveContainedPath(id, "SOUL.md")));

    const shardBaseSegments = (botId: BotId, scope: BotMemoryScope): ReadonlyArray<string> =>
      scope === "agent" ? [botId, "memory"] : ["user-memory", "by-agent", botId];

    const shardFilePath = Effect.fn("BotMemoryService.shardFilePath")(function* (input: {
      readonly botId: BotId;
      readonly scope: BotMemoryScope;
      readonly tier: BotMemoryTier;
      readonly monthKey?: string;
    }) {
      const id = yield* assertBotIdSegment(input.botId);
      const base = shardBaseSegments(id, input.scope);
      if (input.tier === "profile") {
        return yield* resolveContainedPath(...base, "profile.md");
      }
      const month = input.monthKey ?? formatUtcDate(yield* DateTime.now).slice(0, 7);
      if (!isSafeMonthKey(month)) {
        return yield* new BotError({
          code: "invalid_input",
          message: `Invalid memory log month '${month}'.`,
        });
      }
      return yield* resolveContainedPath(...base, "log", `${month}.md`);
    });

    const listShardFiles = Effect.fn("BotMemoryService.listShardFiles")(function* (input: {
      readonly botId: BotId;
      readonly scope: BotMemoryScope;
      readonly tier: BotMemoryTier;
    }) {
      const id = yield* assertBotIdSegment(input.botId);
      const base = shardBaseSegments(id, input.scope);
      if (input.tier === "profile") {
        const profilePath = yield* resolveContainedPath(...base, "profile.md");
        const exists = yield* fileSystem
          .exists(profilePath)
          .pipe(Effect.mapError((cause) => storageError("listShardFiles.exists", cause)));
        return exists ? [profilePath] : [];
      }

      const logDir = yield* resolveContainedPath(...base, "log");
      const entries = yield* fileSystem.readDirectory(logDir).pipe(
        Effect.catchIf(isPlatformNotFound, () => Effect.succeed([] as ReadonlyArray<string>)),
        Effect.mapError((cause) => storageError("listShardFiles.readDir", cause)),
      );
      const files: string[] = [];
      const sorted = [...entries].sort().reverse();
      for (const entry of sorted) {
        if (!entry.endsWith(".md")) continue;
        const month = entry.slice(0, -3);
        if (!isSafeMonthKey(month)) continue;
        const resolved = yield* resolveContainedPath(...base, "log", entry);
        files.push(resolved);
      }
      return files;
    });

    const syncShardIndexForFile = Effect.fn("BotMemoryService.syncShardIndexForFile")(
      function* (input: {
        readonly ownerBotId: BotId;
        readonly scope: BotMemoryScope;
        readonly tier: BotMemoryTier;
        readonly filePath: string;
        readonly facts: ReadonlyArray<BotMemoryFact>;
      }) {
        const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const previous = yield* sql<{ readonly fact_id: string }>`
                SELECT fact_id
                FROM bot_memory_entries
                WHERE owner_bot_id = ${input.ownerBotId}
                  AND scope = ${input.scope}
                  AND tier = ${input.tier}
                  AND file_path = ${input.filePath}
              `;
              yield* sql`
                DELETE FROM bot_memory_entries
                WHERE owner_bot_id = ${input.ownerBotId}
                  AND scope = ${input.scope}
                  AND tier = ${input.tier}
                  AND file_path = ${input.filePath}
              `;

              for (const prev of previous) {
                yield* sql`
                  DELETE FROM bot_memory_fts
                  WHERE owner_bot_id = ${input.ownerBotId}
                    AND scope = ${input.scope}
                    AND tier = ${input.tier}
                    AND fact_id = ${prev.fact_id}
                `.pipe(Effect.catchIf(isSqlFtsUnavailable, () => Effect.void));
              }

              for (const fact of input.facts) {
                yield* sql`
                  INSERT INTO bot_memory_entries (
                    fact_id,
                    owner_bot_id,
                    scope,
                    tier,
                    date,
                    content,
                    source,
                    thread_id,
                    file_path,
                    updated_at
                  )
                  VALUES (
                    ${fact.id},
                    ${input.ownerBotId},
                    ${input.scope},
                    ${input.tier},
                    ${fact.date},
                    ${fact.content},
                    ${fact.source},
                    ${fact.threadId ?? null},
                    ${input.filePath},
                    ${now}
                  )
                  ON CONFLICT(owner_bot_id, scope, tier, fact_id) DO UPDATE SET
                    date = excluded.date,
                    content = excluded.content,
                    source = excluded.source,
                    thread_id = excluded.thread_id,
                    file_path = excluded.file_path,
                    updated_at = excluded.updated_at
                `;

                yield* sql`
                  DELETE FROM bot_memory_fts
                  WHERE owner_bot_id = ${input.ownerBotId}
                    AND scope = ${input.scope}
                    AND tier = ${input.tier}
                    AND fact_id = ${fact.id}
                `.pipe(Effect.catchIf(isSqlFtsUnavailable, () => Effect.void));

                yield* sql`
                  INSERT INTO bot_memory_fts (fact_id, owner_bot_id, scope, tier, content)
                  VALUES (${fact.id}, ${input.ownerBotId}, ${input.scope}, ${input.tier}, ${fact.content})
                `.pipe(Effect.catchIf(isSqlFtsUnavailable, () => Effect.void));
              }
            }),
          )
          .pipe(Effect.mapError((cause) => storageError("syncShardIndexForFile", cause)));
      },
    );

    const syncShardDiskToIndex = Effect.fn("BotMemoryService.syncShardDiskToIndex")(
      function* (input: {
        readonly ownerBotId: BotId;
        readonly scope: BotMemoryScope;
        readonly tier: BotMemoryTier;
      }) {
        const files = yield* listShardFiles({
          botId: input.ownerBotId,
          scope: input.scope,
          tier: input.tier,
        });
        const fileSet = new Set(files);

        // Remove entries whose markdown files were manually deleted on disk.
        const indexedFiles = yield* sql<{ readonly file_path: string }>`
          SELECT DISTINCT file_path
          FROM bot_memory_entries
          WHERE owner_bot_id = ${input.ownerBotId}
            AND scope = ${input.scope}
            AND tier = ${input.tier}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("syncShardDiskToIndex.indexed", cause)),
        );
        for (const row of indexedFiles) {
          if (!fileSet.has(row.file_path)) {
            yield* syncShardIndexForFile({
              ownerBotId: input.ownerBotId,
              scope: input.scope,
              tier: input.tier,
              filePath: row.file_path,
              facts: [],
            });
          }
        }

        const collected: BotMemoryFact[] = [];
        for (const filePath of files) {
          const textOpt = yield* readOptionalString(filePath);
          if (Option.isNone(textOpt)) continue;
          const parsed = parseMemoryMarkdown({
            markdown: textOpt.value,
            ownerBotId: input.ownerBotId,
            scope: input.scope,
            tier: input.tier,
          });
          yield* syncShardIndexForFile({
            ownerBotId: input.ownerBotId,
            scope: input.scope,
            tier: input.tier,
            filePath,
            facts: parsed.facts,
          });
          collected.push(...parsed.facts);
        }
        return collected;
      },
    );

    const listUserMemoryOwnerBotIds = Effect.fn("BotMemoryService.listUserMemoryOwnerBotIds")(
      function* () {
        const byAgentDir = yield* resolveContainedPath("user-memory", "by-agent");
        const entries = yield* fileSystem.readDirectory(byAgentDir).pipe(
          Effect.catchIf(isPlatformNotFound, () => Effect.succeed([] as ReadonlyArray<string>)),
          Effect.mapError((cause) => storageError("listUserMemoryOwnerBotIds", cause)),
        );
        return entries.filter(isSafeBotPathSegment).map((id) => BotId.make(id));
      },
    );

    const resolveBotNames = Effect.fn("BotMemoryService.resolveBotNames")(function* (
      ids: ReadonlyArray<BotId>,
    ) {
      const bots = yield* botStore.listBotsByIds(ids);
      const names = new Map<BotId, string>();
      for (const [id, bot] of bots) {
        names.set(id, bot.name);
      }
      return names;
    });

    const readSoul: BotMemoryService["Service"]["readSoul"] = Effect.fn(
      "BotMemoryService.readSoul",
    )(function* (botId) {
      const target = yield* soulPathFor(botId);
      const contentOpt = yield* readOptionalString(target);
      if (Option.isNone(contentOpt)) {
        return { soul: "", updatedAt: null };
      }
      const stat = yield* fileSystem.stat(target).pipe(
        Effect.asSome,
        Effect.catchIf(isPlatformNotFound, () => Effect.succeedNone),
        Effect.mapError((cause) => storageError("readSoul.stat", cause)),
      );
      const updatedAt =
        Option.isSome(stat) && Option.isSome(stat.value.mtime)
          ? IsoDateTime.make(stat.value.mtime.value.toISOString())
          : null;
      return { soul: contentOpt.value, updatedAt };
    });

    const writeSoul: BotMemoryService["Service"]["writeSoul"] = Effect.fn(
      "BotMemoryService.writeSoul",
    )(function* (botId, soul) {
      if (soul.length > BOT_SOUL_MAX_CHARS) {
        return yield* new BotError({
          code: "invalid_input",
          message: `SOUL.md exceeds the ${BOT_SOUL_MAX_CHARS} character limit.`,
        });
      }
      const guard = checkBotMemorySecretGuard(soul);
      if (guard.blocked) {
        return yield* new BotError({
          code: "secret_detected",
          message: guard.message,
        });
      }
      const target = yield* soulPathFor(botId);
      const normalized = soul.endsWith("\n") || soul.length === 0 ? soul : `${soul}\n`;
      yield* fileLocks.withLock(target, writeAtomicString(target, normalized));
      const updatedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      return { soul: normalized, updatedAt };
    });

    const writeFact: BotMemoryService["Service"]["writeFact"] = Effect.fn(
      "BotMemoryService.writeFact",
    )(function* (input) {
      const content = normalizeMemoryFactContent(input.content);
      if (content.length === 0) {
        return yield* new BotError({
          code: "invalid_input",
          message: "Memory fact content cannot be empty.",
        });
      }
      const guard = checkBotMemorySecretGuard(content);
      if (guard.blocked) {
        return yield* new BotError({
          code: "secret_detected",
          message: guard.message,
        });
      }

      const now = yield* DateTime.now;
      const dateStr = formatUtcDate(now);
      const monthKey = formatMonthKey(dateStr, now);
      const factId = computeBotMemoryFactId(content);
      const source: BotMemorySource = input.source ?? "user";

      const targetPath = yield* shardFilePath({
        botId: input.botId,
        scope: input.scope,
        tier: input.tier,
        ...(input.tier === "log" ? { monthKey } : {}),
      });

      const result = yield* fileLocks.withLock(
        targetPath,
        Effect.gen(function* () {
          const existingText = Option.getOrElse(yield* readOptionalString(targetPath), () => "");
          const parsed = parseMemoryMarkdown({
            markdown: existingText,
            ownerBotId: input.botId,
            scope: input.scope,
            tier: input.tier,
          });

          const replacesFactId =
            input.replacesFactId !== undefined && input.replacesFactId !== factId
              ? input.replacesFactId
              : undefined;
          const baseFacts =
            replacesFactId !== undefined
              ? parsed.facts.filter((fact) => fact.id !== replacesFactId)
              : parsed.facts;
          const replacedInCurrentFile = baseFacts.length !== parsed.facts.length;

          const existingFact = baseFacts.find((fact) => fact.id === factId);
          if (existingFact !== undefined && !replacedInCurrentFile) {
            return {
              result: { fact: existingFact, duplicate: true } satisfies BotMemoryWriteResult,
              replacedInCurrentFile,
            };
          }

          const newFact: BotMemoryFact =
            existingFact ??
            ({
              id: factId,
              scope: input.scope,
              tier: input.tier,
              date: dateStr,
              content,
              source,
              ownerBotId: input.botId,
              ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
            } satisfies BotMemoryFact);
          const nextFacts = existingFact !== undefined ? baseFacts : [...baseFacts, newFact];
          const nextMarkdown = serializeMemoryMarkdown({
            preambleLines: parsed.preambleLines,
            facts: nextFacts,
            scope: input.scope,
            tier: input.tier,
            ...(input.tier === "log" ? { monthKey } : {}),
          });

          yield* writeAtomicString(targetPath, nextMarkdown);
          yield* syncShardIndexForFile({
            ownerBotId: input.botId,
            scope: input.scope,
            tier: input.tier,
            filePath: targetPath,
            facts: nextFacts,
          });
          return {
            result: {
              fact: newFact,
              duplicate: existingFact !== undefined,
            } satisfies BotMemoryWriteResult,
            replacedInCurrentFile,
          };
        }),
      );

      if (
        input.replacesFactId !== undefined &&
        input.replacesFactId !== factId &&
        !result.replacedInCurrentFile
      ) {
        yield* deleteFact({
          botId: input.botId,
          scope: input.scope,
          tier: input.tier,
          factId: input.replacesFactId,
        }).pipe(Effect.ignore);
      }

      const botNames = yield* resolveBotNames([input.botId]);
      const ownerBotName = botNames.get(input.botId);
      return {
        ...result.result,
        fact:
          ownerBotName !== undefined ? { ...result.result.fact, ownerBotName } : result.result.fact,
      };
    });

    const deleteFact: BotMemoryService["Service"]["deleteFact"] = Effect.fn(
      "BotMemoryService.deleteFact",
    )(function* (input) {
      const files = yield* listShardFiles({
        botId: input.botId,
        scope: input.scope,
        tier: input.tier,
      });

      let removed = false;
      for (const filePath of files) {
        const didRemove = yield* fileLocks.withLock(
          filePath,
          Effect.gen(function* () {
            const existingTextOpt = yield* readOptionalString(filePath);
            if (Option.isNone(existingTextOpt)) return false;
            const parsed = parseMemoryMarkdown({
              markdown: existingTextOpt.value,
              ownerBotId: input.botId,
              scope: input.scope,
              tier: input.tier,
            });
            const remaining = parsed.facts.filter((fact) => fact.id !== input.factId);
            if (remaining.length === parsed.facts.length) return false;

            const monthKey = input.tier === "log" ? path.basename(filePath, ".md") : undefined;
            const nextMarkdown = serializeMemoryMarkdown({
              preambleLines: parsed.preambleLines,
              facts: remaining,
              scope: input.scope,
              tier: input.tier,
              ...(monthKey !== undefined ? { monthKey } : {}),
            });
            yield* writeAtomicString(filePath, nextMarkdown);
            yield* syncShardIndexForFile({
              ownerBotId: input.botId,
              scope: input.scope,
              tier: input.tier,
              filePath,
              facts: remaining,
            });
            return true;
          }),
        );
        if (didRemove) {
          removed = true;
          break;
        }
      }

      return { removed } satisfies BotMemoryDeleteResult;
    });

    const list: BotMemoryService["Service"]["list"] = Effect.fn("BotMemoryService.list")(
      function* (input) {
        const query = input.query?.trim().toLowerCase() ?? "";
        const limit = input.limit ?? 200;

        const profileFacts = yield* syncShardDiskToIndex({
          ownerBotId: input.botId,
          scope: "agent",
          tier: "profile",
        });
        const logFacts = yield* syncShardDiskToIndex({
          ownerBotId: input.botId,
          scope: "agent",
          tier: "log",
        });

        const userOwnerIds = yield* listUserMemoryOwnerBotIds();
        const ownUserProfile = yield* syncShardDiskToIndex({
          ownerBotId: input.botId,
          scope: "user",
          tier: "profile",
        });
        const ownUserLog = yield* syncShardDiskToIndex({
          ownerBotId: input.botId,
          scope: "user",
          tier: "log",
        });
        const userOwnFacts = [...ownUserProfile, ...ownUserLog];

        const otherOwnerIds = userOwnerIds.filter((id) => id !== input.botId);
        const userOtherFacts: BotMemoryFact[] = [];
        for (const otherId of otherOwnerIds) {
          const otherProfile = yield* syncShardDiskToIndex({
            ownerBotId: otherId,
            scope: "user",
            tier: "profile",
          });
          const otherLog = yield* syncShardDiskToIndex({
            ownerBotId: otherId,
            scope: "user",
            tier: "log",
          });
          userOtherFacts.push(...otherProfile, ...otherLog);
        }

        const botNames = yield* resolveBotNames([input.botId, ...otherOwnerIds]);
        const enrichAndFilter = (facts: ReadonlyArray<BotMemoryFact>) =>
          facts
            .filter((fact) => query.length === 0 || fact.content.toLowerCase().includes(query))
            .map((fact) => {
              const ownerBotName = botNames.get(fact.ownerBotId);
              return ownerBotName !== undefined ? { ...fact, ownerBotName } : fact;
            })
            .sort((left, right) => right.date.localeCompare(left.date))
            .slice(0, limit);

        return {
          profile: enrichAndFilter(profileFacts),
          log: enrichAndFilter(logFacts),
          userOwn: enrichAndFilter(userOwnFacts),
          userOtherBots: enrichAndFilter(userOtherFacts),
        } satisfies BotMemoryListResult;
      },
    );

    const recall: BotMemoryService["Service"]["recall"] = Effect.fn("BotMemoryService.recall")(
      function* (input) {
        const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
        const scope = input.scope ?? "all";
        const trimmedQuery = input.query.trim();

        // Ensure current bot shards & cross-bot user shards are synced into SQLite before searching.
        yield* syncShardDiskToIndex({ ownerBotId: input.botId, scope: "agent", tier: "profile" });
        yield* syncShardDiskToIndex({ ownerBotId: input.botId, scope: "agent", tier: "log" });
        const userOwnerIds = yield* listUserMemoryOwnerBotIds();
        for (const ownerId of Array.from(new Set([input.botId, ...userOwnerIds]))) {
          yield* syncShardDiskToIndex({ ownerBotId: ownerId, scope: "user", tier: "profile" });
          yield* syncShardDiskToIndex({ ownerBotId: ownerId, scope: "user", tier: "log" });
        }

        const queryLower = trimmedQuery.toLowerCase();
        const tokens = tokenizeRecallQuery(trimmedQuery);
        const ftsMatch = buildFtsMatchQuery(trimmedQuery);
        const candidateLimit = Math.max(limit * 5, 100);
        const candidateMap = new Map<string, MemoryEntryRow>();
        const addCandidates = (entries: ReadonlyArray<MemoryEntryRow>) => {
          for (const entry of entries) {
            const key = `${entry.owner_bot_id}:${entry.scope}:${entry.tier}:${entry.fact_id}`;
            if (!candidateMap.has(key)) candidateMap.set(key, entry);
          }
        };

        if (ftsMatch !== null) {
          const ftsRows = yield* sql<MemoryEntryRow>`
            SELECT
              e.fact_id, e.owner_bot_id, e.scope, e.tier, e.date, e.content,
              e.source, e.thread_id, e.file_path, e.updated_at
            FROM bot_memory_fts AS f
            INNER JOIN bot_memory_entries AS e
              ON e.owner_bot_id = f.owner_bot_id
             AND e.scope = f.scope
             AND e.tier = f.tier
             AND e.fact_id = f.fact_id
            WHERE bot_memory_fts MATCH ${ftsMatch}
              AND (
                (${scope} = 'agent' AND e.scope = 'agent' AND e.owner_bot_id = ${input.botId})
                OR (${scope} = 'user' AND e.scope = 'user')
                OR (${scope} = 'all' AND (
                  (e.scope = 'agent' AND e.owner_bot_id = ${input.botId})
                  OR e.scope = 'user'
                ))
              )
            ORDER BY bm25(bot_memory_fts), e.date DESC
            LIMIT ${candidateLimit}
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.asSome,
            Effect.catchIf(isSqlFtsUnavailable, () => Effect.succeedNone),
            Effect.mapError((cause) => storageError("recall.fts", cause)),
          );
          if (Option.isSome(ftsRows)) {
            addCandidates(ftsRows.value);
          }
        }

        const needsFullScan =
          trimmedQuery.length === 0 ||
          CJK_RUN_PATTERN.test(trimmedQuery) ||
          candidateMap.size < limit * 2;
        if (needsFullScan) {
          const scannedRows = yield* sql<MemoryEntryRow>`
            SELECT
              fact_id, owner_bot_id, scope, tier, date, content,
              source, thread_id, file_path, updated_at
            FROM bot_memory_entries
            WHERE (
              (${scope} = 'agent' AND scope = 'agent' AND owner_bot_id = ${input.botId})
              OR (${scope} = 'user' AND scope = 'user')
              OR (${scope} = 'all' AND (
                (scope = 'agent' AND owner_bot_id = ${input.botId})
                OR scope = 'user'
              ))
            )
            ORDER BY date DESC, updated_at DESC
            LIMIT 500
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) => storageError("recall.scan", cause)),
          );
          addCandidates(scannedRows);
        }

        const rows = Array.from(candidateMap.values())
          .map((row) => ({
            row,
            score: scoreMemoryRecallCandidate({
              content: row.content,
              queryLower,
              tokens,
              tier: row.tier,
              scope: row.scope,
              isOwnBot: row.owner_bot_id === input.botId,
            }),
          }))
          .filter((entry) => trimmedQuery.length === 0 || entry.score > 0)
          .sort((left, right) => {
            if (right.score !== left.score) return right.score - left.score;
            const byDate = right.row.date.localeCompare(left.row.date);
            if (byDate !== 0) return byDate;
            return right.row.updated_at.localeCompare(left.row.updated_at);
          })
          .slice(0, limit)
          .map((entry) => entry.row);

        const ownerIds = rows.map((row) => BotId.make(row.owner_bot_id));
        const botNames = yield* resolveBotNames(ownerIds);
        return rows.map((row) => rowToFact(row, botNames));
      },
    );

    const getCounts: BotMemoryService["Service"]["getCounts"] = Effect.fn(
      "BotMemoryService.getCounts",
    )(function* (botId) {
      const rows = yield* sql<{
        readonly scope: string;
        readonly tier: string;
        readonly is_own: number;
        readonly count: number;
      }>`
        SELECT
          scope,
          tier,
          CASE WHEN owner_bot_id = ${botId} THEN 1 ELSE 0 END AS is_own,
          COUNT(*) AS count
        FROM bot_memory_entries
        WHERE (scope = 'agent' AND owner_bot_id = ${botId})
          OR scope = 'user'
        GROUP BY scope, tier, is_own
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("getCounts.sql", cause)),
      );

      let profile = 0;
      let log = 0;
      let userOwn = 0;
      let userOtherBots = 0;
      for (const row of rows) {
        const count = Number(row.count);
        if (row.scope === "agent") {
          if (row.tier === "profile") profile += count;
          else log += count;
        } else if (row.scope === "user") {
          if (row.is_own === 1) userOwn += count;
          else userOtherBots += count;
        }
      }

      return {
        profile,
        log,
        userOwn,
        userOtherBots,
      } satisfies BotMemoryCounts;
    });

    const deleteBotFiles: BotMemoryService["Service"]["deleteBotFiles"] = Effect.fn(
      "BotMemoryService.deleteBotFiles",
    )(function* (botId) {
      const safeId = yield* assertBotIdSegment(botId);
      const botDir = yield* resolveContainedPath(safeId);

      // Delete only this bot's private directory and agent-scoped memory; keep cross-bot
      // shared `scope = "user"` memory intact so user preferences survive bot removal.
      yield* fileSystem
        .remove(botDir, { recursive: true, force: true })
        .pipe(Effect.mapError((cause) => storageError("deleteBotFiles.botDir", cause)));

      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              DELETE FROM bot_memory_entries
              WHERE owner_bot_id = ${botId} AND scope = 'agent'
            `;
            yield* sql`
              DELETE FROM bot_memory_fts
              WHERE owner_bot_id = ${botId} AND scope = 'agent'
            `.pipe(Effect.catchIf(isSqlFtsUnavailable, () => Effect.void));
          }),
        )
        .pipe(Effect.mapError((cause) => storageError("deleteBotFiles.sql", cause)));
    });

    const syncBotFromDisk: NonNullable<BotMemoryService["Service"]["syncBotFromDisk"]> = Effect.fn(
      "BotMemoryService.syncBotFromDisk",
    )(function* (botId) {
      yield* assertBotIdSegment(botId);
      yield* syncShardDiskToIndex({ ownerBotId: botId, scope: "agent", tier: "profile" });
      yield* syncShardDiskToIndex({ ownerBotId: botId, scope: "agent", tier: "log" });
      yield* syncShardDiskToIndex({ ownerBotId: botId, scope: "user", tier: "profile" });
      yield* syncShardDiskToIndex({ ownerBotId: botId, scope: "user", tier: "log" });
    });

    return BotMemoryService.of({
      botsRootDir,
      readSoul,
      writeSoul,
      list,
      writeFact,
      deleteFact,
      recall,
      getCounts,
      deleteBotFiles,
      syncBotFromDisk,
    });
  }),
);
