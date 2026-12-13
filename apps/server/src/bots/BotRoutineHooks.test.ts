import { assert, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  IsoDateTime,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ScheduledTask,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { PROPOSE_SCHEDULED_TASK_TOOL_NAME } from "@t3tools/shared/scheduledTaskProposal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  ScheduledTaskRunHooks,
  type ScheduledTaskRunThreadActions,
} from "../scheduledTasks/ScheduledTaskRunHooks.ts";
import { isServerBotsFeatureEnabled } from "./botFeatureFlag.ts";
import * as BotNotificationService from "./BotNotificationService.ts";
import * as BotRoutineHooks from "./BotRoutineHooks.ts";
import * as BotStore from "./BotStore.ts";

const NOW = IsoDateTime.make("2026-12-01T09:00:00.000Z");
const PROJECT_ID = ProjectId.make("project:hooks-test");
const BOT_ID = BotId.make("bot:hooks-test");
const PRIMARY_THREAD_ID = ThreadId.make("thread:hooks-primary");
const EPHEMERAL_THREAD_ID = ThreadId.make("thread:hooks-ephemeral");

const makeTask = (overrides: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: ScheduledTaskId.make("task:hooks-test"),
  title: "Morning patrol",
  prompt: "Check active repos",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId: PROJECT_ID,
  threadId: null,
  threadMode: "new_thread",
  botId: BOT_ID,
  silentUnlessSent: true,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: NOW,
  updatedAt: NOW,
  nextRunAt: NOW,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  ...overrides,
});

it.effect(
  "enforces bot status eligibility, prepares scheduled thread ownership/binding, and handles completion & failure delivery",
  () =>
    Effect.gen(function* () {
      const notifications = yield* Ref.make<
        ReadonlyArray<{
          readonly botId: BotId;
          readonly event: string;
          readonly title: string;
          readonly message: string;
          readonly threadId?: ThreadId | null;
        }>
      >([]);
      const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);

      const layer = BotRoutineHooks.layer.pipe(
        Layer.provideMerge(BotStore.layer),
        Layer.provide(
          Layer.mock(BotNotificationService.BotNotificationService)({
            dispatchEvent: (input) =>
              Ref.update(notifications, (items) => [...items, input]).pipe(
                Effect.as({ attempted: 0, succeeded: 0, failed: 0 }),
              ),
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const botStore = yield* BotStore.BotStore;
        const hooks = yield* ScheduledTaskRunHooks;

        const standaloneTask = makeTask({ botId: undefined });
        assert.deepEqual(yield* hooks.checkRunnable(standaloneTask), { runnable: true });
        assert.equal(hooks.shouldInspectRunOutput({ botId: null }), false);
        assert.deepEqual(
          yield* hooks.prepareRun({ task: standaloneTask, rawPrompt: "Standalone prompt" }),
          { prompt: "Standalone prompt" },
        );

        // Missing or paused bot blocks execution.
        const botTask = makeTask();
        const missingEligibility = yield* hooks.checkRunnable(botTask);
        assert.equal(missingEligibility.runnable, false);

        yield* botStore.upsert({
          id: BOT_ID,
          slug: BotSlug.make("patrol-bot"),
          name: "Patrol Bot",
          description: "",
          avatar: DEFAULT_BOT_AVATAR,
          status: "paused",
          homeProjectId: PROJECT_ID,
          managedWorkspaceProjectId: PROJECT_ID,
          primaryThreadId: PRIMARY_THREAD_ID,
          lastReadAt: null,
          modelSelection: null,
          runtimeMode: "full-access",
          interactionMode: "default",
          connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
          toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
          isolateNativeMcp: true,
          autoMemory: true,
          browserProfileId: null,
          createdAt: NOW,
          updatedAt: NOW,
        });

        const pausedEligibility = yield* hooks.checkRunnable(botTask);
        assert.equal(pausedEligibility.runnable, false);

        // Active bot allows execution and prepares scheduled ownership + thread binding.
        yield* botStore.setStatus(BOT_ID, "active");
        assert.deepEqual(yield* hooks.checkRunnable(botTask), { runnable: true });
        assert.equal(hooks.shouldInspectRunOutput({ botId: BOT_ID }), true);

        const prepared = yield* hooks.prepareRun({ task: botTask, rawPrompt: "Check upstream" });
        assert.equal(prepared.prompt, "Check upstream");
        assert.equal(prepared.requiresPreallocatedThreadId, true);
        assert.deepEqual(prepared.botOwnership, { botId: BOT_ID, role: "scheduled" });
        assert.isDefined(prepared.onThreadResolved);
        yield* prepared.onThreadResolved!(EPHEMERAL_THREAD_ID);

        const boundBot = yield* botStore.resolveBotForThread(EPHEMERAL_THREAD_ID);
        assert.equal(Option.isSome(boundBot), true);
        if (Option.isSome(boundBot)) {
          assert.equal(boundBot.value.id, BOT_ID);
        }
        const botThreads = yield* botStore.listThreadIdsForBot(BOT_ID);
        assert.deepEqual(botThreads, [EPHEMERAL_THREAD_ID]);

        const threadActions: ScheduledTaskRunThreadActions = {
          getThreadShell: () => Effect.succeed({ deletedAt: null, archivedAt: null }),
          dispatch: (command) => Ref.update(dispatched, (items) => [...items, command]),
        };

        // Completion delivers directly to primary DM, notifies routine_report, and archives ephemeral thread.
        const completionOutcome = yield* hooks.onRunCompleted({
          taskId: botTask.id,
          taskTitle: botTask.title,
          botId: BOT_ID,
          threadMode: "new_thread",
          runId: RunId.make("run:hooks-1"),
          threadId: EPHEMERAL_THREAD_ID,
          deliveredText: "Found 1 urgent PR.",
          proposals: [
            {
              proposalId: "prop:1",
              title: "Daily PR sweep",
              prompt: "Check open PRs",
              schedule: { type: "fixed_time", timeOfDay: "09:00" },
              projectId: PROJECT_ID,
              threadId: null,
              threadMode: "new_thread",
              botId: BOT_ID,
              silentUnlessSent: true,
              workspaceStrategy: { type: "root" },
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4",
              },
              runtimeMode: "full-access",
              interactionMode: "default",
            },
          ],
          notificationBody: "Found 1 urgent PR.",
          threadActions,
        });
        assert.deepEqual(completionOutcome, { archivedThread: true });

        const commandsAfterComplete = yield* Ref.get(dispatched);
        assert.equal(commandsAfterComplete.length, 2);
        const appendCmd = commandsAfterComplete[0];
        assert.equal(appendCmd?.type, "thread.assistant-message.append");
        if (appendCmd?.type === "thread.assistant-message.append") {
          assert.equal(appendCmd.threadId, PRIMARY_THREAD_ID);
          assert.equal(appendCmd.text, "Found 1 urgent PR.");
          assert.equal(appendCmd.toolOutputs?.[0]?.toolName, PROPOSE_SCHEDULED_TASK_TOOL_NAME);
        }
        assert.equal(commandsAfterComplete[1]?.type, "thread.archive");

        // Failure archives ephemeral thread and dispatches needs_attention to primaryThreadId.
        yield* hooks.onRunFailed({
          taskId: botTask.id,
          taskTitle: botTask.title,
          botId: BOT_ID,
          threadMode: "new_thread",
          runId: RunId.make("run:hooks-2"),
          threadId: EPHEMERAL_THREAD_ID,
          error: "Provider timed out",
          threadActions,
        });

        const allCommands = yield* Ref.get(dispatched);
        assert.equal(allCommands.length, 3);
        assert.equal(allCommands[2]?.type, "thread.archive");

        assert.deepEqual(yield* Ref.get(notifications), [
          {
            botId: BOT_ID,
            event: "routine_report",
            title: "Morning patrol",
            message: "Found 1 urgent PR.",
            threadId: PRIMARY_THREAD_ID,
          },
          {
            botId: BOT_ID,
            event: "needs_attention",
            title: "Morning patrol failed",
            message: "Provider timed out",
            threadId: PRIMARY_THREAD_ID,
          },
        ]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("BotRoutineHooks.layerDisabled blocks bot tasks and allows standalone tasks", () =>
  Effect.gen(function* () {
    const hooks = yield* ScheduledTaskRunHooks;
    assert.deepEqual(yield* hooks.checkRunnable(makeTask({ botId: null })), { runnable: true });
    const botResult = yield* hooks.checkRunnable(makeTask({ botId: BOT_ID }));
    assert.equal(botResult.runnable, false);
    assert.equal(hooks.shouldInspectRunOutput({ botId: BOT_ID }), false);
    assert.deepEqual(
      yield* hooks.prepareRun({ task: makeTask({ botId: BOT_ID }), rawPrompt: "ping" }),
      { prompt: "ping" },
    );

    assert.equal(isServerBotsFeatureEnabled({ devUrl: undefined }, {}), false);
    assert.equal(
      isServerBotsFeatureEnabled({ devUrl: new URL("http://127.0.0.1:5173") }, {}),
      true,
    );
    assert.equal(
      isServerBotsFeatureEnabled({ devUrl: undefined }, { ANYWORK_BUILT_DEV: "1" }),
      true,
    );
    assert.equal(
      isServerBotsFeatureEnabled({ devUrl: undefined }, { ANYWORK_FEATURE_BOTS: "1" }),
      true,
    );
    assert.equal(
      isServerBotsFeatureEnabled(
        { devUrl: new URL("http://127.0.0.1:5173") },
        { ANYWORK_FEATURE_BOTS: "0" },
      ),
      false,
    );
  }).pipe(Effect.provide(BotRoutineHooks.layerDisabled)),
);
