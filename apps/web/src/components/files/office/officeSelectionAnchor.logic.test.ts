import { describe, expect, it } from "vite-plus/test";

import {
  computeOfficeEditBarPosition,
  computeSelectionAnchorRect,
  formatOfficeEditRequestSnippet,
  OFFICE_EDIT_BAR_EDGE_INSET,
  OFFICE_EDIT_BAR_GAP,
  OFFICE_EDIT_BAR_INPUT_HEIGHT,
  OFFICE_EDIT_BAR_INPUT_WIDTH,
  OFFICE_EDIT_BAR_PILL_HEIGHT,
  OFFICE_EDIT_BAR_PILL_WIDTH,
} from "./officeSelectionAnchor.logic";

describe("computeOfficeEditBarPosition", () => {
  it("positions the bar directly above the selection when there is room", () => {
    const pos = computeOfficeEditBarPosition({
      selectionRect: { left: 160, top: 220, width: 240, height: 24 },
      viewportRect: { left: 0, top: 0, width: 720, height: 640 },
      barWidth: OFFICE_EDIT_BAR_INPUT_WIDTH,
      barHeight: OFFICE_EDIT_BAR_INPUT_HEIGHT,
    });

    expect(pos).toEqual({
      left: 160,
      top: 220 - OFFICE_EDIT_BAR_GAP - OFFICE_EDIT_BAR_INPUT_HEIGHT,
      maxWidth: 720 - OFFICE_EDIT_BAR_EDGE_INSET * 2,
      placement: "above",
    });
  });

  it("flips below the selection when the selection is near the top edge of the viewport", () => {
    const pos = computeOfficeEditBarPosition({
      selectionRect: { left: 100, top: 24, width: 180, height: 28 },
      viewportRect: { left: 0, top: 0, width: 720, height: 640 },
      barWidth: OFFICE_EDIT_BAR_PILL_WIDTH,
      barHeight: OFFICE_EDIT_BAR_PILL_HEIGHT,
    });

    expect(pos).not.toBeNull();
    expect(pos!.placement).toBe("below");
    expect(pos!.top).toBe(24 + 28 + OFFICE_EDIT_BAR_GAP);
  });

  it("clamps horizontally inside narrow viewports so the expanded input never overflows right", () => {
    const pos = computeOfficeEditBarPosition({
      selectionRect: { left: 540, top: 200, width: 120, height: 24 },
      viewportRect: { left: 0, top: 0, width: 680, height: 600 },
      barWidth: OFFICE_EDIT_BAR_INPUT_WIDTH,
      barHeight: OFFICE_EDIT_BAR_INPUT_HEIGHT,
    });

    expect(pos).not.toBeNull();
    expect(pos!.left + OFFICE_EDIT_BAR_INPUT_WIDTH).toBeLessThanOrEqual(
      680 - OFFICE_EDIT_BAR_EDGE_INSET,
    );
    expect(pos!.left).toBe(680 - OFFICE_EDIT_BAR_EDGE_INSET - OFFICE_EDIT_BAR_INPUT_WIDTH);
  });

  it("clamps inside scrolled viewports with non-zero offsets", () => {
    const pos = computeOfficeEditBarPosition({
      selectionRect: { left: 150, top: 320, width: 140, height: 20 },
      viewportRect: { left: 200, top: 260, width: 500, height: 400 },
      barWidth: OFFICE_EDIT_BAR_INPUT_WIDTH,
      barHeight: OFFICE_EDIT_BAR_INPUT_HEIGHT,
    });

    expect(pos).not.toBeNull();
    expect(pos!.left).toBe(200 + OFFICE_EDIT_BAR_EDGE_INSET);
    expect(pos!.top).toBeGreaterThanOrEqual(260 + OFFICE_EDIT_BAR_EDGE_INSET);
  });

  it("returns null when the selection has scrolled completely outside the viewport", () => {
    expect(
      computeOfficeEditBarPosition({
        selectionRect: { left: 100, top: -60, width: 120, height: 20 },
        viewportRect: { left: 0, top: 0, width: 640, height: 480 },
        barWidth: OFFICE_EDIT_BAR_PILL_WIDTH,
        barHeight: OFFICE_EDIT_BAR_PILL_HEIGHT,
      }),
    ).toBeNull();
    expect(
      computeOfficeEditBarPosition({
        selectionRect: { left: 100, top: 520, width: 120, height: 20 },
        viewportRect: { left: 0, top: 0, width: 640, height: 480 },
        barWidth: OFFICE_EDIT_BAR_PILL_WIDTH,
        barHeight: OFFICE_EDIT_BAR_PILL_HEIGHT,
      }),
    ).toBeNull();
  });

  it("returns null for degenerate viewport dimensions", () => {
    expect(
      computeOfficeEditBarPosition({
        selectionRect: { left: 10, top: 10, width: 100, height: 20 },
        viewportRect: { left: 0, top: 0, width: 0, height: 600 },
        barWidth: OFFICE_EDIT_BAR_PILL_WIDTH,
        barHeight: OFFICE_EDIT_BAR_PILL_HEIGHT,
      }),
    ).toBeNull();
  });

  it("centers horizontally over the selection when align is center while clamping inside viewport edges", () => {
    const centered = computeOfficeEditBarPosition({
      selectionRect: { left: 260, top: 200, width: 120, height: 22 },
      viewportRect: { left: 0, top: 0, width: 720, height: 600 },
      barWidth: 360,
      barHeight: 38,
      align: "center",
    });
    expect(centered).toEqual({
      left: 140,
      top: 200 - OFFICE_EDIT_BAR_GAP - 38,
      maxWidth: 720 - OFFICE_EDIT_BAR_EDGE_INSET * 2,
      placement: "above",
    });

    const clampedLeft = computeOfficeEditBarPosition({
      selectionRect: { left: 20, top: 200, width: 40, height: 22 },
      viewportRect: { left: 0, top: 0, width: 720, height: 600 },
      barWidth: 360,
      barHeight: 38,
      align: "center",
    });
    expect(clampedLeft?.left).toBe(OFFICE_EDIT_BAR_EDGE_INSET);

    const overflowingRight = computeOfficeEditBarPosition({
      selectionRect: { left: 200, top: 200, width: 900, height: 22 },
      viewportRect: { left: 0, top: 0, width: 720, height: 600 },
      barWidth: 360,
      barHeight: 38,
      align: "center",
    });
    expect(overflowingRight?.left).toBe(280);
    expect(overflowingRight!.left + 360).toBeLessThanOrEqual(720 - OFFICE_EDIT_BAR_EDGE_INSET);
  });
});

describe("computeSelectionAnchorRect", () => {
  it("aligns horizontally to the first line while spanning through the last line", () => {
    const anchor = computeSelectionAnchorRect([
      { left: 260, top: 100, width: 140, height: 18 },
      { left: 80, top: 122, width: 320, height: 18 },
      { left: 80, top: 144, width: 180, height: 18 },
    ]);
    expect(anchor).toEqual({ left: 260, top: 100, width: 140, height: 62 });
  });

  it("returns null when given no valid positive-size rectangles", () => {
    expect(computeSelectionAnchorRect([])).toBeNull();
    expect(computeSelectionAnchorRect([{ left: 0, top: 0, width: 0, height: 10 }])).toBeNull();
  });
});

describe("formatOfficeEditRequestSnippet", () => {
  it("quotes selected text and appends the edit instruction", () => {
    expect(
      formatOfficeEditRequestSnippet({
        label: "report.docx · Page 1",
        excerpt: "第一行\n第二行",
        instruction: "改得更简洁专业",
      }),
    ).toBe("> [report.docx · Page 1]\n> 第一行\n> 第二行\n\n改得更简洁专业");
  });

  it("preserves markdown tables without double-quoting rows", () => {
    expect(
      formatOfficeEditRequestSnippet({
        label: "budget.xlsx · Sheet1!A1:B2",
        excerpt: "| Item | Cost |\n| --- | --- |\n| Ads | 100 |",
        isMarkdownTable: true,
        instruction: "按成本降序排列并增加合计行",
      }),
    ).toBe(
      "> [budget.xlsx · Sheet1!A1:B2]\n| Item | Cost |\n| --- | --- |\n| Ads | 100 |\n\n按成本降序排列并增加合计行",
    );
  });

  it("formats region selections cleanly when no text excerpt is present", () => {
    expect(
      formatOfficeEditRequestSnippet({
        label: "deck.pptx · Slide 1",
        regionSummary: "(region 10%,20% 50×15%)",
        instruction: "放大标题字号",
      }),
    ).toBe("> [deck.pptx · Slide 1 (region 10%,20% 50×15%)]\n\n放大标题字号");
  });
});
