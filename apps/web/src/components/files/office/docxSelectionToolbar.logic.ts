import { OFFICE_EDIT_BAR_INPUT_WIDTH } from "./officeSelectionAnchor.logic";

const DOCX_FONT_SIZE_PRESETS = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72] as const;
const DOCX_FONT_SIZE_DEFAULT_PT = 11;
export const DOCX_FONT_SIZE_MIN_PT = 1;
export const DOCX_FONT_SIZE_MAX_PT = 1638;

export const DOCX_SELECTION_TOOLBAR_HEIGHT = 38;
export const DOCX_SELECTION_TOOLBAR_AI_ONLY_WIDTH = 104;
export const DOCX_SELECTION_TOOLBAR_FORMAT_ONLY_WIDTH = 264;
export const DOCX_SELECTION_TOOLBAR_FULL_WIDTH = 360;

export const DOCX_DEFAULT_HIGHLIGHT_VALUE = "yellow";
export const DOCX_DEFAULT_TEXT_COLOR_RGB = "FF0000";

export interface DocxHighlightSwatch {
  /** Canonical OOXML w:highlight name accepted by both BetterOffice and Microsoft Word. */
  readonly value: string;
  /** CSS display hex for the swatch chip and indicator bar. */
  readonly hex: string;
  /** Accessible English fallback name (also used as color key). */
  readonly name: string;
}

export interface DocxTextColorSwatch {
  /** 6-char uppercase RGB hex without `#` for BetterOffice `textColor` command args. */
  readonly rgb: string;
  /** CSS display hex for the swatch chip and indicator bar. */
  readonly hex: string;
  /** Accessible English fallback name. */
  readonly name: string;
}

/** Curated OOXML Word highlight swatches (canonical `<w:highlight w:val="..."/>` values). */
export const DOCX_HIGHLIGHT_SWATCHES: ReadonlyArray<DocxHighlightSwatch> = [
  { value: "yellow", hex: "#FACC15", name: "Yellow" },
  { value: "green", hex: "#4ADE80", name: "Green" },
  { value: "cyan", hex: "#22D3EE", name: "Cyan" },
  { value: "magenta", hex: "#F472B6", name: "Pink" },
  { value: "blue", hex: "#60A5FA", name: "Blue" },
  { value: "red", hex: "#F87171", name: "Red" },
  { value: "darkYellow", hex: "#CA8A04", name: "Dark yellow" },
  { value: "darkGreen", hex: "#16A34A", name: "Dark green" },
  { value: "darkCyan", hex: "#0891B2", name: "Teal" },
  { value: "lightGray", hex: "#D4D4D8", name: "Light gray" },
];

/** Curated high-contrast text color swatches matching standard Word palette hexes. */
export const DOCX_TEXT_COLOR_SWATCHES: ReadonlyArray<DocxTextColorSwatch> = [
  { rgb: "000000", hex: "#000000", name: "Black" },
  { rgb: "595959", hex: "#595959", name: "Dark gray" },
  { rgb: "808080", hex: "#808080", name: "Gray" },
  { rgb: "C00000", hex: "#C00000", name: "Dark red" },
  { rgb: "FF0000", hex: "#EF4444", name: "Red" },
  { rgb: "ED7D31", hex: "#F97316", name: "Orange" },
  { rgb: "D97706", hex: "#D97706", name: "Amber" },
  { rgb: "00B050", hex: "#16A34A", name: "Green" },
  { rgb: "00B0F0", hex: "#0EA5E9", name: "Sky blue" },
  { rgb: "2563EB", hex: "#2563EB", name: "Blue" },
  { rgb: "002060", hex: "#1E3A8A", name: "Navy" },
  { rgb: "7030A0", hex: "#7C3AED", name: "Purple" },
];

const OOXML_HIGHLIGHT_HEX_BY_NAME: Readonly<Record<string, string>> = {
  black: "#000000",
  blue: "#0000FF",
  cyan: "#00FFFF",
  darkblue: "#00008B",
  darkcyan: "#008B8B",
  darkgray: "#A9A9A9",
  darkgreen: "#006400",
  darkmagenta: "#8B008B",
  darkred: "#8B0000",
  darkyellow: "#808000",
  green: "#00FF00",
  lightgray: "#D3D3D3",
  magenta: "#FF00FF",
  red: "#FF0000",
  white: "#FFFFFF",
  yellow: "#FFFF00",
};

const SWATCH_HEX_BY_HIGHLIGHT_VALUE: Readonly<Record<string, string>> = Object.fromEntries(
  DOCX_HIGHLIGHT_SWATCHES.map((swatch) => [swatch.value.toLowerCase(), swatch.hex]),
);

const HEX_6_PATTERN = /^#?([0-9a-f]{6})$/i;

/**
 * Steps font size along BetterOffice's standard point ladder, falling back to 1pt steps outside
 * the preset range and clamping to Word's valid [1, 1638] pt bounds.
 */
export function stepDocxFontSize(
  currentPoints: number | null | undefined,
  direction: 1 | -1,
): number {
  const base =
    typeof currentPoints === "number" && Number.isFinite(currentPoints) && currentPoints > 0
      ? currentPoints
      : DOCX_FONT_SIZE_DEFAULT_PT;

  if (direction > 0) {
    for (const preset of DOCX_FONT_SIZE_PRESETS) {
      if (preset > base) return preset;
    }
    return Math.min(DOCX_FONT_SIZE_MAX_PT, Math.floor(base) + 1);
  }

  for (let index = DOCX_FONT_SIZE_PRESETS.length - 1; index >= 0; index -= 1) {
    const preset = DOCX_FONT_SIZE_PRESETS[index]!;
    if (preset < base) return preset;
  }
  return Math.max(DOCX_FONT_SIZE_MIN_PT, Math.ceil(base) - 1);
}

/** Normalizes a BetterOffice `highlightColor` command value to a display CSS hex color or `null`. */
export function resolveDocxHighlightHex(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "none") return null;
  const lower = trimmed.toLowerCase();
  const swatchHex = SWATCH_HEX_BY_HIGHLIGHT_VALUE[lower];
  if (swatchHex) return swatchHex;
  const namedHex = OOXML_HIGHLIGHT_HEX_BY_NAME[lower];
  if (namedHex) return namedHex;
  const hexMatch = HEX_6_PATTERN.exec(trimmed);
  return hexMatch ? `#${hexMatch[1]!.toUpperCase()}` : null;
}

/** Normalizes a BetterOffice `textColor` command value to a 6-char uppercase RGB hex or `null`. */
export function normalizeDocxTextColorRgb(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return null;
  const hexMatch = HEX_6_PATTERN.exec(trimmed);
  return hexMatch ? hexMatch[1]!.toUpperCase() : null;
}

/** Resolves a display CSS hex for the text-color indicator bar from a BetterOffice command value. */
export function resolveDocxTextColorHex(value: string | null | undefined): string | null {
  const rgb = normalizeDocxTextColorRgb(value);
  return rgb ? `#${rgb}` : null;
}

/** Estimates toolbar width before DOM measurement so initial placement centers cleanly inside the viewport. */
export function resolveDocxSelectionToolbarWidth(input: {
  readonly hasAiEdit: boolean;
  readonly hasFormatting: boolean;
  readonly expanded: boolean;
}): number {
  if (input.expanded) return OFFICE_EDIT_BAR_INPUT_WIDTH;
  if (input.hasAiEdit && input.hasFormatting) return DOCX_SELECTION_TOOLBAR_FULL_WIDTH;
  if (input.hasFormatting) return DOCX_SELECTION_TOOLBAR_FORMAT_ONLY_WIDTH;
  return DOCX_SELECTION_TOOLBAR_AI_ONLY_WIDTH;
}
