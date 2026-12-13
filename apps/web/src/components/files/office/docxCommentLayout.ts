import { observeResize } from "~/lib/observeResize";

import {
  computeComposerScrollTopAdjustment,
  computeDocxCommentLayout,
  DOCX_COMMENT_SIDEBAR_WIDTH,
  DOCX_DEFAULT_LEFT_CLEARANCE,
  DOCX_OUTLINE_BUTTON_CLEARANCE,
  DOCX_OUTLINE_EDGE_TAB_CLEARANCE,
  DOCX_OUTLINE_OPEN_CLEARANCE,
  type DocxCommentLayout,
} from "./docxCommentLayout.logic";

const TRACKED_CHANGES_ONLY_SIDEBAR_WIDTH = 240;

const SIDEBAR_ATTR_FLOATING = "data-bo-sidebar-floating";
const SIDEBAR_ATTR_SCROLL = "data-bo-sidebar-scroll";
const SIDEBAR_ATTR_AREA = "data-bo-sidebar-area";
const SIDEBAR_ATTR_POSITIONED = "data-bo-sidebar-positioned";
const SIDEBAR_ATTR_TRIGGER = "data-bo-trigger-clamped";

interface AppliedCommentTargets {
  readonly scrollInner: HTMLElement | null;
  readonly pagedArea: HTMLElement | null;
  readonly sidebar: HTMLElement | null;
  readonly trigger: HTMLElement | null;
}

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
  if (root.querySelector('[data-testid="docx-outline-trigger"]')) {
    return DOCX_OUTLINE_EDGE_TAB_CLEARANCE;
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

function findScrollInnerForSidebar(
  scrollContainer: HTMLElement,
  sidebar: HTMLElement,
): HTMLElement | null {
  let current: HTMLElement | null = sidebar;
  while (current && current.parentElement !== scrollContainer) {
    current = current.parentElement;
  }
  return current && current.parentElement === scrollContainer ? current : null;
}

function findAddCommentTrigger(
  host: HTMLElement,
  scrollContainer: HTMLElement,
): HTMLElement | null {
  if (host.getAttribute("data-bo-ai-edit") === "true") {
    return null;
  }
  const reviewLayer = scrollContainer.querySelector<HTMLElement>(".docx-review-layer");
  const parent = reviewLayer?.parentElement;
  if (!parent) return null;
  for (const child of parent.children) {
    if (child instanceof HTMLButtonElement && child.type === "button") {
      return child;
    }
  }
  return null;
}

function clearScrollInner(element: HTMLElement | null): void {
  if (!element) return;
  element.removeAttribute(SIDEBAR_ATTR_SCROLL);
  element.style.removeProperty("--bo-doc-min-width");
}

function clearPagedArea(element: HTMLElement | null): void {
  if (!element) return;
  element.removeAttribute(SIDEBAR_ATTR_AREA);
  element.style.removeProperty("--bo-doc-padding-right");
}

function clearSidebar(element: HTMLElement | null): void {
  if (!element) return;
  element.removeAttribute(SIDEBAR_ATTR_POSITIONED);
  element.style.removeProperty("--bo-sidebar-width");
  element.style.removeProperty("--bo-sidebar-left");
}

function clearTrigger(element: HTMLElement | null): void {
  if (!element) return;
  element.removeAttribute(SIDEBAR_ATTR_TRIGGER);
  element.style.removeProperty("--bo-add-comment-left");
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

function targetsEqual(a: AppliedCommentTargets, b: AppliedCommentTargets): boolean {
  return (
    a.scrollInner === b.scrollInner &&
    a.pagedArea === b.pagedArea &&
    a.sidebar === b.sidebar &&
    a.trigger === b.trigger
  );
}

/**
 * Keeps BetterOffice's DOCX comment sidebar and add-comment trigger inside the visible viewport.
 * Writes non-inheriting `@property` variables directly to target elements to avoid host-wide style recalc.
 */
export function observeDocxCommentLayout(host: HTMLElement): () => void {
  let scrollContainer: HTMLElement | null = null;
  let pagesHost: HTMLElement | null = null;
  let pageTarget: HTMLElement | null = null;
  let unobserveScrollResize: (() => void) | null = null;
  let unobservePageResize: (() => void) | null = null;
  let lastLayout: DocxCommentLayout | null = null;
  let lastTargets: AppliedCommentTargets = {
    scrollInner: null,
    pagedArea: null,
    sidebar: null,
    trigger: null,
  };
  let lastFloatingAttr: "true" | "false" | null = null;
  let lastScrollLeft = 0;
  let hadComposer = false;
  let scrollFrameId: number | null = null;
  let mutationFrameId: number | null = null;
  let composerFrameId: number | null = null;

  const clearAllApplied = () => {
    clearScrollInner(lastTargets.scrollInner);
    clearPagedArea(lastTargets.pagedArea);
    clearSidebar(lastTargets.sidebar);
    clearTrigger(lastTargets.trigger);
    lastTargets = {
      scrollInner: null,
      pagedArea: null,
      sidebar: null,
      trigger: null,
    };
    if (lastFloatingAttr !== null) {
      host.removeAttribute(SIDEBAR_ATTR_FLOATING);
      lastFloatingAttr = null;
    }
    lastLayout = null;
  };

  const applyTargets = (
    nextTargets: AppliedCommentTargets,
    nextLayout: DocxCommentLayout | null,
  ) => {
    if (!nextLayout || (nextTargets.sidebar === null && nextTargets.trigger === null)) {
      if (
        lastLayout !== null ||
        lastFloatingAttr !== null ||
        lastTargets.scrollInner !== null ||
        lastTargets.pagedArea !== null ||
        lastTargets.sidebar !== null ||
        lastTargets.trigger !== null
      ) {
        clearAllApplied();
      }
      return;
    }

    if (targetsEqual(lastTargets, nextTargets) && layoutEquals(lastLayout, nextLayout)) {
      return;
    }

    if (lastTargets.scrollInner !== nextTargets.scrollInner) {
      clearScrollInner(lastTargets.scrollInner);
    }
    if (lastTargets.pagedArea !== nextTargets.pagedArea) {
      clearPagedArea(lastTargets.pagedArea);
    }
    if (lastTargets.sidebar !== nextTargets.sidebar) {
      clearSidebar(lastTargets.sidebar);
    }
    if (lastTargets.trigger !== nextTargets.trigger) {
      clearTrigger(lastTargets.trigger);
    }

    if (nextTargets.sidebar && nextTargets.scrollInner && nextTargets.pagedArea) {
      nextTargets.scrollInner.setAttribute(SIDEBAR_ATTR_SCROLL, "ready");
      nextTargets.scrollInner.style.setProperty(
        "--bo-doc-min-width",
        `${nextLayout.contentMinWidth}px`,
      );
      nextTargets.pagedArea.setAttribute(SIDEBAR_ATTR_AREA, "ready");
      nextTargets.pagedArea.style.setProperty(
        "--bo-doc-padding-right",
        `${nextLayout.pagedAreaPaddingRight}px`,
      );
      nextTargets.sidebar.setAttribute(SIDEBAR_ATTR_POSITIONED, "true");
      nextTargets.sidebar.style.setProperty("--bo-sidebar-width", `${nextLayout.sidebarWidth}px`);
      nextTargets.sidebar.style.setProperty("--bo-sidebar-left", `${nextLayout.sidebarLeft}px`);

      const nextFloatingAttr = nextLayout.floating ? "true" : "false";
      if (lastFloatingAttr !== nextFloatingAttr) {
        host.setAttribute(SIDEBAR_ATTR_FLOATING, nextFloatingAttr);
        lastFloatingAttr = nextFloatingAttr;
      }
    } else if (lastFloatingAttr !== null) {
      host.removeAttribute(SIDEBAR_ATTR_FLOATING);
      lastFloatingAttr = null;
    }

    if (nextTargets.trigger) {
      nextTargets.trigger.setAttribute(SIDEBAR_ATTR_TRIGGER, "true");
      nextTargets.trigger.style.setProperty("--bo-add-comment-left", `${nextLayout.triggerLeft}px`);
    }

    lastTargets = nextTargets;
    lastLayout = nextLayout;
  };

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
    const nextPagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
    pagesHost = nextPagesHost;
    const nextPageTarget = nextPagesHost
      ? (nextPagesHost.parentElement ?? nextPagesHost)
      : findPageMeasureTarget(host);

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

    if (!scrollContainer) {
      applyTargets({ scrollInner: null, pagedArea: null, sidebar: null, trigger: null }, null);
      hadComposer = false;
      return;
    }

    const sidebar = scrollContainer.querySelector<HTMLElement>(".docx-unified-sidebar");
    const trigger = findAddCommentTrigger(host, scrollContainer);
    const composer = sidebar ? sidebar.querySelector<HTMLElement>(".docx-comment-composer") : null;
    const composerMounted = composer !== null;
    if (composerMounted && !hadComposer) {
      if (composerFrameId !== null) cancelAnimationFrame(composerFrameId);
      composerFrameId = requestAnimationFrame(ensureComposerVisibleVertically);
    }
    hadComposer = composerMounted;

    // Fast path: when neither the comment sidebar nor a visible add-comment trigger is mounted,
    // avoid layout reads and style writes completely.
    if (!sidebar && !trigger) {
      applyTargets({ scrollInner: null, pagedArea: null, sidebar: null, trigger: null }, null);
      return;
    }

    const scrollInner = sidebar ? findScrollInnerForSidebar(scrollContainer, sidebar) : null;
    const pagedArea = sidebar ? sidebar.parentElement : null;

    lastScrollLeft = scrollContainer.scrollLeft;
    const nextLayout = computeDocxCommentLayout({
      viewportWidth: scrollContainer.clientWidth,
      scrollLeft: lastScrollLeft,
      pageWidth: measureRenderedPageWidth(pageTarget),
      leftClearance: measureLeftClearance(host),
      sidebarMounted: sidebar !== null,
      preferredSidebarWidth: resolvePreferredSidebarWidth(sidebar),
    });

    applyTargets({ scrollInner, pagedArea, sidebar, trigger }, nextLayout);
  };

  const scheduleMutationSync = () => {
    if (mutationFrameId !== null) return;
    mutationFrameId = requestAnimationFrame(() => {
      mutationFrameId = null;
      syncLayout();
    });
  };

  const isInsidePagesHost = (node: Node): boolean => {
    const activePagesHost = pagesHost?.isConnected ? pagesHost : null;
    return activePagesHost !== null && (node === activePagesHost || activePagesHost.contains(node));
  };

  const handleMutation = (records: ReadonlyArray<MutationRecord>) => {
    // Ignore high-frequency selection highlight and caret DOM churn inside `[data-docx-pages-host]`
    // while dragging text; comment sidebars and triggers live outside the pages host.
    if (
      scrollContainer?.isConnected &&
      records.length > 0 &&
      records.every((record) => isInsidePagesHost(record.target))
    ) {
      return;
    }

    // Sync immediately before paint only when a comment sidebar or active add-comment trigger is
    // present (or was previously applied and needs cleanup); coalesce all other DOM churn.
    if (
      lastTargets.sidebar !== null ||
      lastTargets.trigger !== null ||
      host.querySelector(".docx-unified-sidebar") !== null
    ) {
      if (mutationFrameId !== null) {
        cancelAnimationFrame(mutationFrameId);
        mutationFrameId = null;
      }
      syncLayout();
      return;
    }
    scheduleMutationSync();
  };

  const handleScroll = () => {
    if (!scrollContainer) return;
    if (lastTargets.sidebar === null && lastTargets.trigger === null) return;
    if (scrollContainer.scrollLeft === lastScrollLeft) return;
    if (scrollFrameId !== null) return;
    scrollFrameId = requestAnimationFrame(() => {
      scrollFrameId = null;
      syncLayout();
    });
  };

  const mutationObserver =
    typeof MutationObserver === "function" ? new MutationObserver(handleMutation) : null;

  mutationObserver?.observe(host, { childList: true, subtree: true });
  syncLayout();

  return () => {
    if (scrollFrameId !== null) cancelAnimationFrame(scrollFrameId);
    if (mutationFrameId !== null) cancelAnimationFrame(mutationFrameId);
    if (composerFrameId !== null) cancelAnimationFrame(composerFrameId);
    if (scrollContainer) {
      scrollContainer.removeEventListener("scroll", handleScroll);
    }
    unobserveScrollResize?.();
    unobservePageResize?.();
    mutationObserver?.disconnect();
    clearAllApplied();
  };
}
