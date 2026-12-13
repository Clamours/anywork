import type {
  ModelSelection,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProjectId,
  ProviderApprovalOption,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  isActiveThreadStatus,
  type ActivePlanView,
  type ChatMessageView,
  type LiveActivityView,
  type PendingApprovalView,
  type PendingQuestionView,
  type ThreadListItem,
  type ThreadViewState,
  type TokenUsageView,
  type TurnActivityItem,
  type TurnActivityStatus,
} from "../shared/protocol.ts";

export interface ThreadProjectionAccumulator {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly isSideChat: boolean;
  readonly parentThreadId: ThreadId | null;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}

const DEFAULT_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "accept", label: "Allow once" },
  { decision: "acceptForSession", label: "Allow for session" },
  { decision: "decline", label: "Reject" },
];

function formatDateTimeIso(value: DateTime.Utc | string | null | undefined): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return DateTime.formatIso(value);
}

function normalizeTurnItemStatus(status: string): TurnActivityStatus {
  switch (status) {
    case "pending":
    case "queued":
      return "pending";
    case "running":
    case "in_progress":
    case "streaming":
      return "running";
    case "waiting":
      return "waiting";
    case "completed":
    case "done":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "cancelled";
    default:
      return "completed";
  }
}

function summarizeUnknown(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  try {
    const serialized = JSON.stringify(value, null, 2);
    return serialized.length > 4_000 ? `${serialized.slice(0, 4_000)}\n...` : serialized;
  } catch {
    return String(value);
  }
}

function projectTurnItemToActivity(
  item: OrchestrationV2TurnItem,
  expandedOutputs: ReadonlyMap<string, string>,
): TurnActivityItem | null {
  const status = normalizeTurnItemStatus(item.status);
  const startedAt = formatDateTimeIso(item.startedAt) || undefined;
  const completedAt = formatDateTimeIso(item.completedAt) || undefined;
  const expanded = expandedOutputs.get(item.id);

  switch (item.type) {
    case "reasoning": {
      const text = item.text.trim();
      if (!text) return null;
      return {
        id: item.id,
        type: "reasoning",
        status: item.streaming ? "running" : status,
        title: item.title?.trim() || "Thinking",
        detail: text,
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "command_execution": {
      const output = expanded ?? item.output;
      return {
        id: item.id,
        type: "command",
        status,
        title: item.title?.trim() || item.input.split("\n", 1)[0]?.trim() || "Shell command",
        command: item.input,
        ...(output !== undefined ? { output } : {}),
        ...(item.outputOmitted && expanded === undefined ? { outputOmitted: true } : {}),
        ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "file_change": {
      return {
        id: item.id,
        type: "file_change",
        status,
        title: item.title?.trim() || item.fileName,
        filePath: item.fileName,
        ...(item.additions !== undefined ? { additions: item.additions } : {}),
        ...(item.deletions !== undefined ? { deletions: item.deletions } : {}),
        ...(item.diffStr ? { diffStr: item.diffStr } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "file_search": {
      const count = item.results?.length ?? 0;
      const pattern = item.pattern?.trim();
      return {
        id: item.id,
        type: "file_search",
        status,
        title: item.title?.trim() || (pattern ? `Search "${pattern}"` : "File search"),
        ...(count > 0 ? { detail: `${count} match${count === 1 ? "" : "es"}` } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "web_search": {
      const query = item.patterns?.join(", ") ?? "";
      return {
        id: item.id,
        type: "web_search",
        status,
        title: item.title?.trim() || (query ? `Web search: ${query}` : "Web search"),
        ...(item.results && item.results.length > 0
          ? { detail: `${item.results.length} result${item.results.length === 1 ? "" : "s"}` }
          : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "dynamic_tool": {
      const output = expanded ?? summarizeUnknown(item.output);
      const inputSummary = summarizeUnknown(item.input);
      return {
        id: item.id,
        type: "tool",
        status,
        title: item.title?.trim() || item.toolName || "Tool call",
        ...(inputSummary ? { detail: inputSummary } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(item.outputOmitted && expanded === undefined ? { outputOmitted: true } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "subagent": {
      return {
        id: item.id,
        type: "subagent",
        status,
        title: item.title?.trim() || "Subagent task",
        detail: item.progress?.trim() || item.prompt.slice(0, 160),
        ...(item.result ? { output: item.result } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "error": {
      return {
        id: item.id,
        type: "error",
        status: "failed",
        title: item.title?.trim() || "Error",
        detail: item.failure.message,
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "system_notice": {
      return {
        id: item.id,
        type: "notice",
        status: item.level === "error" ? "failed" : "completed",
        title: item.title?.trim() || "Notice",
        detail: item.message,
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    case "checkpoint": {
      const count = item.filesTotal?.count ?? item.files.length;
      if (count === 0) return null;
      const additions =
        item.filesTotal?.additions ?? item.files.reduce((sum, f) => sum + f.additions, 0);
      const deletions =
        item.filesTotal?.deletions ?? item.files.reduce((sum, f) => sum + f.deletions, 0);
      return {
        id: item.id,
        type: "checkpoint",
        status: "completed",
        title: `Checkpoint: ${count} file${count === 1 ? "" : "s"} changed`,
        additions,
        deletions,
        detail: item.files
          .slice(0, 6)
          .map((f) => f.path)
          .join(", "),
        ...(completedAt ? { completedAt } : {}),
      };
    }
    default:
      return null;
  }
}

export function createAccumulatorFromSnapshot(
  projection: OrchestrationV2ThreadProjection,
): ThreadProjectionAccumulator {
  return {
    threadId: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    isSideChat: projection.thread.lineage.sideChat === true,
    parentThreadId: projection.thread.lineage.parentThreadId,
    modelSelection: projection.thread.modelSelection,
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    runs: [...projection.runs],
    providerTurns: [...projection.providerTurns],
    runtimeRequests: [...projection.runtimeRequests],
    messages: [...projection.messages],
    plans: [...projection.plans],
    turnItems: [...projection.turnItems],
  };
}

function upsertById<T extends { readonly id: string }>(
  list: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> {
  const idx = list.findIndex((entry) => entry.id === item.id);
  if (idx < 0) return [...list, item];
  return list.map((entry, i) => (i === idx ? item : entry));
}

export function applyDomainEventToAccumulator(
  acc: ThreadProjectionAccumulator,
  event: OrchestrationV2DomainEvent,
): ThreadProjectionAccumulator {
  switch (event.type) {
    case "message.updated":
      return { ...acc, messages: upsertById(acc.messages, event.payload) };
    case "turn-item.updated":
      return { ...acc, turnItems: upsertById(acc.turnItems, event.payload) };
    case "plan.updated":
      return { ...acc, plans: upsertById(acc.plans, event.payload) };
    case "runtime-request.updated":
      return { ...acc, runtimeRequests: upsertById(acc.runtimeRequests, event.payload) };
    case "run.created":
    case "run.updated":
      return { ...acc, runs: upsertById(acc.runs, event.payload) };
    case "provider-turn.updated": {
      const existingTurn = acc.providerTurns.find((turn) => turn.id === event.payload.id);
      const tokenUsage = event.payload.tokenUsage ?? existingTurn?.tokenUsage;
      return {
        ...acc,
        providerTurns: upsertById(acc.providerTurns, {
          ...event.payload,
          ...(tokenUsage !== undefined ? { tokenUsage } : {}),
        }),
      };
    }
    case "thread.metadata-updated":
      return { ...acc, title: event.payload.title };
    case "thread.runtime-mode-updated":
      return { ...acc, runtimeMode: event.payload.runtimeMode };
    case "thread.interaction-mode-updated":
      return { ...acc, interactionMode: event.payload.interactionMode };
    case "thread.model-selection-updated":
    case "thread.provider-switched":
      return { ...acc, modelSelection: event.payload.modelSelection };
    default:
      return acc;
  }
}

function extractActivePlan(acc: ThreadProjectionAccumulator): ActivePlanView | null {
  let latestTodo: ActivePlanView["todoList"] | undefined;
  let latestProposed: ActivePlanView["proposedPlan"] | undefined;
  const inactiveProposedPlanIds = new Set<string>();
  const supersededTodoPlanIds = new Set<string>();

  for (const plan of acc.plans) {
    if (plan.kind === "todo_list") {
      if (plan.status === "superseded") {
        supersededTodoPlanIds.add(plan.id);
      } else if (plan.steps.length > 0) {
        latestTodo = {
          planId: plan.id,
          ...(plan.explanation ? { explanation: plan.explanation } : {}),
          steps: plan.steps.map((step) => ({
            id: step.id,
            text: step.text,
            status: step.status,
            ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
          })),
        };
      }
    } else if (plan.kind === "proposed_plan") {
      if (plan.status !== "draft" && plan.status !== "active") {
        inactiveProposedPlanIds.add(plan.id);
      } else if (plan.markdown.trim().length > 0) {
        latestProposed = {
          planId: plan.id,
          markdown: plan.markdown,
          streaming: false,
          status: plan.status,
        };
      }
    }
  }

  for (const item of acc.turnItems) {
    if (
      item.type === "todo_list" &&
      item.steps.length > 0 &&
      !supersededTodoPlanIds.has(item.planId)
    ) {
      latestTodo = {
        planId: item.planId,
        ...(item.explanation ? { explanation: item.explanation } : {}),
        steps: item.steps.map((step) => ({
          id: step.id,
          text: step.text,
          status: step.status,
          ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
        })),
      };
    } else if (
      item.type === "proposed_plan" &&
      item.markdown.trim().length > 0 &&
      !inactiveProposedPlanIds.has(item.planId)
    ) {
      latestProposed = {
        planId: item.planId,
        markdown: item.markdown,
        streaming: item.streaming,
        status: item.status,
      };
    }
  }

  if (!latestTodo && !latestProposed) return null;
  return {
    ...(latestTodo ? { todoList: latestTodo } : {}),
    ...(latestProposed ? { proposedPlan: latestProposed } : {}),
  };
}

function extractTokenUsage(acc: ThreadProjectionAccumulator): TokenUsageView | null {
  const sorted = [...acc.providerTurns].sort((a, b) => b.ordinal - a.ordinal);
  for (const turn of sorted) {
    if (!turn.tokenUsage) continue;
    const usedTokens = turn.tokenUsage.usedTokens;
    const maxTokens = turn.tokenUsage.maxTokens ?? null;
    const percent =
      maxTokens !== null && maxTokens > 0
        ? Math.min(100, Math.round((usedTokens / maxTokens) * 100))
        : null;
    return { usedTokens, maxTokens, percent };
  }
  return null;
}

function extractPendingRequests(acc: ThreadProjectionAccumulator): {
  readonly pendingApprovals: ReadonlyArray<PendingApprovalView>;
  readonly pendingQuestions: ReadonlyArray<PendingQuestionView>;
} {
  const requestById = new Map(acc.runtimeRequests.map((req) => [req.id, req] as const));
  const isRequestLivePending = (requestId: string, itemStatus: string): boolean => {
    const req = requestById.get(requestId as OrchestrationV2RuntimeRequest["id"]);
    if (req) {
      return (
        req.status === "pending" &&
        (req.responseCapability.type === "live" || req.responseCapability.type === "message")
      );
    }
    return itemStatus === "waiting";
  };

  const approvals: Array<PendingApprovalView> = [];
  const questions: Array<PendingQuestionView> = [];

  for (const item of acc.turnItems) {
    if (item.type === "approval_request") {
      if (!isRequestLivePending(item.requestId, item.status)) continue;
      approvals.push({
        requestId: item.requestId,
        requestKind: item.requestKind,
        prompt: item.prompt?.trim() || item.title?.trim() || "Approval required",
        ...(item.reason ? { reason: item.reason } : {}),
        ...(item.appName ? { appName: item.appName } : {}),
        options: item.options && item.options.length > 0 ? item.options : DEFAULT_APPROVAL_OPTIONS,
      });
    } else if (item.type === "user_input_request") {
      if (item.questionAnswer !== undefined || !isRequestLivePending(item.requestId, item.status)) {
        continue;
      }
      questions.push({
        requestId: item.requestId,
        questions: item.questions,
      });
    }
  }

  return { pendingApprovals: approvals, pendingQuestions: questions };
}

export function buildThreadViewState(input: {
  readonly accumulator: ThreadProjectionAccumulator;
  readonly optimisticUserMessages?: ReadonlyArray<ChatMessageView>;
  readonly expandedOutputs?: ReadonlyMap<string, string>;
  readonly allThreads?: ReadonlyArray<ThreadListItem>;
}): ThreadViewState {
  const { accumulator } = input;
  const expandedOutputs = input.expandedOutputs ?? new Map<string, string>();
  const allThreads = input.allThreads ?? [];

  const isRunning = accumulator.runs.some((run) => isActiveThreadStatus(run.status));

  // Build message lookup by id so activities associate cleanly with assistant/user turns.
  const assistantPhaseByMessageId = new Map<
    string,
    "commentary" | "partial_answer" | "final_answer"
  >();
  for (const item of accumulator.turnItems) {
    if (item.type === "assistant_message" && item.phase) {
      assistantPhaseByMessageId.set(item.messageId, item.phase);
    }
  }

  const orderedItems = [...accumulator.turnItems].sort((a, b) => a.ordinal - b.ordinal);
  const messageById = new Map(accumulator.messages.map((msg) => [msg.id, msg] as const));

  // Group non-message activities by the assistant message that follows them, or keep trailing.
  let pendingActivities: Array<TurnActivityItem> = [];
  const emittedMessageIds = new Set<string>();
  const orderedMessages: Array<ChatMessageView> = [];

  for (const item of orderedItems) {
    if (item.type === "user_message" || item.type === "assistant_message") {
      const msg = messageById.get(item.messageId);
      const role = item.type === "user_message" ? "user" : "assistant";
      const text =
        msg?.text !== undefined && msg.text.length >= item.text.length
          ? msg.text
          : item.text || msg?.text || "";
      const streaming =
        item.type === "assistant_message"
          ? Boolean(msg?.streaming || item.streaming)
          : Boolean(msg?.streaming);
      const attachments = (msg?.attachments ?? item.attachments ?? []).map((att) => ({
        id: att.id,
        type: att.type === "image" ? ("image" as const) : ("file" as const),
        name: att.name,
        sizeBytes: att.sizeBytes,
      }));
      const phase =
        role === "assistant"
          ? (assistantPhaseByMessageId.get(item.messageId) ??
            (item.type === "assistant_message" ? item.phase : undefined))
          : undefined;
      const attached = role === "assistant" ? pendingActivities : [];
      if (role === "assistant") {
        pendingActivities = [];
      }
      emittedMessageIds.add(item.messageId);
      orderedMessages.push({
        id: item.messageId,
        role,
        text,
        streaming,
        ...(phase ? { phase } : {}),
        createdAt: formatDateTimeIso(msg?.createdAt ?? item.startedAt ?? item.updatedAt),
        updatedAt: formatDateTimeIso(msg?.updatedAt ?? item.updatedAt),
        attachments,
        activities: attached,
      });
      continue;
    }

    const activity = projectTurnItemToActivity(item, expandedOutputs);
    if (activity) {
      pendingActivities.push(activity);
    }
  }

  // Include any messages present in projection.messages that had no corresponding turnItem yet.
  for (const msg of accumulator.messages) {
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    if (emittedMessageIds.has(msg.id)) continue;
    const attached = msg.role === "assistant" ? pendingActivities : [];
    if (msg.role === "assistant") {
      pendingActivities = [];
    }
    const phase = msg.role === "assistant" ? assistantPhaseByMessageId.get(msg.id) : undefined;
    orderedMessages.push({
      id: msg.id,
      role: msg.role,
      text: msg.text,
      streaming: msg.streaming,
      ...(phase ? { phase } : {}),
      createdAt: formatDateTimeIso(msg.createdAt),
      updatedAt: formatDateTimeIso(msg.updatedAt),
      attachments: msg.attachments.map((att) => ({
        id: att.id,
        type: att.type === "image" ? ("image" as const) : ("file" as const),
        name: att.name,
        sizeBytes: att.sizeBytes,
      })),
      activities: attached,
    });
  }

  // Merge optimistic user messages not yet echoed back by the server.
  if (input.optimisticUserMessages && input.optimisticUserMessages.length > 0) {
    const serverIds = new Set(orderedMessages.map((m) => m.id));
    for (const opt of input.optimisticUserMessages) {
      if (!serverIds.has(opt.id)) {
        orderedMessages.push(opt);
      }
    }
  }

  const activePlan = extractActivePlan(accumulator);
  const tokenUsage = extractTokenUsage(accumulator);
  const { pendingApprovals, pendingQuestions } = extractPendingRequests(accumulator);

  // Derive live activity status string (for the Antigravity-style bottom progress ticker).
  let liveActivity: LiveActivityView | null = null;
  if (isRunning) {
    const activeItems = [...pendingActivities]
      .reverse()
      .find(
        (act) => act.status === "running" || act.status === "pending" || act.status === "waiting",
      );
    if (activeItems) {
      liveActivity = {
        label: activeItems.title,
        startedAt:
          activeItems.startedAt ||
          formatDateTimeIso(accumulator.runs[accumulator.runs.length - 1]?.startedAt),
        itemId: activeItems.id,
      };
    } else {
      const runningStep = activePlan?.todoList?.steps.find((step) => step.status === "running");
      const activeRun = [...accumulator.runs]
        .reverse()
        .find((run) => isActiveThreadStatus(run.status));
      if (runningStep) {
        liveActivity = {
          label: runningStep.text,
          startedAt: formatDateTimeIso(activeRun?.startedAt ?? activeRun?.requestedAt),
        };
      } else if (activeRun) {
        liveActivity = {
          label: activeRun.status === "waiting" ? "Waiting for response" : "Working...",
          startedAt: formatDateTimeIso(activeRun.startedAt ?? activeRun.requestedAt),
        };
      }
    }
  }

  const familyRootId = accumulator.isSideChat
    ? (accumulator.parentThreadId ?? accumulator.threadId)
    : accumulator.threadId;
  const sideChats = allThreads.filter((t) => t.isSideChat && t.parentThreadId === familyRootId);
  const parentThreadTitle =
    accumulator.parentThreadId !== null
      ? (allThreads.find((t) => t.id === accumulator.parentThreadId)?.title ?? null)
      : null;

  return {
    threadId: accumulator.threadId,
    title: accumulator.title,
    projectId: accumulator.projectId,
    isSideChat: accumulator.isSideChat,
    parentThreadId: accumulator.parentThreadId,
    parentThreadTitle,
    sideChats,
    messages: orderedMessages,
    trailingActivities: pendingActivities,
    activePlan,
    liveActivity,
    tokenUsage,
    pendingApprovals,
    pendingQuestions,
    isRunning,
    modelSelection: accumulator.modelSelection,
    runtimeMode: accumulator.runtimeMode,
    interactionMode: accumulator.interactionMode,
  };
}

export function createEmptyThreadViewState(input: {
  readonly projectId: ProjectId | null;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly isSideChat?: boolean;
  readonly parentThreadId?: ThreadId | null;
  readonly parentThreadTitle?: string | null;
}): ThreadViewState {
  return {
    threadId: null,
    title: input.isSideChat ? "Side Question" : "New Thread",
    projectId: input.projectId,
    isSideChat: input.isSideChat ?? false,
    parentThreadId: input.parentThreadId ?? null,
    parentThreadTitle: input.parentThreadTitle ?? null,
    sideChats: [],
    messages: [],
    trailingActivities: [],
    activePlan: null,
    liveActivity: null,
    tokenUsage: null,
    pendingApprovals: [],
    pendingQuestions: [],
    isRunning: false,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
  };
}
