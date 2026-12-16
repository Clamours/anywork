import type { OfficeHostApp, RunId } from "@t3tools/contracts";
import { deliverableFileNameOf, deriveRunDeliverables } from "@t3tools/shared/deliverables";
import {
  extractDocumentTitleFromUrl,
  isGenericOfficeDocumentTitle,
  normalizeLocalDocumentPath,
  officeDocumentsMatch,
  officeOperationFromToolName,
  resolveOfficeToolSummary,
  resolveWorkspaceRelativePathFromLocalPath,
  type RunOfficeDocumentChange,
} from "@t3tools/shared/officeToolSummary";
import { isHostPath } from "@t3tools/shared/path";

import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import type { OutputRevealTarget } from "../work/workOutputModel";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export interface ThreadOutputRevealMatch {
  readonly rowId: string;
  readonly deliverableKey?: string | undefined;
  readonly changedFilePath?: string | undefined;
  readonly changedFilesRunId?: RunId | undefined;
}

export type ThreadOutputRevealResolution =
  | { readonly _tag: "matched"; readonly match: ThreadOutputRevealMatch }
  | { readonly _tag: "needs-history" }
  | { readonly _tag: "not-found" };

function normalizeRelativePathKey(rawPath: string): string {
  return rawPath.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "").trim().toLowerCase();
}

function normalizeHostPathKey(rawPath: string): string {
  return rawPath.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "").trim().toLowerCase();
}

function parseOfficeHostAppFromPath(filePath: string): OfficeHostApp | null {
  const lower = filePath.toLowerCase();
  if (/\.(?:docx?|odt|rtf)$/i.test(lower)) return "word";
  if (/\.(?:pptx?|pptm|odp|key)$/i.test(lower)) return "powerpoint";
  if (/\.(?:xlsx?|xlsm|ods|csv)$/i.test(lower)) return "excel";
  return null;
}

interface NormalizedRevealTarget {
  readonly raw: OutputRevealTarget;
  readonly relativeKeys: ReadonlySet<string>;
  readonly localPathKey: string | null;
  readonly documentUrlKey: string | null;
  readonly fileNameLower: string;
  readonly hostAppGuess: OfficeHostApp | null;
}

function normalizeRevealTarget(
  target: OutputRevealTarget,
  workspaceRoot: string | undefined,
): NormalizedRevealTarget {
  const relativeKeys = new Set<string>();
  const localPath =
    normalizeLocalDocumentPath(target.documentUrl) ??
    (isHostPath(target.path) ? target.path : null);
  const relFromLocal = resolveWorkspaceRelativePathFromLocalPath(localPath, workspaceRoot);

  if (target.isWorkspaceFile !== false && !isHostPath(target.path)) {
    const key = normalizeRelativePathKey(target.path);
    if (key) relativeKeys.add(key);
  }
  if (relFromLocal) {
    const key = normalizeRelativePathKey(relFromLocal);
    if (key) relativeKeys.add(key);
  }

  const localPathKey = localPath ? normalizeHostPathKey(localPath) : null;
  const trimmedUrl = target.documentUrl?.trim() ?? "";
  const documentUrlKey = trimmedUrl
    ? normalizeLocalDocumentPath(trimmedUrl)
      ? normalizeHostPathKey(normalizeLocalDocumentPath(trimmedUrl)!)
      : trimmedUrl.normalize("NFC").replace(/\/+$/, "").toLowerCase()
    : null;
  const fileName = (target.name.trim() || deliverableFileNameOf(target.path)).normalize("NFC");
  const fileNameLower = fileName.trim().toLowerCase();

  return {
    raw: target,
    relativeKeys,
    localPathKey,
    documentUrlKey,
    fileNameLower,
    hostAppGuess: parseOfficeHostAppFromPath(target.name || target.path),
  };
}

function matchesCandidatePath(
  candidatePath: string | null | undefined,
  target: NormalizedRevealTarget,
  workspaceRoot: string | undefined,
): boolean {
  const trimmed = candidatePath?.trim();
  if (!trimmed) return false;
  if (isHostPath(trimmed)) {
    const candidateHostKey = normalizeHostPathKey(trimmed);
    if (target.localPathKey !== null && candidateHostKey === target.localPathKey) return true;
    const rel = resolveWorkspaceRelativePathFromLocalPath(trimmed, workspaceRoot);
    return rel !== null && target.relativeKeys.has(normalizeRelativePathKey(rel));
  }
  const relKey = normalizeRelativePathKey(trimmed);
  if (target.relativeKeys.has(relKey)) return true;
  if (target.localPathKey !== null && workspaceRoot) {
    const relFromLocal = resolveWorkspaceRelativePathFromLocalPath(
      target.localPathKey,
      workspaceRoot,
    );
    if (relFromLocal !== null && normalizeRelativePathKey(relFromLocal) === relKey) return true;
  }
  return false;
}

function matchesOfficeChange(
  change: RunOfficeDocumentChange,
  target: NormalizedRevealTarget,
  workspaceRoot: string | undefined,
): boolean {
  if (target.raw.entryId && change.operations.some((op) => op.id === target.raw.entryId)) {
    return true;
  }
  if (matchesCandidatePath(change.workspaceRelativePath, target, workspaceRoot)) {
    return true;
  }
  if (change.documentUrl) {
    const local = normalizeLocalDocumentPath(change.documentUrl);
    if (
      local &&
      target.localPathKey !== null &&
      normalizeHostPathKey(local) === target.localPathKey
    ) {
      return true;
    }
    const normalizedUrl = local
      ? normalizeHostPathKey(local)
      : change.documentUrl.normalize("NFC").replace(/\/+$/, "").trim().toLowerCase();
    if (target.documentUrlKey !== null && normalizedUrl === target.documentUrlKey) {
      return true;
    }
  }
  const changeHost =
    change.hostApp === "word" || change.hostApp === "excel" || change.hostApp === "powerpoint"
      ? change.hostApp
      : null;
  if (changeHost !== null && (target.hostAppGuess === null || target.hostAppGuess === changeHost)) {
    return officeDocumentsMatch(
      {
        hostApp: changeHost,
        documentTitle: change.documentTitle,
        documentUrl: change.documentUrl ?? null,
      },
      {
        hostApp: changeHost,
        documentTitle: target.raw.name || deliverableFileNameOf(target.raw.path),
        documentUrl: target.raw.documentUrl ?? null,
      },
    );
  }
  const titleLower = change.documentTitle.normalize("NFC").trim().toLowerCase();
  return titleLower.length > 0 && titleLower === target.fileNameLower;
}

function matchesTextMention(text: string, target: NormalizedRevealTarget): boolean {
  if (!text) return false;
  const lower = text.normalize("NFC").toLowerCase();
  for (const relKey of target.relativeKeys) {
    if (relKey.length >= 3 && lower.includes(relKey)) return true;
  }
  if (
    target.fileNameLower.length >= 3 &&
    !isGenericOfficeDocumentTitle(target.fileNameLower) &&
    lower.includes(target.fileNameLower)
  ) {
    return true;
  }
  return false;
}

function workEntryMatchesTarget(
  work: WorkLogEntry,
  target: NormalizedRevealTarget,
  workspaceRoot: string | undefined,
): boolean {
  if (
    target.raw.entryId &&
    (work.id === target.raw.entryId || work.projectedItem?.item.id === target.raw.entryId)
  ) {
    return true;
  }
  for (const changedPath of work.changedFiles ?? []) {
    if (matchesCandidatePath(changedPath, target, workspaceRoot)) return true;
  }
  const item = work.projectedItem?.item ?? work.structuredPayload;
  if (!item) return false;
  if (item.type === "file_change") {
    if (matchesCandidatePath(item.fileName, target, workspaceRoot)) return true;
    for (const change of item.changes ?? []) {
      if (matchesCandidatePath(change.path, target, workspaceRoot)) return true;
    }
    return false;
  }
  if (
    item.type === "dynamic_tool" &&
    item.toolName &&
    officeOperationFromToolName(item.toolName) !== null
  ) {
    const summary = resolveOfficeToolSummary({
      toolName: item.toolName,
      input: item.input,
      output: item.output,
      status: item.status,
    });
    if (!summary) return false;
    if (summary.documentUrl) {
      const local = normalizeLocalDocumentPath(summary.documentUrl);
      if (
        local &&
        target.localPathKey !== null &&
        normalizeHostPathKey(local) === target.localPathKey
      ) {
        return true;
      }
      if (local && matchesCandidatePath(local, target, workspaceRoot)) return true;
      const normalizedUrl = local
        ? normalizeHostPathKey(local)
        : summary.documentUrl.normalize("NFC").replace(/\/+$/, "").trim().toLowerCase();
      if (target.documentUrlKey !== null && normalizedUrl === target.documentUrlKey) return true;
    }
    const candidateTitle =
      extractDocumentTitleFromUrl(summary.documentUrl) ?? summary.documentTitle ?? "";
    const hostApp =
      summary.hostApp === "word" || summary.hostApp === "excel" || summary.hostApp === "powerpoint"
        ? summary.hostApp
        : target.hostAppGuess;
    if (hostApp && candidateTitle) {
      return officeDocumentsMatch(
        {
          hostApp,
          documentTitle: candidateTitle,
          documentUrl: summary.documentUrl ?? null,
        },
        {
          hostApp,
          documentTitle: target.raw.name || deliverableFileNameOf(target.raw.path),
          documentUrl: target.raw.documentUrl ?? null,
        },
      );
    }
  }
  return false;
}

function entryRunId(entry: TimelineEntry): RunId | null {
  switch (entry.kind) {
    case "message":
      return entry.message.runId;
    case "work":
      return entry.entry.runId ?? entry.entry.projectedItem?.item.runId ?? null;
    case "html-render":
    case "sent-message":
    case "scheduled-task-proposal":
    case "connector-proposal":
    case "mcp-app":
      return entry.runId;
    case "event":
      return entry.projectedItem.item.runId;
    case "proposed-plan":
      return null;
  }
}

function hasLoadedTargetRunOrEntry(
  entries: ReadonlyArray<TimelineEntry>,
  target: OutputRevealTarget,
): boolean {
  for (const entry of entries) {
    if (target.runId && entryRunId(entry) === target.runId) return true;
    if (target.entryId) {
      if (entry.id === target.entryId) return true;
      if (entry.kind === "message" && entry.message.id === target.entryId) return true;
      if (entry.kind === "work" && entry.entry.projectedItem?.item.id === target.entryId)
        return true;
    }
  }
  return false;
}

function findRowForRun(
  rows: ReadonlyArray<MessagesTimelineRow>,
  runId: string,
  target: NormalizedRevealTarget,
): ThreadOutputRevealMatch | null {
  let fallbackAssistantRowId: string | null = null;
  let fallbackTurnRowId: string | null = null;

  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "message" && row.message.role === "assistant" && row.message.runId === runId) {
      if (matchesTextMention(row.message.text, target)) {
        return { rowId: row.id };
      }
      if (fallbackAssistantRowId === null) {
        fallbackAssistantRowId = row.id;
      }
      continue;
    }
    if (fallbackTurnRowId === null) {
      if (row.kind === "turn-fold" && row.runId === runId) {
        fallbackTurnRowId = row.id;
      } else if (row.kind === "work-toggle" && row.runId === runId) {
        fallbackTurnRowId = row.id;
      } else if (
        (row.kind === "work" || row.kind === "work-live") &&
        row.groupedEntries.some((entry) => entry.runId === runId)
      ) {
        fallbackTurnRowId = row.id;
      }
    }
  }

  if (fallbackAssistantRowId !== null) return { rowId: fallbackAssistantRowId };
  if (fallbackTurnRowId !== null) return { rowId: fallbackTurnRowId };
  return null;
}

function findDeliverableOrChangedFileRow(
  rows: ReadonlyArray<MessagesTimelineRow>,
  target: NormalizedRevealTarget,
  workspaceRoot: string | undefined,
  preferredRunId: string | null,
): ThreadOutputRevealMatch | null {
  let latestAnyRunMatch: ThreadOutputRevealMatch | null = null;

  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind !== "message" || row.message.role !== "assistant") continue;

    const { deliverables, remainingFiles } = deriveRunDeliverables({
      officeChanges: row.assistantOfficeChanges,
      presentedFiles: row.assistantPresentedFiles,
      files: row.assistantTurnDiffSummary?.files,
      workspaceRoot,
    });

    let rowMatch: ThreadOutputRevealMatch | null = null;

    for (const deliverable of deliverables) {
      const matched =
        (deliverable.officeChange &&
          matchesOfficeChange(deliverable.officeChange, target, workspaceRoot)) ||
        matchesCandidatePath(deliverable.workspaceRelativePath, target, workspaceRoot) ||
        (deliverable.documentUrl &&
          matchesCandidatePath(
            normalizeLocalDocumentPath(deliverable.documentUrl),
            target,
            workspaceRoot,
          ));
      if (matched) {
        rowMatch = { rowId: row.id, deliverableKey: deliverable.key };
        break;
      }
    }

    if (rowMatch === null && row.assistantTurnDiffSummary) {
      const matchedFile = remainingFiles.find((file) =>
        matchesCandidatePath(file.path, target, workspaceRoot),
      );
      if (matchedFile) {
        rowMatch = {
          rowId: row.id,
          changedFilePath: matchedFile.path,
          changedFilesRunId: row.assistantTurnDiffSummary.runId,
        };
      }
    }

    if (rowMatch === null) continue;
    const rowRunId = row.assistantTurnDiffSummary?.runId ?? row.message.runId;
    if (preferredRunId !== null && rowRunId === preferredRunId) {
      return rowMatch;
    }
    if (latestAnyRunMatch === null) {
      latestAnyRunMatch = rowMatch;
    }
  }

  return latestAnyRunMatch;
}

/**
 * Resolves the timeline row (and inner deliverable / changed-file card) where an
 * output file appears in a conversation, requesting earlier history pages when
 * the owning turn has not loaded yet.
 */
export function resolveThreadOutputRevealMatch(input: {
  readonly target: OutputRevealTarget;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly workspaceRoot: string | undefined;
  readonly hasMoreHistory: boolean;
}): ThreadOutputRevealResolution {
  const { target, rows, timelineEntries, workspaceRoot, hasMoreHistory } = input;
  const normalized = normalizeRevealTarget(target, workspaceRoot);
  const preferredRunId = target.runId?.trim() || null;

  // 1. Exact deliverable card or changed-files card match (preferring `target.runId` when known).
  const cardMatch = findDeliverableOrChangedFileRow(
    rows,
    normalized,
    workspaceRoot,
    preferredRunId,
  );
  if (cardMatch !== null) {
    if (preferredRunId === null) {
      return { _tag: "matched", match: cardMatch };
    }
    const matchedRow = rows.find((row) => row.id === cardMatch.rowId);
    const matchedRunId =
      matchedRow?.kind === "message"
        ? (matchedRow.assistantTurnDiffSummary?.runId ?? matchedRow.message.runId)
        : null;
    if (matchedRunId === preferredRunId) {
      return { _tag: "matched", match: cardMatch };
    }
    // If the preferred run is not loaded yet and older history exists, keep paging to reach it.
    if (hasMoreHistory && !hasLoadedTargetRunOrEntry(timelineEntries, target)) {
      return { _tag: "needs-history" };
    }
    // Otherwise fall through so `preferredRunId` (if loaded) can win, or use `cardMatch` as fallback.
  }

  // 2. Exact `target.runId` match (covers non-Git `file_change` and read-only Office runs).
  if (preferredRunId !== null) {
    if (hasLoadedTargetRunOrEntry(timelineEntries, target)) {
      const runMatch = findRowForRun(rows, preferredRunId, normalized);
      if (runMatch !== null) return { _tag: "matched", match: runMatch };
    } else if (hasMoreHistory) {
      return { _tag: "needs-history" };
    }
  }

  if (cardMatch !== null) {
    return { _tag: "matched", match: cardMatch };
  }

  // 3. Work item (`file_change` or Office `dynamic_tool`) anywhere in loaded entries -> its run's row.
  for (let index = timelineEntries.length - 1; index >= 0; index -= 1) {
    const entry = timelineEntries[index]!;
    if (entry.kind !== "work") continue;
    if (!workEntryMatchesTarget(entry.entry, normalized, workspaceRoot)) continue;
    const runId = entryRunId(entry);
    if (runId !== null) {
      const runMatch = findRowForRun(rows, runId, normalized);
      if (runMatch !== null) return { _tag: "matched", match: runMatch };
    }
    const directWorkRow = rows.find(
      (row) =>
        row.id === entry.id ||
        ((row.kind === "work" || row.kind === "work-live") &&
          row.groupedEntries.some((item) => item.id === entry.entry.id)),
    );
    if (directWorkRow) return { _tag: "matched", match: { rowId: directWorkRow.id } };
  }

  // 4. Direct message attachment or text reference (assistant, sent-message, or user message).
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "message") {
      const attachmentMatched = row.message.attachments?.some((attachment) => {
        if (attachment.type !== "file") return false;
        const nameLower = attachment.name.normalize("NFC").trim().toLowerCase();
        return nameLower === normalized.fileNameLower;
      });
      if (attachmentMatched || matchesTextMention(row.message.text, normalized)) {
        return { _tag: "matched", match: { rowId: row.id } };
      }
    } else if (row.kind === "sent-message" && matchesTextMention(row.text, normalized)) {
      return { _tag: "matched", match: { rowId: row.id } };
    }
  }

  return hasMoreHistory ? { _tag: "needs-history" } : { _tag: "not-found" };
}
