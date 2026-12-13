export const DOCX_OUTLINE_DRAWER_WIDTH = 240;
export const DOCX_OUTLINE_TAB_WIDTH = 26;
export const DOCX_OUTLINE_MAX_DISPLAY_DEPTH = 5;

export interface DocxOutlineParagraphInput {
  readonly story?: string | undefined;
  readonly paraId: string;
  readonly text: string;
  readonly outlineLevel?: number | null | undefined;
  readonly list?:
    | {
        readonly marker: string | null;
        readonly format: string;
      }
    | null
    | undefined;
}

export interface DocxOutlineHeading {
  readonly paraId: string;
  readonly text: string;
  readonly level: number;
  readonly displayDepth: number;
}

function formatHeadingText(paragraph: DocxOutlineParagraphInput): string {
  const trimmed = paragraph.text.trim();
  if (!trimmed) return "";

  const marker = paragraph.list?.marker?.trim() ?? "";
  const format = paragraph.list?.format?.toLowerCase() ?? "";
  if (marker && format !== "bullet" && format !== "none" && !trimmed.startsWith(marker)) {
    return `${marker} ${trimmed}`;
  }
  return trimmed;
}

/**
 * Extracts document-body outline headings from BetterOffice's `readParagraphs` result and
 * normalizes indentation depth relative to the shallowest heading level present.
 */
export function extractDocxOutlineHeadings(
  paragraphs: ReadonlyArray<DocxOutlineParagraphInput>,
): ReadonlyArray<DocxOutlineHeading> {
  const raw: Array<{ readonly paraId: string; readonly text: string; readonly level: number }> = [];
  let minLevel = Number.POSITIVE_INFINITY;

  for (const paragraph of paragraphs) {
    if (paragraph.story !== undefined && paragraph.story !== "body") continue;
    const level = paragraph.outlineLevel;
    if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level > 8) {
      continue;
    }
    const text = formatHeadingText(paragraph);
    if (!text) continue;
    if (level < minLevel) {
      minLevel = level;
    }
    raw.push({ paraId: paragraph.paraId, text, level });
  }

  if (raw.length === 0) return [];

  return raw.map((heading) => ({
    paraId: heading.paraId,
    text: heading.text,
    level: heading.level,
    displayDepth: Math.min(DOCX_OUTLINE_MAX_DISPLAY_DEPTH, heading.level - minLevel),
  }));
}
