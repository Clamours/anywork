import { CommandId, type ScheduledTask, type ScheduledTaskProposal } from "@t3tools/contracts";
import { scheduledTaskIdForProposal } from "@t3tools/shared/scheduledTaskProposal";
import type { ScheduledTaskDraftPreset } from "../settings/ScheduledTasksSettings";

export interface ScheduledTaskProposalState {
  readonly status: "pending" | "active" | "paused";
  readonly task: ScheduledTask | null;
}

export function resolveScheduledTaskProposalState(
  proposal: ScheduledTaskProposal,
  tasks: ReadonlyArray<ScheduledTask> | null | undefined,
): ScheduledTaskProposalState {
  if (!tasks || tasks.length === 0) {
    return { status: "pending", task: null };
  }
  const targetId = scheduledTaskIdForProposal(proposal.proposalId);
  const task = tasks.find((candidate) => candidate.id === targetId) ?? null;
  if (task === null) {
    return { status: "pending", task: null };
  }
  return {
    status: task.enabled ? "active" : "paused",
    task,
  };
}

export function scheduledTaskProposalToDraftPreset(
  proposal: ScheduledTaskProposal,
): ScheduledTaskDraftPreset {
  const schedule = proposal.schedule;
  return {
    commandId: CommandId.make(proposal.proposalId),
    title: proposal.title,
    prompt: proposal.prompt,
    projectId: proposal.projectId,
    ...(proposal.threadId !== null ? { threadId: proposal.threadId } : {}),
    threadMode: proposal.threadMode,
    ...(proposal.botId != null ? { botId: proposal.botId } : {}),
    ...(proposal.silentUnlessSent !== undefined
      ? { silentUnlessSent: proposal.silentUnlessSent }
      : {}),
    ...(schedule.type === "fixed_time"
      ? {
          scheduleMode: "fixed" as const,
          timeOfDay: schedule.timeOfDay.padStart(5, "0"),
          ...(schedule.weekdays && schedule.weekdays.length > 0
            ? { weekdays: schedule.weekdays }
            : {}),
        }
      : schedule.type === "interval"
        ? {
            scheduleMode: "interval" as const,
            intervalMinutes: String(Math.max(1, Math.round(schedule.everyMs / 60_000))),
          }
        : {
            scheduleMode: "once" as const,
            runAt: schedule.runAt,
            savedRunAt: schedule.runAt,
          }),
  };
}

export function scheduledTaskProposalsEqual(
  left: ScheduledTaskProposal,
  right: ScheduledTaskProposal,
): boolean {
  return (
    left.proposalId === right.proposalId &&
    left.title === right.title &&
    left.prompt === right.prompt &&
    left.rationale === right.rationale &&
    left.projectId === right.projectId &&
    left.botId === right.botId &&
    left.silentUnlessSent === right.silentUnlessSent &&
    JSON.stringify(left.schedule) === JSON.stringify(right.schedule)
  );
}
