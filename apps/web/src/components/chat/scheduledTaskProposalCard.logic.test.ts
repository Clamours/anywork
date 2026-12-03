import {
  BotId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskProposal,
} from "@t3tools/contracts";
import { scheduledTaskIdForProposal } from "@t3tools/shared/scheduledTaskProposal";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveScheduledTaskProposalState,
  scheduledTaskProposalToDraftPreset,
} from "./scheduledTaskProposalCard.logic";

function makeProposal(overrides: Partial<ScheduledTaskProposal> = {}): ScheduledTaskProposal {
  return {
    proposalId: "proposal:daily-upstream",
    title: "Daily upstream sync",
    prompt: "Check upstream releases and report breaking changes.",
    rationale: "Catches regressions before merging.",
    schedule: { type: "fixed_time", timeOfDay: "9:05", weekdays: [1, 2, 3, 4, 5] },
    projectId: ProjectId.make("project-1"),
    projectName: "t3code",
    threadId: null,
    threadMode: "new_thread",
    botId: BotId.make("bot-1"),
    botName: "Upstream Bot",
    silentUnlessSent: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("claude-1"), model: "claude-sonnet" },
    runtimeMode: "auto",
    interactionMode: "default",
    ...overrides,
  };
}

function makeTask(proposal: ScheduledTaskProposal, enabled: boolean): ScheduledTask {
  return {
    id: scheduledTaskIdForProposal(proposal.proposalId),
    title: proposal.title,
    prompt: proposal.prompt,
    enabled,
    schedule: proposal.schedule,
    projectId: proposal.projectId,
    threadId: proposal.threadId,
    threadMode: proposal.threadMode,
    ...(proposal.botId != null ? { botId: proposal.botId } : {}),
    ...(proposal.silentUnlessSent ? { silentUnlessSent: true } : {}),
    workspaceStrategy: proposal.workspaceStrategy,
    modelSelection: proposal.modelSelection,
    runtimeMode: proposal.runtimeMode,
    interactionMode: proposal.interactionMode,
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: enabled ? "2026-12-02T09:05:00.000Z" : null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

describe("resolveScheduledTaskProposalState", () => {
  it("maps missing, enabled, and paused tasks by deterministic proposal task ID", () => {
    const proposal = makeProposal();
    const unrelated: ScheduledTask = {
      ...makeTask(proposal, true),
      id: ScheduledTaskId.make("scheduled-task:other"),
    };

    expect(resolveScheduledTaskProposalState(proposal, [unrelated])).toEqual({
      status: "pending",
      task: null,
    });

    const activeTask = makeTask(proposal, true);
    expect(resolveScheduledTaskProposalState(proposal, [unrelated, activeTask])).toEqual({
      status: "active",
      task: activeTask,
    });

    const pausedTask = makeTask(proposal, false);
    expect(resolveScheduledTaskProposalState(proposal, [pausedTask])).toEqual({
      status: "paused",
      task: pausedTask,
    });
  });
});

describe("scheduledTaskProposalToDraftPreset", () => {
  it("converts fixed_time, interval, and once proposals with deterministic commandId", () => {
    const fixedPreset = scheduledTaskProposalToDraftPreset(makeProposal());
    expect(fixedPreset).toMatchObject({
      commandId: CommandId.make("proposal:daily-upstream"),
      title: "Daily upstream sync",
      scheduleMode: "fixed",
      timeOfDay: "09:05",
      weekdays: [1, 2, 3, 4, 5],
      botId: BotId.make("bot-1"),
      silentUnlessSent: true,
    });

    const intervalPreset = scheduledTaskProposalToDraftPreset(
      makeProposal({
        schedule: { type: "interval", everyMs: 30 * 60_000 },
      }),
    );
    expect(intervalPreset).toMatchObject({
      scheduleMode: "interval",
      intervalMinutes: "30",
    });

    const oncePreset = scheduledTaskProposalToDraftPreset(
      makeProposal({
        schedule: { type: "once", runAt: "2026-12-15T14:00:00.000Z" },
      }),
    );
    expect(oncePreset).toMatchObject({
      scheduleMode: "once",
      runAt: "2026-12-15T14:00:00.000Z",
      savedRunAt: "2026-12-15T14:00:00.000Z",
    });
  });
});
