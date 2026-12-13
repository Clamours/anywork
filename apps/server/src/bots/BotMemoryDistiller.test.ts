import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as BotMemoryDistiller from "./BotMemoryDistiller.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";

const makeBotRecord = (input: {
  readonly id: string;
  readonly primaryThreadId: ThreadId;
  readonly autoMemory: boolean;
}) => ({
  id: BotId.make(input.id),
  slug: BotSlug.make(input.id.replace(/_/g, "-")),
  name: "Distill Bot",
  description: "Tracks upstream releases",
  avatar: DEFAULT_BOT_AVATAR,
  status: "active" as const,
  homeProjectId: null,
  managedWorkspaceProjectId: null,
  primaryThreadId: input.primaryThreadId,
  lastReadAt: null,
  modelSelection: null,
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
  toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
  isolateNativeMcp: true,
  autoMemory: input.autoMemory,
  browserProfileId: `bot:${input.id}`,
  createdAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
});

function makeDistillerTestLayer(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly textGenResponse: string;
  readonly onTextGenCall?: () => void;
}) {
  const base = BotMemoryService.layer.pipe(
    Layer.provideMerge(BotStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-distill-" }),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  const stubs = Layer.mergeAll(
    Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      getThreadRecords: () =>
        Effect.succeed({
          runs: input.runs,
          messages: input.messages,
          turnItems: input.turnItems,
        }),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
    Layer.succeed(ServerSettings.ServerSettingsService, {
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    } as unknown as ServerSettings.ServerSettingsService["Service"]),
    Layer.succeed(TextGeneration.TextGeneration, {
      generateTranscriptionPostProcessing: () => Effect.die("unused"),
      generateSkillGrouping: () => Effect.die("unused"),
      generateBotMemoryDistillation: () => {
        input.onTextGenCall?.();
        return Effect.succeed(
          BotMemoryDistiller.decodeBotMemoryDistillationResponse(input.textGenResponse) ?? {},
        );
      },
      generateCommitMessage: () => Effect.die("unused"),
      generatePrContent: () => Effect.die("unused"),
      generateBranchName: () => Effect.die("unused"),
      generateThreadTitle: () => Effect.die("unused"),
      generateReviewGuide: () => Effect.die("unused"),
    }),
  );

  return BotMemoryDistiller.layer.pipe(Layer.provideMerge(stubs), Layer.provideMerge(base));
}

describe("BotMemoryDistiller", () => {
  it.effect(
    "distills durable facts, replaces superseded facts, and silently blocks secrets after a completed DM run",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread:dm-distill-1");
        const runId = RunId.make("run:distill-1");
        const userMessageId = MessageId.make("msg:user-1");
        const now = DateTime.makeUnsafe("2026-11-30T10:00:00.000Z");

        const runs = [
          {
            id: runId,
            threadId,
            userMessageId,
            status: "completed",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2Run,
        ];
        const messages = [
          {
            id: userMessageId,
            threadId,
            runId,
            role: "user",
            text: "From now on always reply in concise Chinese bullets and check releases on Mondays instead of Fridays.",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2ConversationMessage,
          {
            id: MessageId.make("msg:asst-1"),
            threadId,
            runId,
            role: "assistant",
            text: "Got it, I will report in concise Chinese bullets every Monday.",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2ConversationMessage,
        ];

        // We seed an existing outdated fact first, then supply its ID in the distiller response.
        let seededFactId = "";
        let textGenCalls = 0;

        const base = BotMemoryService.layer.pipe(
          Layer.provideMerge(BotStore.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(
            ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-distill-live-" }),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        const stubs = Layer.mergeAll(
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadRecords: () =>
              Effect.succeed({
                runs,
                messages,
                turnItems: [],
              }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          } as unknown as ServerSettings.ServerSettingsService["Service"]),
          Layer.succeed(TextGeneration.TextGeneration, {
            generateTranscriptionPostProcessing: () => Effect.die("unused"),
            generateSkillGrouping: () => Effect.die("unused"),
            generateBotMemoryDistillation: () => {
              textGenCalls += 1;
              return Effect.succeed({
                add: [
                  {
                    scope: "user",
                    tier: "profile",
                    content: "Prefer concise Chinese bullet replies",
                  },
                  {
                    scope: "agent",
                    tier: "profile",
                    content: "Check upstream releases on Mondays",
                    replacesFactId: seededFactId,
                  },
                  {
                    scope: "agent",
                    tier: "profile",
                    content: "Use token sk-proj-abcdefghijklmnopqrstuvwxyz123456 for github",
                  },
                ],
                remove: [],
              });
            },
            generateCommitMessage: () => Effect.die("unused"),
            generatePrContent: () => Effect.die("unused"),
            generateBranchName: () => Effect.die("unused"),
            generateThreadTitle: () => Effect.die("unused"),
            generateReviewGuide: () => Effect.die("unused"),
          }),
        );

        const layer = BotMemoryDistiller.layer.pipe(
          Layer.provideMerge(stubs),
          Layer.provideMerge(base),
        );

        yield* Effect.gen(function* () {
          const store = yield* BotStore.BotStore;
          const memory = yield* BotMemoryService.BotMemoryService;
          const distiller = yield* BotMemoryDistiller.BotMemoryDistiller;

          const bot = yield* store.upsert(
            makeBotRecord({ id: "bot_distill_1", primaryThreadId: threadId, autoMemory: true }),
          );
          yield* store.bindThread({ threadId, botId: bot.id, role: "primary" });

          const seeded = yield* memory.writeFact({
            botId: bot.id,
            scope: "agent",
            tier: "profile",
            content: "Check upstream releases on Fridays",
            source: "agent",
          });
          seededFactId = seeded.fact.id;

          const outcome = yield* distiller.distillRun({ threadId, runId });
          expect(textGenCalls).toBe(1);
          expect(outcome).toEqual({ skipped: false, addedCount: 2, removedCount: 0 });

          const listed = yield* memory.list({ botId: bot.id });
          expect(listed.userOwn.map((f) => f.content)).toContain(
            "Prefer concise Chinese bullet replies",
          );
          expect(listed.profile.map((f) => f.content)).toEqual([
            "Check upstream releases on Mondays",
          ]);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "skips distillation when autoMemory is disabled or the turn already updated memory",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread:dm-skip");
        const runId = RunId.make("run:skip");
        const userMessageId = MessageId.make("msg:user-skip");
        const now = DateTime.makeUnsafe("2026-11-30T10:00:00.000Z");

        let textGenCalls = 0;
        const layer = makeDistillerTestLayer({
          runs: [
            {
              id: runId,
              threadId,
              userMessageId,
              status: "completed",
              createdAt: now,
              updatedAt: now,
            } as unknown as OrchestrationV2Run,
          ],
          messages: [
            {
              id: userMessageId,
              threadId,
              runId,
              role: "user",
              text: "Remember that I prefer concise summaries every morning.",
              createdAt: now,
              updatedAt: now,
            } as unknown as OrchestrationV2ConversationMessage,
            {
              id: MessageId.make("msg:asst-skip"),
              threadId,
              runId,
              role: "assistant",
              text: "Saved to your profile.",
              createdAt: now,
              updatedAt: now,
            } as unknown as OrchestrationV2ConversationMessage,
          ],
          turnItems: [
            {
              id: TurnItemId.make("item:mem-update"),
              threadId,
              runId,
              type: "dynamic_tool",
              status: "completed",
              toolName: "mcp__t3_code__bot_memory_update",
            } as unknown as OrchestrationV2TurnItem,
          ],
          textGenResponse: "{}",
          onTextGenCall: () => {
            textGenCalls += 1;
          },
        });

        yield* Effect.gen(function* () {
          const store = yield* BotStore.BotStore;
          const distiller = yield* BotMemoryDistiller.BotMemoryDistiller;

          // 1. Even with autoMemory enabled, explicit bot_memory_update in turn skips distillation.
          const bot = yield* store.upsert(
            makeBotRecord({ id: "bot_skip_1", primaryThreadId: threadId, autoMemory: true }),
          );
          yield* store.bindThread({ threadId, botId: bot.id, role: "primary" });
          const first = yield* distiller.distillRun({ threadId, runId });
          expect(first.skipped).toBe(true);
          expect(textGenCalls).toBe(0);

          // 2. With autoMemory disabled, distillation skips without calling text generation.
          yield* store.upsert(
            makeBotRecord({ id: "bot_skip_1", primaryThreadId: threadId, autoMemory: false }),
          );
          const second = yield* distiller.distillRun({ threadId, runId });
          expect(second.skipped).toBe(true);
          expect(textGenCalls).toBe(0);
        }).pipe(Effect.provide(layer));
      }),
  );
});
