import { observeResize } from "~/lib/observeResize";

import {
  computeComposerScrollTopAdjustment,
  computeDocxCommentLayout,
  DOCX_COMMENT_SIDEBAR_WIDTH,
  DOCX_DEFAULT_LEFT_CLEARANCE,
  DOCX_OUTLINE_BUTTON_CLEARANCE,
  DOCX_OUTLINE_OPEN_CLEARANCE,
  type DocxCommentLayout,
} from "./docxCommentLayout.logic";

const TRACKED_CHANGES_ONLY_SIDEBAR_WIDTH = 240;

const SIDEBAR_ATTR_LAYOUT = "data-bo-sidebar-layout";
const SIDEBAR_ATTR_FLOATING = "data-bo-sidebar-floating";
const SIDEBAR_ATTR_TRIGGER = "data-bo-trigger-clamped";

function measureLeftClearance(root: HTMLElement): number {
  const outlineNav = root.querySelector<HTMLElement>(".docx-outline-nav");
  if (outlineNav) {
    const measured = outlineNav.offsetWidth;
    return measured > 0
      ? Math.max(DOCX_OUTLINE_OPEN_CLEARANCE, Math.ceil(measured + 28))
      : DOCX_OUTLINE_OPEN_CLEARANCE;
  }
  if (root.querySelector(".docx-outline-toggle")) {
    return DOCX_OUTLINE_BUTTON_CLEARANCE;
  }
  return DOCX_DEFAULT_LEFT_CLEARANCE;
}

function findPageMeasureTarget(root: HTMLElement): HTMLElement | null {
  const pagesHost = root.querySelector<HTMLElement>("[data-docx-pages-host]");
  if (pagesHost) {
    return pagesHost.parentElement ?? pagesHost;
  }
  return root.querySelector<HTMLElement>(".paged-editor__page");
}

function measureRenderedPageWidth(target: HTMLElement | null): number {
  if (!target) return 0;
  const rectWidth = target.getBoundingClientRect().width;
  if (rectWidth > 0) return rectWidth;
  return target.offsetWidth;
}

function resolvePreferredSidebarWidth(sidebar: HTMLElement | null): number {
  if (sidebar && !sidebar.querySelector(".docx-comment-composer, .docx-comment-card")) {
    return TRACKED_CHANGES_ONLY_SIDEBAR_WIDTH;
  }
  return DOCX_COMMENT_SIDEBAR_WIDTH;
}

function layoutEquals(a: DocxCommentLayout | null, b: DocxCommentLayout | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.floating === b.floating &&
    a.sidebarWidth === b.sidebarWidth &&
    a.sidebarLeft === b.sidebarLeft &&
    a.contentMinWidth === b.contentMinWidth &&
    a.pagedAreaPaddingRight === b.pagedAreaPaddingRight &&
    a.triggerLeft === b.triggerLeft
  );
}

function applyLayout(host: HTMLElement, layout: DocxCommentLayout | null): void {
  if (!layout) {
    host.removeAttribute(SIDEBAR_ATTR_LAYOUT);
    host.removeAttribute(SIDEBAR_ATTR_FLOATING);
    host.removeAttribute(SIDEBAR_ATTR_TRIGGER);
    host.style.removeProperty("--bo-doc-min-width");
    host.style.removeProperty("--bo-doc-padding-right");
    host.style.removeProperty("--bo-sidebar-width");
    host.style.removeProperty("--bo-sidebar-left");
    host.style.removeProperty("--bo-add-comment-left");
    return;
  }

  host.setAttribute(SIDEBAR_ATTR_LAYOUT, "ready");
  host.setAttribute(SIDEBAR_ATTR_FLOATING, layout.floating ? "true" : "false");
  host.setAttribute(SIDEBAR_ATTR_TRIGGER, "true");
  host.style.setProperty("--bo-doc-min-width", `${layout.contentMinWidth}px`);
  host.style.setProperty("--bo-doc-padding-right", `${layout.pagedAreaPaddingRight}px`);
  host.style.setProperty("--bo-sidebar-width", `${layout.sidebarWidth}px`);
  host.style.setProperty("--bo-sidebar-left", `${layout.sidebarLeft}px`);
  host.style.setProperty("--bo-add-comment-left", `${layout.triggerLeft}px`);
}

/**
 * Observes a BetterOffice DOCX editor container and keeps its comment/review sidebar
 * and floating add-comment trigger strictly inside the visible document scroll viewport.
 */
export function observeDocxCommentLayout(host: HTMLElement): () => void {
  let scrollContainer: HTMLElement | null = null;
  let pageTarget: HTMLElement | null = null;
  let unobserveScrollResize: (() => void) | null = null;
  let unobservePageResize: (() => void) | null = null;
  let lastLayout: DocxCommentLayout | null = null;
  let lastScrollLeft = 0;
  let hadComposer = false;
  let scrollFrameId: number | null = null;
  let composerFrameId: number | null = null;

  const ensureComposerVisibleVertically = () => {
    composerFrameId = null;
    if (!scrollContainer) return;
    const composer = host.querySelector<HTMLElement>(".docx-comment-composer");
    if (!composer) return;
    const scrollRect = scrollContainer.getBoundingClientRect();
    const composerRect = composer.getBoundingClientRect();
    if (composerRect.height <= 0 || scrollContainer.clientHeight <= 0) return;

    const nextScrollTop = computeComposerScrollTopAdjustment({
      scrollTop: scrollContainer.scrollTop,
      viewportTop: scrollRect.top,
      viewportHeight: scrollContainer.clientHeight,
      composerTop: composerRect.top,
      composerBottom: composerRect.bottom,
    });
    if (nextScrollTop !== null && nextScrollTop !== scrollContainer.scrollTop) {
      scrollContainer.scrollTop = nextScrollTop;
    }
  };

  const syncLayout = () => {
    const nextScrollContainer = host.querySelector<HTMLElement>(".docx-editor__scroll-container");
    const nextPageTarget = findPageMeasureTarget(host);

    if (nextScrollContainer !== scrollContainer) {
      if (scrollContainer) {
        scrollContainer.removeEventListener("scroll", handleScroll);
      }
      unobserveScrollResize?.();
      unobserveScrollResize = null;
      scrollContainer = nextScrollContainer;
      if (scrollContainer) {
        lastScrollLeft = scrollContainer.scrollLeft;
        scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
        unobserveScrollResize = observeResize(scrollContainer, syncLayout);
      }
    }

    if (nextPageTarget !== pageTarget) {
      unobservePageResize?.();
      unobservePageResize = null;
      pageTarget = nextPageTarget;
      if (pageTarget) {
        unobservePageResize = observeResize(pageTarget, syncLayout);
      }
    }

    const sidebar = host.querySelector<HTMLElement>(".docx-unified-sidebar");
    const composer = host.querySelector<HTMLElement>(".docx-comment-composer");
    const composerMounted = composer !== null;
    if (composerMounted && !hadComposer) {
      if (composerFrameId !== null) cancelAnimationFrame(composerFrameId);
      composerFrameId = requestAnimationFrame(ensureComposerVisibleVertically);
    }
    hadComposer = composerMounted;

    if (!scrollContainer) {
      if (lastLayout !== null) {
        lastLayout = null;
        applyLayout(host, null);
      }
      return;
    }

    lastScrollLeft = scrollContainer.scrollLeft;
    const nextLayout = computeDocxCommentLayout({
      viewportWidth: scrollContainer.clientWidth,
      scrollLeft: lastScrollLeft,
      pageWidth: measureRenderedPageWidth(pageTarget),
      leftClearance: measureLeftClearance(host),
      sidebarMounted: sidebar !== null,
      preferredSidebarWidth: resolvePreferredSidebarWidth(sidebar),
    });

    if (!layoutEquals(lastLayout, nextLayout)) {
      lastLayout = nextLayout;
      applyLayout(host, nextLayout);
    }
  };

  const handleScroll = () => {
    if (!scrollContainer) return;
    if (scrollContainer.scrollLeft === lastScrollLeft) return;
    if (scrollFrameId !== null) return;
    scrollFrameId = requestAnimationFrame(() => {
      scrollFrameId = null;
      syncLayout();
    });
  };

  const mutationObserver =
    typeof MutationObserver === "function" ? new MutationObserver(syncLayout) : null;

  mutationObserver?.observe(host, { childList: true, subtree: true });
  syncLayout();

  return () => {
    if (scrollFrameId !== null) cancelAnimationFrame(scrollFrameId);
    if (composerFrameId !== null) cancelAnimationFrame(composerFrameId);
    if (scrollContainer) {
      scrollContainer.removeEventListener("scroll", handleScroll);
    }
    unobserveScrollResize?.();
    unobservePageResize?.();
    mutationObserver?.disconnect();
    applyLayout(host, null);
  };
}
