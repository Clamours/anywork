import {
  CommandId,
  ScheduledTaskId,
  ScheduledTaskProposal,
  type OrchestrationV2CreationSource,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export const PROPOSE_SCHEDULED_TASK_TOOL_NAME = "propose_scheduled_task";
export const SCHEDULED_TASK_PROPOSAL_PROMPT_MAX_LENGTH = 3_500;
export const SCHEDULED_TASK_PROPOSAL_TITLE_MAX_LENGTH = 160;
export const SCHEDULED_TASK_PROPOSAL_RATIONALE_MAX_LENGTH = 500;

const decodeScheduledTaskProposal = Schema.decodeUnknownResult(ScheduledTaskProposal);

/** Deterministic task ID matching `ScheduledTaskService.upsert` when `commandId = proposalId`. */
export function scheduledTaskIdForProposal(proposalId: string): ScheduledTaskId {
  return ScheduledTaskId.make(`scheduled-task:${proposalId}`);
}

export function readScheduledTaskProposal(value: unknown): ScheduledTaskProposal | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const decoded = decodeScheduledTaskProposal(value);
  if (Result.isFailure(decoded)) return undefined;
  const proposal = decoded.success;
  if (
    proposal.proposalId.length > 256 ||
    proposal.title.length > SCHEDULED_TASK_PROPOSAL_TITLE_MAX_LENGTH ||
    proposal.prompt.length > SCHEDULED_TASK_PROPOSAL_PROMPT_MAX_LENGTH ||
    (proposal.rationale !== undefined &&
      proposal.rationale.length > SCHEDULED_TASK_PROPOSAL_RATIONALE_MAX_LENGTH)
  ) {
    return undefined;
  }
  return proposal;
}

export function scheduledTaskProposalToUpsertInput(
  proposal: ScheduledTaskProposal,
  options?: {
    readonly enabled?: boolean;
    readonly creationSource?: OrchestrationV2CreationSource;
  },
): ScheduledTaskUpsertInput {
  return {
    commandId: CommandId.make(proposal.proposalId),
    title: proposal.title,
    prompt: proposal.prompt,
    enabled: options?.enabled ?? true,
    schedule: proposal.schedule,
    projectId: proposal.projectId,
    threadId: proposal.threadId,
    threadMode: proposal.threadMode,
    ...(proposal.botId !== undefined ? { botId: proposal.botId } : {}),
    ...(proposal.silentUnlessSent !== undefined
      ? { silentUnlessSent: proposal.silentUnlessSent }
      : {}),
    workspaceStrategy: proposal.workspaceStrategy,
    modelSelection: proposal.modelSelection,
    runtimeMode: proposal.runtimeMode,
    interactionMode: proposal.interactionMode,
    createdBy: "user",
    creationSource: options?.creationSource ?? "web",
  };
}
