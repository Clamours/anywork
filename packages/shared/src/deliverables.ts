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

export type DeliverableCategory = "documents" | "slides" | "spreadsheets" | "pdfs" | "images";

export type DeliverableHostKind = "word" | "excel" | "powerpoint" | "pdf" | "office" | "document";

export interface RunDeliverableItem {
  readonly key: string;
  readonly source: "office" | "workspace";
  readonly title: string;
  readonly extension: string;
  readonly category: DeliverableCategory;
  readonly hostKind: DeliverableHostKind;
  readonly hostApp?: OfficeHostApp | "office" | undefined;
  readonly workspaceRelativePath?: string | undefined;
  readonly documentUrl?: string | undefined;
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

const NOISE_SEGMENTS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "__pycache__",
  "dist",
  "build",
  "coverage",
  "icons",
  "favicons",
  "fixtures",
  "testdata",
  "__snapshots__",
  "__tests__",
  "android",
  "ios",
  "macos",
  "windows",
  "electron",
]);

// Web/app asset folders often hold repo icons/images, but user-authored Office/PDF documents
// placed inside folders like `assets/` or `resources/` are still real deliverables.
const ASSET_CONTAINER_SEGMENTS = new Set(["public", "static", "resources", "assets"]);

const BOILERPLATE_REPO_FILES = new Set([
  "readme.md",
  "license.md",
  "changelog.md",
  "contributing.md",
  "code_of_conduct.md",
  "security.md",
  "agents.md",
  "claude.md",
  "gemini.md",
  "skill.md",
  "llms.md",
  "notice.md",
]);

const NOISE_IMAGE_NAME_RE =
  /^(?:\d+(?:x\d+)?(?:@\dx)?\.(?:png|ico|svg|webp|jpg|jpeg)|.*(?:^|[-_.])(?:favicon|apple-touch-icon|android-icon|android-splash|splash-icon|mstile|icon-foreground|icon-background|app-icon|tray-icon|sprite)(?:[-_.]|$).*)$/i;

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

export function isLikelyDeliverablePath(relativePath: string): boolean {
  const segments = relativePath.replace(/\\/g, "/").split("/").filter(Boolean);
  if (segments.length === 0) return false;
  const fileName = segments[segments.length - 1]!;
  const isRichDocument = RICH_DOCUMENT_DELIVERABLE_EXTENSIONS.has(deliverableExtensionOf(fileName));
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (segment.startsWith(".") || NOISE_SEGMENTS.has(lower)) return false;
    if (!isRichDocument && ASSET_CONTAINER_SEGMENTS.has(lower)) return false;
  }
  if (BOILERPLATE_REPO_FILES.has(fileName.toLowerCase())) return false;
  if (NOISE_IMAGE_NAME_RE.test(fileName)) return false;
  return true;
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

export function deliverableHostKindFor(input: {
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

function normalizeRelativePathKey(relativePath: string): string {
  return relativePath.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

/**
 * Merge live Office changes and workspace checkpoint rich-document deliverables
 * into one deduplicated list, leaving code/text files in `remainingFiles`.
 */
export function deriveRunDeliverables<TFile extends { readonly path: string }>(input: {
  readonly officeChanges?: ReadonlyArray<RunOfficeDocumentChange> | undefined;
  readonly files?: ReadonlyArray<TFile> | undefined;
  readonly workspaceRoot?: string | undefined;
}): {
  readonly deliverables: ReadonlyArray<RunDeliverableItem>;
  readonly remainingFiles: ReadonlyArray<TFile>;
} {
  const officeChanges = input.officeChanges ?? [];
  const files = input.files ?? [];
  if (officeChanges.length === 0 && files.length === 0) {
    return { deliverables: [], remainingFiles: [] };
  }

  const fileEntries = files.map((file) => ({ path: file.path, kind: "file" as const }));
  const filePathByKey = new Map<string, string>();
  for (const file of files) {
    filePathByKey.set(normalizeRelativePathKey(file.path), file.path);
  }

  const consumedFileKeys = new Set<string>();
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
    if (matchedWorkspacePath) {
      const normalizedKey = normalizeRelativePathKey(matchedWorkspacePath);
      const exactFilePath = filePathByKey.get(normalizedKey);
      if (exactFilePath) {
        matchedWorkspacePath = exactFilePath;
        consumedFileKeys.add(normalizedKey);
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
      extension,
      category,
      hostKind,
      hostApp: change.hostApp,
      ...(matchedWorkspacePath ? { workspaceRelativePath: matchedWorkspacePath } : {}),
      ...(change.documentUrl ? { documentUrl: change.documentUrl } : {}),
      editCount: change.editCount,
      trackChangesApplied: change.trackChangesApplied,
      formulaErrorCount: change.formulaErrorCount,
      layoutWarningCount: change.layoutWarningCount,
      officeChange: matchedWorkspacePath
        ? { ...change, workspaceRelativePath: matchedWorkspacePath }
        : change,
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
