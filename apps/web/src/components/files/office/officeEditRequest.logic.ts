import type { CellRange } from "@betteroffice/xlsx/headless";

import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { OfficeOverlayRect } from "./officeSelectionAnchor.logic";
import type { NormalizedRegionBox } from "./RegionSelectOverlay";

export type OfficeEditDocumentKind = "docx" | "pptx" | "xlsx" | "pdf";

export type OfficeEditSectionTitle =
  | "Document edit request"
  | "Slide edit request"
  | "Spreadsheet edit request";

export const OFFICE_EDIT_SECTION_TITLE: Record<OfficeEditDocumentKind, OfficeEditSectionTitle> = {
  docx: "Document edit request",
  pptx: "Slide edit request",
  xlsx: "Spreadsheet edit request",
  pdf: "Document edit request",
};

export type DocxStoryKind =
  | "body"
  | "table"
  | "header"
  | "footer"
  | "footnote"
  | "endnote"
  | "other";

export interface PdfPageAnchorFragmentGroup {
  readonly pageIndex: number;
  /** Normalized (0..1) page-relative rectangles so highlights survive zoom and resize. */
  readonly rects: ReadonlyArray<OfficeOverlayRect>;
}

export type OfficeEditAnchor =
  | {
      readonly kind: "docx";
      readonly page: number;
      readonly paraId: string | null;
      readonly story: string | null;
      /** Unscaled page-host coordinates (`[data-docx-pages-host]` units divided by zoom). */
      readonly fragmentRects: ReadonlyArray<OfficeOverlayRect>;
    }
  | {
      readonly kind: "pdf";
      /** 1-based starting page number. */
      readonly page: number;
      /** 1-based ending page number when the selection spans multiple pages. */
      readonly endPage?: number | undefined;
      readonly pageFragments: ReadonlyArray<PdfPageAnchorFragmentGroup>;
    }
  | {
      readonly kind: "pptx";
      readonly slideId: string;
      readonly slideNumber: number;
      readonly shapeId?: string | undefined;
      readonly regionBox?: NormalizedRegionBox | undefined;
    }
  | {
      readonly kind: "xlsx";
      readonly sheetId: string;
      readonly sheetName: string;
      readonly range: CellRange;
    };

export interface OfficeStagedEditRequest {
  readonly id: string;
  readonly kind: OfficeEditDocumentKind;
  readonly filePath: string;
  readonly fileName: string;
  readonly sectionTitle: OfficeEditSectionTitle;
  /** Localized location badge shown in the floating review dock (e.g. "第 1 页 · 正文"). */
  readonly locationBadge: string;
  /** Concise English location stored in ReviewCommentContext (e.g. "Page 1 · Body"). */
  readonly rangeLabel: string;
  /** Compact excerpt preview shown in the review list popover. */
  readonly excerptPreview: string;
  /** User's edit instruction for this exact selection. */
  readonly instruction: string;
  /** Structured target + context + scope block serialized for the AI agent. */
  readonly groundingContext: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly anchor: OfficeEditAnchor;
  readonly imageBlob?: Blob | undefined;
  readonly imageFileName?: string | undefined;
  readonly imagePreviewUrl?: string | undefined;
}

export interface OfficeBatchImage {
  readonly blob: Blob;
  readonly fileName: string;
}

export interface OfficeBatchSendPayload {
  readonly label: string;
  readonly promptSnippet: string;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly images?: ReadonlyArray<OfficeBatchImage> | undefined;
  readonly autoSend: boolean;
}

const MAX_BOUNDARY_CONTEXT_CHARS = 120;
const MAX_PASSAGE_CHARS = 3_200;
const MAX_EXCERPT_PREVIEW_CHARS = 120;

function clampStart(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()}…`;
}

function clampEnd(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `…${text.slice(text.length - maxChars).trimStart()}`;
}

function clampPassage(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headChars = Math.floor(maxChars * 0.65);
  const tailChars = maxChars - headChars;
  return `${text.slice(0, headChars).trimEnd()}\n[… ${text.length - maxChars} chars omitted …]\n${text.slice(text.length - tailChars).trimStart()}`;
}

export function buildExcerptPreview(text: string, fallback: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;
  return clampStart(collapsed, MAX_EXCERPT_PREVIEW_CHARS);
}

export function describeDocxStory(story: string | null | undefined): {
  readonly code: DocxStoryKind;
  readonly shortEnglish: string;
} {
  const normalized = (story ?? "body").trim().toLowerCase();
  if (!normalized || normalized === "body" || normalized === "main") {
    return { code: "body", shortEnglish: "Body" };
  }
  if (normalized.startsWith("table") || normalized.includes("cell")) {
    return { code: "table", shortEnglish: "Table" };
  }
  if (normalized.startsWith("header")) {
    return { code: "header", shortEnglish: "Header" };
  }
  if (normalized.startsWith("footer")) {
    return { code: "footer", shortEnglish: "Footer" };
  }
  if (normalized.startsWith("footnote")) {
    return { code: "footnote", shortEnglish: "Footnote" };
  }
  if (normalized.startsWith("endnote")) {
    return { code: "endnote", shortEnglish: "Endnote" };
  }
  return { code: "other", shortEnglish: story!.trim() };
}

export function buildDocxGroundingContext(input: {
  readonly page: number;
  readonly story?: string | null | undefined;
  readonly selectedText: string;
  readonly paragraphText?: string | undefined;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly isMultiParagraph?: boolean | undefined;
}): { readonly rangeLabel: string; readonly groundingContext: string } {
  const storyDesc = describeDocxStory(input.story);
  const pageNumber = Math.max(1, Math.round(input.page));
  const rangeLabel = `Page ${pageNumber} · ${storyDesc.shortEnglish}`;

  const selected = input.selectedText;
  const trimmedSelected = selected.trim();
  const paragraph = input.paragraphText ?? "";
  const before = input.before ?? "";
  const after = input.after ?? "";
  const isMultiParagraph =
    Boolean(input.isMultiParagraph) ||
    selected.includes("\n") ||
    selected.includes("\r") ||
    (paragraph.length > 0 && selected.length > paragraph.length);

  if (!trimmedSelected) {
    return {
      rangeLabel,
      groundingContext: paragraph.trim() ? clampPassage(paragraph.trim(), MAX_PASSAGE_CHARS) : "",
    };
  }

  if (isMultiParagraph) {
    return {
      rangeLabel,
      groundingContext: clampPassage(trimmedSelected, MAX_PASSAGE_CHARS),
    };
  }

  const hasSurroundingContext =
    before.length > 0 || after.length > 0 || (paragraph.length > 0 && paragraph !== selected);
  if (!hasSurroundingContext) {
    return {
      rangeLabel,
      groundingContext: clampPassage(trimmedSelected, MAX_PASSAGE_CHARS),
    };
  }

  const marked =
    before.length > 0 || after.length > 0
      ? `${clampEnd(before, MAX_BOUNDARY_CONTEXT_CHARS)}«${selected}»${clampStart(after, MAX_BOUNDARY_CONTEXT_CHARS)}`
      : paragraph.includes(selected)
        ? paragraph.replace(selected, `«${selected}»`)
        : clampPassage(paragraph, MAX_PASSAGE_CHARS);

  return {
    rangeLabel,
    groundingContext: `Selected: «${selected}»\nContext: ${marked}`,
  };
}

export function buildPdfGroundingContext(input: {
  readonly page: number;
  readonly endPage?: number | undefined;
  readonly selectedText: string;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
}): { readonly rangeLabel: string; readonly groundingContext: string } {
  const startPage = Math.max(1, Math.round(input.page));
  const endPage =
    input.endPage !== undefined ? Math.max(startPage, Math.round(input.endPage)) : startPage;
  const rangeLabel = endPage > startPage ? `Pages ${startPage}-${endPage}` : `Page ${startPage}`;

  const selected = input.selectedText;
  const trimmedSelected = selected.trim();
  if (!trimmedSelected) {
    return { rangeLabel, groundingContext: "" };
  }

  const before = input.before ?? "";
  const after = input.after ?? "";
  const isMultiLine = endPage > startPage || selected.includes("\n") || selected.includes("\r");

  if (isMultiLine || (before.length === 0 && after.length === 0)) {
    return {
      rangeLabel,
      groundingContext: clampPassage(trimmedSelected, MAX_PASSAGE_CHARS),
    };
  }

  const marked = `${clampEnd(before, MAX_BOUNDARY_CONTEXT_CHARS)}«${selected}»${clampStart(after, MAX_BOUNDARY_CONTEXT_CHARS)}`;
  return {
    rangeLabel,
    groundingContext: `Selected: «${selected}»\nContext: ${marked}`,
  };
}

export function buildPptxGroundingContext(input: {
  readonly slideNumber: number;
  readonly shapeName?: string | undefined;
  readonly selectedText?: string | undefined;
  readonly fullStoryText?: string | undefined;
  readonly selectionStart?: number | undefined;
  readonly selectionEnd?: number | undefined;
  readonly box?: NormalizedRegionBox | undefined;
  readonly imageFileName?: string | undefined;
}): { readonly rangeLabel: string; readonly groundingContext: string } {
  const slideNumber = Math.max(1, Math.round(input.slideNumber));
  const shapeLabel =
    input.shapeName?.trim() || (input.box ? "Selected region" : "Selected element");
  const rangeLabel = `Slide ${slideNumber} · ${shapeLabel}`;

  const lines: string[] = [];
  const fullStory = input.fullStoryText ?? "";
  const hasSubspan =
    input.selectionStart !== undefined &&
    input.selectionEnd !== undefined &&
    input.selectionEnd > input.selectionStart &&
    fullStory.length > 0;

  if (hasSubspan) {
    const start = Math.max(0, Math.min(input.selectionStart!, fullStory.length));
    const end = Math.max(start, Math.min(input.selectionEnd!, fullStory.length));
    const selected = fullStory.slice(start, end);
    const before = clampEnd(fullStory.slice(0, start), MAX_BOUNDARY_CONTEXT_CHARS);
    const after = clampStart(fullStory.slice(end), MAX_BOUNDARY_CONTEXT_CHARS);
    lines.push(`Selected: «${selected}»`);
    if (before.length > 0 || after.length > 0) {
      lines.push(`Context: ${before}«${selected}»${after}`);
    }
  } else if (input.selectedText?.trim()) {
    lines.push(clampPassage(input.selectedText.trim(), MAX_PASSAGE_CHARS));
  } else if (input.box) {
    lines.push(
      `Region: x ${Math.round(input.box.normX * 100)}%, y ${Math.round(input.box.normY * 100)}%, ${Math.round(input.box.normW * 100)}%×${Math.round(input.box.normH * 100)}%`,
    );
  }

  if (input.imageFileName) {
    lines.push(`Image: ${input.imageFileName}`);
  }

  return { rangeLabel, groundingContext: lines.join("\n") };
}

export interface XlsxGroundingCell {
  readonly displayText: string;
  readonly formula?: string | null | undefined;
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
}

export function formatXlsxCellsMarkdownTable(
  rows: ReadonlyArray<ReadonlyArray<XlsxGroundingCell>>,
): string {
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((row) => row.length));
  if (width === 0) return "";
  const renderCell = (cell: XlsxGroundingCell | undefined): string => {
    if (!cell) return "";
    const text = cell.displayText ?? "";
    const formula = cell.formula?.trim();
    if (formula && formula !== text) {
      return escapeMarkdownCell(text ? `${text} (${formula})` : formula);
    }
    return escapeMarkdownCell(text);
  };
  const lines = rows.map(
    (row) =>
      `| ${Array.from({ length: width }, (_, index) => renderCell(row[index])).join(" | ")} |`,
  );
  if (lines.length === 1) return lines[0] ?? "";
  const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return [lines[0], separator, ...lines.slice(1)].join("\n");
}

export function buildXlsxGroundingContext(input: {
  readonly sheetName: string;
  readonly a1: string;
  readonly rows: ReadonlyArray<ReadonlyArray<XlsxGroundingCell>>;
}): { readonly rangeLabel: string; readonly groundingContext: string } {
  return {
    rangeLabel: `${input.sheetName}!${input.a1}`,
    groundingContext: formatXlsxCellsMarkdownTable(input.rows),
  };
}

function toOfficeReviewComment(item: OfficeStagedEditRequest): ReviewCommentContext {
  return {
    id: item.id,
    sectionId: `office:${item.kind}:${item.filePath}`,
    sectionTitle: item.sectionTitle,
    filePath: item.filePath,
    startIndex: Math.max(0, Math.round(item.startIndex)),
    endIndex: Math.max(Math.max(0, Math.round(item.startIndex)), Math.round(item.endIndex)),
    rangeLabel: item.rangeLabel,
    text: item.instruction.trim(),
    diff: item.groundingContext,
    fenceLanguage: item.kind === "xlsx" ? "markdown" : "text",
  };
}

export function buildOfficeBatchPayload(
  items: ReadonlyArray<OfficeStagedEditRequest>,
  options?: { readonly autoSend?: boolean | undefined },
): OfficeBatchSendPayload | null {
  if (items.length === 0) return null;
  const reviewComments = items.map(toOfficeReviewComment);
  const images: OfficeBatchImage[] = [];
  for (const item of items) {
    if (item.imageBlob) {
      images.push({
        blob: item.imageBlob,
        fileName: item.imageFileName ?? `${item.id}.png`,
      });
    }
  }

  const first = items[0]!;
  const label =
    items.length === 1
      ? `${first.fileName} · ${first.rangeLabel}`
      : `${first.fileName} · ${items.length} edits`;

  const promptSnippet = items
    .map((item, index) => {
      const prefix = items.length > 1 ? `${index + 1}. ` : "";
      return `${prefix}[${item.filePath} · ${item.rangeLabel}]\n${item.instruction.trim()}`;
    })
    .join("\n\n");

  return {
    label,
    promptSnippet,
    reviewComments,
    ...(images.length > 0 ? { images } : {}),
    autoSend: options?.autoSend ?? true,
  };
}

let nextOfficeEditRequestSequence = 1;

export function nextOfficeEditRequestId(kind: OfficeEditDocumentKind): string {
  const id = `office_${kind}_${Date.now()}_${nextOfficeEditRequestSequence}`;
  nextOfficeEditRequestSequence += 1;
  return id;
}
