import type { CellRange } from "@betteroffice/xlsx/headless";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { msg } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { resolveComposerDraftKey, useComposerDraftStore } from "~/composerDraftStore";
import { m } from "~/i18n/messages";

function columnName(col: number): string {
  let n = col + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export interface OfficeSelectionPayload {
  /** Human-readable reference label (e.g., "deck.pptx · Page 2" or "budget.xlsx · Sheet1!B2:E10"). */
  readonly label: string;
  /** Structured markdown/text snippet inserted into the chat composer. */
  readonly promptSnippet: string;
  /** Optional cropped PNG region captured in Free Region Select mode. */
  readonly imageBlob?: Blob | undefined;
  readonly imageFileName?: string | undefined;
}

export interface OfficeEditorHandle {
  /** Exports the latest in-memory document bytes without triggering browser downloads. */
  readonly exportBytes: () => Promise<Uint8Array | null>;
}

export interface OfficeLoadedMeta {
  readonly byteLength: number;
  readonly truncated: boolean;
}

export interface OfficeEditorCallbacks {
  readonly readOnly?: boolean | undefined;
  readonly onSaveBytes?: ((bytes: Uint8Array) => Promise<void>) | undefined;
  readonly onSendSelectionToChat?: ((payload: OfficeSelectionPayload) => void) | undefined;
  readonly onDocumentChange?: (() => void) | undefined;
  readonly onEditorHandleChange?: ((handle: OfficeEditorHandle | null) => void) | undefined;
  readonly onLoadedMeta?: ((meta: OfficeLoadedMeta) => void) | undefined;
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined;
}

export const OFFICE_MIME_BY_KIND = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

export const OFFICE_EDITOR_SURFACE_SELECTOR = "[data-office-editor-surface], [data-bo-editor]";

/** Returns true when a DOM target (or active focus) is inside a mounted Office editor surface. */
export function isInOfficeEditorSurface(target: EventTarget | null): boolean {
  const matches = (node: EventTarget | null): boolean => {
    if (node instanceof Element) {
      return node.closest(OFFICE_EDITOR_SURFACE_SELECTOR) !== null;
    }
    if (node instanceof Node && node.parentElement) {
      return node.parentElement.closest(OFFICE_EDITOR_SURFACE_SELECTOR) !== null;
    }
    return false;
  };
  if (matches(target)) return true;
  if (typeof document !== "undefined" && document.activeElement) {
    return matches(document.activeElement);
  }
  return false;
}

/** Inserts an Office/PDF/Canvas selection snippet (and optional cropped PNG image) into the active thread composer. */
export function sendOfficeSelectionToComposer(
  threadRef: ScopedThreadRef,
  payload: OfficeSelectionPayload,
): void {
  const store = useComposerDraftStore.getState();
  const draftKey = resolveComposerDraftKey(store, threadRef);
  const current = (draftKey ? store.draftsByThreadKey[draftKey]?.prompt : undefined) ?? "";
  const nextPrompt = current.trim()
    ? `${current.trimEnd()}\n\n${payload.promptSnippet}\n`
    : `${payload.promptSnippet}\n`;
  store.setPrompt(threadRef, nextPrompt);
  if (payload.imageBlob) {
    const imageName = payload.imageFileName ?? "region.png";
    const file = new File([payload.imageBlob], imageName, { type: "image/png" });
    const previewUrl = URL.createObjectURL(file);
    const added = store.addImage(threadRef, {
      type: "image",
      id: `office-region:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      name: imageName,
      mimeType: "image/png",
      sizeBytes: file.size,
      previewUrl,
      file,
    });
    if (!added) {
      URL.revokeObjectURL(previewUrl);
    }
  }
  toastManager.add({
    type: "success",
    title: m(msg("Added selection to chat")),
    description: payload.label,
  });
}

export function formatCellA1(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`;
}

export function formatRangeA1(range: CellRange): string {
  const start = formatCellA1(range.top, range.left);
  const end = formatCellA1(range.bottom, range.right);
  return start === end ? start : `${start}:${end}`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function downloadOfficeBytes(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const copy = bytes.slice();
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
