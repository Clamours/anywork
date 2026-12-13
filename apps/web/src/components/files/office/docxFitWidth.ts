import { observeResize } from "~/lib/observeResize";

import { computeDocxFitWidthZoom, DOCX_DEFAULT_PAGE_WIDTH } from "./docxZoom.logic";

const ZOOM_DIFF_EPSILON = 0.001;

export interface ObserveDocxFitWidthOptions {
  readonly getZoom: () => number | undefined;
  /** Returns `false` if the editor handle is not mounted yet so the observer retries on mount. */
  readonly applyZoom: (zoom: number) => boolean;
  readonly sideClearance?: number;
  readonly resetHorizontalScroll?: boolean;
}

interface LastFitMeasurement {
  readonly outerWidth: number;
  readonly pageWidth: number;
  readonly appliedZoom: number;
}

function measureDocxUnscaledPageWidth(pagesHost: HTMLElement | null): number | null {
  if (!pagesHost) return null;
  const styleWidth = Number.parseFloat(pagesHost.style.width);
  if (Number.isFinite(styleWidth) && styleWidth > 0) {
    return styleWidth;
  }
  const offsetWidth = pagesHost.offsetWidth;
  return offsetWidth > 0 ? offsetWidth : null;
}

/**
 * Observes a BetterOffice DOCX editor container and keeps its zoom continuously fitted to the
 * visible scroll viewport width across container resizes and page-size changes.
 */
export function observeDocxFitWidth(
  host: HTMLElement,
  options: ObserveDocxFitWidthOptions,
): () => void {
  let scrollContainer: HTMLElement | null = null;
  let pagesHost: HTMLElement | null = null;
  let unobserveScrollResize: (() => void) | null = null;
  let unobservePagesResize: (() => void) | null = null;
  let frameId: number | null = null;
  let lastApplied: LastFitMeasurement | null = null;
  let resetScrollPending = Boolean(options.resetHorizontalScroll);

  const sync = () => {
    const nextScrollContainer = host.querySelector<HTMLElement>(".docx-editor__scroll-container");
    const nextPagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");

    if (nextScrollContainer !== scrollContainer) {
      unobserveScrollResize?.();
      unobserveScrollResize = null;
      scrollContainer = nextScrollContainer;
      if (scrollContainer) {
        unobserveScrollResize = observeResize(scrollContainer, scheduleSync);
      }
    }

    if (nextPagesHost !== pagesHost) {
      unobservePagesResize?.();
      unobservePagesResize = null;
      pagesHost = nextPagesHost;
      if (pagesHost) {
        unobservePagesResize = observeResize(pagesHost, scheduleSync);
      }
    }

    if (!scrollContainer) return;

    const viewportWidth = scrollContainer.clientWidth;
    if (viewportWidth <= 0) return;

    const viewportContainer = host.querySelector<HTMLElement>(".docx-editor__viewport") ?? host;
    const outerWidth =
      viewportContainer.clientWidth > 0 ? viewportContainer.clientWidth : viewportWidth;
    const pageWidth = measureDocxUnscaledPageWidth(pagesHost) ?? DOCX_DEFAULT_PAGE_WIDTH;

    const nextZoom = computeDocxFitWidthZoom({
      viewportWidth,
      pageWidth,
      ...(options.sideClearance !== undefined ? { sideClearance: options.sideClearance } : {}),
    });
    if (nextZoom === null) return;

    // Prevent vertical-scrollbar feedback oscillation when a single page sits right on the
    // height boundary: shrinking zoom can hide the scrollbar and widen clientWidth slightly,
    // so do not grow zoom back up while the outer viewport and page width are unchanged.
    if (
      lastApplied !== null &&
      lastApplied.outerWidth === outerWidth &&
      lastApplied.pageWidth === pageWidth &&
      nextZoom > lastApplied.appliedZoom
    ) {
      return;
    }

    const currentZoom = options.getZoom();
    if (currentZoom === undefined || Math.abs(currentZoom - nextZoom) >= ZOOM_DIFF_EPSILON) {
      if (!options.applyZoom(nextZoom)) {
        return;
      }
    }
    lastApplied = { outerWidth, pageWidth, appliedZoom: nextZoom };

    if (resetScrollPending) {
      scrollContainer.scrollLeft = 0;
      resetScrollPending = false;
    }
  };

  const scheduleSync = () => {
    if (frameId !== null) return;
    frameId = requestAnimationFrame(() => {
      frameId = null;
      sync();
    });
  };

  const handleMutation = (records: ReadonlyArray<MutationRecord>) => {
    // Once scroll container and pages host are mounted, ResizeObserver tracks all width changes;
    // skip high-frequency selection highlight and caret churn inside `[data-docx-pages-host]`.
    if (
      scrollContainer?.isConnected &&
      pagesHost?.isConnected &&
      records.length > 0 &&
      records.every((record) => record.target === pagesHost || pagesHost!.contains(record.target))
    ) {
      return;
    }

    // When pages first mount after worker layout finishes, sync immediately in the microtask
    // before paint so A4/landscape documents snap to their exact fit zoom without a 1-frame jump.
    if (pagesHost === null && host.querySelector("[data-docx-pages-host]") !== null) {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      sync();
      return;
    }
    scheduleSync();
  };

  const mutationObserver =
    typeof MutationObserver === "function" ? new MutationObserver(handleMutation) : null;
  mutationObserver?.observe(host, { childList: true, subtree: true });

  sync();

  return () => {
    if (frameId !== null) {
      cancelAnimationFrame(frameId);
      frameId = null;
    }
    mutationObserver?.disconnect();
    unobserveScrollResize?.();
    unobservePagesResize?.();
  };
}
