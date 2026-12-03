import type { CellRange } from "@betteroffice/xlsx/headless";
import { msg } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import {
  resolveComposerDraftKey,
  useComposerDraftStore,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { m } from "~/i18n/messages";
import { reviewCommentContextReference } from "~/lib/composerContextRecords";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { OfficeBatchImage } from "./officeEditRequest.logic";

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
  /** Human-readable reference label (e.g., "deck.pptx · Slide 2" or "budget.xlsx · Sheet1!B2:E10"). */
  readonly label: string;
  /** Structured markdown/text snippet inserted into the chat composer when no reviewComments are attached. */
  readonly promptSnippet: string;
  /** Structured T3 review comments carrying exact document location, context, and edit instructions. */
  readonly reviewComments?: ReadonlyArray<ReviewCommentContext> | undefined;
  /** Optional cropped PNG regions captured from one or more slide elements or marquee selections. */
  readonly images?: ReadonlyArray<OfficeBatchImage> | undefined;
  /** Legacy single cropped PNG region (e.g., from PDF marquee selection). */
  readonly imageBlob?: Blob | undefined;
  readonly imageFileName?: string | undefined;
  /** When true, immediately sends the composed edit request to the active chat thread (falling back to draft if sending is unavailable). */
  readonly autoSend?: boolean | undefined;
}

export interface OfficeSelectionDraftResult {
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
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

const OFFICE_EDITOR_SURFACE_SELECTOR = "[data-office-editor-surface], [data-bo-editor]";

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

function formatOfficeReviewPromptLines(
  reviewComments: ReadonlyArray<ReviewCommentContext>,
): string {
  return reviewComments
    .map((comment, index) => {
      const ref = formatInlineContextReference(reviewCommentContextReference(comment));
      const prefix = reviewComments.length > 1 ? `${index + 1}. ` : "";
      const instruction = comment.text.trim();
      return instruction ? `${prefix}${ref} ${instruction}` : `${prefix}${ref}`;
    })
    .join("\n");
}

/** Inserts an Office/PDF/Canvas selection snippet (and optional structured review comments / PNG crops) into the active thread composer. */
export function sendOfficeSelectionToComposer(
  target: ComposerThreadTarget,
  payload: OfficeSelectionPayload,
  options?: { readonly silent?: boolean | undefined },
): OfficeSelectionDraftResult {
  const store = useComposerDraftStore.getState();
  const draftKey = resolveComposerDraftKey(store, target);
  const current = (draftKey ? store.draftsByThreadKey[draftKey]?.prompt : undefined) ?? "";

  const reviewComments = payload.reviewComments ?? [];
  for (const comment of reviewComments) {
    store.addReviewComment(target, comment);
  }

  const insertedText =
    reviewComments.length > 0
      ? formatOfficeReviewPromptLines(reviewComments)
      : payload.promptSnippet;
  const nextPrompt = current.trim()
    ? `${current.trimEnd()}\n\n${insertedText}\n`
    : `${insertedText}\n`;
  store.setPrompt(target, nextPrompt);

  const incomingImages: ReadonlyArray<OfficeBatchImage> =
    payload.images && payload.images.length > 0
      ? payload.images
      : payload.imageBlob
        ? [{ blob: payload.imageBlob, fileName: payload.imageFileName ?? "region.png" }]
        : [];
  const attachedImages: ComposerImageAttachment[] = [];
  for (const [index, entry] of incomingImages.entries()) {
    const file = new File([entry.blob], entry.fileName, { type: "image/png" });
    const previewUrl = URL.createObjectURL(file);
    const candidate: ComposerImageAttachment = {
      type: "image",
      id: `office-region:${Date.now()}:${index}:${Math.random().toString(36).slice(2, 8)}`,
      name: entry.fileName,
      mimeType: "image/png",
      sizeBytes: file.size,
      previewUrl,
      file,
    };
    const added = store.addImage(target, candidate);
    if (added) {
      attachedImages.push(candidate);
    } else {
      URL.revokeObjectURL(previewUrl);
    }
  }
  if (!options?.silent) {
    toastManager.add({
      type: "success",
      title: m(msg("Added selection to chat")),
      description: payload.label,
    });
  }
  return { prompt: nextPrompt, images: attachedImages, reviewComments };
}

function formatCellA1(row: number, col: number): string {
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
