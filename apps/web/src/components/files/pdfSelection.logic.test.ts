import { describe, expect, it } from "vite-plus/test";

import {
  computePdfFocusedScrollTop,
  extractPdfSelectionContext,
  mergePdfLineFragmentRects,
  normalizePageFragmentRects,
  projectPdfFragmentsToViewport,
} from "./pdfSelection.logic";

describe("mergePdfLineFragmentRects", () => {
  it("merges kerning-split horizontal spans including narrow single glyphs into one line rect", () => {
    const merged = mergePdfLineFragmentRects([
      { left: 30, top: 100, width: 42, height: 14 },
      // Narrow single-glyph span ("i") whose height exceeds width * 1.5
      { left: 72, top: 100, width: 4, height: 14 },
      { left: 76, top: 101, width: 54, height: 13 },
      { left: 135, top: 100, width: 48, height: 14 },
    ]);

    expect(merged).toEqual([{ left: 30, top: 100, width: 153, height: 14 }]);
  });

  it("keeps distinct lines and two-column gutters separated", () => {
    const merged = mergePdfLineFragmentRects([
      // Left column line 1
      { left: 40, top: 100, width: 90, height: 12 },
      { left: 134, top: 100, width: 86, height: 12 },
      // Right column line 1 (wide column gutter = 48px > 12 * 1.1)
      { left: 268, top: 100, width: 110, height: 12 },
      // Left column line 2
      { left: 40, top: 118, width: 140, height: 12 },
    ]);

    expect(merged).toEqual([
      { left: 40, top: 100, width: 180, height: 12 },
      { left: 268, top: 100, width: 110, height: 12 },
      { left: 40, top: 118, width: 140, height: 12 },
    ]);
  });

  it("merges split vertical spans along rotated 90-degree pages", () => {
    const merged = mergePdfLineFragmentRects(
      [
        { left: 80, top: 40, width: 16, height: 60 },
        { left: 80, top: 104, width: 16, height: 70 },
      ],
      "vertical",
    );

    expect(merged).toEqual([{ left: 80, top: 40, width: 16, height: 134 }]);
  });
});

describe("normalizePageFragmentRects", () => {
  it("clamps rects inside the page bounds and drops degenerate entries", () => {
    const result = normalizePageFragmentRects(
      [
        { left: -10, top: 50, width: 110, height: 25 },
        { left: 400, top: 480, width: 150, height: 60 },
        { left: 10, top: 10, width: 0, height: 10 },
      ],
      500,
      500,
    );

    expect(result).toHaveLength(2);
    expect(result[0]!.left).toBeCloseTo(0, 6);
    expect(result[0]!.top).toBeCloseTo(0.1, 6);
    expect(result[0]!.width).toBeCloseTo(0.2, 6);
    expect(result[0]!.height).toBeCloseTo(0.05, 6);
    expect(result[1]!.left).toBeCloseTo(0.8, 6);
    expect(result[1]!.top).toBeCloseTo(0.96, 6);
    expect(result[1]!.width).toBeCloseTo(0.2, 6);
    expect(result[1]!.height).toBeCloseTo(0.04, 6);
  });
});

describe("projectPdfFragmentsToViewport", () => {
  it("projects normalized page fragments into scroll-viewport coordinates across zoom and scroll", () => {
    const projected = projectPdfFragmentsToViewport({
      pageFragments: [
        {
          pageIndex: 1,
          rects: [
            { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
            { left: 0.1, top: 0.26, width: 0.3, height: 0.05 },
          ],
        },
      ],
      offsets: [16, 432, 848],
      ratios: [1, 1],
      pageWidth: 400,
      viewportWidth: 500,
      viewportHeight: 600,
      scrollTop: 300,
      scrollLeft: 20,
    });

    // pageLeft = max(16, (500 - 400) / 2) = 50
    // line 1: left = 50 + 40 - 20 = 70, top = 432 + 80 - 300 = 212, width = 160, height = 20
    // line 2: bottom = 432 + 124 - 300 = 256 => total height = 44
    expect(projected).toEqual({
      selectionRect: { left: 70, top: 212, width: 160, height: 44 },
      viewportRect: { left: 0, top: 0, width: 500, height: 600 },
    });
  });
});

describe("computePdfFocusedScrollTop", () => {
  it("positions the first highlighted fragment in the upper viewport clear of the bottom dock", () => {
    const scrollTop = computePdfFocusedScrollTop({
      anchor: {
        kind: "pdf",
        page: 2,
        pageFragments: [
          {
            pageIndex: 1,
            rects: [{ left: 0.1, top: 0.5, width: 0.4, height: 0.05 }],
          },
        ],
      },
      offsets: [16, 832, 1648],
      ratios: [1, 1],
      pageWidth: 800,
      viewportHeight: 600,
    });

    // centerY = 832 + 0.525 * 800 = 1252; 1252 - 600 * 0.35 = 1042
    expect(scrollTop).toBe(1042);
  });
});

describe("extractPdfSelectionContext", () => {
  it("extracts single-paragraph surrounding context and creates distinct keys for repeated words", () => {
    const pageText = "Unrelated intro.\n\nAlpha model outperforms Alpha baseline\non all tasks.";
    const firstStart = pageText.indexOf("Alpha");
    const secondStart = pageText.lastIndexOf("Alpha");

    const first = extractPdfSelectionContext({
      startPage: 1,
      endPage: 1,
      selectedText: "Alpha",
      startPageText: pageText,
      selectionStartInPage: firstStart,
      selectionEndInPage: firstStart + 5,
    });
    const second = extractPdfSelectionContext({
      startPage: 1,
      endPage: 1,
      selectedText: "Alpha",
      startPageText: pageText,
      selectionStartInPage: secondStart,
      selectionEndInPage: secondStart + 5,
    });

    expect(first.before).toBe("");
    expect(first.after).toBe(" model outperforms Alpha baseline on all tasks.");
    expect(second.before).toBe("Alpha model outperforms ");
    expect(second.after).toBe(" baseline on all tasks.");
    expect(first.key).not.toBe(second.key);
  });
});
