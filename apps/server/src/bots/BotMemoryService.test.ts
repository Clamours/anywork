import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  IsoDateTime,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";

const makeTestLayer = () =>
  BotMemoryService.layer.pipe(
    Layer.provideMerge(BotStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-mem-" }),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const makeBotRecord = (id: string, slug: string, name: string) => ({
  id: BotId.make(id),
  slug: BotSlug.make(slug),
  name,
  description: "",
  avatar: DEFAULT_BOT_AVATAR,
  status: "active" as const,
  homeProjectId: null,
  managedWorkspaceProjectId: null,
  primaryThreadId: null,
  lastReadAt: null,
  modelSelection: null,
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
  toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
  isolateNativeMcp: true,
  autoMemory: true,
  browserProfileId: null,
  createdAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
});

describe("BotMemoryService", () => {
  it.effect(
    "writes sharded Markdown memory, deduplicates facts, blocks secrets, and isolates per-bot user shards",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const memory = yield* BotMemoryService.BotMemoryService;

        const alpha = yield* store.upsert(makeBotRecord("bot_alpha", "alpha", "Alpha Ops"));
        const beta = yield* store.upsert(makeBotRecord("bot_beta", "beta", "Beta Coder"));

        // Rejects secret before writing to disk (both facts and SOUL.md).
        const secretErr = yield* memory
          .writeFact({
            botId: alpha.id,
            scope: "agent",
            tier: "profile",
            content: "Use token sk-proj-abcdefghijklmnopqrstuvwxyz123456 for prod",
            source: "agent",
          })
          .pipe(Effect.flip);
        expect(secretErr.code).toBe("secret_detected");

        const soulSecretErr = yield* memory
          .writeSoul(alpha.id, "# Ops\nToken: ghp_abcdefghijklmnopqrstuvwxyz1234567890")
          .pipe(Effect.flip);
        expect(soulSecretErr.code).toBe("secret_detected");

        // Updates lastReadAt via markRead.
        const readAt = IsoDateTime.make("2026-11-30T08:30:00.000Z");
        const marked = yield* store.markRead(alpha.id, readAt);
        expect(marked._tag).toBe("Some");
        if (marked._tag === "Some") {
          expect(marked.value).toBe(readAt);
        }

        // Writes agent profile + user profile and deduplicates identical content.
        const first = yield* memory.writeFact({
          botId: alpha.id,
          scope: "agent",
          tier: "profile",
          content: "Always include rollback steps in release checklists",
          source: "agent",
          threadId: ThreadId.make("thread_1"),
        });
        expect(first.duplicate).toBe(false);

        const dup = yield* memory.writeFact({
          botId: alpha.id,
          scope: "agent",
          tier: "profile",
          content: "  always include rollback steps in release checklists ",
          source: "user",
        });
        expect(dup.duplicate).toBe(true);
        expect(dup.fact.id).toBe(first.fact.id);

        yield* memory.writeFact({
          botId: alpha.id,
          scope: "user",
          tier: "profile",
          content: "User prefers concise Chinese status reports",
          source: "user",
        });
        yield* memory.writeFact({
          botId: beta.id,
          scope: "user",
          tier: "profile",
          content: "User uses Neovim keybindings",
          source: "agent",
        });

        // Alpha sees its own agent memory, its own user shard, and Beta's user shard attributed to Beta.
        const listed = yield* memory.list({ botId: alpha.id });
        expect(listed.profile).toHaveLength(1);
        expect(listed.userOwn).toHaveLength(1);
        expect(listed.userOtherBots).toHaveLength(1);
        expect(listed.userOtherBots[0]?.ownerBotName).toBe("Beta Coder");

        // Recall finds cross-bot user memory and own agent memory.
        const recalled = yield* memory.recall({ botId: alpha.id, query: "Neovim", scope: "all" });
        expect(recalled).toHaveLength(1);
        expect(recalled[0]?.content).toContain("Neovim");

        // Delete removes from disk & index.
        const removed = yield* memory.deleteFact({
          botId: alpha.id,
          scope: "agent",
          tier: "profile",
          factId: first.fact.id,
        });
        expect(removed.removed).toBe(true);
        expect((yield* memory.list({ botId: alpha.id })).profile).toHaveLength(0);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("reconciles manual edits to Markdown memory files on disk", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const memory = yield* BotMemoryService.BotMemoryService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const alpha = yield* store.upsert(makeBotRecord("bot_manual", "manual", "Manual Bot"));
      const profileDir = path.join(memory.botsRootDir, alpha.id, "memory");
      yield* fs.makeDirectory(profileDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(profileDir, "profile.md"),
        "# Bot Profile Memory\n\n- (2026-11-30) Hand-edited deployment rule\n",
      );

      const recalled = yield* memory.recall({
        botId: alpha.id,
        query: "deployment",
        scope: "agent",
      });
      expect(recalled).toHaveLength(1);
      expect(recalled[0]?.content).toBe("Hand-edited deployment rule");
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "replaces facts atomically without deleting on secret rejection and ranks multi-token/CJK recall",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const memory = yield* BotMemoryService.BotMemoryService;

        const bot = yield* store.upsert(makeBotRecord("bot_recall", "recall", "Recall Bot"));

        const oldFact = yield* memory.writeFact({
          botId: bot.id,
          scope: "agent",
          tier: "profile",
          content: "Send weekly digest on Fridays at 17:00",
          source: "agent",
        });

        // A replacement containing a secret must fail without deleting the existing fact.
        const rejected = yield* memory
          .writeFact({
            botId: bot.id,
            scope: "agent",
            tier: "profile",
            content: "Use token sk-proj-abcdefghijklmnopqrstuvwxyz123456 instead",
            source: "agent",
            replacesFactId: oldFact.fact.id,
          })
          .pipe(Effect.flip);
        expect(rejected.code).toBe("secret_detected");
        expect((yield* memory.list({ botId: bot.id })).profile.map((f) => f.id)).toContain(
          oldFact.fact.id,
        );

        // Clean replacement atomically removes oldFact and writes the new one.
        const updated = yield* memory.writeFact({
          botId: bot.id,
          scope: "agent",
          tier: "profile",
          content: "Send weekly digest on Mondays at 09:00",
          source: "agent",
          replacesFactId: oldFact.fact.id,
        });
        expect(updated.duplicate).toBe(false);
        const profileIds = (yield* memory.list({ botId: bot.id })).profile.map((f) => f.id);
        expect(profileIds).not.toContain(oldFact.fact.id);
        expect(profileIds).toContain(updated.fact.id);

        // Add a dated log fact and a Chinese preference fact to test ranked multi-token + CJK recall.
        yield* memory.writeFact({
          botId: bot.id,
          scope: "agent",
          tier: "log",
          content: "Mentioned digest formatting once during setup",
          source: "agent",
        });
        yield* memory.writeFact({
          botId: bot.id,
          scope: "user",
          tier: "profile",
          content: "持续追踪上游仓库版本更新并用简洁中文汇报",
          source: "user",
        });

        // Partial multi-word query ranks the profile match with higher token coverage first.
        const multiToken = yield* memory.recall({
          botId: bot.id,
          query: "weekly digest monday schedule",
          scope: "all",
        });
        expect(multiToken.length).toBeGreaterThanOrEqual(1);
        expect(multiToken[0]?.content).toBe("Send weekly digest on Mondays at 09:00");

        // CJK query matches Chinese facts cleanly and never leaks alternating CJK tokens to FTS5.
        expect(BotMemoryService.buildFtsMatchQuery("上游 仓库 版本 更新")).toBeNull();
        expect(BotMemoryService.buildFtsMatchQuery("上游 release 仓库 changelog")).toBe(
          '"release"* OR "changelog"*',
        );
        const cjk = yield* memory.recall({
          botId: bot.id,
          query: "上游仓库 版本",
          scope: "all",
        });
        expect(cjk).toHaveLength(1);
        expect(cjk[0]?.content).toContain("上游仓库版本更新");

        // Counts reflect SQLite index accurately, and deleteBotFiles preserves shared user memory.
        expect(yield* memory.getCounts(bot.id)).toEqual({
          profile: 1,
          log: 1,
          userOwn: 1,
          userOtherBots: 0,
        });
        yield* memory.deleteBotFiles(bot.id);
        expect(yield* memory.getCounts(bot.id)).toEqual({
          profile: 0,
          log: 0,
          userOwn: 1,
          userOtherBots: 0,
        });
      }).pipe(Effect.provide(makeTestLayer())),
  );
});
