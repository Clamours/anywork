import type { OfficeHostApp } from "@t3tools/contracts";

import { filePreviewKind, type FilePreviewKind } from "./filePreview.ts";
import { isHostPath } from "./path.ts";
import {
  isGenericOfficeDocumentTitle,
  matchWorkspaceEntryForOfficeDocument,
  normalizeLocalDocumentPath,
  resolveWorkspaceRelativePathFromLocalPath,
  type RunOfficeDocumentChange,
} from "./officeToolSummary.ts";

export const PRESENT_FILES_TOOL_NAME = "present_files";
export const PRESENT_FILES_MAX_ITEMS = 20;

export type DeliverableCategory = "documents" | "slides" | "spreadsheets" | "pdfs" | "images";

export type DeliverableHostKind = "word" | "excel" | "powerpoint" | "pdf" | "office" | "document";

export interface PresentedDeliverableFile {
  readonly path: string;
  readonly relativePath: string;
  readonly isWorkspaceFile?: boolean | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly extension: string;
  readonly category: DeliverableCategory;
  readonly hostKind: DeliverableHostKind;
  readonly sizeBytes: number;
}

export interface RunDeliverableItem {
  readonly key: string;
  readonly source: "office" | "workspace";
  readonly title: string;
  readonly description?: string | undefined;
  readonly extension: string;
  readonly category: DeliverableCategory;
  readonly hostKind: DeliverableHostKind;
  readonly hostApp?: OfficeHostApp | "office" | undefined;
  readonly workspaceRelativePath?: string | undefined;
  readonly documentUrl?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly presented?: boolean | undefined;
  readonly editCount?: number | undefined;
  readonly trackChangesApplied?: boolean | undefined;
  readonly formulaErrorCount?: number | undefined;
  readonly layoutWarningCount?: number | undefined;
  readonly officeChange?: RunOfficeDocumentChange | undefined;
}

const DOCUMENT_EXTENSIONS = new Set(["docx", "doc", "odt", "rtf", "md", "mdx", "markdown", "txt"]);
const SLIDE_EXTENSIONS = new Set(["pptx", "ppt", "pptm", "odp", "key"]);
const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "xls", "xlsm", "ods", "csv", "tsv"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "heic", "avif"]);

const RICH_DOCUMENT_DELIVERABLE_EXTENSIONS = new Set([
  "docx",
  "doc",
  "odt",
  "rtf",
  "pptx",
  "ppt",
  "pptm",
  "odp",
  "key",
  "xlsx",
  "xls",
  "xlsm",
  "ods",
  "pdf",
]);

export function deliverableFileNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

export function deliverableExtensionOf(filePath: string): string {
  const fileName = deliverableFileNameOf(filePath);
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0) return "";
  return fileName.slice(dotIndex + 1).toLowerCase();
}

export function classifyDeliverableCategory(
  filePath: string,
  previewKind?: FilePreviewKind,
): DeliverableCategory | null {
  const ext = deliverableExtensionOf(filePath);
  if (ext === "pdf" || previewKind === "pdf") return "pdfs";
  if (SLIDE_EXTENSIONS.has(ext) || previewKind === "pptx" || previewKind === "odp") {
    return "slides";
  }
  if (SPREADSHEET_EXTENSIONS.has(ext) || previewKind === "xlsx" || previewKind === "ods") {
    return "spreadsheets";
  }
  if (
    DOCUMENT_EXTENSIONS.has(ext) ||
    previewKind === "docx" ||
    previewKind === "odt" ||
    previewKind === "rtf" ||
    previewKind === "markdown"
  ) {
    return "documents";
  }
  if (IMAGE_EXTENSIONS.has(ext) || previewKind === "image") {
    return "images";
  }
  return null;
}

/**
 * Rich binary document deliverables (Word, PowerPoint, Excel, PDF) that render as
 * unified deliverable cards in the chat timeline rather than code diff rows.
 */
export function isRichDocumentDeliverablePath(filePath: string): boolean {
  return RICH_DOCUMENT_DELIVERABLE_EXTENSIONS.has(deliverableExtensionOf(filePath));
}

export function deliverableCategoryForHostApp(
  hostApp: OfficeHostApp | "office" | undefined,
): DeliverableCategory {
  switch (hostApp) {
    case "powerpoint":
      return "slides";
    case "excel":
      return "spreadsheets";
    case "word":
    case "office":
    default:
      return "documents";
  }
}

function deliverableHostKindFor(input: {
  readonly hostApp?: OfficeHostApp | "office" | undefined;
  readonly path?: string | null | undefined;
  readonly title?: string | null | undefined;
}): DeliverableHostKind {
  if (input.hostApp === "word" || input.hostApp === "excel" || input.hostApp === "powerpoint") {
    return input.hostApp;
  }
  const sample = input.path ?? input.title ?? "";
  const ext = deliverableExtensionOf(sample);
  if (ext === "pdf") return "pdf";
  if (ext === "docx" || ext === "doc" || ext === "odt" || ext === "rtf") return "word";
  if (ext === "xlsx" || ext === "xls" || ext === "xlsm" || ext === "ods" || ext === "csv") {
    return "excel";
  }
  if (ext === "pptx" || ext === "ppt" || ext === "pptm" || ext === "odp" || ext === "key") {
    return "powerpoint";
  }
  return input.hostApp === "office" ? "office" : "document";
}

export function deliverableHostKindForPath(filePath: string): DeliverableHostKind {
  return deliverableHostKindFor({ path: filePath, title: deliverableFileNameOf(filePath) });
}

function normalizeRelativePathKey(relativePath: string): string {
  return relativePath.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

const VALID_DELIVERABLE_CATEGORIES: ReadonlySet<string> = new Set<DeliverableCategory>([
  "documents",
  "slides",
  "spreadsheets",
  "pdfs",
  "images",
]);

const VALID_DELIVERABLE_HOST_KINDS: ReadonlySet<string> = new Set<DeliverableHostKind>([
  "word",
  "excel",
  "powerpoint",
  "pdf",
  "office",
  "document",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function tryParseJson(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

export function isPresentFilesToolName(toolName: string | null | undefined): boolean {
  if (!toolName) return false;
  const trimmed = toolName.trim().toLowerCase();
  if (trimmed === PRESENT_FILES_TOOL_NAME) return true;
  if (
    trimmed.endsWith(`__${PRESENT_FILES_TOOL_NAME}`) ||
    trimmed.endsWith(`/${PRESENT_FILES_TOOL_NAME}`) ||
    trimmed.endsWith(`:${PRESENT_FILES_TOOL_NAME}`) ||
    trimmed.endsWith(`.${PRESENT_FILES_TOOL_NAME}`) ||
    trimmed.endsWith(`-${PRESENT_FILES_TOOL_NAME}`)
  ) {
    return true;
  }
  return /^(?:mcp[-_]{1,2})?t3[-_ ]?(?:code|work)[-_.:/ ]{1,3}present_files$/i.test(trimmed);
}

function extractPresentedFilesArray(value: unknown): ReadonlyArray<unknown> | undefined {
  if (typeof value === "string") {
    return extractPresentedFilesArray(tryParseJson(value));
  }
  const record = asRecord(value);
  if (!record) return undefined;
  if (Array.isArray(record.files)) return record.files;
  if (record.structuredContent !== undefined) {
    const nested = extractPresentedFilesArray(record.structuredContent);
    if (nested !== undefined) return nested;
  }
  if (record.result !== undefined) {
    const nested = extractPresentedFilesArray(record.result);
    if (nested !== undefined) return nested;
  }
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      const block = asRecord(part);
      if (block?.type === "text" && typeof block.text === "string") {
        const nested = extractPresentedFilesArray(block.text);
        if (nested !== undefined) return nested;
      }
    }
  }
  return undefined;
}

/**
 * Extracts validated `present_files` tool deliverables from any provider's serialized MCP output.
 */
export function extractPresentedDeliverablesFromToolOutput(
  output: unknown,
): ReadonlyArray<PresentedDeliverableFile> {
  const rawFiles = extractPresentedFilesArray(output);
  if (!rawFiles || rawFiles.length === 0) return [];
  const seen = new Set<string>();
  const results: Array<PresentedDeliverableFile> = [];
  for (const entry of rawFiles) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const rawRelativePath = typeof rec.relativePath === "string" ? rec.relativePath.trim() : "";
    const filePath = typeof rec.path === "string" ? rec.path.trim() : rawRelativePath;
    const relativePath = rawRelativePath || filePath;
    if (!relativePath || !filePath) continue;
    const isWorkspaceFile =
      typeof rec.isWorkspaceFile === "boolean" ? rec.isWorkspaceFile : !isHostPath(relativePath);
    const key = normalizeRelativePathKey(isWorkspaceFile ? relativePath : filePath);
    if (seen.has(key)) continue;
    seen.add(key);

    const title =
      typeof rec.title === "string" && rec.title.trim().length > 0
        ? rec.title.trim()
        : deliverableFileNameOf(relativePath);
    const description =
      typeof rec.description === "string" && rec.description.trim().length > 0
        ? rec.description.trim()
        : undefined;
    const extension =
      typeof rec.extension === "string" && rec.extension.trim().length > 0
        ? rec.extension.trim().toUpperCase()
        : deliverableExtensionOf(relativePath).toUpperCase();
    const category: DeliverableCategory =
      typeof rec.category === "string" && VALID_DELIVERABLE_CATEGORIES.has(rec.category)
        ? (rec.category as DeliverableCategory)
        : (classifyDeliverableCategory(relativePath, filePreviewKind({ name: relativePath })) ??
          "documents");
    const hostKind: DeliverableHostKind =
      typeof rec.hostKind === "string" && VALID_DELIVERABLE_HOST_KINDS.has(rec.hostKind)
        ? (rec.hostKind as DeliverableHostKind)
        : deliverableHostKindFor({ path: relativePath, title });
    const sizeBytes =
      typeof rec.sizeBytes === "number" && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
        ? Math.trunc(rec.sizeBytes)
        : 0;

    results.push({
      path: filePath,
      relativePath,
      isWorkspaceFile,
      title,
      ...(description === undefined ? {} : { description }),
      extension,
      category,
      hostKind,
      sizeBytes,
    });
  }
  return results;
}

export function presentedDeliverablesEqual(
  left: ReadonlyArray<PresentedDeliverableFile> | undefined,
  right: ReadonlyArray<PresentedDeliverableFile> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.path !== b.path ||
      a.relativePath !== b.relativePath ||
      a.isWorkspaceFile !== b.isWorkspaceFile ||
      a.title !== b.title ||
      a.description !== b.description ||
      a.extension !== b.extension ||
      a.category !== b.category ||
      a.hostKind !== b.hostKind ||
      a.sizeBytes !== b.sizeBytes
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Merge live Office changes, explicitly presented files (`present_files`), and
 * workspace checkpoint/snapshot rich-document deliverables into one deduplicated
 * list, leaving non-deliverable files in `remainingFiles`.
 */
export function deriveRunDeliverables<TFile extends { readonly path: string }>(input: {
  readonly officeChanges?: ReadonlyArray<RunOfficeDocumentChange> | undefined;
  readonly presentedFiles?: ReadonlyArray<PresentedDeliverableFile> | undefined;
  readonly files?: ReadonlyArray<TFile> | undefined;
  readonly workspaceRoot?: string | undefined;
}): {
  readonly deliverables: ReadonlyArray<RunDeliverableItem>;
  readonly remainingFiles: ReadonlyArray<TFile>;
} {
  const officeChanges = input.officeChanges ?? [];
  const presentedFiles = input.presentedFiles ?? [];
  const files = input.files ?? [];
  if (officeChanges.length === 0 && presentedFiles.length === 0 && files.length === 0) {
    return { deliverables: [], remainingFiles: [] };
  }

  const fileEntries = files.map((file) => ({ path: file.path, kind: "file" as const }));
  const filePathByKey = new Map<string, string>();
  for (const file of files) {
    filePathByKey.set(normalizeRelativePathKey(file.path), file.path);
  }

  const presentedKeyOf = (presented: PresentedDeliverableFile): string =>
    normalizeRelativePathKey(
      presented.isWorkspaceFile === false || isHostPath(presented.relativePath)
        ? presented.path
        : presented.relativePath,
    );

  const presentedByKey = new Map<string, PresentedDeliverableFile>();
  for (const presented of presentedFiles) {
    const primaryKey = presentedKeyOf(presented);
    if (!presentedByKey.has(primaryKey)) {
      presentedByKey.set(primaryKey, presented);
    }
    const pathKey = normalizeRelativePathKey(presented.path);
    if (!presentedByKey.has(pathKey)) {
      presentedByKey.set(pathKey, presented);
    }
  }

  const consumedFileKeys = new Set<string>();
  const consumedPresentedKeys = new Set<string>();
  const deliverables: Array<RunDeliverableItem> = [];

  for (const change of officeChanges) {
    const directLocalPath = normalizeLocalDocumentPath(change.documentUrl);
    const derivedRelPath =
      change.workspaceRelativePath ??
      resolveWorkspaceRelativePathFromLocalPath(directLocalPath, input.workspaceRoot) ??
      (fileEntries.length > 0
        ? matchWorkspaceEntryForOfficeDocument(fileEntries, {
            title: change.documentTitle,
            hostApp: change.hostApp,
            truncated: false,
          })
        : null);

    let matchedWorkspacePath = derivedRelPath ?? undefined;
    let matchedPresented: PresentedDeliverableFile | undefined;
    if (matchedWorkspacePath) {
      const normalizedKey = normalizeRelativePathKey(matchedWorkspacePath);
      const exactFilePath = filePathByKey.get(normalizedKey);
      if (exactFilePath) {
        matchedWorkspacePath = exactFilePath;
        consumedFileKeys.add(normalizedKey);
      }
      matchedPresented = presentedByKey.get(normalizedKey);
      if (matchedPresented) {
        consumedPresentedKeys.add(presentedKeyOf(matchedPresented));
        consumedFileKeys.add(normalizeRelativePathKey(matchedPresented.path));
      }
    } else if (directLocalPath) {
      const localKey = normalizeRelativePathKey(directLocalPath);
      matchedPresented = presentedByKey.get(localKey);
      if (matchedPresented) {
        consumedPresentedKeys.add(presentedKeyOf(matchedPresented));
        consumedFileKeys.add(localKey);
        consumedFileKeys.add(normalizeRelativePathKey(matchedPresented.path));
      }
    }

    const displayTitle =
      isGenericOfficeDocumentTitle(change.documentTitle) && matchedWorkspacePath
        ? deliverableFileNameOf(matchedWorkspacePath)
        : change.documentTitle;
    const extSource = matchedWorkspacePath ?? displayTitle;
    const extension = deliverableExtensionOf(extSource).toUpperCase();
    const category =
      classifyDeliverableCategory(extSource, filePreviewKind({ name: extSource })) ??
      deliverableCategoryForHostApp(change.hostApp);
    const hostKind = deliverableHostKindFor({
      hostApp: change.hostApp,
      path: matchedWorkspacePath,
      title: displayTitle,
    });

    deliverables.push({
      key: change.key,
      source: "office",
      title: displayTitle,
      ...(matchedPresented?.description ? { description: matchedPresented.description } : {}),
      extension,
      category,
      hostKind,
      hostApp: change.hostApp,
      ...(matchedWorkspacePath ? { workspaceRelativePath: matchedWorkspacePath } : {}),
      ...(change.documentUrl ? { documentUrl: change.documentUrl } : {}),
      ...(matchedPresented ? { sizeBytes: matchedPresented.sizeBytes, presented: true } : {}),
      editCount: change.editCount,
      trackChangesApplied: change.trackChangesApplied,
      formulaErrorCount: change.formulaErrorCount,
      layoutWarningCount: change.layoutWarningCount,
      officeChange: matchedWorkspacePath
        ? { ...change, workspaceRelativePath: matchedWorkspacePath }
        : change,
    });
  }

  for (const presented of presentedFiles) {
    const primaryKey = presentedKeyOf(presented);
    if (consumedPresentedKeys.has(primaryKey)) continue;
    consumedPresentedKeys.add(primaryKey);
    consumedFileKeys.add(primaryKey);
    consumedFileKeys.add(normalizeRelativePathKey(presented.relativePath));
    consumedFileKeys.add(normalizeRelativePathKey(presented.path));

    const isExternal = presented.isWorkspaceFile === false || isHostPath(presented.relativePath);
    deliverables.push({
      key: isExternal ? `external:${primaryKey}` : `workspace:${primaryKey}`,
      source: "workspace",
      title: presented.title,
      ...(presented.description ? { description: presented.description } : {}),
      extension: presented.extension,
      category: presented.category,
      hostKind: presented.hostKind,
      ...(presented.hostKind === "word" ||
      presented.hostKind === "excel" ||
      presented.hostKind === "powerpoint"
        ? { hostApp: presented.hostKind }
        : {}),
      ...(isExternal
        ? { documentUrl: presented.path }
        : { workspaceRelativePath: presented.relativePath }),
      sizeBytes: presented.sizeBytes,
      presented: true,
    });
  }

  const remainingFiles: Array<TFile> = [];
  for (const file of files) {
    const key = normalizeRelativePathKey(file.path);
    if (consumedFileKeys.has(key)) continue;

    if (isRichDocumentDeliverablePath(file.path)) {
      consumedFileKeys.add(key);
      const title = deliverableFileNameOf(file.path);
      const extension = deliverableExtensionOf(file.path).toUpperCase();
      const category =
        classifyDeliverableCategory(file.path, filePreviewKind({ name: file.path })) ?? "documents";
      const hostKind = deliverableHostKindFor({ path: file.path, title });
      const externalHostFile = isHostPath(file.path);
      deliverables.push({
        key: `workspace:${key}`,
        source: "workspace",
        title,
        extension,
        category,
        hostKind,
        ...(hostKind === "word" || hostKind === "excel" || hostKind === "powerpoint"
          ? { hostApp: hostKind }
          : {}),
        ...(externalHostFile ? { documentUrl: file.path } : { workspaceRelativePath: file.path }),
      });
      continue;
    }

    remainingFiles.push(file);
  }

  return { deliverables, remainingFiles };
}
