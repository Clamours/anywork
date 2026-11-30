import {
  OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS,
  type PptLayoutWarning,
  type PptSearchMatch,
  type PptShapeInfo,
  type PptSlideDetail,
} from "@t3tools/contracts";

import { OfficeAdapterError } from "../OfficeHostAdapter.ts";
import { computeSlideChecksum } from "../officeChecksum.logic.ts";

export const DEFAULT_PPT_SLIDE_WIDTH = 960;
export const DEFAULT_PPT_SLIDE_HEIGHT = 540;

const OUT_OF_BOUNDS_TOLERANCE_PT = 4;
const NEGATIVE_EDGE_TOLERANCE_PT = -2;
const BACKGROUND_SHAPE_AREA_RATIO = 0.75;
const OVERLAP_WARNING_RATIO = 0.15;

export function normalizePptBase64Payload(raw: string): string {
  const withoutPrefix = raw.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (withoutPrefix.length === 0) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: "base64File must contain non-empty base64-encoded .pptx data.",
    });
  }
  if (withoutPrefix.length > OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationPayloadTooLargeError",
      message: `base64File (${withoutPrefix.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS}-character limit.`,
    });
  }
  return withoutPrefix;
}

/**
 * Resolve semantic placeholder type from Office.js `placeholderFormat.type` when exposed,
 * falling back to standard PowerPoint placeholder naming patterns across EN/ZH templates.
 */
export function inferPlaceholderType(
  nativeType: string | undefined,
  shapeName: string,
): string | undefined {
  if (typeof nativeType === "string") {
    const cleaned = nativeType.trim();
    if (cleaned.length > 0 && cleaned !== "Unsupported" && cleaned !== "None") {
      return cleaned;
    }
  }
  const name = shapeName.trim();
  if (/\bsubtitle\b|副标题/i.test(name)) return "Subtitle";
  if (/\btitle\b|标题/i.test(name)) return "Title";
  if (/content placeholder|text placeholder|\bbody\b|内容占位符|文本占位符/i.test(name)) {
    return "Body";
  }
  if (/\bfooter\b|页脚/i.test(name)) return "Footer";
  if (/slide number|幻灯片编号/i.test(name)) return "SlideNumber";
  if (/\bdate\b|日期占位符/i.test(name)) return "Date";
  return undefined;
}

export function extractSlideTitle(shapes: ReadonlyArray<PptShapeInfo>): string | null {
  const titlePlaceholder = shapes.find(
    (shape) =>
      shape.placeholderType === "Title" &&
      typeof shape.text === "string" &&
      shape.text.trim().length > 0,
  );
  if (titlePlaceholder?.text) {
    return titlePlaceholder.text.trim().replace(/\s+/g, " ").slice(0, 100);
  }
  const titleNamed = shapes.find(
    (shape) =>
      /\btitle\b/i.test(shape.name) &&
      !/subtitle/i.test(shape.name) &&
      typeof shape.text === "string" &&
      shape.text.trim().length > 0,
  );
  if (titleNamed?.text) {
    return titleNamed.text.trim().replace(/\s+/g, " ").slice(0, 100);
  }
  const withText = shapes.filter(
    (shape) => !shape.isGroup && typeof shape.text === "string" && shape.text.trim().length > 0,
  );
  if (withText.length === 0) return null;
  const topMost = [...withText].sort((a, b) => {
    const topA = a.top ?? Number.POSITIVE_INFINITY;
    const topB = b.top ?? Number.POSITIVE_INFINITY;
    return topA - topB;
  })[0];
  return topMost?.text ? topMost.text.trim().replace(/\s+/g, " ").slice(0, 100) : null;
}

export function computeRichSlideChecksum(input: {
  readonly slideId: string;
  readonly shapes: ReadonlyArray<PptShapeInfo>;
  readonly notes: string | null;
}): string {
  return computeSlideChecksum({
    slideId: input.slideId,
    shapes: input.shapes.map((shape) => {
      if (shape.table) {
        const tableSerialized = shape.table.rows.map((row) => row.join("\t")).join("\n");
        const combined = shape.text ? `${shape.text}\n${tableSerialized}` : tableSerialized;
        return { id: shape.id, text: combined };
      }
      return { id: shape.id, text: shape.text };
    }),
    notes: input.notes,
  });
}

function hasValidBounds(shape: PptShapeInfo): shape is PptShapeInfo & {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
} {
  return (
    typeof shape.left === "number" &&
    typeof shape.top === "number" &&
    typeof shape.width === "number" &&
    typeof shape.height === "number" &&
    shape.width > 0 &&
    shape.height > 0
  );
}

function isContentShape(shape: PptShapeInfo): boolean {
  if (shape.isGroup) return false;
  return (
    (typeof shape.text === "string" && shape.text.trim().length > 0) || shape.table !== undefined
  );
}

export function detectSlideLayoutWarnings(
  shapes: ReadonlyArray<PptShapeInfo>,
  slideWidth: number = DEFAULT_PPT_SLIDE_WIDTH,
  slideHeight: number = DEFAULT_PPT_SLIDE_HEIGHT,
): Array<PptLayoutWarning> {
  const warnings: Array<PptLayoutWarning> = [];
  const slideArea = Math.max(1, slideWidth * slideHeight);

  const positioned = shapes.filter(hasValidBounds);

  for (const shape of positioned) {
    // Only check out-of-bounds on top-level shapes or leaf shapes (skip redundant parent container warnings when children are checked).
    if (shape.isGroup) continue;
    const right = shape.left + shape.width;
    const bottom = shape.top + shape.height;
    const overflows: Array<string> = [];
    if (shape.left < NEGATIVE_EDGE_TOLERANCE_PT) {
      overflows.push(`left=${Math.round(shape.left)}pt < 0`);
    }
    if (shape.top < NEGATIVE_EDGE_TOLERANCE_PT) {
      overflows.push(`top=${Math.round(shape.top)}pt < 0`);
    }
    if (right > slideWidth + OUT_OF_BOUNDS_TOLERANCE_PT) {
      overflows.push(`right=${Math.round(right)}pt > ${Math.round(slideWidth)}pt`);
    }
    if (bottom > slideHeight + OUT_OF_BOUNDS_TOLERANCE_PT) {
      overflows.push(`bottom=${Math.round(bottom)}pt > ${Math.round(slideHeight)}pt`);
    }
    if (overflows.length > 0) {
      warnings.push({
        kind: "out_of_bounds",
        shapeId: shape.id,
        shapeName: shape.name,
        detail: `Shape "${shape.name}" extends outside the ${Math.round(slideWidth)}×${Math.round(slideHeight)}pt slide canvas (${overflows.join(", ")}).`,
      });
    }
  }

  const contentShapes = positioned.filter(
    (shape) =>
      isContentShape(shape) &&
      shape.width * shape.height <= slideArea * BACKGROUND_SHAPE_AREA_RATIO,
  );

  for (let i = 0; i < contentShapes.length; i += 1) {
    const a = contentShapes[i]!;
    const aRight = a.left + a.width;
    const aBottom = a.top + a.height;
    const aArea = a.width * a.height;

    for (let j = i + 1; j < contentShapes.length; j += 1) {
      const b = contentShapes[j]!;
      // Sibling elements inside the same Group (e.g., card background + label) are intentionally composed together.
      if (a.parentGroupId !== undefined && a.parentGroupId === b.parentGroupId) {
        continue;
      }
      const bRight = b.left + b.width;
      const bBottom = b.top + b.height;
      const bArea = b.width * b.height;

      const ix = Math.max(0, Math.min(aRight, bRight) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(aBottom, bBottom) - Math.max(a.top, b.top));
      const overlapArea = ix * iy;
      if (overlapArea <= 0) continue;

      const ratio = overlapArea / Math.min(aArea, bArea);
      if (ratio > OVERLAP_WARNING_RATIO) {
        const pct = Math.round(ratio * 100);
        warnings.push({
          kind: "overlap",
          shapeId: a.id,
          shapeName: a.name,
          otherShapeId: b.id,
          otherShapeName: b.name,
          detail: `"${a.name}" overlaps "${b.name}" by ~${pct}% of the smaller bounding box.`,
        });
      }
    }
  }

  return warnings;
}

export function searchSlideDetails(
  slides: ReadonlyArray<PptSlideDetail>,
  options: {
    readonly query: string;
    readonly matchCase?: boolean;
    readonly includeNotes?: boolean;
    readonly maxResults?: number;
  },
): {
  readonly query: string;
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly matches: Array<PptSearchMatch>;
} {
  const matchCase = options.matchCase === true;
  const includeNotes = options.includeNotes !== false;
  const maxResults = options.maxResults ?? 25;
  const needle = matchCase ? options.query : options.query.toLowerCase();

  let totalMatches = 0;
  const matches: Array<PptSearchMatch> = [];

  const checkText = (text: string, buildMatch: (snippet: string) => PptSearchMatch) => {
    const haystack = matchCase ? text : text.toLowerCase();
    const idx = haystack.indexOf(needle);
    if (idx < 0) return;
    totalMatches += 1;
    if (matches.length >= maxResults) return;
    const start = Math.max(0, idx - 40);
    const end = Math.min(text.length, idx + options.query.length + 80);
    const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
    matches.push(buildMatch(snippet));
  };

  for (const slide of slides) {
    for (const shape of slide.shapes) {
      if (shape.isGroup) continue;
      if (typeof shape.text === "string" && shape.text.length > 0) {
        checkText(shape.text, (snippet) => ({
          slideIndex: slide.slideIndex,
          slideId: slide.slideId,
          shapeId: shape.id,
          shapeName: shape.name,
          ...(shape.groupPath && shape.groupPath.length > 0
            ? { groupPath: [...shape.groupPath] }
            : {}),
          inNotes: false,
          snippet,
        }));
      }
      if (shape.table) {
        const joinedTable = shape.table.rows.map((row) => row.join(" | ")).join(" · ");
        if (joinedTable.length > 0) {
          checkText(joinedTable, (snippet) => ({
            slideIndex: slide.slideIndex,
            slideId: slide.slideId,
            shapeId: shape.id,
            shapeName: shape.name,
            ...(shape.groupPath && shape.groupPath.length > 0
              ? { groupPath: [...shape.groupPath] }
              : {}),
            inNotes: false,
            snippet,
          }));
        }
      }
    }
    if (includeNotes && typeof slide.notes === "string" && slide.notes.length > 0) {
      checkText(slide.notes, (snippet) => ({
        slideIndex: slide.slideIndex,
        slideId: slide.slideId,
        inNotes: true,
        snippet,
      }));
    }
  }

  return {
    query: options.query,
    totalMatches,
    truncated: totalMatches > matches.length,
    matches,
  };
}

export function replaceTextOccurrences(
  source: string,
  findText: string,
  replaceText: string,
  matchCase: boolean,
): { readonly nextText: string; readonly count: number } {
  if (findText.length === 0) return { nextText: source, count: 0 };
  const haystack = matchCase ? source : source.toLowerCase();
  const needle = matchCase ? findText : findText.toLowerCase();
  let cursor = 0;
  let count = 0;
  let out = "";
  while (cursor < source.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx < 0) {
      out += source.slice(cursor);
      break;
    }
    out += source.slice(cursor, idx) + replaceText;
    cursor = idx + findText.length;
    count += 1;
  }
  return count > 0 ? { nextText: out, count } : { nextText: source, count: 0 };
}
