export const DOCX_COMMENT_SIDEBAR_WIDTH = 268;
export const DOCX_COMMENT_SIDEBAR_GAP = 12;
export const DOCX_COMMENT_EDGE_INSET = 12;
const DOCX_ADD_COMMENT_TRIGGER_GAP = 20;
const DOCX_ADD_COMMENT_TRIGGER_SIDEBAR_GAP = 8;
export const DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH = 14;
export const DOCX_OUTLINE_OPEN_CLEARANCE = 268;
export const DOCX_OUTLINE_BUTTON_CLEARANCE = 64;
/** Flush left-edge outline tab width (26px) plus comfortable breathing gutter beside the page. */
export const DOCX_OUTLINE_EDGE_TAB_CLEARANCE = 36;
export const DOCX_DEFAULT_LEFT_CLEARANCE = 20;

interface DocxCommentViewportMetrics {
  readonly viewportWidth: number;
  readonly scrollLeft: number;
  readonly pageWidth: number;
  readonly leftClearance: number;
  readonly sidebarMounted: boolean;
  readonly preferredSidebarWidth?: number;
}

export interface DocxCommentLayout {
  readonly floating: boolean;
  readonly sidebarWidth: number;
  readonly sidebarLeft: number;
  readonly contentMinWidth: number;
  readonly pagedAreaPaddingRight: number;
  readonly triggerLeft: number;
}

function clamp(min: number, value: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Keeps BetterOffice's DOCX comment sidebar and add-comment trigger inside the visible scroll
 * viewport: docks side-by-side when wide enough, or floats clamped inside narrow split panes.
 */
export function computeDocxCommentLayout(
  metrics: DocxCommentViewportMetrics,
): DocxCommentLayout | null {
  const { viewportWidth, pageWidth } = metrics;
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(pageWidth) ||
    viewportWidth <= DOCX_COMMENT_EDGE_INSET * 2 ||
    pageWidth <= 0
  ) {
    return null;
  }

  const scrollLeft = Number.isFinite(metrics.scrollLeft) ? Math.max(0, metrics.scrollLeft) : 0;
  const leftClearance = Number.isFinite(metrics.leftClearance)
    ? Math.max(0, metrics.leftClearance)
    : DOCX_DEFAULT_LEFT_CLEARANCE;
  const preferredSidebarWidth = metrics.preferredSidebarWidth ?? DOCX_COMMENT_SIDEBAR_WIDTH;

  const availableInline = Math.max(0, viewportWidth - DOCX_COMMENT_EDGE_INSET * 2);
  const sidebarWidth = Math.round(Math.min(preferredSidebarWidth, availableInline));
  const baseMinWidth = Math.ceil(pageWidth + leftClearance * 2);
  const sideBySideRequiredWidth = Math.ceil(
    leftClearance + pageWidth + DOCX_COMMENT_SIDEBAR_GAP + sidebarWidth + DOCX_COMMENT_EDGE_INSET,
  );
  const canDockSideBySide = viewportWidth >= sideBySideRequiredWidth;

  const visibleLeft = scrollLeft + DOCX_COMMENT_EDGE_INSET;
  const visibleRight = scrollLeft + viewportWidth - DOCX_COMMENT_EDGE_INSET;

  let contentMinWidth: number;
  let pagedAreaPaddingRight: number;
  let sidebarPageRight: number;

  if (canDockSideBySide) {
    contentMinWidth = Math.max(baseMinWidth, sideBySideRequiredWidth);
    const layoutWidth = Math.max(viewportWidth, contentMinWidth);
    const requiredShift = Math.max(
      0,
      Math.ceil(
        pageWidth / 2 +
          DOCX_COMMENT_SIDEBAR_GAP +
          sidebarWidth +
          DOCX_COMMENT_EDGE_INSET -
          layoutWidth / 2,
      ),
    );
    const maxShift = Math.max(0, Math.floor((layoutWidth - pageWidth) / 2 - leftClearance));
    const shift = Math.min(requiredShift, maxShift);
    pagedAreaPaddingRight = shift * 2;
    sidebarPageRight = (layoutWidth - pagedAreaPaddingRight) / 2 + pageWidth / 2;
  } else {
    contentMinWidth = baseMinWidth;
    pagedAreaPaddingRight = 0;
    const layoutWidth = Math.max(viewportWidth, contentMinWidth);
    sidebarPageRight = layoutWidth / 2 + pageWidth / 2;
  }

  const desiredSidebarLeft = sidebarPageRight + DOCX_COMMENT_SIDEBAR_GAP;
  const maxSidebarLeft = Math.max(visibleLeft, visibleRight - sidebarWidth);
  const sidebarLeft = Math.round(clamp(visibleLeft, desiredSidebarLeft, maxSidebarLeft));

  const activeTriggerPageRight = metrics.sidebarMounted
    ? sidebarPageRight
    : Math.max(viewportWidth, baseMinWidth) / 2 + pageWidth / 2;
  const minTriggerLeft = visibleLeft + DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH;
  const maxTriggerLeft = Math.max(
    minTriggerLeft,
    visibleRight - DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH,
  );
  // When comments are open, keep the add-comment trigger clear to the left of the sidebar
  // so it never overlaps existing comment cards or their top-right action buttons.
  const triggerClearOfSidebar =
    sidebarLeft - DOCX_ADD_COMMENT_TRIGGER_SIDEBAR_GAP - DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH;
  const desiredTriggerLeft =
    metrics.sidebarMounted && triggerClearOfSidebar >= minTriggerLeft
      ? Math.min(activeTriggerPageRight + DOCX_ADD_COMMENT_TRIGGER_GAP, triggerClearOfSidebar)
      : activeTriggerPageRight + DOCX_ADD_COMMENT_TRIGGER_GAP;
  const triggerLeft = Math.round(clamp(minTriggerLeft, desiredTriggerLeft, maxTriggerLeft));

  return {
    floating: !canDockSideBySide,
    sidebarWidth,
    sidebarLeft,
    contentMinWidth,
    pagedAreaPaddingRight,
    triggerLeft,
  };
}

export function computeComposerScrollTopAdjustment(params: {
  readonly scrollTop: number;
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly composerTop: number;
  readonly composerBottom: number;
  readonly edgeInset?: number;
}): number | null {
  const inset = params.edgeInset ?? DOCX_COMMENT_EDGE_INSET;
  const visibleTop = params.viewportTop + inset;
  const visibleBottom = params.viewportTop + params.viewportHeight - inset;

  if (visibleBottom <= visibleTop) {
    return null;
  }

  if (params.composerTop < visibleTop) {
    return Math.max(0, Math.round(params.scrollTop - (visibleTop - params.composerTop)));
  }

  if (params.composerBottom > visibleBottom) {
    const maxAllowedDownDelta = Math.max(0, params.composerTop - visibleTop);
    const neededDelta = params.composerBottom - visibleBottom;
    const appliedDelta = Math.min(neededDelta, maxAllowedDownDelta);
    if (appliedDelta <= 0) return null;
    return Math.round(params.scrollTop + appliedDelta);
  }

  return null;
}
