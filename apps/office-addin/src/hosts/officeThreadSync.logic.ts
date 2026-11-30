import type {
  ChatAttachment,
  OfficeHostApp,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  ProjectId,
  ThreadId,
  ThreadOfficeDocument,
} from "@t3tools/contracts";
import {
  normalizeDocumentIdentityKey,
  normalizeLocalDocumentPath,
  officeDocumentsMatch,
  resolveOfficeToolSummary,
  suppressedProviderOfficeTurnItemIds,
  type CompactOfficeOperationStep,
  type OfficeDedupTurnItemInput,
} from "@t3tools/shared/officeToolSummary";
import { resolveT3McpToolPresentation } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";

import type { OfficeOperationRecord } from "../components/OperationTimeline.tsx";
import type { TaskPaneMessage, TaskPaneMessageAttachment } from "../components/TaskPaneChat.tsx";

export interface SyncProjectOption {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface SyncThreadSummary {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly updatedAt: string;
  readonly officeDocuments?: ReadonlyArray<ThreadOfficeDocument>;
}

function normalizePathForPrefixMatch(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function matchProjectForDocument<T extends SyncProjectOption>(
  documentUrl: string | undefined,
  projects: ReadonlyArray<T>,
  storedProjectId: string | null,
  serverMatchedProjectId?: ProjectId | null,
): T | null {
  if (serverMatchedProjectId) {
    const serverMatched = projects.find((project) => project.id === serverMatchedProjectId);
    if (serverMatched) return serverMatched;
  }

  const localPath = normalizeLocalDocumentPath(documentUrl);
  if (localPath !== null) {
    const normalizedTarget = normalizePathForPrefixMatch(localPath);
    let best: { readonly project: T; readonly rootLen: number } | null = null;
    for (const project of projects) {
      const root = normalizePathForPrefixMatch(project.workspaceRoot);
      if (!root) continue;
      if (normalizedTarget === root || normalizedTarget.startsWith(`${root}/`)) {
        if (best === null || root.length > best.rootLen) {
          best = { project, rootLen: root.length };
        }
      }
    }
    if (best !== null) return best.project;
  }

  if (storedProjectId) {
    const stored = projects.find((project) => project.id === storedProjectId);
    if (stored) return stored;
  }

  return projects[0] ?? null;
}

export function buildDocumentThreadStorageKey(input: {
  readonly hostApp: OfficeHostApp;
  readonly documentTitle?: string | undefined;
  readonly documentUrl?: string | undefined;
}): string | null {
  const title = input.documentTitle?.trim() ?? "";
  const url = input.documentUrl?.trim() ?? "";
  if (!title && !url) return null;
  const key = normalizeDocumentIdentityKey({
    hostApp: input.hostApp,
    documentTitle: title || "untitled",
    documentUrl: url || null,
  });
  return `anywork.officeAddin.docThread:${key}`;
}

export function threadMatchesOfficeDocument(
  thread: Pick<SyncThreadSummary, "officeDocuments">,
  doc: {
    readonly hostApp: OfficeHostApp;
    readonly documentTitle?: string | undefined;
    readonly documentUrl?: string | undefined;
  },
): boolean {
  const docs = thread.officeDocuments;
  if (!docs || docs.length === 0) return false;
  const title = doc.documentTitle?.trim() ?? "";
  const url = doc.documentUrl?.trim() ?? "";
  if (!title && !url) return false;
  return docs.some((entry) =>
    officeDocumentsMatch(entry, {
      hostApp: doc.hostApp,
      documentTitle: title || entry.documentTitle,
      documentUrl: url || null,
    }),
  );
}

export function findAutoResumeThread<T extends SyncThreadSummary>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly hostApp: OfficeHostApp;
  readonly documentTitle?: string | undefined;
  readonly documentUrl?: string | undefined;
  readonly storedThreadId?: string | null | undefined;
}): T | null {
  const docTarget = {
    hostApp: input.hostApp,
    ...(input.documentTitle ? { documentTitle: input.documentTitle } : {}),
    ...(input.documentUrl ? { documentUrl: input.documentUrl } : {}),
  };

  // Prefer the exact last thread opened for this document if it still exists and is not bound elsewhere.
  if (input.storedThreadId) {
    const stored = input.threads.find((thread) => thread.id === input.storedThreadId);
    if (stored) {
      const hasBoundDocs = (stored.officeDocuments?.length ?? 0) > 0;
      if (!hasBoundDocs || threadMatchesOfficeDocument(stored, docTarget)) {
        return stored;
      }
    }
  }

  // Otherwise auto-resume the most recently updated thread bound to this Office document.
  const matched = input.threads.filter((thread) => threadMatchesOfficeDocument(thread, docTarget));
  if (matched.length > 0) {
    return [...matched].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }

  return null;
}

function toAttachmentSummaries(
  attachments: ReadonlyArray<ChatAttachment> | undefined,
): ReadonlyArray<TaskPaneMessageAttachment> | undefined {
  if (!attachments || attachments.length === 0) return undefined;
  return attachments.map((att) => ({
    id: att.id,
    type: att.type === "image" ? "image" : "file",
    name: att.name,
    sizeBytes: att.sizeBytes,
  }));
}

function itemOperationStatus(
  status: OrchestrationV2TurnItem["status"],
): "running" | "done" | "error" {
  switch (status) {
    case "idle":
    case "pending":
    case "running":
    case "waiting":
      return "running";
    case "failed":
    case "cancelled":
    case "interrupted":
      return "error";
    case "completed":
      return "done";
  }
}

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function compactText(text: string | null | undefined, maxLen = 72): string | undefined {
  const trimmed = text?.trim().replace(/\s+/g, " ");
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function turnItemToOperationRecord(
  item: OrchestrationV2TurnItem,
  anchor: { readonly anchorMessageId?: string; readonly anchorUserMessageId?: string },
  options?: {
    readonly sourceThreadId?: string;
    readonly expandedSteps?: ReadonlyArray<CompactOfficeOperationStep>;
    readonly loadingSteps?: boolean;
  },
): OfficeOperationRecord | null {
  if (item.type === "dynamic_tool") {
    const officeSummary = resolveOfficeToolSummary({
      toolName: item.toolName,
      input: item.input,
      output: item.output,
      status: item.status,
    });
    if (officeSummary !== null) {
      const status =
        officeSummary.errorMessage && item.status === "completed"
          ? "error"
          : itemOperationStatus(item.status);
      const expandedSteps = options?.expandedSteps;
      const steps = expandedSteps ?? officeSummary.steps;
      const totalSteps =
        expandedSteps !== undefined
          ? Math.max(officeSummary.totalSteps ?? 0, expandedSteps.length)
          : officeSummary.totalSteps;
      return {
        id: item.id,
        operation: officeSummary.operation,
        status,
        ...anchor,
        turnItemId: item.id,
        ...(options?.sourceThreadId ? { sourceThreadId: options.sourceThreadId } : {}),
        ...(item.officeRequestId ? { officeRequestId: item.officeRequestId } : {}),
        ...(officeSummary.targetLabel ? { targetLabel: officeSummary.targetLabel } : {}),
        ...(officeSummary.targetNavigate ? { targetNavigate: officeSummary.targetNavigate } : {}),
        ...(officeSummary.detail ? { detail: officeSummary.detail } : {}),
        ...(officeSummary.documentTitle ? { documentTitle: officeSummary.documentTitle } : {}),
        ...(steps ? { steps } : {}),
        ...(totalSteps !== undefined ? { totalSteps } : {}),
        ...(expandedSteps !== undefined ? { allStepsLoaded: true } : {}),
        ...(options?.loadingSteps ? { loadingSteps: true } : {}),
        ...(officeSummary.errorMessage ? { errorMessage: officeSummary.errorMessage } : {}),
      };
    }

    // Also reflect non-Office tool calls made from AnyWork App on the same thread.
    const t3Presentation = resolveT3McpToolPresentation(item.toolName, item.input);
    const customLabel = t3Presentation?.displayName ?? item.title?.trim() ?? item.toolName?.trim();
    if (!customLabel) return null;
    return {
      id: item.id,
      operation: "status",
      customLabel,
      status: itemOperationStatus(item.status),
      ...anchor,
    };
  }

  if (item.type === "file_change") {
    const fileCount = item.changes?.length ?? 1;
    const targetLabel =
      fileCount > 1 ? `${basenameOf(item.fileName)} +${fileCount - 1}` : basenameOf(item.fileName);
    const diffParts: Array<string> = [];
    if (item.additions !== undefined && item.additions > 0) diffParts.push(`+${item.additions}`);
    if (item.deletions !== undefined && item.deletions > 0) diffParts.push(`-${item.deletions}`);
    return {
      id: item.id,
      operation: "status",
      customLabel: "Edited file",
      targetLabel,
      ...(diffParts.length > 0 ? { detail: diffParts.join(" ") } : {}),
      status: itemOperationStatus(item.status),
      ...anchor,
    };
  }

  if (item.type === "command_execution") {
    const cmd = compactText(item.input, 60);
    return {
      id: item.id,
      operation: "status",
      customLabel: "Ran command",
      ...(cmd ? { detail: cmd } : {}),
      status:
        item.exitCode !== undefined && item.exitCode !== 0
          ? "error"
          : itemOperationStatus(item.status),
      ...anchor,
    };
  }

  if (item.type === "web_search") {
    const query = compactText(item.patterns?.[0], 56);
    return {
      id: item.id,
      operation: "status",
      customLabel: "Searched web",
      ...(query ? { targetLabel: query } : {}),
      status: itemOperationStatus(item.status),
      ...anchor,
    };
  }

  if (item.type === "file_search") {
    const pattern = compactText(item.pattern, 56);
    return {
      id: item.id,
      operation: "status",
      customLabel: "Searched files",
      ...(pattern ? { targetLabel: pattern } : {}),
      status: itemOperationStatus(item.status),
      ...anchor,
    };
  }

  return null;
}

function sortTurnItemsChronologically(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  visibleTurnItems?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<OrchestrationV2TurnItem> {
  if (visibleTurnItems && visibleTurnItems.length > 0) {
    const positionById = new Map<string, number>();
    for (const row of visibleTurnItems) {
      positionById.set(row.item.id, row.position);
    }
    const mergedById = new Map<string, OrchestrationV2TurnItem>();
    for (const row of visibleTurnItems) {
      mergedById.set(row.item.id, row.item);
    }
    for (const item of turnItems) {
      mergedById.set(item.id, item);
    }
    return [...mergedById.values()].sort((a, b) => {
      const posA = positionById.get(a.id);
      const posB = positionById.get(b.id);
      if (posA !== undefined && posB !== undefined && posA !== posB) {
        return posA - posB;
      }
      if (posA !== undefined && posB === undefined) return -1;
      if (posA === undefined && posB !== undefined) return 1;
      const timeA = a.startedAt
        ? DateTime.toEpochMillis(a.startedAt)
        : DateTime.toEpochMillis(a.updatedAt);
      const timeB = b.startedAt
        ? DateTime.toEpochMillis(b.startedAt)
        : DateTime.toEpochMillis(b.updatedAt);
      if (timeA !== timeB) return timeA - timeB;
      return a.ordinal - b.ordinal;
    });
  }

  return [...turnItems].sort((a, b) => {
    const timeA = a.startedAt
      ? DateTime.toEpochMillis(a.startedAt)
      : DateTime.toEpochMillis(a.updatedAt);
    const timeB = b.startedAt
      ? DateTime.toEpochMillis(b.startedAt)
      : DateTime.toEpochMillis(b.updatedAt);
    if (timeA !== timeB) return timeA - timeB;
    return a.ordinal - b.ordinal;
  });
}

function mergePersistedWithLiveOperation(
  persistedOp: OfficeOperationRecord,
  liveOp: OfficeOperationRecord,
): OfficeOperationRecord {
  return {
    ...persistedOp,
    status:
      liveOp.status === "running" && persistedOp.status === "running"
        ? "running"
        : persistedOp.status === "running"
          ? liveOp.status
          : persistedOp.status,
    ...(persistedOp.targetLabel
      ? {}
      : liveOp.targetLabel
        ? { targetLabel: liveOp.targetLabel }
        : {}),
    ...(persistedOp.targetNavigate
      ? {}
      : liveOp.targetNavigate
        ? { targetNavigate: liveOp.targetNavigate }
        : {}),
    ...(persistedOp.detail ? {} : liveOp.detail ? { detail: liveOp.detail } : {}),
    ...(persistedOp.errorMessage
      ? {}
      : liveOp.errorMessage
        ? { errorMessage: liveOp.errorMessage }
        : {}),
  };
}

function reconcileWithLiveOperations(
  persisted: ReadonlyArray<OfficeOperationRecord>,
  liveOperations: ReadonlyArray<OfficeOperationRecord>,
): ReadonlyArray<OfficeOperationRecord> {
  if (liveOperations.length === 0) return persisted;
  if (persisted.length === 0) return liveOperations;

  const liveIndexById = new Map<string, number>();
  for (let i = 0; i < liveOperations.length; i += 1) {
    const liveOp = liveOperations[i];
    if (liveOp) liveIndexById.set(liveOp.id, i);
  }

  const matchedLiveIndices = new Set<number>();
  const exactMatchedPersistedIndices = new Set<number>();
  const reconciled: Array<OfficeOperationRecord> = [...persisted];

  // Pass 1: exact 1:1 reconciliation via shared OfficeAutomationBroker `officeRequestId`.
  for (let i = 0; i < persisted.length; i += 1) {
    const persistedOp = persisted[i]!;
    if (persistedOp.customLabel !== undefined || !persistedOp.officeRequestId) continue;
    const liveIndex = liveIndexById.get(persistedOp.officeRequestId);
    if (liveIndex === undefined || matchedLiveIndices.has(liveIndex)) continue;
    matchedLiveIndices.add(liveIndex);
    exactMatchedPersistedIndices.add(i);
    reconciled[i] = mergePersistedWithLiveOperation(persistedOp, liveOperations[liveIndex]!);
  }

  // Pass 2: legacy fallback strictly for pre-broker persisted items lacking `officeRequestId`.
  for (let i = 0; i < persisted.length; i += 1) {
    if (exactMatchedPersistedIndices.has(i)) continue;
    const persistedOp = persisted[i]!;
    if (persistedOp.customLabel !== undefined || persistedOp.officeRequestId !== undefined) {
      continue;
    }

    const matchIndex = liveOperations.findIndex((liveOp, index) => {
      if (matchedLiveIndices.has(index)) return false;
      if (liveOp.operation !== persistedOp.operation) return false;
      if (
        liveOp.anchorUserMessageId !== undefined &&
        persistedOp.anchorUserMessageId !== undefined &&
        liveOp.anchorUserMessageId !== persistedOp.anchorUserMessageId
      ) {
        return false;
      }
      return true;
    });

    if (matchIndex === -1) continue;
    matchedLiveIndices.add(matchIndex);
    reconciled[i] = mergePersistedWithLiveOperation(persistedOp, liveOperations[matchIndex]!);
  }

  const unmatchedLive = liveOperations.filter((_, index) => !matchedLiveIndices.has(index));
  return unmatchedLive.length === 0 ? reconciled : [...reconciled, ...unmatchedLive];
}

export function projectThreadHistoryToTaskPane(input: {
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly visibleTurnItems?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly liveOperations?: ReadonlyArray<OfficeOperationRecord>;
  readonly expandedStepsByItemId?: ReadonlyMap<string, ReadonlyArray<CompactOfficeOperationStep>>;
  readonly loadingStepItemIds?: ReadonlySet<string>;
  readonly maxOperations?: number;
}): {
  readonly messages: ReadonlyArray<TaskPaneMessage>;
  readonly operations: ReadonlyArray<OfficeOperationRecord>;
} {
  const orderedItems = sortTurnItemsChronologically(input.turnItems, input.visibleTurnItems);
  const sourceThreadIdByItemId = new Map<string, string>();
  if (input.visibleTurnItems) {
    for (const row of input.visibleTurnItems) {
      sourceThreadIdByItemId.set(row.item.id, row.sourceThreadId);
    }
  }
  const officeDedupInputs: Array<OfficeDedupTurnItemInput> = [];
  for (const item of orderedItems) {
    if (item.type !== "dynamic_tool" || !item.toolName) continue;
    officeDedupInputs.push({
      id: item.id,
      runId: item.runId,
      toolName: item.toolName,
      origin: item.origin,
      status: item.status,
    });
  }
  const suppressedOfficeItemIds = suppressedProviderOfficeTurnItemIds(officeDedupInputs);
  const messageById = new Map<string, OrchestrationV2ConversationMessage>();
  for (const msg of input.messages) {
    if (msg.role === "user" || msg.role === "assistant") {
      messageById.set(msg.id, msg);
    }
  }

  const emittedMessageIds = new Set<string>();
  const taskMessages: Array<TaskPaneMessage> = [];
  const persistedOps: Array<OfficeOperationRecord> = [];

  let currentAnchorMessageId: string | undefined;
  let currentAnchorUserMessageId: string | undefined;

  for (const item of orderedItems) {
    if (item.type === "user_message") {
      const convMsg = messageById.get(item.messageId);
      const attachments = toAttachmentSummaries(convMsg?.attachments ?? item.attachments);
      const text = convMsg?.text ?? item.text;
      if (!emittedMessageIds.has(item.messageId)) {
        emittedMessageIds.add(item.messageId);
        taskMessages.push({
          id: item.messageId,
          role: "user",
          text,
          streaming: false,
          ...(attachments ? { attachments } : {}),
        });
      }
      currentAnchorMessageId = item.messageId;
      currentAnchorUserMessageId = item.messageId;
      continue;
    }

    if (item.type === "assistant_message") {
      const convMsg = messageById.get(item.messageId);
      const attachments = toAttachmentSummaries(convMsg?.attachments ?? item.attachments);
      const text = convMsg?.text ?? item.text;
      const streaming = convMsg?.streaming ?? item.streaming;
      if (!emittedMessageIds.has(item.messageId)) {
        emittedMessageIds.add(item.messageId);
        taskMessages.push({
          id: item.messageId,
          role: "assistant",
          text,
          streaming,
          ...(item.phase ? { phase: item.phase } : {}),
          ...(attachments ? { attachments } : {}),
        });
      }
      if (text.trim().length > 0) {
        currentAnchorMessageId = item.messageId;
      }
      continue;
    }

    if (suppressedOfficeItemIds.has(item.id)) {
      continue;
    }

    const sourceThreadId = sourceThreadIdByItemId.get(item.id) ?? item.threadId;
    const expandedSteps = input.expandedStepsByItemId?.get(item.id);
    const loadingSteps = input.loadingStepItemIds?.has(item.id) === true;
    const opRecord = turnItemToOperationRecord(
      item,
      {
        ...(currentAnchorMessageId !== undefined
          ? { anchorMessageId: currentAnchorMessageId }
          : {}),
        ...(currentAnchorUserMessageId !== undefined
          ? { anchorUserMessageId: currentAnchorUserMessageId }
          : {}),
      },
      {
        ...(sourceThreadId ? { sourceThreadId } : {}),
        ...(expandedSteps ? { expandedSteps } : {}),
        ...(loadingSteps ? { loadingSteps: true } : {}),
      },
    );
    if (opRecord !== null) {
      persistedOps.push(opRecord);
    }
  }

  // Append any conversation messages that do not yet have a corresponding turn item (e.g. optimistic/streaming).
  for (const convMsg of input.messages) {
    if (convMsg.role !== "user" && convMsg.role !== "assistant") continue;
    if (emittedMessageIds.has(convMsg.id)) continue;
    emittedMessageIds.add(convMsg.id);
    const attachments = toAttachmentSummaries(convMsg.attachments);
    taskMessages.push({
      id: convMsg.id,
      role: convMsg.role,
      text: convMsg.text,
      streaming: convMsg.streaming,
      ...(attachments ? { attachments } : {}),
    });
  }

  const mergedOperations = reconcileWithLiveOperations(persistedOps, input.liveOperations ?? []);
  const maxOps = input.maxOperations ?? 100;
  const boundedOperations =
    mergedOperations.length > maxOps ? mergedOperations.slice(-maxOps) : mergedOperations;

  return {
    messages: taskMessages,
    operations: boundedOperations,
  };
}
