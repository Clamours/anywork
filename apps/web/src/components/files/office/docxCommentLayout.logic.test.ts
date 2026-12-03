import { describe, expect, it } from "vite-plus/test";

import {
  computeComposerScrollTopAdjustment,
  computeDocxCommentLayout,
  DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH,
  DOCX_COMMENT_EDGE_INSET,
  DOCX_COMMENT_SIDEBAR_GAP,
  DOCX_COMMENT_SIDEBAR_WIDTH,
  DOCX_OUTLINE_BUTTON_CLEARANCE,
  DOCX_OUTLINE_OPEN_CLEARANCE,
} from "./docxCommentLayout.logic";

describe("computeDocxCommentLayout", () => {
  it("clamps the comment sidebar inside a split-pane viewport without shifting the page or adding horizontal overflow", () => {
    const layout = computeDocxCommentLayout({
      viewportWidth: 750,
      scrollLeft: 0,
      pageWidth: 612,
      leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
      sidebarMounted: true,
    });

    expect(layout).not.toBeNull();
    expect(layout!.floating).toBe(true);
    expect(layout!.sidebarWidth).toBe(DOCX_COMMENT_SIDEBAR_WIDTH);
    expect(layout!.pagedAreaPaddingRight).toBe(0);
    expect(layout!.contentMinWidth).toBe(612 + DOCX_OUTLINE_BUTTON_CLEARANCE * 2);
    expect(layout!.sidebarLeft).toBeGreaterThanOrEqual(DOCX_COMMENT_EDGE_INSET);
    expect(layout!.sidebarLeft + layout!.sidebarWidth).toBeLessThanOrEqual(
      750 - DOCX_COMMENT_EDGE_INSET,
    );
    expect(layout!.sidebarLeft + layout!.sidebarWidth).toBe(750 - DOCX_COMMENT_EDGE_INSET);
    expect(layout!.triggerLeft + DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH).toBeLessThan(
      layout!.sidebarLeft,
    );
  });

  it("docks the sidebar cleanly beside the page on wide viewports with gentle left shift when needed", () => {
    const wide = computeDocxCommentLayout({
      viewportWidth: 1400,
      scrollLeft: 0,
      pageWidth: 612,
      leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
      sidebarMounted: true,
    });
    expect(wide).not.toBeNull();
    expect(wide!.floating).toBe(false);
    expect(wide!.pagedAreaPaddingRight).toBe(0);
    expect(wide!.sidebarLeft).toBe(700 + 306 + DOCX_COMMENT_SIDEBAR_GAP);
    expect(wide!.sidebarLeft + wide!.sidebarWidth).toBeLessThanOrEqual(
      1400 - DOCX_COMMENT_EDGE_INSET,
    );

    const mediumWide = computeDocxCommentLayout({
      viewportWidth: 1050,
      scrollLeft: 0,
      pageWidth: 612,
      leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
      sidebarMounted: true,
    });
    expect(mediumWide).not.toBeNull();
    expect(mediumWide!.floating).toBe(false);
    expect(mediumWide!.pagedAreaPaddingRight).toBeGreaterThan(0);
    const shiftedPageLeft = (1050 - mediumWide!.pagedAreaPaddingRight) / 2 - 612 / 2;
    const shiftedPageRight = shiftedPageLeft + 612;
    expect(shiftedPageLeft).toBeGreaterThanOrEqual(DOCX_OUTLINE_BUTTON_CLEARANCE);
    expect(mediumWide!.sidebarLeft).toBe(Math.round(shiftedPageRight + DOCX_COMMENT_SIDEBAR_GAP));
    expect(mediumWide!.sidebarLeft + mediumWide!.sidebarWidth).toBeLessThanOrEqual(
      1050 - DOCX_COMMENT_EDGE_INSET,
    );
  });

  it("tracks horizontal scrolling on zoomed-in documents and keeps both sidebar and trigger visible", () => {
    const layout = computeDocxCommentLayout({
      viewportWidth: 600,
      scrollLeft: 180,
      pageWidth: 816,
      leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
      sidebarMounted: false,
    });

    expect(layout).not.toBeNull();
    expect(layout!.floating).toBe(true);
    expect(layout!.sidebarLeft).toBeGreaterThanOrEqual(180 + DOCX_COMMENT_EDGE_INSET);
    expect(layout!.sidebarLeft + layout!.sidebarWidth).toBeLessThanOrEqual(
      180 + 600 - DOCX_COMMENT_EDGE_INSET,
    );
    expect(layout!.triggerLeft - DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH).toBeGreaterThanOrEqual(
      180 + DOCX_COMMENT_EDGE_INSET,
    );
    expect(layout!.triggerLeft + DOCX_ADD_COMMENT_TRIGGER_HALF_WIDTH).toBeLessThanOrEqual(
      180 + 600 - DOCX_COMMENT_EDGE_INSET,
    );
  });

  it("shrinks the sidebar width on ultra-narrow viewports so it never overflows either edge", () => {
    const layout = computeDocxCommentLayout({
      viewportWidth: 240,
      scrollLeft: 0,
      pageWidth: 612,
      leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
      sidebarMounted: true,
    });

    expect(layout).not.toBeNull();
    expect(layout!.floating).toBe(true);
    expect(layout!.sidebarWidth).toBe(240 - DOCX_COMMENT_EDGE_INSET * 2);
    expect(layout!.sidebarLeft).toBe(DOCX_COMMENT_EDGE_INSET);
    expect(layout!.sidebarLeft + layout!.sidebarWidth).toBe(240 - DOCX_COMMENT_EDGE_INSET);
  });

  it("switches to floating mode when an open outline panel leaves insufficient side-by-side width", () => {
    const layout = computeDocxCommentLayout({
      viewportWidth: 1050,
      scrollLeft: 0,
      pageWidth: 612,
      leftClearance: DOCX_OUTLINE_OPEN_CLEARANCE,
      sidebarMounted: true,
    });

    expect(layout).not.toBeNull();
    expect(layout!.floating).toBe(true);
    expect(layout!.sidebarLeft + layout!.sidebarWidth).toBeLessThanOrEqual(
      1050 - DOCX_COMMENT_EDGE_INSET,
    );
  });

  it("returns null for unmeasured or degenerate viewport dimensions", () => {
    expect(
      computeDocxCommentLayout({
        viewportWidth: 0,
        scrollLeft: 0,
        pageWidth: 612,
        leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
        sidebarMounted: false,
      }),
    ).toBeNull();
    expect(
      computeDocxCommentLayout({
        viewportWidth: 750,
        scrollLeft: 0,
        pageWidth: 0,
        leftClearance: DOCX_OUTLINE_BUTTON_CLEARANCE,
        sidebarMounted: false,
      }),
    ).toBeNull();
  });
});

describe("computeComposerScrollTopAdjustment", () => {
  it("returns null when the composer is already within the vertical viewport bounds", () => {
    expect(
      computeComposerScrollTopAdjustment({
        scrollTop: 100,
        viewportTop: 80,
        viewportHeight: 600,
        composerTop: 150,
        composerBottom: 280,
      }),
    ).toBeNull();
  });

  it("scrolls down to reveal a composer extending past the bottom edge without pushing its top out", () => {
    expect(
      computeComposerScrollTopAdjustment({
        scrollTop: 200,
        viewportTop: 80,
        viewportHeight: 500,
        composerTop: 490,
        composerBottom: 620,
      }),
    ).toBe(252);
  });

  it("scrolls up to reveal a composer above the top edge", () => {
    expect(
      computeComposerScrollTopAdjustment({
        scrollTop: 200,
        viewportTop: 80,
        viewportHeight: 500,
        composerTop: 50,
        composerBottom: 170,
      }),
    ).toBe(158);
  });
});
