import type { OfficeAutomationConnectedHostSummary } from "@t3tools/contracts";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { normalizeLocalDocumentPath } from "@t3tools/shared/officeToolSummary";

export const OFFICE_AUTO_SAVE_MAX_BYTES = 15 * 1024 * 1024;
export const OFFICE_AUTO_SAVE_DEBOUNCE_MS = 1_600;

function stripFileRevisionQueryParam(src: string): string {
  try {
    const parsed = new URL(src, "http://localhost");
    if (!parsed.searchParams.has("file-revision")) return src;
    parsed.searchParams.delete("file-revision");
    const hasOrigin = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(src);
    return hasOrigin ? parsed.href : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return src.replace(/([?&])file-revision=[^&]*(&?)/, (_, lead: string, tail: string) =>
      tail ? lead : "",
    );
  }
}

/**
 * Computes a stable React key for `OfficeViewer` so in-place hot reloads (`?file-revision=...`)
 * keep OpenXML editor state mounted while switching between two distinct files with the same
 * filename always mounts a clean editor instance.
 */
export function resolveOfficeViewerKey(input: {
  readonly kind: OfficePreviewKind;
  readonly src: string;
  readonly name: string;
  readonly sizeBytes?: number | undefined;
  readonly documentKey?: string | undefined;
}): string {
  if (input.kind === "docx" || input.kind === "xlsx" || input.kind === "pptx") {
    if (input.documentKey) {
      return JSON.stringify([input.kind, input.documentKey]);
    }
    return JSON.stringify([input.kind, stripFileRevisionQueryParam(input.src), input.name]);
  }
  return JSON.stringify([input.src, input.kind, input.sizeBytes]);
}

export type OfficeDocumentMode =
  | { readonly kind: "editable"; readonly autoSave: boolean }
  | { readonly kind: "readonly-live-office"; readonly host: OfficeAutomationConnectedHostSummary }
  | { readonly kind: "readonly-permission" }
  | { readonly kind: "readonly-truncated" }
  | { readonly kind: "readonly-preview" };

function canonicalLocalPathForComparison(raw: string | null | undefined): string | null {
  const normalized = normalizeLocalDocumentPath(raw);
  if (!normalized) return null;
  // Normalize Unicode NFC so macOS APFS decomposed filenames match client path strings.
  return normalized.normalize("NFC");
}

/**
 * Matches a connected live Microsoft Office add-in host (Word / Excel / PowerPoint)
 * against the local file currently open in the right pane.
 */
export function findMatchingLiveOfficeHost(
  hosts: ReadonlyArray<OfficeAutomationConnectedHostSummary>,
  absolutePath: string | null | undefined,
): OfficeAutomationConnectedHostSummary | null {
  const target = canonicalLocalPathForComparison(absolutePath);
  if (!target) return null;
  const targetLower = target.toLowerCase();

  let caseInsensitiveMatch: OfficeAutomationConnectedHostSummary | null = null;
  for (const host of hosts) {
    const hostPath = canonicalLocalPathForComparison(host.documentUrl);
    if (!hostPath) continue;
    if (hostPath === target) return host;
    if (caseInsensitiveMatch === null && hostPath.toLowerCase() === targetLower) {
      caseInsensitiveMatch = host;
    }
  }
  return caseInsensitiveMatch;
}

export function liveOfficeHostSupportsSave(host: OfficeAutomationConnectedHostSummary): boolean {
  return host.hostApp !== "powerpoint" && host.supportedOperations.includes("save");
}

/**
 * Single source of truth for whether an OpenXML Office document is editable or read-only
 * and why. Live connected Microsoft Office hosts take priority so disk edits never split-brain
 * against unsaved in-memory Office edits.
 */
export function resolveOfficeDocumentMode(input: {
  readonly canWriteFiles: boolean;
  readonly isTruncated: boolean;
  readonly isPreviewOnly: boolean;
  readonly byteLength: number | null;
  readonly liveOfficeHost: OfficeAutomationConnectedHostSummary | null;
}): OfficeDocumentMode {
  if (input.isPreviewOnly) {
    return { kind: "readonly-preview" };
  }
  if (input.isTruncated) {
    return { kind: "readonly-truncated" };
  }
  if (input.liveOfficeHost !== null) {
    return { kind: "readonly-live-office", host: input.liveOfficeHost };
  }
  if (!input.canWriteFiles) {
    return { kind: "readonly-permission" };
  }
  const autoSave =
    input.byteLength === null ? true : input.byteLength <= OFFICE_AUTO_SAVE_MAX_BYTES;
  return { kind: "editable", autoSave };
}
