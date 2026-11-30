import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
  type OfficeSelectionContext,
} from "@t3tools/contracts";

import type { AddinStrings } from "../lib/i18n.ts";

export const OFFICE_MAX_ATTACHMENTS_PER_MESSAGE = 8;

export interface SelectionChipDisplay {
  readonly label: string;
  readonly detail?: string;
  readonly hasRichPreview: boolean;
  readonly previewMeta?: string;
  readonly headerPreview?: string;
  readonly textExcerpt?: string;
  readonly isEmptySelection: boolean;
}

export function buildSelectionChipDisplay(
  selection: OfficeSelectionContext | null,
  strings: AddinStrings,
): SelectionChipDisplay | null {
  if (!selection) return null;

  if (selection.hostApp === "excel") {
    const cells = selection.rowCount * selection.columnCount;
    const previewText = selection.preview?.trim() ?? "";
    const headerPreview = selection.headerPreview?.trim();
    const metaParts = [
      `${selection.sheetName}!${selection.address}`,
      `${selection.rowCount}×${selection.columnCount}`,
      ...(selection.hasFormulas && (selection.formulaCount ?? 0) > 0
        ? [`ƒ(${selection.formulaCount})`]
        : []),
      ...(selection.hasMergedCells ? ["merged"] : []),
    ];
    return {
      label: `${selection.sheetName}!${selection.address}`,
      ...(cells > 0 ? { detail: `(${cells})` } : {}),
      hasRichPreview: previewText.length > 0 || Boolean(headerPreview) || cells > 0,
      previewMeta: metaParts.join(" · "),
      ...(headerPreview ? { headerPreview: headerPreview.slice(0, 120) } : {}),
      ...(previewText.length > 0 ? { textExcerpt: previewText.slice(0, 180) } : {}),
      isEmptySelection: previewText.length === 0,
    };
  }

  if (selection.hostApp === "word") {
    const textExcerpt = selection.textPreview.trim();
    const headerPreview = selection.tableHeaderPreview?.trim();
    if (selection.hasTable) {
      const dims =
        selection.tableRowCount !== undefined && selection.tableColumnCount !== undefined
          ? `${selection.tableRowCount}×${selection.tableColumnCount}`
          : undefined;
      const hasRowRange =
        selection.tableRowIndex !== undefined &&
        selection.tableRowEndIndex !== undefined &&
        selection.tableRowEndIndex > selection.tableRowIndex;
      const hasColRange =
        selection.tableCellIndex !== undefined &&
        selection.tableCellEndIndex !== undefined &&
        selection.tableCellEndIndex > selection.tableCellIndex;
      const rowCoords =
        selection.tableRowIndex !== undefined
          ? hasRowRange
            ? `R${selection.tableRowIndex + 1}–${selection.tableRowEndIndex! + 1}`
            : `R${selection.tableRowIndex + 1}`
          : undefined;
      const colCoords =
        selection.tableCellIndex !== undefined
          ? hasColRange
            ? `C${selection.tableCellIndex + 1}–${selection.tableCellEndIndex! + 1}`
            : `C${selection.tableCellIndex + 1}`
          : undefined;
      const cellCoords = rowCoords ? `${rowCoords}${colCoords ?? ""}` : undefined;
      const metaParts = [dims, cellCoords].filter(Boolean);
      return {
        label:
          selection.tableRowIndex !== undefined
            ? hasRowRange
              ? strings.selectionWordTableRowRange(
                  selection.tableRowIndex + 1,
                  selection.tableRowEndIndex! + 1,
                )
              : strings.selectionWordTableRow(selection.tableRowIndex + 1)
            : strings.selectionWordTable,
        ...(dims ? { detail: dims } : {}),
        hasRichPreview: true,
        ...(metaParts.length > 0 ? { previewMeta: metaParts.join(" · ") } : {}),
        ...(headerPreview ? { headerPreview: headerPreview.slice(0, 120) } : {}),
        ...(textExcerpt.length > 0 ? { textExcerpt: textExcerpt.slice(0, 180) } : {}),
        isEmptySelection: textExcerpt.length === 0,
      };
    }

    return {
      label: strings.selectionWordParagraphs(selection.paragraphCount),
      hasRichPreview: true,
      previewMeta: strings.selectionWordParagraphs(selection.paragraphCount),
      ...(textExcerpt.length > 0 ? { textExcerpt: textExcerpt.slice(0, 180) } : {}),
      isEmptySelection: textExcerpt.length === 0,
    };
  }

  const slideTitle = selection.slideTitle?.trim();
  const shapeNames = selection.selectedShapeNames?.filter((name) => name.trim().length > 0) ?? [];
  const shapesText = shapeNames.length > 0 ? shapeNames.join(", ") : undefined;
  const slideLabel = strings.selectionPptSlide(selection.slideIndex + 1);
  return {
    label: slideLabel,
    hasRichPreview: Boolean(slideTitle) || selection.selectedShapeCount > 0,
    ...(selection.selectedShapeCount > 0 ? { detail: `${selection.selectedShapeCount}` } : {}),
    ...(slideTitle || selection.selectedShapeCount > 0
      ? {
          previewMeta:
            selection.selectedShapeCount > 0
              ? `${slideLabel} · ${selection.selectedShapeCount}`
              : slideLabel,
        }
      : {}),
    ...(slideTitle ? { headerPreview: slideTitle.slice(0, 120) } : {}),
    ...(shapesText ? { textExcerpt: shapesText.slice(0, 180) } : {}),
    isEmptySelection: selection.selectedShapeCount === 0 && !slideTitle,
  };
}

export function formatOfficeFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${Math.max(1, sizeBytes)} B`;
  const kb = Math.ceil(sizeBytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function classifyOfficeUploadFile(file: {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}):
  | {
      readonly ok: true;
      readonly kind: "image" | "file";
      readonly mimeType: string;
      readonly maxBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: "empty" | "too_large";
      readonly maxBytes: number;
    } {
  const normalizedMime = file.type.trim().toLowerCase();
  const isSupportedImage = isProviderSendTurnSupportedImageMimeType(normalizedMime);
  const kind = isSupportedImage ? "image" : "file";
  const maxBytes = isSupportedImage
    ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
    : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  if (file.size <= 0) {
    return { ok: false, reason: "empty", maxBytes };
  }
  if (file.size > maxBytes) {
    return { ok: false, reason: "too_large", maxBytes };
  }
  return {
    ok: true,
    kind,
    mimeType: isSupportedImage ? normalizedMime : normalizedMime || "application/octet-stream",
    maxBytes,
  };
}
