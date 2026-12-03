import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotSlug,
  DEFAULT_SERVER_SETTINGS,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotNotificationService from "./BotNotificationService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import * as ThreadWatchStore from "./ThreadWatchStore.ts";

describe("BotService", () => {
  it.effect(
    "provisions hidden workspace, launches primary thread, syncs edits to primary thread, pushes subscribeList updates, and cleans up on delete",
    () =>
      Effect.gen(function* () {
        const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
        const deletedProjects = yield* Ref.make<ReadonlyArray<ProjectId>>([]);
        const launchInputs = yield* Ref.make<ReadonlyArray<ThreadLaunchService.ThreadLaunchInput>>(
          [],
        );
        const deletedBotTasks = yield* Ref.make<ReadonlyArray<string>>([]);
        const syncedBotModels = yield* Ref.make<
          ReadonlyArray<{ readonly botId: string; readonly model: string }>
        >([]);
        const deletedChannelBots = yield* Ref.make<ReadonlyArray<string>>([]);
        const managedProjectId = ProjectId.make("project:bot-managed-1");
        const primaryThreadId = ThreadId.make("thread:bot-primary-1");
        const scheduledThreadId = ThreadId.make("thread:bot-scheduled-1");

        const baseLayer = Layer.mergeAll(
          SqlitePersistence.layerMemory,
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-svc-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
          ManagedPolicy.layerTest(),
          Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          } as unknown as ServerSettings.ServerSettingsService["Service"]),
          Layer.mock(ProjectService.ProjectService)({
            getById: (id: ProjectId) =>
              Effect.succeed(
                id === managedProjectId
                  ? Option.some({
                      id: managedProjectId,
                      title: "Bot Ops",
                      workspaceRoot: "/tmp/bot",
                    } as never)
                  : Option.none(),
              ),
            delete: (input: { readonly projectId: ProjectId }) =>
              Ref.update(deletedProjects, (items) => [...items, input.projectId]).pipe(
                Effect.as({} as never),
              ),
          }),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/tmp/managed",
            botWorkspacesRoot: "/tmp/bots/workspaces",
            createBotWorkspace: () =>
              Effect.succeed({
                projectId: managedProjectId,
                workspaceRoot: "/tmp/bots/workspaces/bot-ops",
              } as never),
          }),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (launchInput: ThreadLaunchService.ThreadLaunchInput) =>
              Ref.update(launchInputs, (items) => [...items, launchInput]).pipe(
                Effect.as({
                  threadId: primaryThreadId,
                  resumed: false,
                } as never),
              ),
          }),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({
            deleteForBot: (botId) =>
              Ref.update(deletedBotTasks, (items) => [...items, botId]).pipe(Effect.as(1)),
            syncBotModelSelection: (syncInput) =>
              Ref.update(syncedBotModels, (items) => [
                ...items,
                { botId: syncInput.botId, model: syncInput.nextModelSelection.model },
              ]).pipe(Effect.as(1)),
          }),
          Layer.mock(BotNotificationService.BotNotificationService)({
            deleteChannelsForBot: (botId) =>
              Ref.update(deletedChannelBots, (items) => [...items, botId]).pipe(Effect.as(1)),
            notifyChannelsChanged: () => Effect.void,
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Ref.update(dispatched, (items) => [...items, command]).pipe(
                Effect.as({ sequence: 1 } as never),
              ),
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed(
                threadId === primaryThreadId
                  ? ({
                      id: primaryThreadId,
                      projectId: managedProjectId,
                      deletedAt: null,
                      archivedAt: null,
                    } as never)
                  : null,
              ),
          }),
          NodeServices.layer,
          NodeCrypto.layer,
        );

        const testLayer = BotService.layer.pipe(
          Layer.provideMerge(BotMemoryService.layer),
          Layer.provideMerge(BotStore.layer),
          Layer.provideMerge(ThreadWatchStore.layer),
          Layer.provideMerge(baseLayer),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const service = yield* BotService.BotService;
          const store = yield* BotStore.BotStore;
          const memory = yield* BotMemoryService.BotMemoryService;
          const watches = yield* ThreadWatchStore.ThreadWatchStore;

          // Subscribe to live list updates before creating a Bot.
          const firstSnapshotSeen = yield* Deferred.make<void>();
          const streamFiber = yield* service.subscribeList({ includeArchived: true }).pipe(
            Stream.tap(() => Deferred.succeed(firstSnapshotSeen, undefined)),
            Stream.take(2),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Deferred.await(firstSnapshotSeen);

          // 1. Create Bot -> provisions hidden managed workspace + primary thread + starter SOUL.md.
          const created = yield* service.upsert({
            name: "Ops Bot",
            description: "Keeps deploys green",
          });
          expect(created.bot.managedWorkspaceProjectId).toBe(managedProjectId);
          expect(created.bot.homeProjectId).toBe(managedProjectId);
          expect(created.bot.primaryThreadId).toBe(primaryThreadId);
          expect(created.bot.autoMemory).toBe(true);
          expect(created.bot.browserProfileId).toBe(`bot:${created.bot.id}`);
          expect(created.soul).toContain("# Ops Bot");
          expect((yield* Ref.get(launchInputs))[0]?.botOwnership).toEqual({
            botId: created.bot.id,
            role: "primary",
          });

          const streamSnapshots = yield* Fiber.join(streamFiber);
          expect(streamSnapshots).toHaveLength(2);
          expect(streamSnapshots[0]?.bots).toHaveLength(0);
          expect(streamSnapshots[1]?.bots).toHaveLength(1);
          expect(streamSnapshots[1]?.bots[0]?.id).toBe(created.bot.id);

          // 2. Duplicate explicit slug is rejected with conflict.
          const conflict = yield* service
            .upsert({
              name: "Other Bot",
              slug: created.bot.slug,
            })
            .pipe(Effect.flip);
          expect(conflict.code).toBe("conflict");

          // 3. Updating name, runtimeMode, interactionMode, modelSelection, autoMemory, and browserProfileId persists cleanly.
          const updated = yield* service.upsert({
            id: created.bot.id,
            name: "Release Bot",
            runtimeMode: "full-access",
            interactionMode: "plan",
            autoMemory: false,
            browserProfileId: null,
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
          });
          expect(updated.bot.autoMemory).toBe(false);
          expect(updated.bot.browserProfileId).toBeNull();
          const commands = yield* Ref.get(dispatched);
          expect(commands.map((command) => command.type)).toEqual([
            "thread.metadata.update",
            "thread.runtime-mode.set",
            "thread.interaction-mode.set",
            "thread.model-selection.set",
          ]);
          expect(yield* Ref.get(syncedBotModels)).toEqual([
            { botId: created.bot.id, model: "gpt-5.4" },
          ]);

          // 4. Archiving blocks openPrimaryThread until restored.
          yield* service.setStatus({ id: created.bot.id, status: "archived" });
          const archivedErr = yield* service
            .openPrimaryThread({ id: created.bot.id })
            .pipe(Effect.flip);
          expect(archivedErr.code).toBe("invalid_input");

          yield* service.setStatus({ id: created.bot.id, status: "active" });

          // 5. Register a bound scheduled thread, active watch, agent memory, and shared user memory, then delete.
          yield* store.bindThread({
            threadId: scheduledThreadId,
            botId: created.bot.id,
            role: "scheduled",
          });
          const watch = yield* watches.create({
            watcherThreadId: primaryThreadId,
            watchedThreadId: ThreadId.make("thread:worker-1"),
            watchedProjectId: ProjectId.make("project:worker"),
            triggers: ["completed"],
          });
          yield* service.writeMemory({
            botId: created.bot.id,
            scope: "agent",
            tier: "profile",
            content: "Always check CI before merging.",
          });
          yield* service.writeMemory({
            botId: created.bot.id,
            scope: "user",
            tier: "profile",
            content: "User prefers concise Chinese summaries.",
          });

          yield* service.delete({ id: created.bot.id });

          // Bot record gone, scheduled routines deleted, notification secrets wiped, owned threads deleted,
          // watch cancelled, managed workspace soft-deleted, and shared user memory preserved.
          const afterList = yield* service.list({ includeArchived: true });
          expect(afterList.bots).toHaveLength(0);
          expect(yield* Ref.get(deletedBotTasks)).toEqual([created.bot.id]);
          expect(yield* Ref.get(deletedChannelBots)).toEqual([created.bot.id]);
          const deletedThreadIds = (yield* Ref.get(dispatched))
            .filter((command) => command.type === "thread.delete")
            .map((command) => command.threadId);
          expect(new Set(deletedThreadIds)).toEqual(new Set([primaryThreadId, scheduledThreadId]));
          const watchAfter = yield* watches.getById(watch.id);
          expect(watchAfter._tag === "Some" && watchAfter.value.active).toBe(false);
          expect(yield* Ref.get(deletedProjects)).toEqual([managedProjectId]);
          const remainingUserMemory = yield* memory.recall({
            botId: created.bot.id,
            query: "Chinese",
            scope: "user",
          });
          expect(remainingUserMemory).toHaveLength(1);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect("enforces ManagedPolicy maxRuntimeMode when creating or editing a bot", () =>
    Effect.gen(function* () {
      const baseLayer = Layer.mergeAll(
        SqlitePersistence.layerMemory,
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-policy-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        ManagedPolicy.layerTest({
          schemaVersion: 1,
          organization: "test-org",
          limits: { maxRuntimeMode: "approval-required" },
        }),
        Layer.succeed(ServerSettings.ServerSettingsService, {
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        } as unknown as ServerSettings.ServerSettingsService["Service"]),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/tmp/m" }),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        NodeServices.layer,
        NodeCrypto.layer,
      );

      const testLayer = BotService.layer.pipe(
        Layer.provideMerge(BotMemoryService.layer),
        Layer.provideMerge(BotStore.layer),
        Layer.provideMerge(ThreadWatchStore.layer),
        Layer.provideMerge(baseLayer),
      );

      yield* Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const denied = yield* service
          .upsert({
            name: "Autonomous Bot",
            slug: BotSlug.make("auto-bot"),
            runtimeMode: "full-access",
          })
          .pipe(Effect.flip);
        expect(denied.code).toBe("policy_denied");
      }).pipe(Effect.provide(testLayer));
    }),
  );
});
