import { CommandId, MessageId, type BotId, type ThreadId } from "@t3tools/contracts";
import { PROPOSE_SCHEDULED_TASK_TOOL_NAME } from "@t3tools/shared/scheduledTaskProposal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  ScheduledTaskRunHooks,
  type ScheduledTaskRunHooksShape,
} from "../scheduledTasks/ScheduledTaskRunHooks.ts";
import * as BotNotificationService from "./BotNotificationService.ts";
import * as BotStore from "./BotStore.ts";

const make: Effect.Effect<
  ScheduledTaskRunHooksShape,
  never,
  BotStore.BotStore | BotNotificationService.BotNotificationService
> = Effect.gen(function* () {
  const botStore = yield* BotStore.BotStore;
  const botNotifications = yield* BotNotificationService.BotNotificationService;

  const readPrimaryThreadId = Effect.fn("BotRoutineHooks.readPrimaryThreadId")(function* (
    botId: BotId,
  ) {
    const botOpt = yield* botStore.getById(botId).pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isSome(botOpt) ? botOpt.value.primaryThreadId : null;
  });

  const checkRunnable: ScheduledTaskRunHooksShape["checkRunnable"] = Effect.fn(
    "BotRoutineHooks.checkRunnable",
  )(function* (task) {
    if (task.botId == null) {
      return { runnable: true } as const;
    }
    const botOpt = yield* botStore
      .getById(task.botId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(botOpt) || botOpt.value.status !== "active") {
      return {
        runnable: false,
        reason: "The bound bot is paused or archived.",
        manualMessage:
          "The bound bot is paused or archived. Resume it before running this routine.",
        rescheduleReason: "bound bot inactive",
      } as const;
    }
    return { runnable: true } as const;
  });

  const prepareRun: ScheduledTaskRunHooksShape["prepareRun"] = ({ task, rawPrompt }) => {
    const botId = task.botId ?? null;
    if (botId === null) {
      return Effect.succeed({ prompt: rawPrompt });
    }
    return Effect.succeed({
      prompt: rawPrompt,
      requiresPreallocatedThreadId: true,
      botOwnership: { botId, role: "scheduled" as const },
      onThreadResolved: (threadId: ThreadId) =>
        botStore
          .bindThread({
            threadId,
            botId,
            role: "scheduled",
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not bind scheduled task thread to bot", {
                taskId: task.id,
                botId,
                threadId,
                cause,
              }),
            ),
          ),
    });
  };

  const shouldInspectRunOutput: ScheduledTaskRunHooksShape["shouldInspectRunOutput"] = ({
    botId,
  }) => botId !== null;

  const onRunCompleted: ScheduledTaskRunHooksShape["onRunCompleted"] = Effect.fn(
    "BotRoutineHooks.onRunCompleted",
  )(function* (input) {
    if (input.botId === null) {
      return { archivedThread: false };
    }
    const botId = input.botId;
    const primaryThreadId = yield* readPrimaryThreadId(botId);
    const isEphemeralBackgroundThread =
      input.threadMode === "new_thread" &&
      (primaryThreadId === null || primaryThreadId !== input.threadId);

    if (input.deliveredText.length > 0 || input.proposals.length > 0) {
      let notifyThreadId: ThreadId = input.threadId;
      if (primaryThreadId !== null && primaryThreadId !== input.threadId) {
        const primaryShell = yield* input.threadActions.getThreadShell(primaryThreadId);
        if (
          primaryShell !== null &&
          primaryShell.deletedAt === null &&
          primaryShell.archivedAt === null
        ) {
          // Deliver the already-authored send_to_user message and/or scheduled task
          // proposals directly into the Bot DM without burning a second provider turn.
          yield* input.threadActions.dispatch({
            type: "thread.assistant-message.append",
            commandId: CommandId.make(`server:bot-routine-deliver:${input.runId}`),
            threadId: primaryThreadId,
            messageId: MessageId.make(`bot-routine-deliver:${input.runId}`),
            text: input.deliveredText,
            ...(input.proposals.length > 0
              ? {
                  toolOutputs: input.proposals.map((proposal) => ({
                    toolName: PROPOSE_SCHEDULED_TASK_TOOL_NAME,
                    title: proposal.title,
                    input: {
                      title: proposal.title,
                      schedule: proposal.schedule,
                    },
                    output: {
                      scheduledTaskProposal: proposal,
                    },
                  })),
                }
              : {}),
            scheduledTaskId: input.taskId,
            senderThreadId: input.threadId,
          });
          notifyThreadId = primaryThreadId;
        }
      }
      yield* botNotifications
        .dispatchEvent({
          botId,
          event: "routine_report",
          title: input.taskTitle,
          message: input.notificationBody,
          threadId: notifyThreadId,
        })
        .pipe(Effect.ignore);
    }

    // Ephemeral background routine threads stay inspectable as transcripts in Run History,
    // so archive them automatically after settlement.
    if (isEphemeralBackgroundThread) {
      yield* input.threadActions.dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`server:bot-routine-ephemeral-archive:${input.runId}`),
        threadId: input.threadId,
      });
      return { archivedThread: true };
    }
    return { archivedThread: false };
  });

  const onRunFailed: ScheduledTaskRunHooksShape["onRunFailed"] = Effect.fn(
    "BotRoutineHooks.onRunFailed",
  )(function* (input) {
    if (input.botId === null) {
      return;
    }
    const botId = input.botId;
    const primaryThreadId = yield* readPrimaryThreadId(botId);
    const isEphemeralBackgroundThread =
      input.threadMode === "new_thread" &&
      (primaryThreadId === null || primaryThreadId !== input.threadId);

    if (isEphemeralBackgroundThread) {
      yield* input.threadActions.dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`server:bot-routine-ephemeral-archive:${input.runId}`),
        threadId: input.threadId,
      });
    }
    yield* botNotifications
      .dispatchEvent({
        botId,
        event: "needs_attention",
        title: `${input.taskTitle} failed`,
        message: input.error,
        threadId: primaryThreadId ?? input.threadId,
      })
      .pipe(Effect.ignore);
  });

  return {
    checkRunnable,
    prepareRun,
    shouldInspectRunOutput,
    onRunCompleted,
    onRunFailed,
  };
});

export const layer = Layer.effect(ScheduledTaskRunHooks, make);

const disabledHooks: ScheduledTaskRunHooksShape = {
  checkRunnable: Effect.fn("BotRoutineHooks.disabled.checkRunnable")((task) =>
    Effect.succeed(
      task.botId == null
        ? ({ runnable: true } as const)
        : ({
            runnable: false,
            reason: "Bots are disabled in this build.",
            manualMessage: "Bots are disabled in this build.",
            rescheduleReason: "bots feature disabled",
          } as const),
    ),
  ),
  prepareRun: Effect.fn("BotRoutineHooks.disabled.prepareRun")(({ rawPrompt }) =>
    Effect.succeed({ prompt: rawPrompt }),
  ),
  shouldInspectRunOutput: () => false,
  onRunCompleted: Effect.fn("BotRoutineHooks.disabled.onRunCompleted")(() =>
    Effect.succeed({ archivedThread: false }),
  ),
  onRunFailed: Effect.fn("BotRoutineHooks.disabled.onRunFailed")(() => Effect.void),
};

export const layerDisabled = Layer.succeed(ScheduledTaskRunHooks, disabledHooks);
