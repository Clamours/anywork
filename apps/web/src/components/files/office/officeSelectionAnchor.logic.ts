export interface OfficeOverlayRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface OfficeEditBarPositionInput {
  readonly selectionRect: OfficeOverlayRect;
  readonly viewportRect: OfficeOverlayRect;
  readonly barWidth: number;
  readonly barHeight: number;
  readonly gap?: number;
  readonly edgeInset?: number;
  readonly align?: "start" | "center";
}

export interface OfficeEditBarPosition {
  readonly left: number;
  readonly top: number;
  readonly maxWidth: number;
  readonly placement: "above" | "below";
}

export const OFFICE_EDIT_BAR_PILL_WIDTH = 156;
export const OFFICE_EDIT_BAR_PILL_HEIGHT = 34;
export const OFFICE_EDIT_BAR_INPUT_WIDTH = 320;
export const OFFICE_EDIT_BAR_INPUT_HEIGHT = 42;
export const OFFICE_EDIT_BAR_GAP = 8;
export const OFFICE_EDIT_BAR_EDGE_INSET = 8;

function clamp(min: number, value: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Computes an anchor rectangle for multi-fragment text selections: uses the full vertical span
 * so below-placement clears the last line, while horizontally aligning to the first line's start.
 */
export function computeSelectionAnchorRect(
  rects: ReadonlyArray<OfficeOverlayRect>,
): OfficeOverlayRect | null {
  let minTop = Number.POSITIVE_INFINITY;
  let maxBottom = Number.NEGATIVE_INFINITY;
  let validCount = 0;

  for (const rect of rects) {
    if (
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      continue;
    }
    validCount += 1;
    if (rect.top < minTop) minTop = rect.top;
    const bottom = rect.top + rect.height;
    if (bottom > maxBottom) maxBottom = bottom;
  }

  if (validCount === 0) return null;

  let firstLineLeft = Number.POSITIVE_INFINITY;
  let firstLineRight = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.top <= minTop + 4) {
      if (rect.left < firstLineLeft) firstLineLeft = rect.left;
      const right = rect.left + rect.width;
      if (right > firstLineRight) firstLineRight = right;
    }
  }

  return {
    left: firstLineLeft,
    top: minTop,
    width: Math.max(1, firstLineRight - firstLineLeft),
    height: Math.max(1, maxBottom - minTop),
  };
}

/**
 * Places the Office AI edit-request bar directly above the active selection,
 * flipping below when near the top edge and clamping strictly inside the viewport.
 */
export function computeOfficeEditBarPosition(
  input: OfficeEditBarPositionInput,
): OfficeEditBarPosition | null {
  const { selectionRect, viewportRect, barWidth, barHeight } = input;
  if (
    !Number.isFinite(selectionRect.left) ||
    !Number.isFinite(selectionRect.top) ||
    !Number.isFinite(selectionRect.width) ||
    !Number.isFinite(selectionRect.height) ||
    !Number.isFinite(viewportRect.width) ||
    !Number.isFinite(viewportRect.height) ||
    viewportRect.width <= 0 ||
    viewportRect.height <= 0
  ) {
    return null;
  }

  const selectionRight = selectionRect.left + selectionRect.width;
  const selectionBottom = selectionRect.top + selectionRect.height;
  const viewportRight = viewportRect.left + viewportRect.width;
  const viewportBottom = viewportRect.top + viewportRect.height;
  if (
    selectionBottom <= viewportRect.top ||
    selectionRect.top >= viewportBottom ||
    selectionRight <= viewportRect.left ||
    selectionRect.left >= viewportRight
  ) {
    return null;
  }

  const gap = input.gap ?? OFFICE_EDIT_BAR_GAP;
  const edgeInset = input.edgeInset ?? OFFICE_EDIT_BAR_EDGE_INSET;

  const availableWidth = Math.max(0, viewportRect.width - edgeInset * 2);
  const maxWidth = Math.round(availableWidth);
  const effectiveWidth = Math.min(barWidth, availableWidth);

  const minLeft = viewportRect.left + edgeInset;
  const maxLeft = Math.max(
    minLeft,
    viewportRect.left + viewportRect.width - edgeInset - effectiveWidth,
  );
  const visibleSelectionLeft = Math.max(selectionRect.left, viewportRect.left);
  const visibleSelectionRight = Math.min(selectionRight, viewportRight);
  const preferredLeft =
    input.align === "center"
      ? (visibleSelectionLeft + visibleSelectionRight) / 2 - effectiveWidth / 2
      : selectionRect.left;
  const left = Math.round(clamp(minLeft, preferredLeft, maxLeft));

  const minTop = viewportRect.top + edgeInset;
  const maxTop = Math.max(minTop, viewportRect.top + viewportRect.height - edgeInset - barHeight);
  const aboveTop = selectionRect.top - gap - barHeight;
  const belowTop = selectionRect.top + selectionRect.height + gap;

  let placement: "above" | "below" = "above";
  let rawTop = aboveTop;
  if (aboveTop < minTop && belowTop <= maxTop) {
    placement = "below";
    rawTop = belowTop;
  } else if (aboveTop < minTop && belowTop > maxTop) {
    // Selection spans most of the viewport; pick whichever side has more room and clamp inside.
    const roomAbove = selectionRect.top - viewportRect.top;
    const roomBelow =
      viewportRect.top + viewportRect.height - (selectionRect.top + selectionRect.height);
    placement = roomBelow > roomAbove ? "below" : "above";
    rawTop = placement === "below" ? belowTop : aboveTop;
  }

  const top = Math.round(clamp(minTop, rawTop, maxTop));

  return { left, top, maxWidth, placement };
}

export function formatOfficeEditRequestSnippet(input: {
  readonly label: string;
  readonly excerpt?: string | undefined;
  readonly instruction?: string | undefined;
  readonly isMarkdownTable?: boolean | undefined;
  readonly regionSummary?: string | undefined;
}): string {
  const header = input.regionSummary
    ? `> [${input.label} ${input.regionSummary}]`
    : `> [${input.label}]`;
  const excerpt = input.excerpt?.trim() ?? "";
  const instruction = input.instruction?.trim() ?? "";

  let quotedSection = header;
  if (excerpt) {
    quotedSection = input.isMarkdownTable
      ? `${header}\n${excerpt}`
      : `${header}\n> ${excerpt.slice(0, 2_000).split(/\r?\n/).join("\n> ")}`;
  }

  return instruction ? `${quotedSection}\n\n${instruction}` : quotedSection;
}
