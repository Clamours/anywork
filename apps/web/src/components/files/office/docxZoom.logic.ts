import {
  DOCX_DEFAULT_LEFT_CLEARANCE,
  DOCX_OUTLINE_BUTTON_CLEARANCE,
} from "./docxCommentLayout.logic";

/** Standard US Letter page width at 96 DPI (matches BetterOffice's pre-layout fallback). */
export const DOCX_DEFAULT_PAGE_WIDTH = 816;
export const DOCX_MIN_ZOOM = 0.25;
export const DOCX_MAX_ZOOM = 3;
const DOCX_FIT_MIN_ZOOM = DOCX_MIN_ZOOM;
export const DOCX_FIT_MAX_ZOOM = 2;
const DOCX_ZOOM_STEP = 0.05;
export const DOCX_ZOOM_PRESETS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const;

const ZOOM_MATCH_EPSILON = 0.001;
const FLOOR_EPSILON = 1e-9;

export interface DocxFitWidthZoomInput {
  readonly viewportWidth: number;
  readonly pageWidth: number;
  /** Symmetric horizontal gutter reserved on each side of the page. */
  readonly sideClearance?: number;
}

/**
 * Computes the largest whole-percent zoom level that fits `pageWidth` inside `viewportWidth`
 * while preserving BetterOffice's symmetric side clearance (`2 * sideClearance`) so the
 * scroll container stays free of horizontal overflow.
 */
export function computeDocxFitWidthZoom(input: DocxFitWidthZoomInput): number | null {
  const { viewportWidth, pageWidth } = input;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) return null;

  const sideClearance =
    input.sideClearance !== undefined && Number.isFinite(input.sideClearance)
      ? Math.max(0, input.sideClearance)
      : DOCX_DEFAULT_LEFT_CLEARANCE;
  const availableWidth = viewportWidth - sideClearance * 2;
  if (availableWidth <= 0) {
    return DOCX_FIT_MIN_ZOOM;
  }

  const raw = availableWidth / pageWidth;
  // Floor to whole percent so `pageWidth * zoom + 2 * sideClearance <= viewportWidth` holds
  // without introducing a 1-3px horizontal scrollbar.
  const floored = Math.floor((raw + FLOOR_EPSILON) * 100) / 100;
  return Math.min(DOCX_FIT_MAX_ZOOM, Math.max(DOCX_FIT_MIN_ZOOM, floored));
}

export function resolveDocxFitSideClearance(hasOutlineControl: boolean): number {
  return hasOutlineControl ? DOCX_OUTLINE_BUTTON_CLEARANCE : DOCX_DEFAULT_LEFT_CLEARANCE;
}

export function matchDocxZoomPreset(
  zoom: number,
  presets: readonly number[] = DOCX_ZOOM_PRESETS,
): number | null {
  if (!Number.isFinite(zoom)) return null;
  return presets.find((level) => Math.abs(level - zoom) < ZOOM_MATCH_EPSILON) ?? null;
}

export function stepDocxZoom(
  currentZoom: number,
  direction: -1 | 1,
  step: number = DOCX_ZOOM_STEP,
): number | null {
  if (!Number.isFinite(currentZoom) || !Number.isFinite(step) || step <= 0) return null;
  if (direction > 0) {
    if (currentZoom >= DOCX_MAX_ZOOM - ZOOM_MATCH_EPSILON) return null;
    const next = Math.round((currentZoom + step) * 100) / 100;
    return Math.min(DOCX_MAX_ZOOM, next);
  }
  if (currentZoom <= DOCX_MIN_ZOOM + ZOOM_MATCH_EPSILON) return null;
  const next = Math.round((currentZoom - step) * 100) / 100;
  return Math.max(DOCX_MIN_ZOOM, next);
}
