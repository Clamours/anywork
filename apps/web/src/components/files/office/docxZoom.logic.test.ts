import { describe, expect, it } from "vite-plus/test";

import {
  DOCX_DEFAULT_LEFT_CLEARANCE,
  DOCX_OUTLINE_BUTTON_CLEARANCE,
} from "./docxCommentLayout.logic";
import {
  computeDocxFitWidthZoom,
  DOCX_FIT_MAX_ZOOM,
  DOCX_MAX_ZOOM,
  DOCX_MIN_ZOOM,
  matchDocxZoomPreset,
  resolveDocxFitSideClearance,
  stepDocxZoom,
} from "./docxZoom.logic";

describe("computeDocxFitWidthZoom", () => {
  it("fits portrait and landscape pages within the viewport without horizontal overflow", () => {
    const cases = [
      // Narrow split pane with A4 (794px) and default compact 20px side clearance
      { viewportWidth: 560, pageWidth: 794, expected: 0.65 },
      // Typical 50% right preview pane with A4
      { viewportWidth: 780, pageWidth: 794, expected: 0.93 },
      // Exact 100% boundary (794 + 2 * 20 = 834)
      { viewportWidth: 834, pageWidth: 794, expected: 1 },
      // Wide / maximized pane scales above 100%
      { viewportWidth: 1200, pageWidth: 794, expected: 1.46 },
      // Landscape US Letter (1056px) fits inside an 820px split pane
      { viewportWidth: 820, pageWidth: 1056, expected: 0.73 },
    ];

    for (const testCase of cases) {
      const zoom = computeDocxFitWidthZoom({
        viewportWidth: testCase.viewportWidth,
        pageWidth: testCase.pageWidth,
      });
      expect(zoom).toBe(testCase.expected);
      expect(testCase.pageWidth * zoom! + DOCX_DEFAULT_LEFT_CLEARANCE * 2).toBeLessThanOrEqual(
        testCase.viewportWidth,
      );
    }
  });

  it("floors fractional percentages to prevent sub-pixel horizontal scrollbars", () => {
    // (760 - 40) / 794 = 0.9068... -> 0.91 would overflow by ~2.5px, so floor to 0.90.
    const zoom = computeDocxFitWidthZoom({ viewportWidth: 760, pageWidth: 794 });
    expect(zoom).toBe(0.9);
    expect(794 * zoom! + DOCX_DEFAULT_LEFT_CLEARANCE * 2).toBeLessThanOrEqual(760);
  });

  it("clamps extreme narrow and ultrawide viewports to [25%, 200%]", () => {
    expect(computeDocxFitWidthZoom({ viewportWidth: 30, pageWidth: 794 })).toBe(DOCX_MIN_ZOOM);
    expect(computeDocxFitWidthZoom({ viewportWidth: 200, pageWidth: 794 })).toBe(DOCX_MIN_ZOOM);
    expect(computeDocxFitWidthZoom({ viewportWidth: 2400, pageWidth: 794 })).toBe(
      DOCX_FIT_MAX_ZOOM,
    );
  });

  it("respects custom side clearance and rejects non-positive dimensions", () => {
    expect(
      computeDocxFitWidthZoom({
        viewportWidth: 922,
        pageWidth: 794,
        sideClearance: resolveDocxFitSideClearance(true),
      }),
    ).toBe(1);
    expect(resolveDocxFitSideClearance(true)).toBe(DOCX_OUTLINE_BUTTON_CLEARANCE);
    expect(resolveDocxFitSideClearance(false)).toBe(DOCX_DEFAULT_LEFT_CLEARANCE);
    expect(computeDocxFitWidthZoom({ viewportWidth: 0, pageWidth: 794 })).toBeNull();
    expect(computeDocxFitWidthZoom({ viewportWidth: 800, pageWidth: 0 })).toBeNull();
    expect(computeDocxFitWidthZoom({ viewportWidth: Number.NaN, pageWidth: 794 })).toBeNull();
  });
});

describe("stepDocxZoom and matchDocxZoomPreset", () => {
  it("steps by 5% increments and clamps to [25%, 300%]", () => {
    expect(stepDocxZoom(0.92, 1)).toBe(0.97);
    expect(stepDocxZoom(0.92, -1)).toBe(0.87);
    expect(stepDocxZoom(1, 1)).toBe(1.05);
    expect(stepDocxZoom(1, -1)).toBe(0.95);
    expect(stepDocxZoom(0.27, -1)).toBe(DOCX_MIN_ZOOM);
    expect(stepDocxZoom(DOCX_MIN_ZOOM, -1)).toBeNull();
    expect(stepDocxZoom(2.98, 1)).toBe(DOCX_MAX_ZOOM);
    expect(stepDocxZoom(DOCX_MAX_ZOOM, 1)).toBeNull();
  });

  it("matches exact presets within floating-point tolerance", () => {
    expect(matchDocxZoomPreset(0.75)).toBe(0.75);
    expect(matchDocxZoomPreset(0.7501)).toBe(0.75);
    expect(matchDocxZoomPreset(0.92)).toBeNull();
  });
});
