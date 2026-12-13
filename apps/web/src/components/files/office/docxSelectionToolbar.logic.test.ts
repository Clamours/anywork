import { describe, expect, it } from "vite-plus/test";

import {
  DOCX_FONT_SIZE_MAX_PT,
  DOCX_FONT_SIZE_MIN_PT,
  DOCX_HIGHLIGHT_SWATCHES,
  DOCX_SELECTION_TOOLBAR_AI_ONLY_WIDTH,
  DOCX_SELECTION_TOOLBAR_FORMAT_ONLY_WIDTH,
  DOCX_SELECTION_TOOLBAR_FULL_WIDTH,
  DOCX_TEXT_COLOR_SWATCHES,
  normalizeDocxTextColorRgb,
  resolveDocxHighlightHex,
  resolveDocxSelectionToolbarWidth,
  resolveDocxTextColorHex,
  stepDocxFontSize,
} from "./docxSelectionToolbar.logic";
import { OFFICE_EDIT_BAR_INPUT_WIDTH } from "./officeSelectionAnchor.logic";

describe("stepDocxFontSize", () => {
  it("steps up and down along BetterOffice's standard point ladder", () => {
    expect(stepDocxFontSize(11, 1)).toBe(12);
    expect(stepDocxFontSize(12, 1)).toBe(14);
    expect(stepDocxFontSize(20, 1)).toBe(24);
    expect(stepDocxFontSize(12, -1)).toBe(11);
    expect(stepDocxFontSize(14, -1)).toBe(12);
    expect(stepDocxFontSize(24, -1)).toBe(20);
  });

  it("handles fractional, mixed/null, and out-of-preset sizes while clamping bounds", () => {
    expect(stepDocxFontSize(null, 1)).toBe(12);
    expect(stepDocxFontSize(undefined, -1)).toBe(10);
    expect(stepDocxFontSize(10.5, 1)).toBe(11);
    expect(stepDocxFontSize(10.5, -1)).toBe(10);
    expect(stepDocxFontSize(72, 1)).toBe(73);
    expect(stepDocxFontSize(8, -1)).toBe(7);
    expect(stepDocxFontSize(DOCX_FONT_SIZE_MIN_PT, -1)).toBe(DOCX_FONT_SIZE_MIN_PT);
    expect(stepDocxFontSize(DOCX_FONT_SIZE_MAX_PT, 1)).toBe(DOCX_FONT_SIZE_MAX_PT);
  });
});

describe("docx color normalization", () => {
  it("resolves canonical Word highlight names and hex strings to display hex", () => {
    expect(resolveDocxHighlightHex("yellow")).toBe("#FACC15");
    expect(resolveDocxHighlightHex("darkCyan")).toBe("#0891B2");
    expect(resolveDocxHighlightHex("darkRed")).toBe("#8B0000");
    expect(resolveDocxHighlightHex("ff00aa")).toBe("#FF00AA");
    expect(resolveDocxHighlightHex("#00ff00")).toBe("#00FF00");
    expect(resolveDocxHighlightHex("none")).toBeNull();
    expect(resolveDocxHighlightHex("")).toBeNull();
    expect(resolveDocxHighlightHex(null)).toBeNull();
  });

  it("normalizes text color hex values and ignores auto/invalid entries", () => {
    expect(normalizeDocxTextColorRgb("ff0000")).toBe("FF0000");
    expect(normalizeDocxTextColorRgb("#2563eb")).toBe("2563EB");
    expect(normalizeDocxTextColorRgb("auto")).toBeNull();
    expect(normalizeDocxTextColorRgb("accent1")).toBeNull();
    expect(resolveDocxTextColorHex("2563eb")).toBe("#2563EB");
    expect(resolveDocxTextColorHex("auto")).toBeNull();
  });

  it("ships unique OOXML highlight names and valid 6-char text color hexes", () => {
    const highlightValues = DOCX_HIGHLIGHT_SWATCHES.map((swatch) => swatch.value);
    expect(new Set(highlightValues).size).toBe(highlightValues.length);
    for (const swatch of DOCX_TEXT_COLOR_SWATCHES) {
      expect(swatch.rgb).toMatch(/^[0-9A-F]{6}$/);
    }
  });
});

describe("resolveDocxSelectionToolbarWidth", () => {
  it("returns distinct widths for expanded, full, format-only, and AI-only layouts", () => {
    expect(
      resolveDocxSelectionToolbarWidth({ hasAiEdit: true, hasFormatting: true, expanded: true }),
    ).toBe(OFFICE_EDIT_BAR_INPUT_WIDTH);
    expect(
      resolveDocxSelectionToolbarWidth({ hasAiEdit: true, hasFormatting: true, expanded: false }),
    ).toBe(DOCX_SELECTION_TOOLBAR_FULL_WIDTH);
    expect(
      resolveDocxSelectionToolbarWidth({ hasAiEdit: false, hasFormatting: true, expanded: false }),
    ).toBe(DOCX_SELECTION_TOOLBAR_FORMAT_ONLY_WIDTH);
    expect(
      resolveDocxSelectionToolbarWidth({ hasAiEdit: true, hasFormatting: false, expanded: false }),
    ).toBe(DOCX_SELECTION_TOOLBAR_AI_ONLY_WIDTH);
  });
});
