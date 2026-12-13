import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  EventId,
  IsoDateTime,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotStore from "./BotStore.ts";
import * as ThreadWatchReactor from "./ThreadWatchReactor.ts";
import * as ThreadWatchStore from "./ThreadWatchStore.ts";

describe("ThreadWatchReactor", () => {
  it.effect(
    "wakes watcher thread once on watched completion, stays active on needs_input, and dedupes duplicate events",
    () =>
      Effect.gen(function* () {
        const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2Command>>([]);
        const watcherThreadId = ThreadId.make("thread_watcher");
        const watchedThreadId = ThreadId.make("thread_watched");
        const now = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");

        const testLayer = ThreadWatchReactor.layer.pipe(
          Layer.provideMerge(ThreadWatchStore.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(
            Layer.succeed(Orchestrator.OrchestratorV2, {
              dispatch: (command: OrchestrationV2Command) =>
                Ref.update(dispatched, (items) => [...items, command]).pipe(
                  Effect.as({ sequence: 1 }),
                ),
              streamDomainEvents: Stream.empty,
            } as unknown as Orchestrator.OrchestratorV2["Service"]),
          ),
          Layer.provideMerge(
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              getThread: (threadId: ThreadId) =>
                Effect.succeed({
                  id: threadId,
                  projectId: ProjectId.make("proj_1"),
                  title: threadId === watchedThreadId ? "Fix build pipeline" : "Ops Bot",
                  deletedAt: null,
                  archivedAt: null,
                }),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const store = yield* ThreadWatchStore.ThreadWatchStore;
          const reactor = yield* ThreadWatchReactor.ThreadWatchReactor;

          const watch = yield* store.create({
            watcherThreadId,
            watchedThreadId,
            watchedProjectId: ProjectId.make("proj_1"),
            triggers: ["completed", "failed", "needs_input"],
            note: "Report back to release channel",
          });

          // 1. needs_input wakes watcher and keeps watch active.
          const reqEvent = {
            eventId: EventId.make("evt_1"),
            threadId: watchedThreadId,
            runId: RunId.make("run_1"),
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: RuntimeRequestId.make("req_1"),
              threadId: watchedThreadId,
              runId: RunId.make("run_1"),
              nodeId: NodeId.make("node_1"),
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "live" },
            },
          } as unknown as OrchestrationV2DomainEvent;

          yield* reactor.handle(reqEvent);
          // Duplicate event must not double-wake.
          yield* reactor.handle(reqEvent);

          const afterReq = yield* Ref.get(dispatched);
          expect(afterReq).toHaveLength(1);
          expect(afterReq[0]?.type).toBe("message.dispatch");
          if (afterReq[0]?.type === "message.dispatch") {
            expect(afterReq[0].threadId).toBe(watcherThreadId);
            expect(afterReq[0].text).toContain("needs_input");
            expect(afterReq[0].text).toContain("Report back to release channel");
          }
          // Still active for terminal completion!
          expect(yield* store.listActiveByWatchedThread(watchedThreadId)).toHaveLength(1);

          // 2. completed wakes watcher and deactivates one-shot watch.
          const doneEvent = {
            eventId: EventId.make("evt_2"),
            threadId: watchedThreadId,
            runId: RunId.make("run_1"),
            occurredAt: now,
            type: "run.updated",
            payload: {
              id: RunId.make("run_1"),
              status: "completed",
            },
          } as unknown as OrchestrationV2DomainEvent;

          yield* reactor.handle(doneEvent);
          yield* reactor.handle(doneEvent);

          const afterDone = yield* Ref.get(dispatched);
          expect(afterDone).toHaveLength(2);
          expect(yield* store.listActiveByWatchedThread(watchedThreadId)).toHaveLength(0);
          const stored = yield* store.getById(watch.id);
          expect(stored._tag === "Some" && stored.value.active).toBe(false);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "skips waking a paused bot while keeping its watch intact, and cancels watches owned by an archived bot",
    () =>
      Effect.gen(function* () {
        const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2Command>>([]);
        const pausedWatcherThreadId = ThreadId.make("thread_paused_bot");
        const archivedWatcherThreadId = ThreadId.make("thread_archived_bot");
        const watchedThreadId = ThreadId.make("thread_watched_worker");
        const now = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");
        const nowIso = IsoDateTime.make("2026-11-30T00:00:00.000Z");

        const testLayer = ThreadWatchReactor.layer.pipe(
          Layer.provideMerge(BotStore.layer),
          Layer.provideMerge(ThreadWatchStore.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(
            Layer.succeed(Orchestrator.OrchestratorV2, {
              dispatch: (command: OrchestrationV2Command) =>
                Ref.update(dispatched, (items) => [...items, command]).pipe(
                  Effect.as({ sequence: 1 }),
                ),
              streamDomainEvents: Stream.empty,
            } as unknown as Orchestrator.OrchestratorV2["Service"]),
          ),
          Layer.provideMerge(
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              getThread: (threadId: ThreadId) =>
                Effect.succeed({
                  id: threadId,
                  projectId: ProjectId.make("proj_1"),
                  title: "Thread",
                  deletedAt: null,
                  archivedAt: null,
                }),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const bots = yield* BotStore.BotStore;
          const watches = yield* ThreadWatchStore.ThreadWatchStore;
          const reactor = yield* ThreadWatchReactor.ThreadWatchReactor;

          const makeBot = (
            id: string,
            slug: string,
            status: "paused" | "archived",
            threadId: ThreadId,
          ) => ({
            id: BotId.make(id),
            slug: BotSlug.make(slug),
            name: slug,
            description: "",
            avatar: DEFAULT_BOT_AVATAR,
            status,
            homeProjectId: null,
            managedWorkspaceProjectId: null,
            primaryThreadId: threadId,
            lastReadAt: null,
            modelSelection: null,
            runtimeMode: "approval-required" as const,
            interactionMode: "default" as const,
            connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
            toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
            isolateNativeMcp: true,
            autoMemory: true,
            browserProfileId: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

          const pausedBot = makeBot("bot_paused", "paused-bot", "paused", pausedWatcherThreadId);
          const archivedBot = makeBot(
            "bot_archived",
            "archived-bot",
            "archived",
            archivedWatcherThreadId,
          );
          yield* bots.upsert(pausedBot);
          yield* bots.bindThread({
            threadId: pausedWatcherThreadId,
            botId: pausedBot.id,
            role: "primary",
          });
          yield* bots.upsert(archivedBot);
          yield* bots.bindThread({
            threadId: archivedWatcherThreadId,
            botId: archivedBot.id,
            role: "primary",
          });

          const pausedWatch = yield* watches.create({
            watcherThreadId: pausedWatcherThreadId,
            watchedThreadId,
            watchedProjectId: ProjectId.make("proj_1"),
            triggers: ["completed"],
          });
          const archivedWatch = yield* watches.create({
            watcherThreadId: archivedWatcherThreadId,
            watchedThreadId,
            watchedProjectId: ProjectId.make("proj_1"),
            triggers: ["completed"],
          });

          const doneEvent = {
            eventId: EventId.make("evt_done"),
            threadId: watchedThreadId,
            runId: RunId.make("run_done"),
            occurredAt: now,
            type: "run.updated",
            payload: {
              id: RunId.make("run_done"),
              status: "completed",
            },
          } as unknown as OrchestrationV2DomainEvent;

          yield* reactor.handle(doneEvent);

          // Neither inactive bot was woken.
          expect(yield* Ref.get(dispatched)).toHaveLength(0);
          // Paused bot's watch stays active for when the user resumes it.
          const pausedAfter = yield* watches.getById(pausedWatch.id);
          expect(pausedAfter._tag === "Some" && pausedAfter.value.active).toBe(true);
          // Archived bot's watch is cleaned up automatically.
          const archivedAfter = yield* watches.getById(archivedWatch.id);
          expect(archivedAfter._tag === "Some" && archivedAfter.value.active).toBe(false);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "layerWithoutBotWatchers skips active bot watchers while still waking standalone threads",
    () =>
      Effect.gen(function* () {
        const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2Command>>([]);
        const botWatcherThreadId = ThreadId.make("thread_active_bot");
        const standaloneWatcherThreadId = ThreadId.make("thread_standalone_watcher");
        const watchedThreadId = ThreadId.make("thread_watched_worker_2");
        const now = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");
        const nowIso = IsoDateTime.make("2026-11-30T00:00:00.000Z");

        const testLayer = ThreadWatchReactor.layerWithoutBotWatchers.pipe(
          Layer.provideMerge(BotStore.layer),
          Layer.provideMerge(ThreadWatchStore.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(
            Layer.succeed(Orchestrator.OrchestratorV2, {
              dispatch: (command: OrchestrationV2Command) =>
                Ref.update(dispatched, (items) => [...items, command]).pipe(
                  Effect.as({ sequence: 1 }),
                ),
              streamDomainEvents: Stream.empty,
            } as unknown as Orchestrator.OrchestratorV2["Service"]),
          ),
          Layer.provideMerge(
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              getThread: (threadId: ThreadId) =>
                Effect.succeed({
                  id: threadId,
                  projectId: ProjectId.make("proj_1"),
                  title: "Thread",
                  deletedAt: null,
                  archivedAt: null,
                }),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const bots = yield* BotStore.BotStore;
          const watches = yield* ThreadWatchStore.ThreadWatchStore;
          const reactor = yield* ThreadWatchReactor.ThreadWatchReactor;

          yield* bots.upsert({
            id: BotId.make("bot_active"),
            slug: BotSlug.make("active-bot"),
            name: "active-bot",
            description: "",
            avatar: DEFAULT_BOT_AVATAR,
            status: "active",
            homeProjectId: null,
            managedWorkspaceProjectId: null,
            primaryThreadId: botWatcherThreadId,
            lastReadAt: null,
            modelSelection: null,
            runtimeMode: "approval-required",
            interactionMode: "default",
            connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
            toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
            isolateNativeMcp: true,
            autoMemory: true,
            browserProfileId: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          yield* bots.bindThread({
            threadId: botWatcherThreadId,
            botId: BotId.make("bot_active"),
            role: "primary",
          });

          const botWatch = yield* watches.create({
            watcherThreadId: botWatcherThreadId,
            watchedThreadId,
            watchedProjectId: ProjectId.make("proj_1"),
            triggers: ["completed"],
          });
          yield* watches.create({
            watcherThreadId: standaloneWatcherThreadId,
            watchedThreadId,
            watchedProjectId: ProjectId.make("proj_1"),
            triggers: ["completed"],
          });

          yield* reactor.handle({
            eventId: EventId.make("evt_done_2"),
            threadId: watchedThreadId,
            runId: RunId.make("run_done_2"),
            occurredAt: now,
            type: "run.updated",
            payload: { id: RunId.make("run_done_2"), status: "completed" },
          } as unknown as OrchestrationV2DomainEvent);

          const commands = yield* Ref.get(dispatched);
          expect(commands).toHaveLength(1);
          expect(commands[0]?.type === "message.dispatch" ? commands[0].threadId : null).toBe(
            standaloneWatcherThreadId,
          );
          const botWatchAfter = yield* watches.getById(botWatch.id);
          expect(botWatchAfter._tag === "Some" && botWatchAfter.value.active).toBe(true);
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
