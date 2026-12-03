import {
  BotMemoryDistillationOutput,
  type BotMemoryFact,
  type BotRecord,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { extractJsonObject } from "@t3tools/shared/schemaJson";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const MIN_USER_MESSAGE_CHARS = 12;
const MAX_EXCHANGE_CHARS = 3_000;
const MAX_ADDS_PER_TURN = 3;
const MAX_REMOVES_PER_TURN = 2;
const DISTILL_TIMEOUT = Duration.seconds(25);

const MEMORY_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  "bot_memory_update",
  "bot_memory_delete",
  "bot_soul_update",
]);

export { BotMemoryDistillationOutput };

const decodeDistillationOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(BotMemoryDistillationOutput),
);

function clipText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

function buildBotMemoryDistillationPrompt(input: {
  readonly bot: Pick<BotRecord, "name" | "description">;
  readonly existingFacts: ReadonlyArray<BotMemoryFact>;
  readonly userMessage: string;
  readonly assistantMessage: string;
}): string {
  const existingLines =
    input.existingFacts.length === 0
      ? "(none yet)"
      : input.existingFacts
          .slice(0, 40)
          .map((fact) => `- [${fact.id}] (${fact.scope}/${fact.tier}) ${fact.content}`)
          .join("\n");

  return [
    `You extract durable, long-term memory facts from a completed direct-message exchange with an assistant named "${input.bot.name}".`,
    input.bot.description.trim().length > 0
      ? `Assistant role: ${input.bot.description.trim()}`
      : "",
    "",
    "Rules:",
    "- Extract ONLY lasting user preferences, explicit rules, recurring goals, workflow decisions, or corrections that will matter in future sessions.",
    "- Ignore ephemeral small talk, greetings, one-off questions, transient statuses, or facts already present in Existing Memory.",
    "- NEVER extract secrets, API keys, tokens, passwords, private keys, or payment details.",
    "- Use scope='user' for cross-bot user preferences (language, formatting, style, personal context) and scope='agent' for this bot's specific tracking targets or workflow rules.",
    "- Use tier='profile' for lasting preferences/rules and tier='log' for notable dated decisions.",
    "- If the user corrects or supersedes an existing fact, set replacesFactId to its ID or include it in remove.",
    "- If nothing durable is worth remembering, return empty arrays.",
    "",
    "Output format:",
    "Respond ONLY with a JSON object matching:",
    '{"add":[{"scope":"agent"|"user","tier":"profile"|"log","content":"concise single-line fact","replacesFactId":"optional-id"}],"remove":[{"scope":"agent"|"user","tier":"profile"|"log","factId":"existing-id"}]}',
    "",
    "Existing Memory:",
    existingLines,
    "",
    "User message:",
    clipText(input.userMessage, MAX_EXCHANGE_CHARS),
    "",
    "Assistant reply:",
    clipText(input.assistantMessage, MAX_EXCHANGE_CHARS),
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

export function decodeBotMemoryDistillationResponse(
  rawText: string,
): BotMemoryDistillationOutput | null {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return null;
  const extracted = extractJsonObject(trimmed);
  const decoded = decodeDistillationOutput(extracted);
  return Option.isSome(decoded) ? decoded.value : null;
}

export interface BotMemoryDistillResult {
  readonly skipped: boolean;
  readonly addedCount: number;
  readonly removedCount: number;
}

export class BotMemoryDistiller extends Context.Service<
  BotMemoryDistiller,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<BotMemoryDistillResult>;
    readonly distillRun: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }) => Effect.Effect<BotMemoryDistillResult>;
  }
>()("t3/bots/BotMemoryDistiller") {}

const EMPTY_RESULT: BotMemoryDistillResult = {
  skipped: true,
  addedCount: 0,
  removedCount: 0,
};

export const layer = Layer.effect(
  BotMemoryDistiller,
  Effect.gen(function* () {
    const botStore = yield* BotStore.BotStore;
    const memory = yield* BotMemoryService.BotMemoryService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const fileSystem = yield* FileSystem.FileSystem;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const textGenerationOpt = yield* Effect.serviceOption(TextGeneration.TextGeneration);
    const botServiceOpt = yield* Effect.serviceOption(BotService.BotService);
    const orchestratorOpt = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);

    const distillRun: BotMemoryDistiller["Service"]["distillRun"] = Effect.fn(
      "BotMemoryDistiller.distillRun",
    )(function* (input) {
      if (Option.isNone(textGenerationOpt)) return EMPTY_RESULT;

      const botOpt = yield* botStore
        .resolveBotForThread(input.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(botOpt)) return EMPTY_RESULT;

      const bot = botOpt.value;
      if (bot.status !== "active" || !bot.autoMemory || bot.primaryThreadId !== input.threadId) {
        return EMPTY_RESULT;
      }

      const records = yield* projections
        .getThreadRecords(input.threadId, ["runs", "messages", "turnItems"], {
          turnItemRunId: input.runId,
          turnItemTypes: ["dynamic_tool"],
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (records === null) return EMPTY_RESULT;

      const run = records.runs.find((candidate) => candidate.id === input.runId);
      if (run === undefined || run.status !== "completed") return EMPTY_RESULT;

      // Skip when the Bot already managed its own memory or SOUL during this turn.
      const alreadyMutatedMemory = records.turnItems.some((item) => {
        if (item.type !== "dynamic_tool") return false;
        const resolved = resolveT3McpToolId(item.toolName);
        return resolved !== null && MEMORY_MUTATION_TOOLS.has(resolved);
      });
      if (alreadyMutatedMemory) return EMPTY_RESULT;

      const userMessage = records.messages.find(
        (message) => message.id === run.userMessageId && message.role === "user",
      );
      if (userMessage === undefined || userMessage.text.trim().length < MIN_USER_MESSAGE_CHARS) {
        return EMPTY_RESULT;
      }

      const assistantMessages = records.messages.filter(
        (message) =>
          message.runId === run.id &&
          message.role === "assistant" &&
          message.text.trim().length > 0,
      );
      const assistantText = assistantMessages
        .map((message) => message.text.trim())
        .join("\n\n")
        .trim();
      if (assistantText.length === 0) return EMPTY_RESULT;

      const existingList = yield* memory.list({ botId: bot.id, limit: 60 }).pipe(
        Effect.orElseSucceed(() => ({
          profile: [],
          log: [],
          userOwn: [],
          userOtherBots: [],
        })),
      );
      const ownFacts: ReadonlyArray<BotMemoryFact> = [
        ...existingList.profile,
        ...existingList.userOwn,
      ];
      const ownFactKeys = new Set(ownFacts.map((fact) => `${fact.scope}:${fact.tier}:${fact.id}`));

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) return EMPTY_RESULT;

      const prompt = buildBotMemoryDistillationPrompt({
        bot,
        existingFacts: ownFacts,
        userMessage: userMessage.text,
        assistantMessage: assistantText,
      });

      const parsed = yield* Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bot-memory-" });
          return yield* textGenerationOpt.value.generateBotMemoryDistillation({
            cwd,
            prompt,
            modelSelection: bot.modelSelection ?? settings.textGenerationModelSelection,
            projectId: bot.homeProjectId,
          });
        }),
      ).pipe(
        Effect.timeout(DISTILL_TIMEOUT),
        Effect.orElseSucceed(() => null),
      );

      if (parsed === null) return EMPTY_RESULT;

      let addedCount = 0;
      let removedCount = 0;

      for (const item of (parsed.add ?? []).slice(0, MAX_ADDS_PER_TURN)) {
        const replacesFactId =
          item.replacesFactId !== undefined &&
          ownFactKeys.has(`${item.scope}:${item.tier}:${item.replacesFactId}`)
            ? item.replacesFactId
            : undefined;
        const written = yield* memory
          .writeFact({
            botId: bot.id,
            scope: item.scope,
            tier: item.tier,
            content: item.content,
            source: "agent",
            threadId: input.threadId,
            ...(replacesFactId !== undefined ? { replacesFactId } : {}),
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (written !== null && !written.duplicate) {
          addedCount += 1;
        }
      }

      for (const item of (parsed.remove ?? []).slice(0, MAX_REMOVES_PER_TURN)) {
        if (!ownFactKeys.has(`${item.scope}:${item.tier}:${item.factId}`)) continue;
        const deleted = yield* memory
          .deleteFact({
            botId: bot.id,
            scope: item.scope,
            tier: item.tier,
            factId: item.factId,
          })
          .pipe(Effect.orElseSucceed(() => ({ removed: false })));
        if (deleted.removed) {
          removedCount += 1;
        }
      }

      if ((addedCount > 0 || removedCount > 0) && Option.isSome(botServiceOpt)) {
        yield* botServiceOpt.value.notifyChanged(bot.id).pipe(Effect.ignore);
      }

      return {
        skipped: false,
        addedCount,
        removedCount,
      };
    });

    const handle: BotMemoryDistiller["Service"]["handle"] = Effect.fnUntraced(function* (event) {
      if (event.type !== "run.updated" || event.payload.status !== "completed") {
        return EMPTY_RESULT;
      }
      return yield* distillRun({
        threadId: event.threadId,
        runId: event.payload.id,
      });
    });

    const start: BotMemoryDistiller["Service"]["start"] = Effect.fn("BotMemoryDistiller.start")(
      function* () {
        if (Option.isNone(orchestratorOpt)) return;
        const runners = yield* KeyedLock.makeRunner<ThreadId>();
        yield* forkParked(
          Stream.runForEach(orchestratorOpt.value.streamDomainEvents, (event) => {
            if (event.type !== "run.updated" || event.payload.status !== "completed") {
              return Effect.void;
            }
            return runners.run(
              event.threadId,
              handle(event).pipe(
                Effect.asVoid,
                Effect.catchCause((cause) =>
                  Effect.logWarning("BotMemoryDistiller failed for completed run", {
                    threadId: event.threadId,
                    runId: event.payload.id,
                    cause,
                  }),
                ),
              ),
            );
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("BotMemoryDistiller domain event stream failed", { cause }),
            ),
          ),
        );
      },
    );

    return BotMemoryDistiller.of({
      start,
      handle,
      distillRun,
    });
  }),
);
