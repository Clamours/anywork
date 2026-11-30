import type {
  OfficeSelectionContext,
  PptMasterSummary,
  PptParagraphInfo,
  PptReadInput,
  PptReadResult,
  PptShapeFontSummary,
  PptShapeInfo,
  PptShapeTableData,
  PptSlideDetail,
  PptSlideSummary,
} from "@t3tools/contracts";

import { OfficeAdapterError, deriveDocumentTitle } from "../OfficeHostAdapter.ts";
import type {
  PowerPointNamespace,
  PptRequestContext,
  PptShape,
  PptShapeScopedCollection,
  PptSlide,
  PptTable,
} from "../officeGlobal.d.ts";
import {
  DEFAULT_PPT_SLIDE_HEIGHT,
  DEFAULT_PPT_SLIDE_WIDTH,
  computeRichSlideChecksum,
  detectSlideLayoutWarnings,
  extractSlideTitle,
  inferPlaceholderType,
  searchSlideDetails,
} from "./pptIr.logic.ts";

const MAX_GROUP_TRAVERSAL_DEPTH = 4;
const MAX_TABLE_CELL_FALLBACK_READ = 2_000;

/**
 * PowerPoint `ShapeType` values that never expose a valid `textFrame` in Office.js.
 * Queuing `textFrame.load(...)` on these shapes throws `InvalidArgument` or `GeneralException`
 * during `context.sync()`.
 */
const NON_TEXT_FRAME_SHAPE_TYPES = new Set([
  "group",
  "table",
  "image",
  "picture",
  "line",
  "chart",
  "smartart",
  "graphic",
  "media",
  "model3d",
  "ink",
  "unsupported",
]);

export function isGroupShapeType(type: string | undefined): boolean {
  return (
    String(type ?? "")
      .trim()
      .toLowerCase() === "group"
  );
}

export function isTableShapeType(type: string | undefined): boolean {
  return (
    String(type ?? "")
      .trim()
      .toLowerCase() === "table"
  );
}

export function isPlaceholderShapeType(type: string | undefined): boolean {
  return (
    String(type ?? "")
      .trim()
      .toLowerCase() === "placeholder"
  );
}

export function canShapeHaveTextFrame(type: string | undefined): boolean {
  const normalized = String(type ?? "")
    .trim()
    .toLowerCase();
  if (normalized.length === 0) return false;
  return !NON_TEXT_FRAME_SHAPE_TYPES.has(normalized);
}

/**
 * Retrieve the native `PowerPoint.Table` from a Table shape using the official
 * `shape.getTable()` API (PowerPointApi 1.8+).
 */
export function resolveShapeTable(shape: PptShape): PptTable | null {
  if (!isTableShapeType(shape.type)) return null;
  if (typeof shape.getTable !== "function") return null;
  try {
    return shape.getTable();
  } catch {
    return null;
  }
}

export interface LoadedShapeMetadata {
  readonly placeholderTypes: ReadonlyMap<string, string>;
  readonly texts: ReadonlyMap<string, string>;
  readonly fonts: ReadonlyMap<string, PptShapeFontSummary>;
  readonly fillColors: ReadonlyMap<string, string>;
  readonly alignments: ReadonlyMap<string, string>;
  readonly bullets: ReadonlyMap<string, boolean>;
}

/**
 * Gate Office.js `.load()` by `shape.type` and degrade failed batch `sync()` to per-shape isolation
 * so one unsupported shape never crashes reading a slide.
 */
export async function loadShapesMetadataSafely(
  context: PptRequestContext,
  shapes: ReadonlyArray<PptShape>,
  options: { readonly includeFormatting: boolean },
): Promise<LoadedShapeMetadata> {
  const placeholderTypes = new Map<string, string>();
  const texts = new Map<string, string>();
  const fonts = new Map<string, PptShapeFontSummary>();
  const fillColors = new Map<string, string>();
  const alignments = new Map<string, string>();
  const bullets = new Map<string, boolean>();

  // 1. Placeholder format — ONLY valid on shapes where `type === "Placeholder"`.
  const placeholderShapes = shapes.filter(
    (shape) =>
      isPlaceholderShapeType(shape.type) && typeof shape.placeholderFormat?.load === "function",
  );
  if (placeholderShapes.length > 0) {
    try {
      for (const shape of placeholderShapes) {
        shape.placeholderFormat!.load!("type");
      }
      await context.sync();
      for (const shape of placeholderShapes) {
        if (typeof shape.placeholderFormat?.type === "string") {
          placeholderTypes.set(shape.id, shape.placeholderFormat.type);
        }
      }
    } catch {
      for (const shape of placeholderShapes) {
        try {
          shape.placeholderFormat!.load!("type");
          await context.sync();
          if (typeof shape.placeholderFormat?.type === "string") {
            placeholderTypes.set(shape.id, shape.placeholderFormat.type);
          }
        } catch {
          // Ignore individual placeholderFormat failures on older hosts.
        }
      }
    }
  }

  // 2. TextFrame `hasText` probe — ONLY on shape types that can carry text.
  const textCandidates = shapes.filter(
    (shape) => canShapeHaveTextFrame(shape.type) && shape.textFrame !== undefined,
  );
  const shapesWithText: Array<PptShape> = [];
  if (textCandidates.length > 0) {
    try {
      for (const shape of textCandidates) {
        shape.textFrame!.load("hasText");
      }
      await context.sync();
      for (const shape of textCandidates) {
        if (shape.textFrame!.hasText !== false) {
          shapesWithText.push(shape);
        }
      }
    } catch {
      for (const shape of textCandidates) {
        try {
          shape.textFrame!.load("hasText");
          await context.sync();
          if (shape.textFrame!.hasText !== false) {
            shapesWithText.push(shape);
          }
        } catch {
          // Skip shape whose runtime type does not support textFrame on this host.
        }
      }
    }
  }

  // 3. Text content — separated from optional formatting so mixed/missing formatting cannot lose text.
  if (shapesWithText.length > 0) {
    try {
      for (const shape of shapesWithText) {
        shape.textFrame!.textRange.load("text");
      }
      await context.sync();
      for (const shape of shapesWithText) {
        const raw = shape.textFrame!.textRange.text;
        if (typeof raw === "string") {
          texts.set(shape.id, raw);
        }
      }
    } catch {
      for (const shape of shapesWithText) {
        try {
          shape.textFrame!.textRange.load("text");
          await context.sync();
          const raw = shape.textFrame!.textRange.text;
          if (typeof raw === "string") {
            texts.set(shape.id, raw);
          }
        } catch {
          // Ignore individual shape text read failures.
        }
      }
    }
  }

  // 4. Optional formatting (font, paragraph alignment/bullets, fill) — isolated best-effort batches.
  if (options.includeFormatting) {
    if (shapesWithText.length > 0) {
      const recordTextFormatting = (shape: PptShape) => {
        const font = buildShapeFontSummary(shape);
        if (font) fonts.set(shape.id, font);
        try {
          const align = shape.textFrame?.textRange.paragraphFormat?.horizontalAlignment;
          if (typeof align === "string" && align.trim().length > 0) {
            alignments.set(shape.id, align.trim());
          }
        } catch {
          // Ignore unreadable alignment.
        }
        try {
          const bullet = shape.textFrame?.textRange.paragraphFormat?.bulletFormat?.visible;
          if (typeof bullet === "boolean") {
            bullets.set(shape.id, bullet);
          }
        } catch {
          // Ignore unreadable bulletFormat.
        }
      };

      const queueTextFormatting = (shape: PptShape) => {
        shape.textFrame!.textRange.font?.load?.(["name", "size", "bold", "italic", "color"]);
        shape.textFrame!.textRange.paragraphFormat?.load?.("horizontalAlignment");
        shape.textFrame!.textRange.paragraphFormat?.bulletFormat?.load?.("visible");
      };

      try {
        for (const shape of shapesWithText) {
          queueTextFormatting(shape);
        }
        await context.sync();
        for (const shape of shapesWithText) {
          recordTextFormatting(shape);
        }
      } catch {
        for (const shape of shapesWithText) {
          try {
            queueTextFormatting(shape);
            await context.sync();
            recordTextFormatting(shape);
          } catch {
            // Best-effort fallback: try font alone when paragraphFormat/bulletFormat throws.
            try {
              shape.textFrame!.textRange.font?.load?.(["name", "size", "bold", "italic", "color"]);
              await context.sync();
              const font = buildShapeFontSummary(shape);
              if (font) fonts.set(shape.id, font);
            } catch {
              // Ignore unsupported formatting on this shape.
            }
          }
        }
      }
    }

    const fillCandidates = shapes.filter(
      (shape) =>
        !isGroupShapeType(shape.type) &&
        !isTableShapeType(shape.type) &&
        typeof shape.fill?.load === "function",
    );
    if (fillCandidates.length > 0) {
      const recordFill = (shape: PptShape) => {
        try {
          const rawFill = shape.fill?.foregroundColor;
          if (typeof rawFill === "string" && rawFill.trim().length > 0) {
            fillColors.set(shape.id, rawFill.trim());
          }
        } catch {
          // Ignore unreadable fill.
        }
      };
      try {
        for (const shape of fillCandidates) {
          shape.fill!.load!("foregroundColor");
        }
        await context.sync();
        for (const shape of fillCandidates) {
          recordFill(shape);
        }
      } catch {
        for (const shape of fillCandidates) {
          try {
            shape.fill!.load!("foregroundColor");
            await context.sync();
            recordFill(shape);
          } catch {
            // Ignore shapes without solid fill support.
          }
        }
      }
    }
  }

  return {
    placeholderTypes,
    texts,
    fonts,
    fillColors,
    alignments,
    bullets,
  };
}

export async function resolveActiveSlideIndex(context: PptRequestContext): Promise<{
  readonly slides: ReadonlyArray<PptSlide>;
  readonly activeIndex: number;
}> {
  const slidesCollection = context.presentation.slides;
  slidesCollection.load("id");
  const selectedSlides = context.presentation.getSelectedSlides();
  selectedSlides.load("id");
  await context.sync();

  const slides = slidesCollection.items;
  const activeId = selectedSlides.items[0]?.id;
  const foundIndex = activeId ? slides.findIndex((slide) => slide.id === activeId) : -1;
  return {
    slides,
    activeIndex: foundIndex >= 0 ? foundIndex : 0,
  };
}

export async function loadPresentationDimensions(context: PptRequestContext): Promise<{
  readonly slideWidth: number;
  readonly slideHeight: number;
}> {
  const pageSetup = context.presentation.pageSetup;
  if (!pageSetup) {
    return { slideWidth: DEFAULT_PPT_SLIDE_WIDTH, slideHeight: DEFAULT_PPT_SLIDE_HEIGHT };
  }
  try {
    pageSetup.load(["slideWidth", "slideHeight"]);
    await context.sync();
    const width =
      typeof pageSetup.slideWidth === "number" && pageSetup.slideWidth > 0
        ? pageSetup.slideWidth
        : DEFAULT_PPT_SLIDE_WIDTH;
    const height =
      typeof pageSetup.slideHeight === "number" && pageSetup.slideHeight > 0
        ? pageSetup.slideHeight
        : DEFAULT_PPT_SLIDE_HEIGHT;
    return { slideWidth: width, slideHeight: height };
  } catch {
    return { slideWidth: DEFAULT_PPT_SLIDE_WIDTH, slideHeight: DEFAULT_PPT_SLIDE_HEIGHT };
  }
}

export async function loadSelectedShapes(context: PptRequestContext): Promise<{
  readonly ids: ReadonlySet<string>;
  readonly items: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}> {
  try {
    const selectedShapes = context.presentation.getSelectedShapes?.();
    if (!selectedShapes) {
      return { ids: new Set(), items: [] };
    }
    selectedShapes.load(["id", "name"]);
    await context.sync();
    const items = selectedShapes.items.map((shape) => ({
      id: shape.id,
      name: shape.name ?? shape.id,
    }));
    return {
      ids: new Set(items.map((item) => item.id)),
      items,
    };
  } catch {
    return { ids: new Set(), items: [] };
  }
}

/**
 * Recursively find a shape by ID across top-level slide shapes and nested Group shapes.
 */
export async function findShapeRecursive(
  context: PptRequestContext,
  collection: PptShapeScopedCollection,
  targetShapeId: string,
  depth: number = 0,
): Promise<PptShape | null> {
  if (depth > MAX_GROUP_TRAVERSAL_DEPTH) return null;
  collection.load(["id", "name", "type", "left", "top", "width", "height"]);
  await context.sync();

  for (const shape of collection.items) {
    if (shape.id === targetShapeId) {
      return shape;
    }
  }
  for (const shape of collection.items) {
    if (String(shape.type ?? "").toLowerCase() === "group" && shape.group?.shapes) {
      try {
        const found = await findShapeRecursive(
          context,
          shape.group.shapes,
          targetShapeId,
          depth + 1,
        );
        if (found) return found;
      } catch {
        // Ignore hosts that disallow traversing nested group shapes.
      }
    }
  }
  return null;
}

/**
 * Recursively collect all non-group leaf shape proxies on a slide (including inside Groups).
 */
export async function collectAllLeafShapeProxies(
  context: PptRequestContext,
  collection: PptShapeScopedCollection,
  depth: number = 0,
): Promise<Array<PptShape>> {
  if (depth > MAX_GROUP_TRAVERSAL_DEPTH) return [];
  collection.load(["id", "name", "type"]);
  await context.sync();

  const out: Array<PptShape> = [];
  for (const shape of collection.items) {
    if (String(shape.type ?? "").toLowerCase() === "group" && shape.group?.shapes) {
      try {
        const children = await collectAllLeafShapeProxies(context, shape.group.shapes, depth + 1);
        out.push(...children);
        continue;
      } catch {
        // Fall through to treat as leaf if group traversal fails.
      }
    }
    out.push(shape);
  }
  return out;
}

async function readShapeTableData(
  context: PptRequestContext,
  shape: PptShape,
): Promise<PptShapeTableData | undefined> {
  const table = resolveShapeTable(shape);
  if (!table) return undefined;
  try {
    table.load(["rowCount", "columnCount", "values"]);
    await context.sync();

    const tableValues = table.values;
    if (Array.isArray(tableValues)) {
      const rows = (tableValues as ReadonlyArray<ReadonlyArray<string>>).map((row) =>
        row.map((cell) => String(cell ?? "")),
      );
      return {
        rowCount: table.rowCount ?? rows.length,
        columnCount: table.columnCount ?? rows[0]?.length ?? 0,
        rows,
      };
    }

    if (
      typeof table.rowCount === "number" &&
      typeof table.columnCount === "number" &&
      table.rowCount > 0 &&
      table.columnCount > 0 &&
      table.rowCount * table.columnCount <= MAX_TABLE_CELL_FALLBACK_READ &&
      typeof table.getCellOrNullObject === "function"
    ) {
      const grid: Array<Array<ReturnType<NonNullable<PptTable["getCellOrNullObject"]>>>> = [];
      for (let r = 0; r < table.rowCount; r += 1) {
        const rowCells: Array<ReturnType<NonNullable<PptTable["getCellOrNullObject"]>>> = [];
        for (let c = 0; c < table.columnCount; c += 1) {
          const cell = table.getCellOrNullObject(r, c);
          cell.load?.(["isNullObject", "text"]);
          rowCells.push(cell);
        }
        grid.push(rowCells);
      }
      await context.sync();
      const rows = grid.map((rowCells) =>
        rowCells.map((cell) => (cell.isNullObject ? "" : String(cell.text ?? ""))),
      );
      return {
        rowCount: table.rowCount,
        columnCount: table.columnCount,
        rows,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function buildShapeFontSummary(shape: PptShape): PptShapeFontSummary | undefined {
  try {
    const font = shape.textFrame?.textRange.font;
    if (!font) return undefined;
    const summary: {
      name?: string;
      size?: number;
      bold?: boolean;
      italic?: boolean;
      color?: string;
    } = {};
    if (typeof font.name === "string" && font.name.length > 0) summary.name = font.name;
    if (typeof font.size === "number" && font.size > 0) summary.size = font.size;
    if (typeof font.bold === "boolean") summary.bold = font.bold;
    if (typeof font.italic === "boolean") summary.italic = font.italic;
    if (typeof font.color === "string" && font.color.length > 0) summary.color = font.color;
    return Object.keys(summary).length > 0 ? summary : undefined;
  } catch {
    return undefined;
  }
}

async function readShapeCollectionRecursive(input: {
  readonly context: PptRequestContext;
  readonly collection: PptShapeScopedCollection;
  readonly selectedShapeIds?: ReadonlySet<string>;
  readonly includeFormatting: boolean;
  readonly depth: number;
  readonly parentGroupId?: string;
  readonly groupPath: ReadonlyArray<string>;
}): Promise<Array<PptShapeInfo>> {
  const { context, collection, includeFormatting, depth } = input;
  if (depth > MAX_GROUP_TRAVERSAL_DEPTH) return [];

  collection.load(["id", "name", "type", "left", "top", "width", "height"]);
  await context.sync();

  const metadata = await loadShapesMetadataSafely(context, collection.items, {
    includeFormatting,
  });

  const out: Array<PptShapeInfo> = [];

  for (const shape of collection.items) {
    const typeString = String(shape.type ?? "Unknown");
    const isGroup = isGroupShapeType(typeString);
    const selected = input.selectedShapeIds?.has(shape.id) === true;

    const nativePlaceholderType = metadata.placeholderTypes.get(shape.id);
    const placeholderType = isGroup
      ? undefined
      : inferPlaceholderType(nativePlaceholderType, shape.name);

    if (isGroup && shape.group?.shapes && depth < MAX_GROUP_TRAVERSAL_DEPTH) {
      let children: Array<PptShapeInfo> = [];
      try {
        children = await readShapeCollectionRecursive({
          context,
          collection: shape.group.shapes,
          ...(input.selectedShapeIds ? { selectedShapeIds: input.selectedShapeIds } : {}),
          includeFormatting,
          depth: depth + 1,
          parentGroupId: shape.id,
          groupPath: [...input.groupPath, shape.name],
        });
      } catch {
        children = [];
      }
      out.push({
        id: shape.id,
        name: shape.name,
        type: typeString,
        isGroup: true,
        childShapeCount: children.filter((c) => !c.isGroup).length,
        ...(selected ? { selected: true } : {}),
        ...(input.parentGroupId ? { parentGroupId: input.parentGroupId } : {}),
        ...(input.groupPath.length > 0 ? { groupPath: [...input.groupPath] } : {}),
        text: null,
        left: typeof shape.left === "number" ? shape.left : null,
        top: typeof shape.top === "number" ? shape.top : null,
        width: typeof shape.width === "number" ? shape.width : null,
        height: typeof shape.height === "number" ? shape.height : null,
      });
      out.push(...children);
      continue;
    }

    const text = metadata.texts.get(shape.id) ?? null;
    const table = isTableShapeType(typeString)
      ? await readShapeTableData(context, shape)
      : undefined;
    const font = includeFormatting ? metadata.fonts.get(shape.id) : undefined;
    const fillColor = includeFormatting ? metadata.fillColors.get(shape.id) : undefined;
    const horizontalAlignment = includeFormatting ? metadata.alignments.get(shape.id) : undefined;
    const bulletVisible = includeFormatting ? metadata.bullets.get(shape.id) : undefined;

    let paragraphs: Array<PptParagraphInfo> | undefined;
    if (typeof text === "string" && text.length > 0) {
      const rawLines = text.split(/\r?\n/);
      if (rawLines.length > 1 || bulletVisible === true || horizontalAlignment !== undefined) {
        paragraphs = rawLines.map((line) => ({
          text: line,
          ...(horizontalAlignment ? { alignment: horizontalAlignment } : {}),
          ...(bulletVisible !== undefined ? { bullet: bulletVisible } : {}),
        }));
      }
    }

    out.push({
      id: shape.id,
      name: shape.name,
      type: typeString,
      ...(placeholderType ? { placeholderType } : {}),
      ...(selected ? { selected: true } : {}),
      ...(input.parentGroupId ? { parentGroupId: input.parentGroupId } : {}),
      ...(input.groupPath.length > 0 ? { groupPath: [...input.groupPath] } : {}),
      text,
      left: typeof shape.left === "number" ? shape.left : null,
      top: typeof shape.top === "number" ? shape.top : null,
      width: typeof shape.width === "number" ? shape.width : null,
      height: typeof shape.height === "number" ? shape.height : null,
      ...(font ? { font } : {}),
      ...(fillColor ? { fillColor } : {}),
      ...(horizontalAlignment ? { horizontalAlignment } : {}),
      ...(bulletVisible !== undefined ? { bulletVisible } : {}),
      ...(paragraphs ? { paragraphs } : {}),
      ...(table ? { table } : {}),
    });
  }

  return out;
}

export async function readSlideDetails(
  context: PptRequestContext,
  slide: PptSlide,
  slideIndex: number,
  options?: {
    readonly selectedShapeIds?: ReadonlySet<string>;
    readonly includeFormatting?: boolean;
    readonly slideWidth?: number;
    readonly slideHeight?: number;
  },
): Promise<PptSlideDetail> {
  const includeFormatting = options?.includeFormatting !== false;
  let layoutName: string | null = null;
  try {
    slide.layout?.load("name");
    await context.sync();
    layoutName = typeof slide.layout?.name === "string" ? slide.layout.name : null;
  } catch {
    layoutName = null;
  }

  const shapes = await readShapeCollectionRecursive({
    context,
    collection: slide.shapes,
    ...(options?.selectedShapeIds ? { selectedShapeIds: options.selectedShapeIds } : {}),
    includeFormatting,
    depth: 0,
    groupPath: [],
  });

  // Microsoft PowerPoint Office.js does not expose speaker notes (notesSlide) on PowerPoint.Slide.
  const notes: string | null = null;

  const slideChecksum = computeRichSlideChecksum({
    slideId: slide.id,
    shapes,
    notes,
  });

  const layoutWarnings = detectSlideLayoutWarnings(
    shapes,
    options?.slideWidth ?? DEFAULT_PPT_SLIDE_WIDTH,
    options?.slideHeight ?? DEFAULT_PPT_SLIDE_HEIGHT,
  );

  return {
    slideIndex,
    slideId: slide.id,
    ...(layoutName !== null ? { layoutName } : {}),
    slideChecksum,
    shapes,
    notes,
    ...(layoutWarnings.length > 0 ? { layoutWarnings } : {}),
  };
}

export async function loadPptSelectionContext(
  context: PptRequestContext,
): Promise<OfficeSelectionContext> {
  const { slides, activeIndex } = await resolveActiveSlideIndex(context);
  const activeSlide = slides[activeIndex];
  const selectedShapes = await loadSelectedShapes(context);

  let slideTitle: string | undefined;
  if (activeSlide) {
    try {
      const details = await readSlideDetails(context, activeSlide, activeIndex, {
        selectedShapeIds: selectedShapes.ids,
        includeFormatting: false,
      });
      slideTitle = extractSlideTitle(details.shapes) ?? undefined;
    } catch {
      slideTitle = undefined;
    }
  }

  const selectedShapeIds = selectedShapes.items.map((item) => item.id);
  const selectedShapeNames = selectedShapes.items.map((item) => item.name);

  return {
    hostApp: "powerpoint",
    slideIndex: activeIndex,
    ...(activeSlide?.id ? { slideId: activeSlide.id } : {}),
    ...(slideTitle ? { slideTitle } : {}),
    selectedShapeCount: selectedShapes.items.length,
    ...(selectedShapeIds.length > 0 ? { selectedShapeIds } : {}),
    ...(selectedShapeNames.length > 0 ? { selectedShapeNames } : {}),
  };
}

async function loadSlideMasters(context: PptRequestContext): Promise<Array<PptMasterSummary>> {
  const mastersCollection = context.presentation.slideMasters;
  if (!mastersCollection) return [];
  try {
    mastersCollection.load(["id", "name"]);
    await context.sync();
    for (const master of mastersCollection.items) {
      master.layouts?.load(["id", "name"]);
    }
    await context.sync();
    return mastersCollection.items.map((master) => ({
      id: master.id,
      name: master.name,
      layouts: (master.layouts?.items ?? []).map((layout) => ({
        id: layout.id,
        name: layout.name,
      })),
    }));
  } catch {
    return [];
  }
}

export async function executePptRead(
  ppt: PowerPointNamespace,
  input: PptReadInput,
  options: { readonly documentUrl?: string },
): Promise<PptReadResult> {
  const mode = input.mode ?? "slide";

  return ppt.run(async (context): Promise<PptReadResult> => {
    const { slides, activeIndex } = await resolveActiveSlideIndex(context);
    const { slideWidth, slideHeight } = await loadPresentationDimensions(context);
    const selectedShapes = await loadSelectedShapes(context);

    let titleFromPresentation: string | undefined;
    try {
      context.presentation.load("title");
      await context.sync();
      titleFromPresentation = context.presentation.title?.trim() || undefined;
    } catch {
      titleFromPresentation = undefined;
    }
    const presentationTitle =
      deriveDocumentTitle(options.documentUrl, titleFromPresentation) ?? "Untitled Presentation";

    const buildSelection = (activeSlideTitle?: string): OfficeSelectionContext => {
      const activeSlide = slides[activeIndex];
      const selectedShapeIds = selectedShapes.items.map((item) => item.id);
      const selectedShapeNames = selectedShapes.items.map((item) => item.name);
      return {
        hostApp: "powerpoint",
        slideIndex: activeIndex,
        ...(activeSlide?.id ? { slideId: activeSlide.id } : {}),
        ...(activeSlideTitle ? { slideTitle: activeSlideTitle } : {}),
        selectedShapeCount: selectedShapes.items.length,
        ...(selectedShapeIds.length > 0 ? { selectedShapeIds } : {}),
        ...(selectedShapeNames.length > 0 ? { selectedShapeNames } : {}),
      };
    };

    if (mode === "outline") {
      const summaries: Array<PptSlideSummary> = [];
      let activeSlideTitle: string | undefined;
      for (let i = 0; i < slides.length; i += 1) {
        const slide = slides[i]!;
        const details = await readSlideDetails(context, slide, i, {
          includeFormatting: false,
          slideWidth,
          slideHeight,
        });
        const title = extractSlideTitle(details.shapes);
        if (i === activeIndex && title) activeSlideTitle = title;
        const texts = details.shapes
          .filter((shape) => !shape.isGroup)
          .map((shape) => shape.text?.trim() ?? "")
          .filter((text) => text.length > 0);
        const textSnippet = texts.join(" · ").slice(0, 200);
        const hasTable = details.shapes.some((shape) => shape.table !== undefined);
        const hasNotes = typeof details.notes === "string" && details.notes.trim().length > 0;
        summaries.push({
          index: i,
          id: slide.id,
          title,
          ...(details.layoutName !== undefined ? { layoutName: details.layoutName } : {}),
          shapeCount: details.shapes.filter((shape) => !shape.isGroup).length,
          ...(hasTable ? { hasTable: true } : {}),
          ...(hasNotes ? { hasNotes: true } : {}),
          textSnippet,
        });
      }

      const masters = input.includeMasters !== false ? await loadSlideMasters(context) : undefined;

      return {
        mode: "outline",
        presentationTitle,
        slideCount: slides.length,
        activeSlideIndex: activeIndex,
        slideWidth,
        slideHeight,
        selection: buildSelection(activeSlideTitle),
        outline: {
          slides: summaries,
          ...(masters && masters.length > 0 ? { masters } : {}),
        },
      };
    }

    if (mode === "search") {
      const query = input.query?.trim();
      if (!query) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: "ppt_read(mode: 'search') requires a non-empty `query`.",
        });
      }
      const allDetails: Array<PptSlideDetail> = [];
      let activeSlideTitle: string | undefined;
      for (let i = 0; i < slides.length; i += 1) {
        const details = await readSlideDetails(context, slides[i]!, i, {
          includeFormatting: false,
          slideWidth,
          slideHeight,
        });
        if (i === activeIndex) {
          activeSlideTitle = extractSlideTitle(details.shapes) ?? undefined;
        }
        allDetails.push(details);
      }
      const search = searchSlideDetails(allDetails, {
        query,
        ...(input.matchCase !== undefined ? { matchCase: input.matchCase } : {}),
        ...(input.includeNotes !== undefined ? { includeNotes: input.includeNotes } : {}),
        ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
      });
      return {
        mode: "search",
        presentationTitle,
        slideCount: slides.length,
        activeSlideIndex: activeIndex,
        slideWidth,
        slideHeight,
        selection: buildSelection(activeSlideTitle),
        search,
      };
    }

    // mode === "slide"
    const startIdx = input.startSlide ?? input.slideIndex ?? activeIndex;
    const count = input.maxSlides ?? 1;
    if (startIdx < 0 || startIdx >= slides.length) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: `Slide ${startIdx + 1} does not exist (${slides.length} total).`,
      });
    }
    const endIdx = Math.min(slides.length, startIdx + count);
    const readSlides: Array<PptSlideDetail> = [];
    let activeSlideTitle: string | undefined;
    for (let i = startIdx; i < endIdx; i += 1) {
      const details = await readSlideDetails(context, slides[i]!, i, {
        ...(i === activeIndex ? { selectedShapeIds: selectedShapes.ids } : {}),
        includeFormatting: input.includeFormatting !== false,
        slideWidth,
        slideHeight,
      });
      if (i === activeIndex) {
        activeSlideTitle = extractSlideTitle(details.shapes) ?? undefined;
      }
      readSlides.push(details);
    }

    return {
      mode: "slide",
      presentationTitle,
      slideCount: slides.length,
      activeSlideIndex: activeIndex,
      slideWidth,
      slideHeight,
      selection: buildSelection(activeSlideTitle),
      slides: readSlides,
    };
  });
}
