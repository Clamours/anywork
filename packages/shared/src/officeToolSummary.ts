import type {
  OfficeAutomationOperation,
  OfficeHostApp,
  ThreadOfficeDocument,
} from "@t3tools/contracts";

import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";

export interface CompactOfficeNavigationTarget {
  readonly label: string;
  readonly sheetName?: string;
  readonly address?: string;
  readonly namedRange?: string;
  readonly tableName?: string;
  readonly paragraphIndex?: number;
  readonly tableIndex?: number;
  readonly rowIndex?: number;
  readonly commentId?: string;
  readonly headingText?: string;
  readonly slideIndex?: number;
  readonly shapeId?: string;
}

export interface CompactOfficeOperationStep {
  readonly op: string;
  readonly summary: string;
  readonly targetLabel?: string;
  readonly applied?: boolean;
  readonly affectedCount?: number;
  /** Short snippet of inserted, replaced, searched, commented, or script summary text for localized rendering. */
  readonly textPreview?: string;
  /** Structured subtype/qualifier (e.g. `"formulas"`, `"rows"`, `"columns"`, style name, chart/sheet action). */
  readonly secondaryLabel?: string;
}

export type CompactOfficeToolKind = "read" | "edit" | "review" | "script" | "navigate" | "status";

export interface CompactOfficeToolSummary {
  readonly operation: OfficeAutomationOperation;
  readonly hostApp: OfficeHostApp | "office";
  readonly kind: CompactOfficeToolKind;
  readonly documentTitle?: string;
  readonly documentUrl?: string;
  readonly targetLabel?: string;
  readonly targetNavigate?: CompactOfficeNavigationTarget;
  readonly detail?: string;
  readonly appliedOperations?: number;
  readonly trackChangesApplied?: boolean;
  readonly overwroteNonEmptyCells?: number;
  readonly formulaErrorCount?: number;
  readonly layoutWarningCount?: number;
  readonly readOnlyScript?: boolean;
  readonly steps?: ReadonlyArray<CompactOfficeOperationStep>;
  readonly totalSteps?: number;
  readonly errorMessage?: string;
}

export const OFFICE_SUMMARY_MAX_STEPS = 12;
const DEFAULT_MAX_SUMMARY_BYTES = 2_800;
const MAX_TEXT_SNIPPET = 120;
const MAX_ERROR_SNIPPET = 220;
const MAX_STEP_SUMMARY = 120;
const MAX_DOCUMENT_TITLE = 200;
const MAX_DOCUMENT_URL = 1_024;
const MAX_THREADS_OFFICE_DOCS = 12;

const textEncoder = new TextEncoder();

const TOOL_ID_TO_OPERATION: Readonly<Record<string, OfficeAutomationOperation>> = {
  office_status: "status",
  office_navigate: "navigate",
  office_save: "save",
  excel_read: "excel_read",
  excel_edit: "excel_edit",
  excel_review: "excel_review",
  excel_execute_script: "excel_execute_script",
  word_read: "word_read",
  word_edit: "word_edit",
  word_review: "word_review",
  word_execute_script: "word_execute_script",
  ppt_read: "ppt_read",
  ppt_edit: "ppt_edit",
  ppt_execute_script: "ppt_execute_script",
};

const VALID_OPERATIONS: ReadonlySet<string> = new Set<string>(Object.values(TOOL_ID_TO_OPERATION));
const VALID_HOSTS: ReadonlySet<string> = new Set<string>(["word", "excel", "powerpoint", "office"]);
const VALID_KINDS: ReadonlySet<string> = new Set<string>([
  "read",
  "edit",
  "review",
  "script",
  "navigate",
  "status",
]);

export function officeOperationFromToolName(
  toolName: string | null | undefined,
): OfficeAutomationOperation | null {
  const toolId = resolveT3McpToolId(toolName);
  if (toolId === null) return null;
  return TOOL_ID_TO_OPERATION[toolId] ?? null;
}

export function officeHostAppFromOperation(
  operation: OfficeAutomationOperation,
): OfficeHostApp | "office" {
  if (operation.startsWith("word_")) return "word";
  if (operation.startsWith("excel_")) return "excel";
  if (operation.startsWith("ppt_")) return "powerpoint";
  return "office";
}

export function officeToolKindFromOperation(
  operation: OfficeAutomationOperation,
): CompactOfficeToolKind {
  switch (operation) {
    case "status":
      return "status";
    case "navigate":
      return "navigate";
    case "save":
      return "edit";
    case "word_read":
    case "excel_read":
    case "ppt_read":
      return "read";
    case "word_edit":
    case "excel_edit":
    case "ppt_edit":
      return "edit";
    case "word_review":
    case "excel_review":
      return "review";
    case "word_execute_script":
    case "excel_execute_script":
    case "ppt_execute_script":
      return "script";
  }
}

export function isOfficeMutationSummary(
  summary: Pick<CompactOfficeToolSummary, "kind" | "readOnlyScript">,
): boolean {
  if (summary.kind === "edit" || summary.kind === "review") return true;
  if (summary.kind === "script") return summary.readOnlyScript !== true;
  return false;
}

export function normalizeLocalDocumentPath(documentUrl: string | null | undefined): string | null {
  const trimmed = documentUrl?.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return null;

  let pathText = trimmed;
  if (/^file:\/\//i.test(pathText)) {
    try {
      const parsed = new URL(pathText);
      if (parsed.protocol !== "file:") return null;
      // Preserve literal `#` segments in unescaped file:// URLs (e.g. `Report #1.docx`).
      const rawPath = parsed.hash ? `${parsed.pathname}${parsed.hash}` : parsed.pathname;
      pathText = decodeURIComponent(rawPath);
      // Convert file:///C:/Users/... -> C:/Users/...
      if (/^\/[A-Za-z]:\//.test(pathText)) {
        pathText = pathText.slice(1);
      }
    } catch {
      return null;
    }
  }

  // Treat POSIX absolute paths, home-relative host paths, or Windows drive/UNC paths as local paths.
  if (
    pathText.startsWith("/") ||
    pathText.startsWith("~/") ||
    pathText.startsWith("~\\") ||
    /^[A-Za-z]:[\\/]/.test(pathText) ||
    pathText.startsWith("\\\\")
  ) {
    return pathText;
  }
  return null;
}

export function extractDocumentTitleFromUrl(rawUrl: string | null | undefined): string | undefined {
  const localPath = normalizeLocalDocumentPath(rawUrl);
  if (localPath) {
    const segment = localPath.split(/[\\/]/).filter(Boolean).pop();
    if (segment && segment.trim().length > 0) return segment.trim();
  }
  if (!rawUrl) return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    if (segment) {
      try {
        const decoded = decodeURIComponent(segment).trim();
        if (decoded.length > 0) return decoded;
      } catch {
        if (segment.trim().length > 0) return segment.trim();
      }
    }
  } catch {
    const segment = trimmed.split(/[\\/]/).filter(Boolean).pop()?.trim();
    if (segment) return segment;
  }
  return undefined;
}

function normalizePosixPathForPrefix(rawPath: string): string {
  const normalized = rawPath.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.length === 0 ? "/" : normalized;
}

/**
 * Derive a workspace-relative POSIX path when `localPath` sits strictly inside `workspaceRoot`.
 * Pure client-side path check; server file RPCs still enforce canonical `realPath` containment.
 */
export function resolveWorkspaceRelativePathFromLocalPath(
  localPath: string | null | undefined,
  workspaceRoot: string | null | undefined,
): string | null {
  if (!localPath || !workspaceRoot) return null;
  const root = normalizePosixPathForPrefix(workspaceRoot.trim());
  const target = normalizePosixPathForPrefix(localPath.trim());
  if (!root || !target || root === target) return null;
  const isWindowsRoot = /^[A-Za-z]:\//.test(root);
  const cmpRoot = isWindowsRoot ? root.toLowerCase() : root;
  const cmpTarget = isWindowsRoot ? target.toLowerCase() : target;
  const prefix = cmpRoot === "/" ? "/" : `${cmpRoot}/`;
  if (!cmpTarget.startsWith(prefix)) return null;
  const rel = target.slice(root === "/" ? 1 : root.length + 1);
  if (!rel || rel.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return null;
  }
  return rel;
}

/** Join a host `workspaceRoot` with a workspace-relative POSIX path for native OS open/reveal. */
export function joinWorkspaceLocalPath(workspaceRoot: string, relativePath: string): string {
  const trimmedRoot = workspaceRoot.trim().replace(/[\\/]+$/, "");
  const cleanRel = relativePath.trim().replace(/^\/+/, "");
  if (!trimmedRoot) return cleanRel;
  if (!cleanRel) return trimmedRoot;
  const usesBackslash = trimmedRoot.includes("\\") && !trimmedRoot.includes("/");
  const sep = usesBackslash ? "\\" : "/";
  const relParts = usesBackslash ? cleanRel.replace(/\//g, "\\") : cleanRel;
  return `${trimmedRoot}${sep}${relParts}`;
}

function stripOfficeExtensionForMatch(title: string): string {
  return title
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/\.(?:docx?|xlsx?|xlsm|csv|pptx?|pptm)$/i, "");
}

/**
 * Normalizes filesystem-sanitized punctuation (e.g. `:` / `：` vs `_` when macOS/Windows
 * sanitizes a Word document's display title into a safe filename) for fallback stem matching.
 */
function normalizeOfficeStemForLooseMatch(title: string): string {
  return stripOfficeExtensionForMatch(title)
    .replace(/[:：/\\?*"<>|\s_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function normalizeDocumentUrlForMatch(documentUrl: string | null | undefined): string | null {
  const trimmed = documentUrl?.trim();
  if (!trimmed) return null;
  const local = normalizeLocalDocumentPath(trimmed);
  if (local !== null) {
    return local.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }
  return trimmed.normalize("NFC").replace(/\/+$/, "").toLowerCase();
}

export function normalizeDocumentIdentityKey(input: {
  readonly hostApp: OfficeHostApp;
  readonly documentTitle: string;
  readonly documentUrl?: string | null | undefined;
}): string {
  const normalizedUrl = normalizeDocumentUrlForMatch(input.documentUrl);
  if (normalizedUrl !== null) {
    return `url:${normalizedUrl}`;
  }
  return `title:${input.hostApp}:${input.documentTitle.normalize("NFC").trim().toLowerCase()}`;
}

export function officeDocumentsMatch(
  a: {
    readonly hostApp: OfficeHostApp;
    readonly documentTitle: string;
    readonly documentUrl?: string | null | undefined;
  },
  b: {
    readonly hostApp: OfficeHostApp;
    readonly documentTitle: string;
    readonly documentUrl?: string | null | undefined;
  },
): boolean {
  const urlA = normalizeDocumentUrlForMatch(a.documentUrl);
  const urlB = normalizeDocumentUrlForMatch(b.documentUrl);
  if (urlA !== null && urlB !== null) {
    return urlA === urlB;
  }
  if (a.hostApp !== b.hostApp) return false;
  const titleA = a.documentTitle.normalize("NFC").trim().toLowerCase();
  const titleB = b.documentTitle.normalize("NFC").trim().toLowerCase();
  if (titleA === titleB) return true;
  const stemA = stripOfficeExtensionForMatch(titleA);
  const stemB = stripOfficeExtensionForMatch(titleB);
  if (stemA.length > 0 && stemA === stemB) return true;
  const looseA = normalizeOfficeStemForLooseMatch(titleA);
  const looseB = normalizeOfficeStemForLooseMatch(titleB);
  return looseA.length > 0 && looseA === looseB;
}

export function upsertThreadOfficeDocument(
  existing: ReadonlyArray<ThreadOfficeDocument>,
  incoming: ThreadOfficeDocument,
  maxEntries = MAX_THREADS_OFFICE_DOCS,
): {
  readonly documents: ReadonlyArray<ThreadOfficeDocument>;
  readonly changed: boolean;
} {
  const incomingTitle = incoming.documentTitle.trim();
  if (!incomingTitle) {
    return { documents: existing, changed: false };
  }

  const incomingUrl = incoming.documentUrl?.trim() || null;
  const incomingRelPath = incoming.workspaceRelativePath?.trim() || null;

  const matchedIndex = existing.findIndex((doc) =>
    officeDocumentsMatch(doc, {
      hostApp: incoming.hostApp,
      documentTitle: incomingTitle,
      documentUrl: incomingUrl,
    }),
  );

  const previous = matchedIndex >= 0 ? existing[matchedIndex] : undefined;
  const mergedUrl = incomingUrl ?? previous?.documentUrl ?? null;
  const mergedTitle =
    preferFilenameTitle(
      extractDocumentTitleFromUrl(mergedUrl),
      hasOfficeExtension(incomingTitle)
        ? incomingTitle
        : hasOfficeExtension(previous?.documentTitle)
          ? previous?.documentTitle
          : incomingTitle,
    ) ?? incomingTitle;
  const merged: ThreadOfficeDocument = {
    hostApp: incoming.hostApp,
    documentTitle: mergedTitle,
    documentUrl: mergedUrl,
    workspaceRelativePath: incomingRelPath ?? previous?.workspaceRelativePath ?? null,
    lastActiveAt: incoming.lastActiveAt,
  };

  // Avoid emitting redundant metadata events if the newest entry already carries the same binding.
  if (
    matchedIndex === 0 &&
    previous !== undefined &&
    previous.hostApp === merged.hostApp &&
    previous.documentTitle === merged.documentTitle &&
    (previous.documentUrl ?? null) === (merged.documentUrl ?? null) &&
    (previous.workspaceRelativePath ?? null) === (merged.workspaceRelativePath ?? null)
  ) {
    return { documents: existing, changed: false };
  }

  const rest = existing.filter((_, index) => index !== matchedIndex);
  const documents = [merged, ...rest].slice(0, Math.max(1, maxEntries));
  return { documents, changed: true };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown, maxLength = MAX_TEXT_SNIPPET): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function formatSheetPrefix(sheetName: string | undefined): string {
  if (!sheetName) return "";
  const escaped = sheetName.replace(/'/g, "''");
  return /^[A-Za-z0-9_]+$/.test(sheetName) ? `${sheetName}!` : `'${escaped}'!`;
}

function unwrapMcpJsonPayload(
  value: unknown,
  depth = 0,
): {
  readonly data?: Record<string, unknown>;
  readonly text?: string;
  readonly failed: boolean;
} {
  if (depth > 4 || value == null) return { failed: false };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return { failed: false };
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return unwrapMcpJsonPayload(parsed, depth + 1);
      } catch {
        return { text: trimmed, failed: false };
      }
    }
    return { text: trimmed, failed: false };
  }
  if (Array.isArray(value)) {
    let data: Record<string, unknown> | undefined;
    let text: string | undefined;
    let failed = false;
    for (const block of value) {
      const record = asRecord(block);
      const rawText = record?.text ?? asRecord(record?.content)?.text;
      const candidate = asRecord(rawText)?.text ?? rawText ?? block;
      const nested = unwrapMcpJsonPayload(candidate, depth + 1);
      data ??= nested.data;
      text ??= nested.text;
      failed ||= nested.failed;
    }
    return {
      ...(data ? { data } : {}),
      ...(text ? { text } : {}),
      failed,
    };
  }
  const record = asRecord(value);
  if (!record) return { failed: false };
  const failed =
    record.isError === true ||
    record.is_error === true ||
    (typeof record._tag === "string" && /(?:Error|Failure)$/.test(record._tag)) ||
    record.error != null;

  if (record.structuredContent !== undefined) {
    const nested = unwrapMcpJsonPayload(record.structuredContent, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  const contentIsMcpEnvelope =
    Array.isArray(record.content) ||
    (typeof record.content === "string" &&
      record.contentFormat === undefined &&
      record.documentTitle === undefined &&
      record.workbookName === undefined &&
      record.presentationTitle === undefined &&
      (record.content.trimStart().startsWith("{") || record.content.trimStart().startsWith("[")));
  if (record.content !== undefined && contentIsMcpEnvelope) {
    const nested = unwrapMcpJsonPayload(record.content, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  return { data: record, failed };
}

function unwrapToolInput(value: unknown): Record<string, unknown> | undefined {
  const unwrapped = unwrapMcpJsonPayload(value).data;
  if (!unwrapped) return undefined;
  if (unwrapped.truncated === true && typeof unwrapped.summary === "string") {
    return undefined;
  }
  if (typeof unwrapped.toolName === "string" && asRecord(unwrapped.args)) {
    return asRecord(unwrapped.args);
  }
  return unwrapped;
}

function extractErrorMessage(
  output: {
    readonly data?: Record<string, unknown>;
    readonly text?: string;
    readonly failed: boolean;
  },
  status?: string,
): string | undefined {
  const data = output.data;
  if (data) {
    const nestedError = asRecord(data.error);
    const directMessage =
      nonEmptyString(nestedError?.message, MAX_ERROR_SNIPPET) ??
      nonEmptyString(data.message, MAX_ERROR_SNIPPET) ??
      nonEmptyString(data.detail, MAX_ERROR_SNIPPET);
    if (directMessage && (output.failed || status === "failed")) {
      return directMessage;
    }
  }
  if (output.text && (output.failed || status === "failed")) {
    return nonEmptyString(output.text, MAX_ERROR_SNIPPET);
  }
  return undefined;
}

function summarizeWordEditStep(
  opRecord: Record<string, unknown>,
  outcome?: Record<string, unknown>,
): CompactOfficeOperationStep {
  const op = nonEmptyString(opRecord.op, 48) ?? nonEmptyString(outcome?.op, 48) ?? "edit";
  const applied = typeof outcome?.applied === "boolean" ? outcome.applied : undefined;

  switch (op) {
    case "update_table_cells": {
      const tableIndex = nonNegativeInt(opRecord.tableIndex ?? outcome?.tableIndex);
      const cellCount =
        nonNegativeInt(outcome?.affectedCells) ??
        (Array.isArray(opRecord.cells) ? opRecord.cells.length : undefined);
      const targetLabel = tableIndex !== undefined ? `Table ${tableIndex + 1}` : undefined;
      const summary =
        cellCount !== undefined
          ? `Updated ${cellCount} ${cellCount === 1 ? "cell" : "cells"}`
          : "Updated table cells";
      return {
        op,
        summary,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(cellCount !== undefined ? { affectedCount: cellCount } : {}),
      };
    }
    case "replace_paragraph": {
      const paragraphIndex = nonNegativeInt(opRecord.paragraphIndex);
      const targetLabel = paragraphIndex !== undefined ? `P${paragraphIndex + 1}` : undefined;
      const preview = nonEmptyString(opRecord.text, 64);
      const summary = preview ? `Replaced text: "${preview}"` : "Replaced paragraph";
      return {
        op,
        summary,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(preview ? { textPreview: preview } : {}),
      };
    }
    case "insert_paragraph": {
      const paragraphIndex = nonNegativeInt(opRecord.paragraphIndex);
      const tableIndex = nonNegativeInt(opRecord.tableIndex);
      const targetLabel =
        paragraphIndex !== undefined
          ? `P${paragraphIndex + 1}`
          : tableIndex !== undefined
            ? `Table ${tableIndex + 1}`
            : nonEmptyString(opRecord.position, 32);
      const preview = nonEmptyString(opRecord.text, 64);
      const summary = preview ? `Inserted paragraph: "${preview}"` : "Inserted paragraph";
      return {
        op,
        summary,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(preview ? { textPreview: preview } : {}),
      };
    }
    case "delete_paragraph": {
      const paragraphIndex = nonNegativeInt(opRecord.paragraphIndex);
      const targetLabel = paragraphIndex !== undefined ? `P${paragraphIndex + 1}` : undefined;
      return {
        op,
        summary: "Deleted paragraph",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    }
    case "add_table_rows": {
      const tableIndex = nonNegativeInt(opRecord.tableIndex ?? outcome?.tableIndex);
      const rows =
        nonNegativeInt(outcome?.affectedRows) ??
        (Array.isArray(opRecord.values) ? opRecord.values.length : undefined);
      const targetLabel = tableIndex !== undefined ? `Table ${tableIndex + 1}` : undefined;
      return {
        op,
        summary:
          rows !== undefined ? `Added ${rows} ${rows === 1 ? "row" : "rows"}` : "Added table rows",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(rows !== undefined ? { affectedCount: rows } : {}),
      };
    }
    case "delete_table_rows": {
      const tableIndex = nonNegativeInt(opRecord.tableIndex ?? outcome?.tableIndex);
      const rows =
        nonNegativeInt(outcome?.affectedRows) ??
        (Array.isArray(opRecord.rowIndices) ? opRecord.rowIndices.length : undefined);
      const targetLabel = tableIndex !== undefined ? `Table ${tableIndex + 1}` : undefined;
      return {
        op,
        summary:
          rows !== undefined
            ? `Deleted ${rows} ${rows === 1 ? "row" : "rows"}`
            : "Deleted table rows",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(rows !== undefined ? { affectedCount: rows } : {}),
      };
    }
    case "insert_table": {
      const rows = Array.isArray(opRecord.values) ? opRecord.values.length : undefined;
      return {
        op,
        summary: rows !== undefined ? `Inserted ${rows}-row table` : "Inserted table",
        ...(applied !== undefined ? { applied } : {}),
        ...(rows !== undefined ? { affectedCount: rows } : {}),
      };
    }
    case "find_replace": {
      const findText = nonEmptyString(opRecord.findText, 36);
      const replaceText = nonEmptyString(opRecord.replaceText ?? opRecord.replaceWith, 36);
      const replaced = nonNegativeInt(outcome?.replacedCount ?? outcome?.matchedCount);
      const summary = findText
        ? replaced !== undefined
          ? `Replaced "${findText}" (${replaced}×)`
          : `Find & replace "${findText}"`
        : "Find & replace";
      return {
        op,
        summary,
        ...(applied !== undefined ? { applied } : {}),
        ...(replaced !== undefined ? { affectedCount: replaced } : {}),
        ...(findText ? { textPreview: findText } : {}),
        ...(replaceText ? { secondaryLabel: replaceText } : {}),
      };
    }
    case "format_paragraph": {
      const paragraphIndex = nonNegativeInt(opRecord.paragraphIndex);
      const targetLabel = paragraphIndex !== undefined ? `P${paragraphIndex + 1}` : undefined;
      const style = nonEmptyString(opRecord.style ?? opRecord.styleBuiltIn, 32);
      return {
        op,
        summary: style ? `Formatted paragraph (${style})` : "Formatted paragraph",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(style ? { secondaryLabel: style } : {}),
      };
    }
    case "replace_comment_anchor": {
      const commentId = nonEmptyString(opRecord.commentId, 32);
      return {
        op,
        summary: "Updated commented range",
        ...(commentId ? { targetLabel: `Comment ${commentId}` } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    }
    case "replace_body":
      return {
        op,
        summary: "Replaced document body",
        ...(applied !== undefined ? { applied } : {}),
      };
    default: {
      const detail = nonEmptyString(outcome?.detail, MAX_STEP_SUMMARY);
      return {
        op,
        summary: detail ?? op.replace(/_/g, " "),
        ...(applied !== undefined ? { applied } : {}),
      };
    }
  }
}

function summarizeExcelEditStep(
  opRecord: Record<string, unknown>,
  outcome?: Record<string, unknown>,
): CompactOfficeOperationStep {
  const op = nonEmptyString(opRecord.op, 48) ?? nonEmptyString(outcome?.op, 48) ?? "edit";
  const applied = typeof outcome?.applied === "boolean" ? outcome.applied : undefined;
  const sheetName = nonEmptyString(outcome?.sheetName ?? opRecord.sheetName, 48);
  const address = nonEmptyString(outcome?.address ?? opRecord.address, 48);
  const targetLabel = address ? `${formatSheetPrefix(sheetName)}${address}` : sheetName;
  const affectedCells = nonNegativeInt(outcome?.affectedCells);

  switch (op) {
    case "write_range": {
      const isFormulas = Array.isArray(opRecord.formulas);
      return {
        op,
        summary:
          affectedCells !== undefined
            ? `Wrote ${affectedCells} ${affectedCells === 1 ? "cell" : "cells"}`
            : isFormulas
              ? "Wrote formulas"
              : "Wrote range values",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(affectedCells !== undefined ? { affectedCount: affectedCells } : {}),
        ...(isFormulas ? { secondaryLabel: "formulas" } : {}),
      };
    }
    case "clear_range":
      return {
        op,
        summary: "Cleared range",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "format_range":
      return {
        op,
        summary: "Formatted range",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "insert_rows_columns": {
      const dim = opRecord.dimension === "columns" ? "columns" : "rows";
      const count = nonNegativeInt(opRecord.count);
      return {
        op,
        summary: count !== undefined ? `Inserted ${count} ${dim}` : `Inserted ${dim}`,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(count !== undefined ? { affectedCount: count } : {}),
        secondaryLabel: dim,
      };
    }
    case "delete_rows_columns": {
      const dim = opRecord.dimension === "columns" ? "columns" : "rows";
      const count = nonNegativeInt(opRecord.count);
      return {
        op,
        summary: count !== undefined ? `Deleted ${count} ${dim}` : `Deleted ${dim}`,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(count !== undefined ? { affectedCount: count } : {}),
        secondaryLabel: dim,
      };
    }
    case "manage_sheet": {
      const action = nonEmptyString(opRecord.action, 24) ?? "update";
      return {
        op,
        summary: `Sheet ${action}`,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        secondaryLabel: action,
      };
    }
    case "manage_chart": {
      const action = nonEmptyString(opRecord.action, 24) ?? "update";
      const chartTitle = nonEmptyString(opRecord.chartTitle ?? opRecord.chartName, 48);
      return {
        op,
        summary: chartTitle ? `${action} chart "${chartTitle}"` : `${action} chart`,
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(chartTitle ? { textPreview: chartTitle } : {}),
        secondaryLabel: action,
      };
    }
    case "find_replace": {
      const findText = nonEmptyString(opRecord.findText, 36);
      const replaceText = nonEmptyString(opRecord.replaceText ?? opRecord.replaceWith, 36);
      const replaced = nonNegativeInt(outcome?.replacedCount ?? outcome?.matchedCount);
      return {
        op,
        summary: findText ? `Replaced "${findText}"` : "Find & replace",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(replaced !== undefined ? { affectedCount: replaced } : {}),
        ...(findText ? { textPreview: findText } : {}),
        ...(replaceText ? { secondaryLabel: replaceText } : {}),
      };
    }
    default: {
      const detail = nonEmptyString(outcome?.detail, MAX_STEP_SUMMARY);
      return {
        op,
        summary: detail ?? op.replace(/_/g, " "),
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(affectedCells !== undefined ? { affectedCount: affectedCells } : {}),
      };
    }
  }
}

function summarizePptEditStep(
  opRecord: Record<string, unknown>,
  outcome?: Record<string, unknown>,
): CompactOfficeOperationStep {
  const op = nonEmptyString(opRecord.op, 48) ?? nonEmptyString(outcome?.op, 48) ?? "edit";
  const applied = typeof outcome?.applied === "boolean" ? outcome.applied : undefined;
  const slideIndex = nonNegativeInt(outcome?.slideIndex ?? opRecord.slideIndex);
  const targetLabel = slideIndex !== undefined ? `Slide ${slideIndex + 1}` : undefined;
  const affectedCount = nonNegativeInt(outcome?.affectedCount);

  switch (op) {
    case "update_shape":
      return {
        op,
        summary: "Updated shape",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "add_textbox":
      return {
        op,
        summary: "Added text box",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "add_shape":
      return {
        op,
        summary: "Added shape",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "add_table":
      return {
        op,
        summary: "Added table",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "update_table_cells": {
      const count =
        affectedCount ?? (Array.isArray(opRecord.cells) ? opRecord.cells.length : undefined);
      return {
        op,
        summary: count !== undefined ? `Updated ${count} table cells` : "Updated table cells",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(count !== undefined ? { affectedCount: count } : {}),
      };
    }
    case "delete_shape":
      return {
        op,
        summary: "Deleted shape",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "edit_notes":
      return {
        op,
        summary: "Edited speaker notes",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "add_slide":
      return {
        op,
        summary: "Added slide",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "duplicate_slide":
      return {
        op,
        summary: "Duplicated slide",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "move_slide":
      return {
        op,
        summary: "Moved slide",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    case "delete_slide":
      return {
        op,
        summary: "Deleted slide",
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
      };
    default: {
      const detail = nonEmptyString(outcome?.detail, MAX_STEP_SUMMARY);
      return {
        op,
        summary: detail ?? op.replace(/_/g, " "),
        ...(targetLabel ? { targetLabel } : {}),
        ...(applied !== undefined ? { applied } : {}),
        ...(affectedCount !== undefined ? { affectedCount } : {}),
      };
    }
  }
}

function extractTargetFromOperation(
  operation: OfficeAutomationOperation,
  input: Record<string, unknown> | undefined,
  outputData: Record<string, unknown> | undefined,
): {
  readonly targetLabel?: string;
  readonly targetNavigate?: CompactOfficeNavigationTarget;
} {
  const firstOp =
    input && Array.isArray(input.operations) && input.operations.length > 0
      ? asRecord(input.operations[0])
      : undefined;
  const firstOutcome =
    outputData && Array.isArray(outputData.results) && outputData.results.length > 0
      ? asRecord(outputData.results[0])
      : undefined;

  if (operation === "excel_read" || operation === "excel_edit" || operation === "excel_review") {
    const rangeData = asRecord(outputData?.range);
    const sheetName =
      nonEmptyString(firstOutcome?.sheetName, 64) ??
      nonEmptyString(firstOp?.sheetName, 64) ??
      nonEmptyString(rangeData?.sheetName, 64) ??
      nonEmptyString(input?.sheetName, 64) ??
      nonEmptyString(outputData?.sheetName, 64) ??
      nonEmptyString(outputData?.activeSheetName, 64);
    const address =
      nonEmptyString(firstOutcome?.address, 64) ??
      nonEmptyString(firstOp?.address, 64) ??
      nonEmptyString(rangeData?.address, 64) ??
      nonEmptyString(input?.address, 64) ??
      nonEmptyString(input?.cellAddress, 64) ??
      nonEmptyString(outputData?.cellAddress, 64);

    if (address) {
      const label = `${formatSheetPrefix(sheetName)}${address}`;
      return {
        targetLabel: label,
        targetNavigate: { label, ...(sheetName ? { sheetName } : {}), address },
      };
    }
    const tableName = nonEmptyString(input?.tableName, 64);
    if (tableName) {
      return {
        targetLabel: tableName,
        targetNavigate: { label: tableName, ...(sheetName ? { sheetName } : {}), tableName },
      };
    }
    const mode = nonEmptyString(input?.mode ?? outputData?.mode, 32);
    if (sheetName) {
      return {
        targetLabel: mode ? `${sheetName} · ${mode}` : sheetName,
        targetNavigate: { label: sheetName, sheetName },
      };
    }
    if (mode) return { targetLabel: mode };
    return {};
  }

  if (operation === "word_read" || operation === "word_edit" || operation === "word_review") {
    const tableIndex = nonNegativeInt(
      firstOp?.tableIndex ?? firstOutcome?.tableIndex ?? input?.tableIndex,
    );
    if (tableIndex !== undefined) {
      const label = `Table ${tableIndex + 1}`;
      return {
        targetLabel: label,
        targetNavigate: { label, tableIndex },
      };
    }
    const paragraphIndex = nonNegativeInt(firstOp?.paragraphIndex ?? input?.paragraphIndex);
    if (paragraphIndex !== undefined) {
      const label = `P${paragraphIndex + 1}`;
      return {
        targetLabel: label,
        targetNavigate: { label, paragraphIndex },
      };
    }
    const commentId = nonEmptyString(
      firstOp?.commentId ?? input?.commentId ?? outputData?.commentId,
      64,
    );
    if (commentId) {
      const label = `Comment ${commentId}`;
      return {
        targetLabel: label,
        targetNavigate: { label, commentId },
      };
    }
    const startBlock = nonNegativeInt(input?.startBlock ?? outputData?.startBlock);
    const mode = nonEmptyString(input?.mode ?? outputData?.mode, 32);
    if (mode === "blocks" && startBlock !== undefined) {
      return { targetLabel: `Blocks #${startBlock + 1}+` };
    }
    const query = nonEmptyString(input?.query, 48);
    if (query) {
      return { targetLabel: `"${query}"` };
    }
    if (mode) {
      return { targetLabel: mode };
    }
    return {};
  }

  if (operation === "ppt_read" || operation === "ppt_edit") {
    const slideIndex = nonNegativeInt(
      firstOutcome?.slideIndex ??
        firstOp?.slideIndex ??
        firstOp?.targetIndex ??
        input?.slideIndex ??
        outputData?.activeSlideIndex,
    );
    if (slideIndex !== undefined) {
      const label = `Slide ${slideIndex + 1}`;
      const shapeId = nonEmptyString(firstOutcome?.shapeId ?? firstOp?.shapeId, 64);
      return {
        targetLabel: label,
        targetNavigate: { label, slideIndex, ...(shapeId ? { shapeId } : {}) },
      };
    }
    const mode = nonEmptyString(input?.mode ?? outputData?.mode, 32);
    if (mode) return { targetLabel: mode };
    return {};
  }

  if (operation === "navigate") {
    const address = nonEmptyString(input?.address, 64);
    const sheetName = nonEmptyString(input?.sheetName, 64);
    if (address) {
      const label = `${formatSheetPrefix(sheetName)}${address}`;
      return {
        targetLabel: label,
        targetNavigate: { label, ...(sheetName ? { sheetName } : {}), address },
      };
    }
    const tableIndex = nonNegativeInt(input?.tableIndex);
    if (tableIndex !== undefined) {
      const rowIndex = nonNegativeInt(input?.rowIndex);
      const label =
        rowIndex !== undefined
          ? `Table ${tableIndex + 1} · Row ${rowIndex + 1}`
          : `Table ${tableIndex + 1}`;
      return {
        targetLabel: label,
        targetNavigate: { label, tableIndex, ...(rowIndex !== undefined ? { rowIndex } : {}) },
      };
    }
    const paragraphIndex = nonNegativeInt(input?.paragraphIndex);
    if (paragraphIndex !== undefined) {
      const label = `P${paragraphIndex + 1}`;
      return { targetLabel: label, targetNavigate: { label, paragraphIndex } };
    }
    const headingText = nonEmptyString(input?.headingText, 64);
    if (headingText) {
      return { targetLabel: headingText, targetNavigate: { label: headingText, headingText } };
    }
    const slideIndex = nonNegativeInt(input?.slideIndex);
    if (slideIndex !== undefined) {
      const shapeId = nonEmptyString(input?.shapeId, 64);
      const label = `Slide ${slideIndex + 1}`;
      return {
        targetLabel: label,
        targetNavigate: { label, slideIndex, ...(shapeId ? { shapeId } : {}) },
      };
    }
    if (sheetName) {
      return { targetLabel: sheetName, targetNavigate: { label: sheetName, sheetName } };
    }
    return {};
  }

  if (
    operation === "word_execute_script" ||
    operation === "excel_execute_script" ||
    operation === "ppt_execute_script"
  ) {
    const summaryText = nonEmptyString(input?.summary, MAX_TEXT_SNIPPET);
    return summaryText ? { targetLabel: summaryText } : {};
  }

  return {};
}

function extractStepsForOperation(params: {
  readonly operation: OfficeAutomationOperation;
  readonly input: Record<string, unknown> | undefined;
  readonly outputData: Record<string, unknown> | undefined;
  readonly targetLabel?: string | undefined;
  readonly maxSteps: number;
}): {
  readonly steps?: ReadonlyArray<CompactOfficeOperationStep>;
  readonly totalSteps?: number;
} {
  const { operation, input, outputData, targetLabel, maxSteps } = params;
  const rawOps = input && Array.isArray(input.operations) ? input.operations : undefined;
  const rawOutcomes =
    outputData && Array.isArray(outputData.results) ? outputData.results : undefined;

  if (operation === "word_edit" || operation === "excel_edit" || operation === "ppt_edit") {
    const count = Math.max(rawOps?.length ?? 0, rawOutcomes?.length ?? 0);
    if (count > 0) {
      const steps: Array<CompactOfficeOperationStep> = [];
      const limit = Math.min(count, maxSteps);
      for (let i = 0; i < limit; i += 1) {
        const opRec = asRecord(rawOps?.[i]) ?? asRecord(rawOutcomes?.[i]);
        const outcomeRec = asRecord(rawOutcomes?.[i]);
        if (!opRec) continue;
        if (operation === "word_edit") {
          steps.push(summarizeWordEditStep(opRec, outcomeRec));
        } else if (operation === "excel_edit") {
          steps.push(summarizeExcelEditStep(opRec, outcomeRec));
        } else {
          steps.push(summarizePptEditStep(opRec, outcomeRec));
        }
      }
      return steps.length > 0 ? { steps, totalSteps: count } : {};
    }
    return {};
  }

  if (operation === "word_review" || operation === "excel_review") {
    const action = nonEmptyString(outputData?.action ?? input?.action, 48);
    if (action) {
      const contentSnippet = nonEmptyString(input?.content, 72);
      return {
        steps: [
          {
            op: action,
            summary: contentSnippet
              ? `${action.replace(/_/g, " ")}: "${contentSnippet}"`
              : action.replace(/_/g, " "),
            ...(targetLabel ? { targetLabel } : {}),
            ...(contentSnippet ? { textPreview: contentSnippet } : {}),
          },
        ],
        totalSteps: 1,
      };
    }
    return {};
  }

  if (
    operation === "word_execute_script" ||
    operation === "excel_execute_script" ||
    operation === "ppt_execute_script"
  ) {
    const scriptSummary = nonEmptyString(input?.summary, MAX_STEP_SUMMARY);
    if (scriptSummary) {
      return {
        steps: [{ op: "execute_script", summary: scriptSummary, textPreview: scriptSummary }],
        totalSteps: 1,
      };
    }
  }

  return {};
}

export function extractAllOfficeOperationSteps(params: {
  readonly toolName: string | null | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly maxSteps?: number;
}): {
  readonly steps: ReadonlyArray<CompactOfficeOperationStep>;
  readonly totalSteps: number;
} | null {
  const operation = officeOperationFromToolName(params.toolName);
  if (operation === null) return null;
  const input = unwrapToolInput(params.input);
  const unwrappedOutput = unwrapMcpJsonPayload(params.output);
  const outputData = unwrappedOutput.data;
  const { targetLabel } = extractTargetFromOperation(operation, input, outputData);
  const extracted = extractStepsForOperation({
    operation,
    input,
    outputData,
    targetLabel,
    maxSteps: params.maxSteps ?? 500,
  });
  if (extracted.steps && extracted.steps.length > 0) {
    return {
      steps: extracted.steps,
      totalSteps: extracted.totalSteps ?? extracted.steps.length,
    };
  }
  const existing = readOfficeSummaryFromToolOutput(params.output);
  if (existing?.steps && existing.steps.length > 0) {
    return {
      steps: existing.steps,
      totalSteps: existing.totalSteps ?? existing.steps.length,
    };
  }
  return null;
}

export function summarizeOfficeToolCall(params: {
  readonly toolName: string | null | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly status?: string | undefined;
  readonly fallbackDocumentTitle?: string | undefined;
}): CompactOfficeToolSummary | null {
  const operation = officeOperationFromToolName(params.toolName);
  if (operation === null) return null;

  const input = unwrapToolInput(params.input);
  const unwrappedOutput = unwrapMcpJsonPayload(params.output);
  const outputData = unwrappedOutput.data;

  // If output already carries a persisted `officeSummary`, prefer it when raw input/output was truncated.
  const existingSummary = readOfficeSummaryFromToolOutput(outputData);
  if (existingSummary !== null && input === undefined) {
    return existingSummary;
  }

  const rawHostApp = officeHostAppFromOperation(operation);
  const kind = officeToolKindFromOperation(operation);
  const activeHost = asRecord(outputData?.activeHost);
  const firstHost =
    Array.isArray(outputData?.hosts) && outputData.hosts.length > 0
      ? asRecord(outputData.hosts[0])
      : undefined;
  const resolvedStatusHostApp =
    rawHostApp === "office"
      ? (activeHost?.hostApp ?? firstHost?.hostApp) === "word"
        ? "word"
        : (activeHost?.hostApp ?? firstHost?.hostApp) === "excel"
          ? "excel"
          : (activeHost?.hostApp ?? firstHost?.hostApp) === "powerpoint"
            ? "powerpoint"
            : "office"
      : rawHostApp;
  const hostApp: OfficeHostApp | "office" = resolvedStatusHostApp;

  const documentUrl =
    nonEmptyString(activeHost?.documentUrl, MAX_DOCUMENT_URL) ??
    nonEmptyString(outputData?.documentUrl, MAX_DOCUMENT_URL) ??
    nonEmptyString(firstHost?.documentUrl, MAX_DOCUMENT_URL) ??
    existingSummary?.documentUrl;

  const urlDerivedTitle = nonEmptyString(
    extractDocumentTitleFromUrl(documentUrl),
    MAX_DOCUMENT_TITLE,
  );
  const rawTitle =
    nonEmptyString(outputData?.documentTitle, MAX_DOCUMENT_TITLE) ??
    nonEmptyString(outputData?.workbookName, MAX_DOCUMENT_TITLE) ??
    nonEmptyString(outputData?.presentationTitle, MAX_DOCUMENT_TITLE) ??
    nonEmptyString(activeHost?.documentTitle, MAX_DOCUMENT_TITLE) ??
    nonEmptyString(firstHost?.documentTitle, MAX_DOCUMENT_TITLE) ??
    nonEmptyString(params.fallbackDocumentTitle, MAX_DOCUMENT_TITLE) ??
    existingSummary?.documentTitle;

  const documentTitle = preferFilenameTitle(urlDerivedTitle, rawTitle);

  const { targetLabel, targetNavigate } = extractTargetFromOperation(operation, input, outputData);

  const rawOps = input && Array.isArray(input.operations) ? input.operations : undefined;
  const { steps, totalSteps } = extractStepsForOperation({
    operation,
    input,
    outputData,
    targetLabel,
    maxSteps: OFFICE_SUMMARY_MAX_STEPS,
  });

  const appliedOperations =
    nonNegativeInt(outputData?.appliedOperations) ??
    (rawOps && params.status === "completed" ? rawOps.length : undefined) ??
    existingSummary?.appliedOperations;

  const trackChangesApplied =
    typeof outputData?.trackChangesApplied === "boolean"
      ? outputData.trackChangesApplied
      : existingSummary?.trackChangesApplied;

  const overwroteNonEmptyCells =
    nonNegativeInt(outputData?.overwroteNonEmptyCells) ?? existingSummary?.overwroteNonEmptyCells;

  const formulaErrorCount = Array.isArray(outputData?.formulaErrors)
    ? outputData.formulaErrors.length
    : existingSummary?.formulaErrorCount;

  const layoutWarningCount = Array.isArray(outputData?.layoutWarnings)
    ? outputData.layoutWarnings.length
    : existingSummary?.layoutWarningCount;

  const readOnlyScript =
    typeof input?.readOnly === "boolean" ? input.readOnly : existingSummary?.readOnlyScript;

  // Build concise single-line detail string for timeline / task pane rows.
  let detail: string | undefined;
  if (appliedOperations !== undefined) {
    const parts: Array<string> = [
      `${appliedOperations} ${appliedOperations === 1 ? "edit" : "edits"}`,
    ];
    if (trackChangesApplied) parts.push("Track Changes");
    if (formulaErrorCount && formulaErrorCount > 0) {
      parts.push(`${formulaErrorCount} formula ${formulaErrorCount === 1 ? "error" : "errors"}`);
    }
    if (layoutWarningCount && layoutWarningCount > 0) {
      parts.push(
        `${layoutWarningCount} layout ${layoutWarningCount === 1 ? "warning" : "warnings"}`,
      );
    }
    detail = parts.join(" · ");
  } else if (operation === "word_read" && outputData) {
    const blockCount = Array.isArray(outputData.blocks) ? outputData.blocks.length : undefined;
    const totalMatches = nonNegativeInt(asRecord(outputData.search)?.totalMatches);
    const totalTables = nonNegativeInt(outputData.totalTables);
    if (totalMatches !== undefined) {
      detail = `${totalMatches} ${totalMatches === 1 ? "match" : "matches"}`;
    } else if (blockCount !== undefined && blockCount > 0) {
      detail = `${blockCount} ${blockCount === 1 ? "block" : "blocks"}`;
    } else if (totalTables !== undefined && outputData.mode === "outline") {
      const headingsCount = Array.isArray(outputData.headings) ? outputData.headings.length : 0;
      detail = `${headingsCount} headings · ${totalTables} tables`;
    }
  } else if (operation === "excel_read" && outputData) {
    const range = asRecord(outputData.range);
    const rowCount = nonNegativeInt(range?.rowCount);
    const colCount = nonNegativeInt(range?.columnCount);
    const totalMatches = nonNegativeInt(asRecord(outputData.search)?.totalMatches);
    if (totalMatches !== undefined) {
      detail = `${totalMatches} ${totalMatches === 1 ? "match" : "matches"}`;
    } else if (rowCount !== undefined && colCount !== undefined) {
      detail = `${rowCount}×${colCount}`;
    }
  } else if (operation === "ppt_read" && outputData) {
    const slideCount = nonNegativeInt(outputData.slideCount);
    if (slideCount !== undefined) {
      detail = `${slideCount} ${slideCount === 1 ? "slide" : "slides"}`;
    }
  } else if (operation === "word_review" || operation === "excel_review") {
    const action = nonEmptyString(outputData?.action ?? input?.action, 48);
    if (action) detail = action.replace(/_/g, " ");
  } else if (operation === "status" && outputData) {
    const hosts = Array.isArray(outputData.hosts) ? outputData.hosts.length : 0;
    detail = outputData.connected === true ? `${hosts} connected` : "not connected";
  }

  detail ??= existingSummary?.detail;

  const errorMessage =
    extractErrorMessage(unwrappedOutput, params.status) ?? existingSummary?.errorMessage;

  const resolvedTargetLabel = targetLabel ?? existingSummary?.targetLabel;
  const resolvedTargetNavigate = targetNavigate ?? existingSummary?.targetNavigate;

  return {
    operation,
    hostApp,
    kind,
    ...(documentTitle ? { documentTitle } : {}),
    ...(documentUrl ? { documentUrl } : {}),
    ...(resolvedTargetLabel !== undefined ? { targetLabel: resolvedTargetLabel } : {}),
    ...(resolvedTargetNavigate !== undefined ? { targetNavigate: resolvedTargetNavigate } : {}),
    ...(detail ? { detail } : {}),
    ...(appliedOperations !== undefined ? { appliedOperations } : {}),
    ...(trackChangesApplied !== undefined ? { trackChangesApplied } : {}),
    ...(overwroteNonEmptyCells !== undefined ? { overwroteNonEmptyCells } : {}),
    ...(formulaErrorCount !== undefined ? { formulaErrorCount } : {}),
    ...(layoutWarningCount !== undefined ? { layoutWarningCount } : {}),
    ...(readOnlyScript !== undefined ? { readOnlyScript } : {}),
    ...(steps && steps.length > 0
      ? { steps, ...(totalSteps !== undefined ? { totalSteps } : {}) }
      : existingSummary?.steps?.length
        ? {
            steps: existingSummary.steps,
            ...(existingSummary.totalSteps !== undefined
              ? { totalSteps: existingSummary.totalSteps }
              : {}),
          }
        : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

function readNavigationTarget(value: unknown): CompactOfficeNavigationTarget | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const label = nonEmptyString(rec.label, MAX_TEXT_SNIPPET);
  if (!label) return undefined;
  const sheetName = nonEmptyString(rec.sheetName, 64);
  const address = nonEmptyString(rec.address, 64);
  const namedRange = nonEmptyString(rec.namedRange, 64);
  const tableName = nonEmptyString(rec.tableName, 64);
  const paragraphIndex = nonNegativeInt(rec.paragraphIndex);
  const tableIndex = nonNegativeInt(rec.tableIndex);
  const rowIndex = nonNegativeInt(rec.rowIndex);
  const commentId = nonEmptyString(rec.commentId, 64);
  const headingText = nonEmptyString(rec.headingText, 64);
  const slideIndex = nonNegativeInt(rec.slideIndex);
  const shapeId = nonEmptyString(rec.shapeId, 64);
  return {
    label,
    ...(sheetName ? { sheetName } : {}),
    ...(address ? { address } : {}),
    ...(namedRange ? { namedRange } : {}),
    ...(tableName ? { tableName } : {}),
    ...(paragraphIndex !== undefined ? { paragraphIndex } : {}),
    ...(tableIndex !== undefined ? { tableIndex } : {}),
    ...(rowIndex !== undefined ? { rowIndex } : {}),
    ...(commentId ? { commentId } : {}),
    ...(headingText ? { headingText } : {}),
    ...(slideIndex !== undefined ? { slideIndex } : {}),
    ...(shapeId ? { shapeId } : {}),
  };
}

function readSteps(value: unknown): ReadonlyArray<CompactOfficeOperationStep> | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const steps: Array<CompactOfficeOperationStep> = [];
  for (const entry of value.slice(0, OFFICE_SUMMARY_MAX_STEPS)) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const op = nonEmptyString(rec.op, 48);
    const summary = nonEmptyString(rec.summary, MAX_STEP_SUMMARY);
    if (!op || !summary) continue;
    const targetLabel = nonEmptyString(rec.targetLabel, 64);
    const applied = typeof rec.applied === "boolean" ? rec.applied : undefined;
    const affectedCount = nonNegativeInt(rec.affectedCount);
    const textPreview = nonEmptyString(rec.textPreview, MAX_STEP_SUMMARY);
    const secondaryLabel = nonEmptyString(rec.secondaryLabel, 64);
    steps.push({
      op,
      summary,
      ...(targetLabel ? { targetLabel } : {}),
      ...(applied !== undefined ? { applied } : {}),
      ...(affectedCount !== undefined ? { affectedCount } : {}),
      ...(textPreview ? { textPreview } : {}),
      ...(secondaryLabel ? { secondaryLabel } : {}),
    });
  }
  return steps.length > 0 ? steps : undefined;
}

export function readOfficeSummaryFromToolOutput(output: unknown): CompactOfficeToolSummary | null {
  const root = asRecord(output);
  if (!root) return null;
  const raw = asRecord(root.officeSummary);
  if (!raw) return null;
  if (typeof raw.operation !== "string" || !VALID_OPERATIONS.has(raw.operation)) return null;
  if (typeof raw.hostApp !== "string" || !VALID_HOSTS.has(raw.hostApp)) return null;
  if (typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind)) return null;

  const documentTitle = nonEmptyString(raw.documentTitle, MAX_DOCUMENT_TITLE);
  const documentUrl = nonEmptyString(raw.documentUrl, MAX_DOCUMENT_URL);
  const targetLabel = nonEmptyString(raw.targetLabel, MAX_TEXT_SNIPPET);
  const targetNavigate = readNavigationTarget(raw.targetNavigate);
  const detail = nonEmptyString(raw.detail, MAX_TEXT_SNIPPET);
  const appliedOperations = nonNegativeInt(raw.appliedOperations);
  const trackChangesApplied =
    typeof raw.trackChangesApplied === "boolean" ? raw.trackChangesApplied : undefined;
  const overwroteNonEmptyCells = nonNegativeInt(raw.overwroteNonEmptyCells);
  const formulaErrorCount = nonNegativeInt(raw.formulaErrorCount);
  const layoutWarningCount = nonNegativeInt(raw.layoutWarningCount);
  const readOnlyScript = typeof raw.readOnlyScript === "boolean" ? raw.readOnlyScript : undefined;
  const steps = readSteps(raw.steps);
  const totalSteps = nonNegativeInt(raw.totalSteps);
  const errorMessage = nonEmptyString(raw.errorMessage, MAX_ERROR_SNIPPET);

  return {
    operation: raw.operation as OfficeAutomationOperation,
    hostApp: raw.hostApp as OfficeHostApp | "office",
    kind: raw.kind as CompactOfficeToolKind,
    ...(documentTitle ? { documentTitle } : {}),
    ...(documentUrl ? { documentUrl } : {}),
    ...(targetLabel ? { targetLabel } : {}),
    ...(targetNavigate ? { targetNavigate } : {}),
    ...(detail ? { detail } : {}),
    ...(appliedOperations !== undefined ? { appliedOperations } : {}),
    ...(trackChangesApplied !== undefined ? { trackChangesApplied } : {}),
    ...(overwroteNonEmptyCells !== undefined ? { overwroteNonEmptyCells } : {}),
    ...(formulaErrorCount !== undefined ? { formulaErrorCount } : {}),
    ...(layoutWarningCount !== undefined ? { layoutWarningCount } : {}),
    ...(readOnlyScript !== undefined ? { readOnlyScript } : {}),
    ...(steps ? { steps } : {}),
    ...(totalSteps !== undefined ? { totalSteps } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

export function resolveOfficeToolSummary(params: {
  readonly toolName: string | null | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly status?: string | undefined;
  readonly fallbackDocumentTitle?: string | undefined;
}): CompactOfficeToolSummary | null {
  const fromOutput = readOfficeSummaryFromToolOutput(params.output);
  if (fromOutput !== null) return fromOutput;
  return summarizeOfficeToolCall(params);
}

export function compactOfficeSummaryForWire(
  summary: CompactOfficeToolSummary,
  maxBytes = DEFAULT_MAX_SUMMARY_BYTES,
): CompactOfficeToolSummary {
  const fits = (candidate: CompactOfficeToolSummary) =>
    textEncoder.encode(JSON.stringify(candidate)).byteLength <= maxBytes;

  if (fits(summary)) return summary;

  // Trim steps progressively if needed before dropping them completely.
  if (summary.steps && summary.steps.length > 0) {
    for (let count = Math.min(summary.steps.length, 6); count >= 1; count -= 2) {
      const reduced: CompactOfficeToolSummary = {
        ...summary,
        steps: summary.steps.slice(0, count),
      };
      if (fits(reduced)) return reduced;
    }
    const { steps: _steps, ...withoutSteps } = summary;
    if (fits(withoutSteps)) return withoutSteps;
    const { documentUrl: _url, ...minimal } = withoutSteps;
    return minimal;
  }

  const { documentUrl: _url, ...withoutUrl } = summary;
  return withoutUrl;
}

export interface OfficeDedupTurnItemInput {
  readonly id: string;
  readonly runId: string | null | undefined;
  readonly toolName: string | null | undefined;
  readonly origin?: "provider" | "broker" | undefined;
  readonly status?: string | undefined;
  readonly output?: unknown;
}

/**
 * Suppresses redundant provider-reported Office items when broker-authoritative items exist for
 * `(runId, operation)`, while preserving legacy threads and pre-broker validation failures.
 */
export function suppressedProviderOfficeTurnItemIds(
  items: ReadonlyArray<OfficeDedupTurnItemInput>,
): ReadonlySet<string> {
  const brokerOpsByRun = new Map<string, Set<OfficeAutomationOperation>>();
  const brokerFailedOpsByRun = new Map<string, Set<OfficeAutomationOperation>>();

  for (const item of items) {
    if (item.origin !== "broker") continue;
    const op = officeOperationFromToolName(item.toolName);
    if (op === null || op === "status") continue;
    const runKey = item.runId ?? "__runless__";
    let ops = brokerOpsByRun.get(runKey);
    if (!ops) {
      ops = new Set();
      brokerOpsByRun.set(runKey, ops);
    }
    ops.add(op);
    if (item.status === "failed" || item.status === "cancelled" || item.status === "interrupted") {
      let failedOps = brokerFailedOpsByRun.get(runKey);
      if (!failedOps) {
        failedOps = new Set();
        brokerFailedOpsByRun.set(runKey, failedOps);
      }
      failedOps.add(op);
    }
  }

  if (brokerOpsByRun.size === 0) return new Set();

  const suppressed = new Set<string>();
  for (const item of items) {
    if (item.origin === "broker") continue;
    const op = officeOperationFromToolName(item.toolName);
    if (op === null || op === "status") continue;
    const runKey = item.runId ?? "__runless__";
    const brokerOps = brokerOpsByRun.get(runKey);
    if (!brokerOps || !brokerOps.has(op)) continue;

    const providerFailed = item.status === "failed" || unwrapMcpJsonPayload(item.output).failed;
    if (providerFailed && !brokerFailedOpsByRun.get(runKey)?.has(op)) {
      continue;
    }
    suppressed.add(item.id);
  }
  return suppressed;
}

export interface OfficeToolChangeItemInput {
  readonly id: string;
  readonly runId: string | null | undefined;
  readonly toolName: string;
  readonly origin?: "provider" | "broker" | undefined;
  readonly officeRequestId?: string | undefined;
  readonly sourceThreadId?: string | undefined;
  readonly sourceItemId?: string | undefined;
  readonly revision?: string | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly status?: string | undefined;
}

export interface RunOfficeDocumentOperation {
  readonly id: string;
  readonly operation: OfficeAutomationOperation;
  readonly toolName?: string;
  readonly officeRequestId?: string;
  readonly sourceThreadId?: string;
  readonly sourceItemId?: string;
  readonly revision?: string;
  readonly targetLabel?: string;
  readonly detail?: string;
  readonly appliedOperations?: number;
  readonly trackChangesApplied?: boolean;
  readonly formulaErrorCount?: number;
  readonly layoutWarningCount?: number;
  readonly steps?: ReadonlyArray<CompactOfficeOperationStep>;
  readonly totalSteps?: number;
  readonly status?: string;
  readonly errorMessage?: string;
}

export interface RunOfficeDocumentChange {
  readonly key: string;
  readonly hostApp: OfficeHostApp | "office";
  readonly documentTitle: string;
  readonly documentUrl?: string;
  readonly workspaceRelativePath?: string;
  readonly editCount: number;
  readonly trackChangesApplied: boolean;
  readonly formulaErrorCount: number;
  readonly layoutWarningCount: number;
  readonly operations: ReadonlyArray<RunOfficeDocumentOperation>;
}

export function isHttpDocumentUrl(documentUrl: string | null | undefined): documentUrl is string {
  const trimmed = documentUrl?.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function officeHostBadgeLabel(
  hostApp: OfficeHostApp | "office",
  documentTitle?: string | null,
): string {
  if (documentTitle) {
    const dot = documentTitle.lastIndexOf(".");
    if (dot > 0 && dot < documentTitle.length - 1) {
      const ext = documentTitle.slice(dot + 1).toLowerCase();
      if (ext === "docx" || ext === "doc") return ext.toUpperCase();
      if (ext === "xlsx" || ext === "xls" || ext === "xlsm" || ext === "csv") {
        return ext.toUpperCase();
      }
      if (ext === "pptx" || ext === "ppt" || ext === "pptm") return ext.toUpperCase();
    }
  }
  switch (hostApp) {
    case "word":
      return "WORD";
    case "excel":
      return "EXCEL";
    case "powerpoint":
      return "PPT";
    default:
      return "OFFICE";
  }
}

const GENERIC_OFFICE_TITLES = new Set([
  "word document",
  "excel workbook",
  "powerpoint presentation",
  "office document",
  "untitled document",
  "untitled",
  "document",
]);

export function isGenericOfficeDocumentTitle(title: string | null | undefined): boolean {
  if (!title) return true;
  const trimmed = title.normalize("NFC").trim().toLowerCase();
  return trimmed.length === 0 || GENERIC_OFFICE_TITLES.has(trimmed);
}

function isGenericOfficeTitle(title: string | null | undefined): boolean {
  return isGenericOfficeDocumentTitle(title);
}

function officeExtensionsForHost(
  hostApp: OfficeHostApp | "office" | undefined,
): ReadonlySet<string> {
  switch (hostApp) {
    case "word":
      return new Set(["docx", "doc"]);
    case "excel":
      return new Set(["xlsx", "xls", "xlsm", "csv"]);
    case "powerpoint":
      return new Set(["pptx", "ppt", "pptm"]);
    default:
      return new Set(["docx", "doc", "xlsx", "xls", "xlsm", "csv", "pptx", "ppt", "pptm"]);
  }
}

/**
 * Build a search query for `projects.searchEntries` to locate an Office document
 * inside the active workspace when `documentUrl` is absent or non-local.
 */
export function officeWorkspaceLookupQuery(input: {
  readonly title?: string | null | undefined;
  readonly hostApp?: OfficeHostApp | "office" | undefined;
}): string | null {
  const title = input.title?.normalize("NFC").trim();
  if (title && !isGenericOfficeDocumentTitle(title)) {
    const stem = title.replace(/\.(?:docx?|xlsx?|xlsm|csv|pptx?|pptm)$/i, "").trim();
    const query = (stem || title).slice(0, 128).trim();
    return query.length > 0 ? query : null;
  }
  switch (input.hostApp) {
    case "word":
      return ".docx";
    case "excel":
      return ".xlsx";
    case "powerpoint":
      return ".pptx";
    default:
      return null;
  }
}

/**
 * Resolve a unique matching workspace entry for an Office document.
 * Matches exact NFC filename first, then exact NFC stem + matching host extension.
 * For generic titles (e.g. legacy "Word document" with no URL), only matches when the
 * workspace search was not truncated and contains strictly one matching Office file.
 */
export function matchWorkspaceEntryForOfficeDocument(
  entries: ReadonlyArray<{ readonly path: string; readonly kind: "file" | "directory" }>,
  input: {
    readonly title?: string | null | undefined;
    readonly hostApp?: OfficeHostApp | "office" | undefined;
    readonly truncated?: boolean | undefined;
  },
): string | null {
  const allowedExts = officeExtensionsForHost(input.hostApp);
  const candidates = entries.filter((entry) => {
    if (entry.kind !== "file") return false;
    const base = entry.path.split("/").at(-1) ?? entry.path;
    const dot = base.lastIndexOf(".");
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
    return allowedExts.has(ext);
  });
  if (candidates.length === 0) return null;

  const rawTitle = input.title?.normalize("NFC").trim();
  if (rawTitle && !isGenericOfficeDocumentTitle(rawTitle)) {
    const lowerTitle = rawTitle.toLowerCase();
    const exactMatches = candidates.filter((entry) => {
      const base = (entry.path.split("/").at(-1) ?? entry.path)
        .normalize("NFC")
        .trim()
        .toLowerCase();
      return base === lowerTitle;
    });
    if (exactMatches.length === 1) return exactMatches[0]!.path;

    const targetStem = stripOfficeExtensionForMatch(rawTitle);
    if (targetStem.length > 0) {
      const stemMatches = candidates.filter((entry) => {
        const base = entry.path.split("/").at(-1) ?? entry.path;
        return stripOfficeExtensionForMatch(base) === targetStem;
      });
      if (stemMatches.length === 1) return stemMatches[0]!.path;
    }

    const looseStem = normalizeOfficeStemForLooseMatch(rawTitle);
    if (looseStem.length > 0) {
      const looseMatches = candidates.filter((entry) => {
        const base = entry.path.split("/").at(-1) ?? entry.path;
        return normalizeOfficeStemForLooseMatch(base) === looseStem;
      });
      if (looseMatches.length === 1) return looseMatches[0]!.path;
    }
    return null;
  }

  if (input.truncated === false && candidates.length === 1) {
    return candidates[0]!.path;
  }
  return null;
}

function hasOfficeExtension(title: string | undefined): boolean {
  if (!title) return false;
  return /\.(?:docx?|xlsx?|xlsm|csv|pptx?|pptm)$/i.test(title.trim());
}

function preferFilenameTitle(
  urlDerivedTitle: string | undefined,
  explicitTitle: string | undefined,
): string | undefined {
  if (urlDerivedTitle && hasOfficeExtension(urlDerivedTitle)) {
    return urlDerivedTitle;
  }
  if (explicitTitle && !isGenericOfficeTitle(explicitTitle)) {
    return explicitTitle;
  }
  return urlDerivedTitle ?? explicitTitle;
}

function parseHostApp(value: unknown): OfficeHostApp | null {
  return value === "word" || value === "excel" || value === "powerpoint" ? value : null;
}

function harvestOfficeDocumentsFromSummaries(
  items: ReadonlyArray<OfficeToolChangeItemInput>,
  summaries: ReadonlyArray<CompactOfficeToolSummary | null>,
): ReadonlyArray<ThreadOfficeDocument> {
  let harvested: ReadonlyArray<ThreadOfficeDocument> = [];
  const addCandidate = (candidate: {
    readonly hostApp: OfficeHostApp;
    readonly documentTitle?: string | undefined;
    readonly documentUrl?: string | undefined;
  }) => {
    const title = preferFilenameTitle(
      extractDocumentTitleFromUrl(candidate.documentUrl),
      candidate.documentTitle,
    );
    if (!title || isGenericOfficeTitle(title)) return;
    const next = upsertThreadOfficeDocument(harvested, {
      hostApp: candidate.hostApp,
      documentTitle: title,
      documentUrl: candidate.documentUrl ?? null,
      workspaceRelativePath: null,
      lastActiveAt: "",
    });
    harvested = next.documents;
  };

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const summary = summaries[i] ?? null;
    const summaryHost = parseHostApp(summary?.hostApp);
    if (summary && summaryHost !== null) {
      addCandidate({
        hostApp: summaryHost,
        documentTitle: summary.documentTitle,
        documentUrl: summary.documentUrl,
      });
    }
    const outputData = unwrapMcpJsonPayload(item.output).data;
    if (outputData && Array.isArray(outputData.hosts)) {
      for (const entry of outputData.hosts) {
        const rec = asRecord(entry);
        const entryHost = parseHostApp(rec?.hostApp);
        if (!entryHost) continue;
        addCandidate({
          hostApp: entryHost,
          documentTitle: nonEmptyString(rec?.documentTitle, MAX_DOCUMENT_TITLE),
          documentUrl: nonEmptyString(rec?.documentUrl, MAX_DOCUMENT_URL),
        });
      }
    }
  }
  return harvested;
}

function mergeKnownOfficeDocuments(
  threadOfficeDocuments: ReadonlyArray<ThreadOfficeDocument> | undefined,
  harvestedDocuments: ReadonlyArray<ThreadOfficeDocument>,
): ReadonlyArray<ThreadOfficeDocument> {
  if (harvestedDocuments.length === 0) return threadOfficeDocuments ?? [];
  let merged: ReadonlyArray<ThreadOfficeDocument> = harvestedDocuments;
  for (const doc of [...(threadOfficeDocuments ?? [])].reverse()) {
    const next = upsertThreadOfficeDocument(merged, doc);
    merged = next.documents;
  }
  return merged;
}

function defaultDocumentTitleForHost(hostApp: OfficeHostApp | "office"): string {
  switch (hostApp) {
    case "word":
      return "Word document";
    case "excel":
      return "Excel workbook";
    case "powerpoint":
      return "PowerPoint presentation";
    default:
      return "Office document";
  }
}

function matchBoundOfficeDocument(
  summary: CompactOfficeToolSummary,
  threadOfficeDocuments: ReadonlyArray<ThreadOfficeDocument> | undefined,
): ThreadOfficeDocument | undefined {
  if (!threadOfficeDocuments || threadOfficeDocuments.length === 0) return undefined;
  const hostFilter: OfficeHostApp | null =
    summary.hostApp === "word" || summary.hostApp === "excel" || summary.hostApp === "powerpoint"
      ? summary.hostApp
      : null;

  const hasLocation = (doc: ThreadOfficeDocument): boolean =>
    Boolean(doc.workspaceRelativePath || doc.documentUrl);

  if (summary.documentUrl || summary.documentTitle) {
    const matches = threadOfficeDocuments.filter((doc) =>
      officeDocumentsMatch(doc, {
        hostApp: hostFilter ?? doc.hostApp,
        documentTitle: summary.documentTitle ?? doc.documentTitle,
        documentUrl: summary.documentUrl ?? null,
      }),
    );
    const exactWithLocation = matches.find(hasLocation);
    if (exactWithLocation) return exactWithLocation;
    if (matches.length > 0) return matches[0];
  }

  if (hostFilter !== null) {
    const sameHostWithLocation = threadOfficeDocuments.find(
      (doc) => doc.hostApp === hostFilter && hasLocation(doc),
    );
    if (sameHostWithLocation) return sameHostWithLocation;
    const sameHost = threadOfficeDocuments.find((doc) => doc.hostApp === hostFilter);
    if (sameHost) return sameHost;
  }

  return threadOfficeDocuments.length === 1 ? threadOfficeDocuments[0] : undefined;
}

export function deriveRunOfficeChangesByRunId(
  items: ReadonlyArray<OfficeToolChangeItemInput>,
  threadOfficeDocuments?: ReadonlyArray<ThreadOfficeDocument>,
): ReadonlyMap<string, ReadonlyArray<RunOfficeDocumentChange>> {
  type MutableBucket = {
    key: string;
    hostApp: OfficeHostApp | "office";
    documentTitle: string;
    documentUrl?: string;
    workspaceRelativePath?: string;
    editCount: number;
    trackChangesApplied: boolean;
    formulaErrorCount: number;
    layoutWarningCount: number;
    operations: Array<RunOfficeDocumentOperation>;
  };

  const suppressedIds = suppressedProviderOfficeTurnItemIds(items);
  const resolvedSummaries = items.map((item) =>
    resolveOfficeToolSummary({
      toolName: item.toolName,
      input: item.input,
      output: item.output,
      status: item.status,
    }),
  );
  const knownDocuments = mergeKnownOfficeDocuments(
    threadOfficeDocuments,
    harvestOfficeDocumentsFromSummaries(items, resolvedSummaries),
  );
  const bucketsByRunId = new Map<string, Map<string, MutableBucket>>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (suppressedIds.has(item.id)) continue;
    const runId = item.runId;
    if (!runId) continue;

    const summary = resolvedSummaries[i] ?? null;
    if (!summary || !isOfficeMutationSummary(summary)) continue;

    // Skip failed / declined / interrupted attempts that applied zero edits.
    const appliedPositive = (summary.appliedOperations ?? 0) > 0;
    if (
      (item.status === "failed" ||
        item.status === "declined" ||
        item.status === "interrupted" ||
        summary.errorMessage !== undefined) &&
      !appliedPositive
    ) {
      continue;
    }

    const matchedDoc = matchBoundOfficeDocument(summary, knownDocuments);
    const hostApp: OfficeHostApp | "office" =
      summary.hostApp !== "office" ? summary.hostApp : (matchedDoc?.hostApp ?? "office");
    const documentUrl = summary.documentUrl ?? matchedDoc?.documentUrl ?? undefined;
    const urlTitle = extractDocumentTitleFromUrl(documentUrl);
    const matchedTitle =
      matchedDoc?.documentTitle && !isGenericOfficeTitle(matchedDoc.documentTitle)
        ? matchedDoc.documentTitle
        : undefined;
    const summaryTitle =
      summary.documentTitle && !isGenericOfficeTitle(summary.documentTitle)
        ? summary.documentTitle
        : undefined;
    const documentTitle =
      preferFilenameTitle(urlTitle, summaryTitle ?? matchedTitle) ??
      matchedTitle ??
      summaryTitle ??
      defaultDocumentTitleForHost(hostApp);
    const workspaceRelativePath = matchedDoc?.workspaceRelativePath ?? undefined;

    const key =
      hostApp === "word" || hostApp === "excel" || hostApp === "powerpoint"
        ? normalizeDocumentIdentityKey({ hostApp, documentTitle, documentUrl })
        : `office:${normalizeDocumentUrlForMatch(documentUrl) ?? documentTitle.trim().toLowerCase()}`;

    let runBuckets = bucketsByRunId.get(runId);
    if (!runBuckets) {
      runBuckets = new Map();
      bucketsByRunId.set(runId, runBuckets);
    }

    let bucket = runBuckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        hostApp,
        documentTitle,
        ...(documentUrl ? { documentUrl } : {}),
        ...(workspaceRelativePath ? { workspaceRelativePath } : {}),
        editCount: 0,
        trackChangesApplied: false,
        formulaErrorCount: 0,
        layoutWarningCount: 0,
        operations: [],
      };
      runBuckets.set(key, bucket);
    } else {
      if (!bucket.documentUrl && documentUrl) bucket.documentUrl = documentUrl;
      if (!bucket.workspaceRelativePath && workspaceRelativePath) {
        bucket.workspaceRelativePath = workspaceRelativePath;
      }
    }

    bucket.editCount += summary.appliedOperations ?? summary.totalSteps ?? 1;
    if (summary.trackChangesApplied) bucket.trackChangesApplied = true;
    bucket.formulaErrorCount += summary.formulaErrorCount ?? 0;
    bucket.layoutWarningCount += summary.layoutWarningCount ?? 0;

    bucket.operations.push({
      id: item.id,
      operation: summary.operation,
      toolName: item.toolName,
      ...(item.origin ? { origin: item.origin } : {}),
      ...(item.officeRequestId ? { officeRequestId: item.officeRequestId } : {}),
      ...(item.sourceThreadId ? { sourceThreadId: item.sourceThreadId } : {}),
      ...(item.sourceItemId ? { sourceItemId: item.sourceItemId } : {}),
      ...(item.revision ? { revision: item.revision } : {}),
      ...(summary.targetLabel ? { targetLabel: summary.targetLabel } : {}),
      ...(summary.detail ? { detail: summary.detail } : {}),
      ...(summary.appliedOperations !== undefined
        ? { appliedOperations: summary.appliedOperations }
        : {}),
      ...(summary.trackChangesApplied !== undefined
        ? { trackChangesApplied: summary.trackChangesApplied }
        : {}),
      ...(summary.formulaErrorCount !== undefined
        ? { formulaErrorCount: summary.formulaErrorCount }
        : {}),
      ...(summary.layoutWarningCount !== undefined
        ? { layoutWarningCount: summary.layoutWarningCount }
        : {}),
      ...(summary.steps ? { steps: summary.steps } : {}),
      ...(summary.totalSteps !== undefined ? { totalSteps: summary.totalSteps } : {}),
      ...(item.status ? { status: item.status } : {}),
      ...(summary.errorMessage ? { errorMessage: summary.errorMessage } : {}),
    });
  }

  const result = new Map<string, ReadonlyArray<RunOfficeDocumentChange>>();
  for (const [runId, runBuckets] of bucketsByRunId.entries()) {
    result.set(runId, [...runBuckets.values()]);
  }
  return result;
}

export function deriveThreadOfficeChanges(
  items: ReadonlyArray<OfficeToolChangeItemInput>,
  threadOfficeDocuments?: ReadonlyArray<ThreadOfficeDocument>,
): ReadonlyArray<RunOfficeDocumentChange> {
  const byRun = deriveRunOfficeChangesByRunId(items, threadOfficeDocuments);
  if (byRun.size === 0) return [];

  type MutableThreadBucket = {
    key: string;
    hostApp: OfficeHostApp | "office";
    documentTitle: string;
    documentUrl?: string;
    workspaceRelativePath?: string;
    editCount: number;
    trackChangesApplied: boolean;
    formulaErrorCount: number;
    layoutWarningCount: number;
    operations: Array<RunOfficeDocumentOperation>;
  };

  const merged = new Map<string, MutableThreadBucket>();
  const order: Array<string> = [];

  for (const runChanges of byRun.values()) {
    for (const change of runChanges) {
      let bucket = merged.get(change.key);
      if (!bucket) {
        bucket = {
          key: change.key,
          hostApp: change.hostApp,
          documentTitle: change.documentTitle,
          ...(change.documentUrl ? { documentUrl: change.documentUrl } : {}),
          ...(change.workspaceRelativePath
            ? { workspaceRelativePath: change.workspaceRelativePath }
            : {}),
          editCount: 0,
          trackChangesApplied: false,
          formulaErrorCount: 0,
          layoutWarningCount: 0,
          operations: [],
        };
        merged.set(change.key, bucket);
        order.push(change.key);
      } else {
        if (!bucket.documentUrl && change.documentUrl) bucket.documentUrl = change.documentUrl;
        if (!bucket.workspaceRelativePath && change.workspaceRelativePath) {
          bucket.workspaceRelativePath = change.workspaceRelativePath;
        }
        const existingIndex = order.indexOf(change.key);
        if (existingIndex !== -1) {
          order.splice(existingIndex, 1);
          order.push(change.key);
        }
      }
      bucket.editCount += change.editCount;
      if (change.trackChangesApplied) bucket.trackChangesApplied = true;
      bucket.formulaErrorCount += change.formulaErrorCount;
      bucket.layoutWarningCount += change.layoutWarningCount;
      bucket.operations.push(...change.operations);
    }
  }

  // Most recently edited document first.
  const result: Array<RunOfficeDocumentChange> = [];
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const bucket = merged.get(order[i]!);
    if (bucket) result.push(bucket);
  }
  return result;
}

function stepsEqual(
  left: ReadonlyArray<CompactOfficeOperationStep> | undefined,
  right: ReadonlyArray<CompactOfficeOperationStep> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.op !== b.op ||
      a.summary !== b.summary ||
      a.targetLabel !== b.targetLabel ||
      a.applied !== b.applied ||
      a.affectedCount !== b.affectedCount ||
      a.textPreview !== b.textPreview ||
      a.secondaryLabel !== b.secondaryLabel
    ) {
      return false;
    }
  }
  return true;
}

export function runOfficeDocumentChangesEqual(
  left: ReadonlyArray<RunOfficeDocumentChange> | undefined,
  right: ReadonlyArray<RunOfficeDocumentChange> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.key !== b.key ||
      a.hostApp !== b.hostApp ||
      a.documentTitle !== b.documentTitle ||
      a.documentUrl !== b.documentUrl ||
      a.workspaceRelativePath !== b.workspaceRelativePath ||
      a.editCount !== b.editCount ||
      a.trackChangesApplied !== b.trackChangesApplied ||
      a.formulaErrorCount !== b.formulaErrorCount ||
      a.layoutWarningCount !== b.layoutWarningCount ||
      a.operations.length !== b.operations.length
    ) {
      return false;
    }
    for (let j = 0; j < a.operations.length; j += 1) {
      const opA = a.operations[j]!;
      const opB = b.operations[j]!;
      if (
        opA.id !== opB.id ||
        opA.operation !== opB.operation ||
        opA.toolName !== opB.toolName ||
        opA.officeRequestId !== opB.officeRequestId ||
        opA.sourceThreadId !== opB.sourceThreadId ||
        opA.sourceItemId !== opB.sourceItemId ||
        opA.revision !== opB.revision ||
        opA.targetLabel !== opB.targetLabel ||
        opA.detail !== opB.detail ||
        opA.appliedOperations !== opB.appliedOperations ||
        opA.trackChangesApplied !== opB.trackChangesApplied ||
        opA.formulaErrorCount !== opB.formulaErrorCount ||
        opA.layoutWarningCount !== opB.layoutWarningCount ||
        opA.totalSteps !== opB.totalSteps ||
        opA.status !== opB.status ||
        opA.errorMessage !== opB.errorMessage ||
        !stepsEqual(opA.steps, opB.steps)
      ) {
        return false;
      }
    }
  }
  return true;
}
