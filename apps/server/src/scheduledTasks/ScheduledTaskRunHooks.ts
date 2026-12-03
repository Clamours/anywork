import type {
  BotId,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadBotOwnership,
  OrchestrationV2ThreadShell,
  RunId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskProposal,
  ScheduledTaskThreadMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export type ScheduledTaskRunEligibility =
  | { readonly runnable: true }
  | {
      readonly runnable: false;
      readonly reason: string;
      readonly manualMessage: string;
      readonly rescheduleReason: string;
    };

export interface ScheduledTaskRunPreparation {
  readonly prompt: string;
  readonly requiresPreallocatedThreadId?: boolean;
  readonly botOwnership?: OrchestrationV2ThreadBotOwnership;
  readonly onThreadResolved?: (threadId: ThreadId) => Effect.Effect<void>;
}

export interface ScheduledTaskRunThreadActions {
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<Pick<OrchestrationV2ThreadShell, "deletedAt" | "archivedAt"> | null>;
  readonly dispatch: (command: OrchestrationV2ServerCommand) => Effect.Effect<void>;
}

export interface ScheduledTaskRunCompletedInput {
  readonly taskId: ScheduledTaskId;
  readonly taskTitle: string;
  readonly botId: BotId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly deliveredText: string;
  readonly proposals: ReadonlyArray<ScheduledTaskProposal>;
  readonly notificationBody: string;
  readonly threadActions: ScheduledTaskRunThreadActions;
}

export interface ScheduledTaskRunFailedInput {
  readonly taskId: ScheduledTaskId;
  readonly taskTitle: string;
  readonly botId: BotId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly error: string;
  readonly threadActions: ScheduledTaskRunThreadActions;
}

export interface ScheduledTaskRunHooksShape {
  /** Checks whether an owning domain (such as a paused/archived Bot) currently blocks this task. */
  readonly checkRunnable: (task: ScheduledTask) => Effect.Effect<ScheduledTaskRunEligibility>;
  /** Prepares prompt/ownership metadata and optional pre-launch thread binding. */
  readonly prepareRun: (input: {
    readonly task: ScheduledTask;
    readonly rawPrompt: string;
  }) => Effect.Effect<ScheduledTaskRunPreparation>;
  /** Whether completed dynamic tool outputs should be inspected even when silentUnlessSent is false. */
  readonly shouldInspectRunOutput: (input: { readonly botId: BotId | null }) => boolean;
  /** Runs after a scheduled run completes. Reports whether the hook archived the run's thread. */
  readonly onRunCompleted: (
    input: ScheduledTaskRunCompletedInput,
  ) => Effect.Effect<{ readonly archivedThread: boolean }>;
  /** Runs after a scheduled run fails. */
  readonly onRunFailed: (input: ScheduledTaskRunFailedInput) => Effect.Effect<void>;
}

const NOOP_SCHEDULED_TASK_RUN_HOOKS: ScheduledTaskRunHooksShape = {
  checkRunnable: () => Effect.succeed({ runnable: true }),
  prepareRun: ({ rawPrompt }) => Effect.succeed({ prompt: rawPrompt }),
  shouldInspectRunOutput: () => false,
  onRunCompleted: () => Effect.succeed({ archivedThread: false }),
  onRunFailed: () => Effect.void,
};

export class ScheduledTaskRunHooks extends Context.Reference<ScheduledTaskRunHooksShape>(
  "t3/scheduledTasks/ScheduledTaskRunHooks",
  {
    defaultValue: () => NOOP_SCHEDULED_TASK_RUN_HOOKS,
  },
) {}
