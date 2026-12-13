import { pdfPageScrollTop } from "./pdfLayout";
import type {
  OfficeEditAnchor,
  PdfPageAnchorFragmentGroup,
} from "./office/officeEditRequest.logic";
import {
  computeSelectionAnchorRect,
  type OfficeOverlayRect,
} from "./office/officeSelectionAnchor.logic";

export interface PdfTextSelectionSnapshot {
  readonly key: string;
  /** 1-based start page number. */
  readonly startPage: number;
  /** 1-based end page number. */
  readonly endPage: number;
  readonly selectedText: string;
  readonly before: string;
  readonly after: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly pageFragments: ReadonlyArray<PdfPageAnchorFragmentGroup>;
}

export interface PdfProjectedAnchor {
  readonly selectionRect: OfficeOverlayRect;
  readonly viewportRect: OfficeOverlayRect;
}

const CONTEXT_WINDOW_CHARS = 160;
const LINE_OVERLAP_MIN_RATIO = 0.5;
const LINE_HEIGHT_MAX_RATIO = 2.2;
const INLINE_GAP_MULTIPLIER = 1.1;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function isValidRect(rect: OfficeOverlayRect): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function mergeHorizontalRects(rects: ReadonlyArray<OfficeOverlayRect>): OfficeOverlayRect[] {
  if (rects.length <= 1) return [...rects];
  const sorted = [...rects].toSorted((a, b) => a.top - b.top || a.left - b.left);
  interface Band {
    top: number;
    bottom: number;
    items: OfficeOverlayRect[];
  }
  const bands: Band[] = [];
  for (const rect of sorted) {
    const rectBottom = rect.top + rect.height;
    let matched: Band | undefined;
    for (let i = bands.length - 1; i >= 0; i--) {
      const band = bands[i]!;
      const bandHeight = band.bottom - band.top;
      const overlap = Math.min(band.bottom, rectBottom) - Math.max(band.top, rect.top);
      const minHeight = Math.min(bandHeight, rect.height);
      const maxHeight = Math.max(bandHeight, rect.height);
      if (
        overlap >= minHeight * LINE_OVERLAP_MIN_RATIO &&
        maxHeight <= minHeight * LINE_HEIGHT_MAX_RATIO
      ) {
        matched = band;
        break;
      }
    }
    if (matched) {
      matched.items.push(rect);
      matched.top = Math.min(matched.top, rect.top);
      matched.bottom = Math.max(matched.bottom, rectBottom);
    } else {
      bands.push({ top: rect.top, bottom: rectBottom, items: [rect] });
    }
  }

  const merged: OfficeOverlayRect[] = [];
  for (const band of bands) {
    band.items.sort((a, b) => a.left - b.left || a.top - b.top);
    let current = band.items[0]!;
    for (let i = 1; i < band.items.length; i++) {
      const next = band.items[i]!;
      const currentRight = current.left + current.width;
      const gapX = Math.max(0, next.left - currentRight);
      const maxHeight = Math.max(current.height, next.height);
      if (gapX <= maxHeight * INLINE_GAP_MULTIPLIER) {
        const left = Math.min(current.left, next.left);
        const top = Math.min(current.top, next.top);
        const right = Math.max(currentRight, next.left + next.width);
        const bottom = Math.max(current.top + current.height, next.top + next.height);
        current = { left, top, width: right - left, height: bottom - top };
      } else {
        merged.push(current);
        current = next;
      }
    }
    merged.push(current);
  }
  return merged;
}

function mergeVerticalRects(rects: ReadonlyArray<OfficeOverlayRect>): OfficeOverlayRect[] {
  if (rects.length <= 1) return [...rects];
  const sorted = [...rects].toSorted((a, b) => a.left - b.left || a.top - b.top);
  interface ColumnBand {
    left: number;
    right: number;
    items: OfficeOverlayRect[];
  }
  const bands: ColumnBand[] = [];
  for (const rect of sorted) {
    const rectRight = rect.left + rect.width;
    let matched: ColumnBand | undefined;
    for (let i = bands.length - 1; i >= 0; i--) {
      const band = bands[i]!;
      const bandWidth = band.right - band.left;
      const overlap = Math.min(band.right, rectRight) - Math.max(band.left, rect.left);
      const minWidth = Math.min(bandWidth, rect.width);
      const maxWidth = Math.max(bandWidth, rect.width);
      if (
        overlap >= minWidth * LINE_OVERLAP_MIN_RATIO &&
        maxWidth <= minWidth * LINE_HEIGHT_MAX_RATIO
      ) {
        matched = band;
        break;
      }
    }
    if (matched) {
      matched.items.push(rect);
      matched.left = Math.min(matched.left, rect.left);
      matched.right = Math.max(matched.right, rectRight);
    } else {
      bands.push({ left: rect.left, right: rectRight, items: [rect] });
    }
  }

  const merged: OfficeOverlayRect[] = [];
  for (const band of bands) {
    band.items.sort((a, b) => a.top - b.top || a.left - b.left);
    let current = band.items[0]!;
    for (let i = 1; i < band.items.length; i++) {
      const next = band.items[i]!;
      const currentBottom = current.top + current.height;
      const gapY = Math.max(0, next.top - currentBottom);
      const maxWidth = Math.max(current.width, next.width);
      if (gapY <= maxWidth * INLINE_GAP_MULTIPLIER) {
        const left = Math.min(current.left, next.left);
        const top = Math.min(current.top, next.top);
        const right = Math.max(current.left + current.width, next.left + next.width);
        const bottom = Math.max(currentBottom, next.top + next.height);
        current = { left, top, width: right - left, height: bottom - top };
      } else {
        merged.push(current);
        current = next;
      }
    }
    merged.push(current);
  }
  return merged;
}

/**
 * Merges kerning-split pdf.js TextLayer span rects on the same visual line into crisp
 * per-line highlight rectangles without bridging across separate columns or lines.
 */
export function mergePdfLineFragmentRects(
  rects: ReadonlyArray<OfficeOverlayRect>,
  orientation: "horizontal" | "vertical" = "horizontal",
): OfficeOverlayRect[] {
  const valid = rects.filter(isValidRect);
  if (valid.length <= 1) return valid;
  return orientation === "vertical" ? mergeVerticalRects(valid) : mergeHorizontalRects(valid);
}

/** Converts page-local pixel rects to clamped normalized (0..1) page-relative coordinates. */
export function normalizePageFragmentRects(
  pixelRects: ReadonlyArray<OfficeOverlayRect>,
  pageWidth: number,
  pageHeight: number,
): OfficeOverlayRect[] {
  if (
    !Number.isFinite(pageWidth) ||
    !Number.isFinite(pageHeight) ||
    pageWidth <= 0 ||
    pageHeight <= 0
  ) {
    return [];
  }
  const normalized: OfficeOverlayRect[] = [];
  for (const rect of pixelRects) {
    if (!isValidRect(rect)) continue;
    const left = clamp01(rect.left / pageWidth);
    const top = clamp01(rect.top / pageHeight);
    const right = clamp01((rect.left + rect.width) / pageWidth);
    const bottom = clamp01((rect.top + rect.height) / pageHeight);
    const width = right - left;
    const height = bottom - top;
    if (width > 0 && height > 0) {
      normalized.push({ left, top, width, height });
    }
  }
  return normalized;
}

/** Projects normalized page-relative fragments into scroll-viewport pixel coordinates. */
export function projectPdfFragmentsToViewport(input: {
  readonly pageFragments: ReadonlyArray<PdfPageAnchorFragmentGroup>;
  readonly offsets: ReadonlyArray<number>;
  readonly ratios: ReadonlyArray<number>;
  readonly pageWidth: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly scrollTop: number;
  readonly scrollLeft: number;
}): PdfProjectedAnchor | null {
  if (input.viewportWidth <= 0 || input.viewportHeight <= 0 || input.pageWidth <= 0) {
    return null;
  }
  const pageLeft = Math.max(16, (input.viewportWidth - input.pageWidth) / 2);
  const projectedRects: OfficeOverlayRect[] = [];
  for (const group of input.pageFragments) {
    const pageTop = input.offsets[group.pageIndex];
    const ratio = input.ratios[group.pageIndex];
    if (pageTop === undefined || ratio === undefined) continue;
    const pageHeight = input.pageWidth * ratio;
    for (const frag of group.rects) {
      projectedRects.push({
        left: pageLeft + frag.left * input.pageWidth - input.scrollLeft,
        top: pageTop + frag.top * pageHeight - input.scrollTop,
        width: frag.width * input.pageWidth,
        height: frag.height * pageHeight,
      });
    }
  }
  const selectionRect = computeSelectionAnchorRect(projectedRects);
  if (!selectionRect) return null;
  return {
    selectionRect,
    viewportRect: {
      left: 0,
      top: 0,
      width: input.viewportWidth,
      height: input.viewportHeight,
    },
  };
}

/** Computes a scrollTop that brings a staged PDF anchor comfortably into the upper viewport. */
export function computePdfFocusedScrollTop(input: {
  readonly anchor: Extract<OfficeEditAnchor, { readonly kind: "pdf" }>;
  readonly offsets: ReadonlyArray<number>;
  readonly ratios: ReadonlyArray<number>;
  readonly pageWidth: number;
  readonly viewportHeight: number;
}): number {
  const firstGroup = input.anchor.pageFragments[0];
  const firstRect = firstGroup?.rects[0];
  if (firstGroup && firstRect) {
    const pageTop = input.offsets[firstGroup.pageIndex];
    const ratio = input.ratios[firstGroup.pageIndex];
    if (pageTop !== undefined && ratio !== undefined) {
      const pageHeight = input.pageWidth * ratio;
      const targetCenterY = pageTop + (firstRect.top + firstRect.height / 2) * pageHeight;
      return Math.max(0, Math.round(targetCenterY - input.viewportHeight * 0.35));
    }
  }
  return pdfPageScrollTop(input.offsets, Math.max(0, input.anchor.page - 1));
}

function normalizeContextSlice(raw: string, side: "before" | "after"): string {
  const paragraphs = raw.split(/\r?\n\s*\r?\n/);
  const segment = side === "before" ? (paragraphs.at(-1) ?? "") : (paragraphs[0] ?? "");
  const folded = segment.replace(/\s*\r?\n\s*/g, " ");
  return side === "before" ? folded.trimStart() : folded.trimEnd();
}

function buildPdfSelectionKey(input: {
  readonly startPage: number;
  readonly endPage: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly selectedText: string;
}): string {
  return `pdf:${input.startPage}:${input.endPage}:${input.startIndex}:${input.endIndex}:${input.selectedText.slice(0, 64)}`;
}

export function extractPdfSelectionContext(input: {
  readonly startPage: number;
  readonly endPage: number;
  readonly selectedText: string;
  readonly startPageText: string;
  readonly selectionStartInPage: number;
  readonly selectionEndInPage: number;
}): {
  readonly key: string;
  readonly before: string;
  readonly after: string;
  readonly startIndex: number;
  readonly endIndex: number;
} {
  const startIndex = Math.max(0, Math.round(input.selectionStartInPage));
  const endIndex = Math.max(startIndex, Math.round(input.selectionEndInPage));
  const singlePage = input.startPage === input.endPage;
  const before = singlePage
    ? normalizeContextSlice(
        input.startPageText.slice(Math.max(0, startIndex - CONTEXT_WINDOW_CHARS), startIndex),
        "before",
      )
    : "";
  const after = singlePage
    ? normalizeContextSlice(
        input.startPageText.slice(
          endIndex,
          Math.min(input.startPageText.length, endIndex + CONTEXT_WINDOW_CHARS),
        ),
        "after",
      )
    : "";
  return {
    key: buildPdfSelectionKey({
      startPage: input.startPage,
      endPage: input.endPage,
      startIndex,
      endIndex,
      selectedText: input.selectedText,
    }),
    before,
    after,
    startIndex,
    endIndex,
  };
}

/** Captures the active native DOM text selection inside a PdfViewer scroll container. */
export function capturePdfTextSelection(
  scrollEl: HTMLElement,
  selection: Selection | null,
): PdfTextSelectionSnapshot | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed) return null;
  if (!scrollEl.contains(range.startContainer) || !scrollEl.contains(range.endContainer)) {
    return null;
  }

  const pageElements = scrollEl.querySelectorAll<HTMLElement>("[data-pdf-page-index]");
  const pageFragments: PdfPageAnchorFragmentGroup[] = [];
  const selectedPages: Array<{
    readonly pageIndex: number;
    readonly selectedText: string;
    readonly pageText: string;
    readonly selectionStart: number;
    readonly selectionEnd: number;
  }> = [];

  for (const pageEl of pageElements) {
    const rawPageIndex = pageEl.dataset.pdfPageIndex;
    if (rawPageIndex === undefined) continue;
    const pageIndex = Number.parseInt(rawPageIndex, 10);
    if (!Number.isFinite(pageIndex) || pageIndex < 0) continue;

    const textLayer = pageEl.querySelector<HTMLElement>("[data-pdf-text-layer]");
    if (!textLayer || !range.intersectsNode(textLayer)) continue;

    const pageRect = pageEl.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) continue;

    const walker = document.createTreeWalker(
      textLayer,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    );

    const pageTextParts: string[] = [];
    const selectedParts: string[] = [];
    const rawPixelRects: OfficeOverlayRect[] = [];
    let pageOffset = 0;
    let selectionStart: number | null = null;
    let selectionEnd = 0;
    let pendingLineBreak = false;

    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        if (element.tagName === "BR") {
          pageTextParts.push("\n");
          pageOffset += 1;
          if (selectionStart !== null) {
            pendingLineBreak = true;
          }
        }
        continue;
      }

      if (node.nodeType !== Node.TEXT_NODE) continue;
      const textNode = node as Text;
      const textLen = textNode.length;
      if (textLen === 0) continue;

      const nodeStart = pageOffset;
      pageTextParts.push(textNode.data);
      pageOffset += textLen;

      if (!range.intersectsNode(textNode)) continue;

      let localStart: number;
      if (textNode === range.startContainer) {
        localStart = range.startOffset;
      } else {
        if (range.comparePoint(textNode, 0) > 0) continue;
        localStart = 0;
      }

      let localEnd: number;
      if (textNode === range.endContainer) {
        localEnd = range.endOffset;
      } else {
        if (range.comparePoint(textNode, textLen) < 0) continue;
        localEnd = textLen;
      }

      if (localEnd <= localStart) continue;

      const slice = textNode.data.slice(localStart, localEnd);
      if (pendingLineBreak) {
        selectedParts.push("\n");
        pendingLineBreak = false;
      }
      selectedParts.push(slice);

      if (selectionStart === null) {
        selectionStart = nodeStart + localStart;
      }
      selectionEnd = nodeStart + localEnd;

      const fragRange = document.createRange();
      fragRange.setStart(textNode, localStart);
      fragRange.setEnd(textNode, localEnd);
      for (const clientRect of fragRange.getClientRects()) {
        if (clientRect.width <= 0 || clientRect.height <= 0) continue;
        rawPixelRects.push({
          left: clientRect.left - pageRect.left,
          top: clientRect.top - pageRect.top,
          width: clientRect.width,
          height: clientRect.height,
        });
      }
    }

    const selectedText = selectedParts.join("");
    if (!selectedText.trim() || selectionStart === null) continue;

    const mainRotation = textLayer.dataset.mainRotation;
    const orientation = mainRotation === "90" || mainRotation === "270" ? "vertical" : "horizontal";
    const mergedRects = mergePdfLineFragmentRects(rawPixelRects, orientation);
    const normalizedRects = normalizePageFragmentRects(
      mergedRects,
      pageRect.width,
      pageRect.height,
    );
    if (normalizedRects.length === 0) continue;

    pageFragments.push({ pageIndex, rects: normalizedRects });
    selectedPages.push({
      pageIndex,
      selectedText,
      pageText: pageTextParts.join(""),
      selectionStart,
      selectionEnd,
    });
  }

  if (selectedPages.length === 0 || pageFragments.length === 0) {
    return null;
  }

  const firstPage = selectedPages[0]!;
  const lastPage = selectedPages.at(-1)!;
  const startPage = firstPage.pageIndex + 1;
  const endPage = lastPage.pageIndex + 1;
  const combinedSelectedText = selectedPages.map((entry) => entry.selectedText).join("\n");
  if (!combinedSelectedText.trim()) return null;

  const context = extractPdfSelectionContext({
    startPage,
    endPage,
    selectedText: combinedSelectedText,
    startPageText: firstPage.pageText,
    selectionStartInPage: firstPage.selectionStart,
    selectionEndInPage:
      startPage === endPage
        ? firstPage.selectionEnd
        : firstPage.selectionStart + combinedSelectedText.length,
  });

  return {
    key: context.key,
    startPage,
    endPage,
    selectedText: combinedSelectedText,
    before: context.before,
    after: context.after,
    startIndex: context.startIndex,
    endIndex: context.endIndex,
    pageFragments,
  };
}
