import { describe, expect, it, vi } from "@effect/vitest";
import type { PptEditResult, PptExecuteScriptResult, PptReadResult } from "@t3tools/contracts";

import { createPowerPointHostAdapter } from "./powerpointAdapter.ts";
import type { OfficeApprovalPrompt } from "./OfficeHostAdapter.ts";
import type {
  OfficeNamespace,
  PowerPointNamespace,
  PptParagraphFormat,
  PptShape,
  PptSlide,
} from "./officeGlobal.d.ts";

interface FakeShapeState {
  id: string;
  name: string;
  type: string;
  placeholderType?: string;
  geometricShapeType?: string;
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontName?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  fontColor?: string;
  fillColor?: string;
  lineColor?: string;
  lineWeight?: number;
  lineVisible?: boolean;
  horizontalAlignment?: PptParagraphFormat["horizontalAlignment"];
  bulletVisible?: boolean;
  tableValues?: Array<Array<string>>;
  children?: Array<FakeShapeState>;
}

interface FakeSlideState {
  id: string;
  layoutName?: string;
  shapes: Array<FakeShapeState>;
  layoutId?: string;
}

interface FakePowerPointRuntimeOptions {
  readonly supportsExportAsBase64?: boolean;
  readonly supportsExportAsBase64Presentation?: boolean;
  readonly supportsMoveTo?: boolean;
}

const INVALID_OFFICE_GEOMETRIC_SHAPES = new Set(["Line", "Callout"]);

function cloneFakeShape(sh: FakeShapeState): FakeShapeState {
  return {
    ...sh,
    ...(sh.tableValues ? { tableValues: sh.tableValues.map((row) => [...row]) } : {}),
    ...(sh.children ? { children: sh.children.map(cloneFakeShape) } : {}),
  };
}

function createRichApiError(input: {
  readonly code: string;
  readonly message?: string;
  readonly errorLocation: string;
  readonly statement: string;
}): Error {
  const err = new Error(input.message ?? input.code);
  return Object.assign(err, {
    name: "RichApi.Error",
    code: input.code,
    debugInfo: {
      code: input.code,
      message: input.message ?? input.code,
      errorLocation: input.errorLocation,
      statement: input.statement,
    },
  });
}

const STRICT_NON_TEXT_TYPES = new Set([
  "table",
  "image",
  "picture",
  "line",
  "group",
  "chart",
  "smartart",
  "unsupported",
]);

function normalizeLoadProps(props?: string | ReadonlyArray<string>): ReadonlyArray<string> {
  if (typeof props === "string") {
    return props
      .split(",")
      .map((item: string) => item.trim())
      .filter((item: string) => item.length > 0);
  }
  if (Array.isArray(props)) {
    return props.flatMap((entry: string) =>
      entry
        .split(",")
        .map((item: string) => item.trim())
        .filter((item: string) => item.length > 0),
    );
  }
  return [];
}

function createFakePowerPointRuntime(
  initialSlides: ReadonlyArray<FakeSlideState>,
  runtimeOptions: FakePowerPointRuntimeOptions = {},
) {
  const supportsExportAsBase64 = runtimeOptions.supportsExportAsBase64 !== false;
  const supportsExportAsBase64Presentation =
    runtimeOptions.supportsExportAsBase64Presentation === true;
  const supportsMoveTo = runtimeOptions.supportsMoveTo !== false;

  const slidesStore: Array<FakeSlideState> = initialSlides.map((s) => ({
    id: s.id,
    ...(s.layoutName ? { layoutName: s.layoutName } : {}),
    ...(s.layoutId ? { layoutId: s.layoutId } : {}),
    shapes: s.shapes.map(cloneFakeShape),
  }));
  let selectedSlideId = slidesStore[0]?.id ?? "";
  let selectedShapeIds: Array<string> = [];
  let slideSeq = slidesStore.length;
  let exportSeq = 0;
  let activeRunDepth = 0;
  let failNextPostReadSync = false;
  const exportedSlideIds: Array<string> = [];
  const exportedPayloads = new Map<string, FakeSlideState>();
  const insertBase64Calls: Array<{
    readonly base64File: string;
    readonly options?: Record<string, unknown>;
  }> = [];

  const makeShape = (
    containerList: Array<FakeShapeState>,
    state: FakeShapeState,
    queueSyncError: (err: Error) => void,
    onSync: (fn: () => void) => void,
    options?: { readonly requireLoadBeforeRead?: boolean },
  ): PptShape => {
    const normalizedType = state.type.toLowerCase();
    const isNonTextType = STRICT_NON_TEXT_TYPES.has(normalizedType);
    const isPlaceholderType = normalizedType === "placeholder";
    const isTableType = normalizedType === "table";
    const requireLoad = options?.requireLoadBeforeRead === true;
    const loadedProps = new Set<string>();

    const assertPropLoaded = (prop: string) => {
      if (!requireLoad || loadedProps.has(prop) || loadedProps.has("*")) return;
      throw createRichApiError({
        code: "PropertyNotLoaded",
        message: `The property '${prop}' is not available. Before reading the property's value, call the load method on the containing object and call "context.sync()" on the associated request context.`,
        errorLocation: `Shape.${prop}`,
        statement: `shape(${state.id}).${prop}`,
      });
    };

    const font = {
      get name(): string | null {
        return state.fontName ?? "";
      },
      set name(v: string | null) {
        if (typeof v === "string") state.fontName = v;
      },
      get size(): number | null {
        return state.fontSize ?? 18;
      },
      set size(v: number | null) {
        if (typeof v === "number") state.fontSize = v;
      },
      get bold(): boolean | null {
        return state.bold ?? false;
      },
      set bold(v: boolean | null) {
        if (typeof v === "boolean") state.bold = v;
      },
      get italic(): boolean | null {
        return state.italic ?? false;
      },
      set italic(v: boolean | null) {
        if (typeof v === "boolean") state.italic = v;
      },
      get color(): string | null {
        return state.fontColor ?? "#000000";
      },
      set color(v: string | null) {
        if (typeof v === "string") state.fontColor = v;
      },
      load() {
        if (isNonTextType) {
          queueSyncError(
            createRichApiError({
              code: "InvalidArgument",
              errorLocation: "TextRange.font",
              statement: `shape(${state.id}:${state.type}).textFrame.textRange.font.load()`,
            }),
          );
        }
        return font;
      },
    };
    const bulletFormat = {
      get visible(): boolean | null {
        return state.bulletVisible ?? false;
      },
      set visible(v: boolean | null) {
        if (typeof v === "boolean") state.bulletVisible = v;
      },
      load() {
        if (isNonTextType) {
          queueSyncError(
            createRichApiError({
              code: "InvalidArgument",
              errorLocation: "ParagraphFormat.bulletFormat",
              statement: `shape(${state.id}:${state.type}).bulletFormat.load()`,
            }),
          );
        }
        return bulletFormat;
      },
    };
    const paragraphFormat: PptParagraphFormat = {
      get horizontalAlignment(): Exclude<PptParagraphFormat["horizontalAlignment"], undefined> {
        return state.horizontalAlignment ?? "Left";
      },
      set horizontalAlignment(v: Exclude<PptParagraphFormat["horizontalAlignment"], undefined>) {
        state.horizontalAlignment = v;
      },
      bulletFormat,
      load() {
        if (isNonTextType) {
          queueSyncError(
            createRichApiError({
              code: "InvalidArgument",
              errorLocation: "TextRange.paragraphFormat",
              statement: `shape(${state.id}:${state.type}).paragraphFormat.load()`,
            }),
          );
        }
        return paragraphFormat;
      },
    };
    const textRange = {
      get text() {
        return state.text;
      },
      set text(next: string) {
        state.text = next;
      },
      font,
      paragraphFormat,
      load() {
        if (isNonTextType) {
          queueSyncError(
            createRichApiError({
              code: "InvalidArgument",
              errorLocation: "TextFrame.textRange",
              statement: `shape(${state.id}:${state.type}).textFrame.textRange.load()`,
            }),
          );
        }
        return textRange;
      },
    };
    const textFrame = {
      hasText: !isNonTextType,
      textRange,
      load() {
        if (isNonTextType) {
          queueSyncError(
            createRichApiError({
              code: "InvalidArgument",
              errorLocation: "Shape.textFrame",
              statement: `shape(${state.id}:${state.type}).textFrame.load()`,
            }),
          );
        }
        return textFrame;
      },
    };
    const placeholderFormat = {
      get type() {
        return state.placeholderType;
      },
      load() {
        // Real Office.js throws GeneralException on context.sync() when loading
        // placeholderFormat on any shape whose type is not "Placeholder".
        if (!isPlaceholderType) {
          queueSyncError(
            createRichApiError({
              code: "GeneralException",
              errorLocation: "Shape.placeholderFormat",
              statement: `shape(${state.id}:${state.type}).placeholderFormat.load()`,
            }),
          );
        }
        return placeholderFormat;
      },
    };
    const table = state.tableValues
      ? {
          get rowCount() {
            return state.tableValues!.length;
          },
          get columnCount() {
            return state.tableValues![0]?.length ?? 0;
          },
          get values(): ReadonlyArray<ReadonlyArray<string>> {
            return state.tableValues!.map((r) => [...r]);
          },
          getCellOrNullObject(rowIndex: number, columnIndex: number) {
            const valid =
              rowIndex >= 0 &&
              rowIndex < state.tableValues!.length &&
              columnIndex >= 0 &&
              columnIndex < (state.tableValues![rowIndex]?.length ?? 0);
            if (!valid) {
              return {
                isNullObject: true,
                load() {
                  return this;
                },
              };
            }
            return {
              isNullObject: false,
              get text() {
                return state.tableValues![rowIndex]![columnIndex]!;
              },
              set text(v: string) {
                state.tableValues![rowIndex]![columnIndex] = v;
              },
              load() {
                return this;
              },
            };
          },
          load() {
            return this;
          },
        }
      : undefined;

    const group =
      state.type === "Group" && state.children
        ? {
            shapes: {
              get items() {
                return state.children!.map((child) =>
                  makeShape(state.children!, child, queueSyncError, onSync),
                );
              },
              load() {
                return this;
              },
            },
            load() {
              return this;
            },
          }
        : undefined;

    const shape: PptShape = {
      get id() {
        assertPropLoaded("id");
        return state.id;
      },
      set id(next: string) {
        state.id = next;
      },
      get name() {
        assertPropLoaded("name");
        return state.name;
      },
      set name(next: string) {
        state.name = next;
      },
      get type() {
        assertPropLoaded("type");
        return state.type;
      },
      set type(next: string) {
        state.type = next;
      },
      get left() {
        assertPropLoaded("left");
        return state.left;
      },
      set left(next: number) {
        state.left = next;
      },
      get top() {
        assertPropLoaded("top");
        return state.top;
      },
      set top(next: number) {
        state.top = next;
      },
      get width() {
        assertPropLoaded("width");
        return state.width;
      },
      set width(next: number) {
        state.width = next;
      },
      get height() {
        assertPropLoaded("height");
        return state.height;
      },
      set height(next: number) {
        state.height = next;
      },
      placeholderFormat,
      ...(group ? { group } : {}),
      fill: {
        get foregroundColor() {
          return state.fillColor ?? "";
        },
        setSolidColor(color: string) {
          state.fillColor = color;
        },
        load() {
          return this;
        },
      },
      lineFormat: {
        get color(): string {
          return state.lineColor ?? "";
        },
        set color(v: string) {
          state.lineColor = v;
        },
        get weight(): number {
          return state.lineWeight ?? 1;
        },
        set weight(v: number) {
          state.lineWeight = v;
        },
        get visible(): boolean {
          return state.lineVisible ?? false;
        },
        set visible(v: boolean) {
          state.lineVisible = v;
        },
        load() {
          return this;
        },
      },
      textFrame,
      getTable() {
        if (!isTableType || !table) {
          queueSyncError(
            createRichApiError({
              code: "GeneralException",
              errorLocation: "Shape.getTable",
              statement: `shape(${state.id}:${state.type}).getTable()`,
            }),
          );
          throw createRichApiError({
            code: "GeneralException",
            errorLocation: "Shape.getTable",
            statement: `shape(${state.id}:${state.type}).getTable()`,
          });
        }
        return table;
      },
      load(props?: string | Array<string>) {
        const parsed = normalizeLoadProps(props);
        onSync(() => {
          if (parsed.length === 0) {
            loadedProps.add("*");
          } else {
            for (const p of parsed) loadedProps.add(p);
          }
        });
        return shape;
      },
      delete() {
        const idx = containerList.findIndex((sh) => sh.id === state.id);
        if (idx >= 0) containerList.splice(idx, 1);
      },
    };
    return shape;
  };

  const makeExportClientResult = (slideState: FakeSlideState, onSync: (fn: () => void) => void) => {
    exportSeq += 1;
    exportedSlideIds.push(slideState.id);
    const token = Buffer.from(`FAKE_PPT_SLIDE:${slideState.id}:${exportSeq}`).toString("base64");
    exportedPayloads.set(token, {
      id: slideState.id,
      ...(slideState.layoutName ? { layoutName: slideState.layoutName } : {}),
      ...(slideState.layoutId ? { layoutId: slideState.layoutId } : {}),
      shapes: slideState.shapes.map(cloneFakeShape),
    });
    let synced = false;
    onSync(() => {
      synced = true;
    });
    return {
      get value() {
        if (!synced) {
          throw createRichApiError({
            code: "PropertyNotLoaded",
            message: 'ClientResult.value cannot be read before awaiting "context.sync()".',
            errorLocation: "Slide.exportAsBase64",
            statement: `slide(${slideState.id}).exportAsBase64().value`,
          });
        }
        return token;
      },
    };
  };

  const makeSlide = (
    state: FakeSlideState,
    queueSyncError: (err: Error) => void,
    onSync: (fn: () => void) => void,
  ): PptSlide => {
    const slide: PptSlide = {
      id: state.id,
      ...(state.layoutName
        ? {
            layout: {
              id: state.layoutId ?? "layout-1",
              name: state.layoutName,
              load() {
                return this;
              },
            },
          }
        : {}),
      shapes: {
        get items() {
          return state.shapes.map((sh) => makeShape(state.shapes, sh, queueSyncError, onSync));
        },
        load() {
          if (failNextPostReadSync) {
            failNextPostReadSync = false;
            queueSyncError(
              createRichApiError({
                code: "GeneralException",
                errorLocation: "Slide.shapes",
                statement: "slide.shapes.load()",
              }),
            );
          }
          return this;
        },
        addTextBox(text, opts) {
          const next: FakeShapeState = {
            id: `shape-${state.shapes.length + 1}`,
            name: `TextBox ${state.shapes.length + 1}`,
            type: "TextBox",
            text,
            left: opts?.left ?? 60,
            top: opts?.top ?? 120,
            width: opts?.width ?? 600,
            height: opts?.height ?? 140,
          };
          state.shapes.push(next);
          return makeShape(state.shapes, next, queueSyncError, onSync, {
            requireLoadBeforeRead: true,
          });
        },
        addGeometricShape(geometricShapeType, opts) {
          if (INVALID_OFFICE_GEOMETRIC_SHAPES.has(String(geometricShapeType))) {
            queueSyncError(
              createRichApiError({
                code: "InvalidArgument",
                message: `Invalid GeometricShapeType "${String(geometricShapeType)}".`,
                errorLocation: "ShapeCollection.addGeometricShape",
                statement: `shapes.addGeometricShape("${String(geometricShapeType)}")`,
              }),
            );
          }
          const next: FakeShapeState = {
            id: `shape-${state.shapes.length + 1}`,
            name: `${String(geometricShapeType)} ${state.shapes.length + 1}`,
            type: "GeometricShape",
            geometricShapeType: String(geometricShapeType),
            text: "",
            left: opts?.left ?? 100,
            top: opts?.top ?? 140,
            width: opts?.width ?? 220,
            height: opts?.height ?? 100,
          };
          state.shapes.push(next);
          return makeShape(state.shapes, next, queueSyncError, onSync, {
            requireLoadBeforeRead: true,
          });
        },
        addLine(connectorType, opts) {
          const next: FakeShapeState = {
            id: `line-${state.shapes.length + 1}`,
            name: `${connectorType ?? "Straight"} Line ${state.shapes.length + 1}`,
            type: "Line",
            text: "",
            left: opts?.left ?? 100,
            top: opts?.top ?? 140,
            width: opts?.width ?? 220,
            height: opts?.height ?? 0,
          };
          state.shapes.push(next);
          return makeShape(state.shapes, next, queueSyncError, onSync, {
            requireLoadBeforeRead: true,
          });
        },
        addTable(rowCount, columnCount, opts) {
          const values =
            opts?.values?.map((r) => [...r]) ??
            Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => ""));
          const next: FakeShapeState = {
            id: `table-${state.shapes.length + 1}`,
            name: `Table ${state.shapes.length + 1}`,
            type: "Table",
            text: "",
            left: opts?.left ?? 60,
            top: opts?.top ?? 160,
            width: opts?.width ?? 600,
            height: opts?.height ?? 200,
            tableValues: values,
          };
          state.shapes.push(next);
          return makeShape(state.shapes, next, queueSyncError, onSync, {
            requireLoadBeforeRead: true,
          });
        },
      },
      load() {
        return slide;
      },
      delete() {
        const idx = slidesStore.findIndex((s) => s.id === state.id);
        if (idx >= 0) slidesStore.splice(idx, 1);
      },
      ...(supportsExportAsBase64
        ? {
            exportAsBase64() {
              return makeExportClientResult(state, onSync);
            },
          }
        : {}),
      ...(supportsMoveTo
        ? {
            moveTo(targetIndex: number) {
              const idx = slidesStore.findIndex((s) => s.id === state.id);
              if (idx < 0) return;
              const [moved] = slidesStore.splice(idx, 1);
              slidesStore.splice(targetIndex, 0, moved!);
            },
          }
        : {}),
      setSelectedShapes(ids: ReadonlyArray<string>) {
        selectedShapeIds = [...ids];
      },
    };
    return slide;
  };

  const powerPoint = {
    InsertSlideFormatting: {
      keepSourceFormatting: "KeepSourceFormatting",
      useDestinationTheme: "UseDestinationTheme",
    },
    async run<T>(
      batch: (
        context: Parameters<PowerPointNamespace["run"]>[0] extends (ctx: infer C) => unknown
          ? C
          : never,
      ) => Promise<T>,
    ) {
      const queuedSyncErrors: Array<Error> = [];
      const syncCallbacks: Array<() => void> = [];
      const queueSyncError = (err: Error) => {
        queuedSyncErrors.push(err);
      };
      const onSync = (fn: () => void) => {
        syncCallbacks.push(fn);
      };
      const presentation = {
        title: "Board Update Q4",
        pageSetup: {
          slideWidth: 960,
          slideHeight: 540,
          load() {
            return this;
          },
        },
        slideMasters: {
          items: [
            {
              id: "master-1",
              name: "Corporate Theme",
              layouts: {
                items: [
                  {
                    id: "layout-title",
                    name: "Title Slide",
                    load() {
                      return this;
                    },
                  },
                  {
                    id: "layout-content",
                    name: "Title and Content",
                    load() {
                      return this;
                    },
                  },
                ],
                load() {
                  return this;
                },
              },
              load() {
                return this;
              },
            },
          ],
          load() {
            return this;
          },
        },
        slides: {
          get items() {
            return slidesStore.map((s) => makeSlide(s, queueSyncError, onSync));
          },
          load() {
            return this;
          },
          // Official Office.js `SlideCollection.add()` returns `void` (undefined).
          add(opts?: Record<string, unknown>): void {
            slideSeq += 1;
            const added: FakeSlideState = {
              id: `slide-${slideSeq}`,
              shapes: [],
              ...(typeof opts?.layoutId === "string" ? { layoutId: opts.layoutId } : {}),
            };
            slidesStore.push(added);
          },
          ...(supportsExportAsBase64Presentation
            ? {
                exportAsBase64Presentation(values: Array<string>) {
                  const firstId = values[0];
                  const found = slidesStore.find((s) => s.id === firstId);
                  if (!found) {
                    queueSyncError(
                      createRichApiError({
                        code: "InvalidArgument",
                        errorLocation: "SlideCollection.exportAsBase64Presentation",
                        statement: `slides.exportAsBase64Presentation(${JSON.stringify(values)})`,
                      }),
                    );
                    return { value: "" };
                  }
                  return makeExportClientResult(found, onSync);
                },
              }
            : {}),
        },
        load() {
          return this;
        },
        getSelectedSlides() {
          const active = slidesStore.find((s) => s.id === selectedSlideId) ?? slidesStore[0];
          const items = active ? [makeSlide(active, queueSyncError, onSync)] : [];
          return {
            items,
            load() {
              return this;
            },
          };
        },
        getSelectedShapes() {
          const active = slidesStore.find((s) => s.id === selectedSlideId) ?? slidesStore[0];
          const items = active
            ? active.shapes
                .filter((sh) => selectedShapeIds.includes(sh.id))
                .map((sh) => makeShape(active.shapes, sh, queueSyncError, onSync))
            : [];
          return {
            items,
            load() {
              return this;
            },
          };
        },
        setSelectedSlides(ids: ReadonlyArray<string>) {
          if (ids[0]) selectedSlideId = ids[0];
        },
        insertSlidesFromBase64(base64File: string, options?: Record<string, unknown>) {
          insertBase64Calls.push({ base64File, ...(options ? { options } : {}) });
          slideSeq += 1;
          const exported = exportedPayloads.get(base64File);
          const inserted: FakeSlideState = exported
            ? {
                id: `slide-clone-${slideSeq}`,
                ...(exported.layoutName ? { layoutName: exported.layoutName } : {}),
                ...(exported.layoutId ? { layoutId: exported.layoutId } : {}),
                shapes: exported.shapes.map(cloneFakeShape),
              }
            : {
                id: `slide-imported-${slideSeq}`,
                shapes: [
                  {
                    id: `sh-imported-${slideSeq}`,
                    name: "Imported Hero",
                    type: "TextBox",
                    text: "High-Craft Imported Slide",
                    left: 40,
                    top: 40,
                    width: 640,
                    height: 80,
                  },
                ],
              };
          const targetId =
            typeof options?.targetSlideId === "string" ? options.targetSlideId : null;
          if (targetId === null) {
            slidesStore.unshift(inserted);
          } else {
            const idx = slidesStore.findIndex((s) => s.id === targetId);
            slidesStore.splice(idx >= 0 ? idx + 1 : slidesStore.length, 0, inserted);
          }
        },
      };
      activeRunDepth += 1;
      try {
        return await batch({
          presentation,
          async sync() {
            const pending = syncCallbacks.splice(0, syncCallbacks.length);
            for (const fn of pending) fn();
            if (queuedSyncErrors.length > 0) {
              const first = queuedSyncErrors.shift()!;
              queuedSyncErrors.length = 0;
              throw first;
            }
          },
        });
      } finally {
        activeRunDepth -= 1;
      }
    },
  } as unknown as PowerPointNamespace;

  return {
    powerPoint,
    slidesStore,
    exportedSlideIds,
    insertBase64Calls,
    isInsideRun: () => activeRunDepth > 0,
    failNextShapesLoadOnce: () => {
      failNextPostReadSync = true;
    },
    setSelectedShapes: (ids: Array<string>) => {
      selectedShapeIds = ids;
    },
  };
}

describe("powerpointAdapter", () => {
  it("inspects outline/masters, reads tables & selected shapes, batches edits with checksum guard + layoutWarnings, and navigates to shapes", async () => {
    const runtime = createFakePowerPointRuntime([
      {
        id: "slide-1",
        layoutName: "Title and Content",
        shapes: [
          {
            id: "sh-title",
            name: "Title 1",
            type: "TextBox",
            text: "Q4 Board Deck",
            left: 40,
            top: 40,
            width: 640,
            height: 80,
          },
          {
            id: "sh-tbl",
            name: "KPI Table",
            type: "Table",
            text: "",
            left: 40,
            top: 160,
            width: 640,
            height: 180,
            tableValues: [
              ["Metric", "Actual"],
              ["ARR", "$12M"],
            ],
          },
        ],
      },
      {
        id: "slide-2",
        shapes: [
          {
            id: "sh-backup",
            name: "Backup Body",
            type: "TextBox",
            text: "Backup slide notes and appendix.",
            left: 40,
            top: 80,
            width: 640,
            height: 100,
          },
        ],
      },
    ]);
    runtime.setSelectedShapes(["sh-title"]);

    const adapter = createPowerPointHostAdapter({
      powerPoint: runtime.powerPoint,
      platformOverride: "macos",
    });

    const outline = (await adapter.executeOperation(
      "ppt_read",
      { mode: "outline" },
      { requestApproval: async () => true },
    )) as PptReadResult;
    expect(outline.presentationTitle).toBe("Board Update Q4");
    expect(outline.slideCount).toBe(2);
    expect(outline.slideWidth).toBe(960);
    expect(outline.outline?.slides[0]).toMatchObject({
      title: "Q4 Board Deck",
      layoutName: "Title and Content",
      hasTable: true,
    });
    expect(outline.outline?.slides[0]?.hasNotes).toBeUndefined();
    expect(outline.outline?.masters?.[0]?.layouts).toHaveLength(2);

    const slideRead = (await adapter.executeOperation(
      "ppt_read",
      { mode: "slide", startSlide: 0, maxSlides: 2 },
      { requestApproval: async () => true },
    )) as PptReadResult;
    expect(slideRead.slides).toHaveLength(2);
    expect(slideRead.slides?.[0]?.shapes[0]?.selected).toBe(true);
    expect(slideRead.slides?.[0]?.shapes[1]?.table?.rows[1]?.[1]).toBe("$12M");

    const searchRes = (await adapter.executeOperation(
      "ppt_read",
      { mode: "search", query: "Backup" },
      { requestApproval: async () => true },
    )) as PptReadResult;
    expect(searchRes.search?.totalMatches).toBe(1);
    expect(searchRes.search?.matches[0]?.shapeId).toBe("sh-backup");

    // Reject stale checksum
    await expect(
      adapter.executeOperation(
        "ppt_edit",
        {
          expectedChecksum: "ppt_stale",
          operations: [{ op: "update_shape", slideIndex: 0, shapeId: "sh-title", text: "New" }],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow("changed since your last read");

    // edit_notes must fail preflight with an actionable OfficeAutomationUnsupportedOperationError
    await expect(
      adapter.executeOperation(
        "ppt_edit",
        {
          operations: [{ op: "edit_notes", slideIndex: 0, notes: "Speaker note." }],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow("notesSlide");

    // Atomic batch: update title + update native table cell + add overflowing box (strict PropertyNotLoaded safe)
    const edited = (await adapter.executeOperation(
      "ppt_edit",
      {
        expectedChecksum: slideRead.slides![0]!.slideChecksum,
        operations: [
          {
            op: "update_shape",
            slideIndex: 0,
            shapeId: "sh-title",
            text: "Q4 Results & 2027 Plan",
            fontName: "Inter",
            fontSize: 32,
            bold: true,
          },
          {
            op: "update_table_cells",
            slideIndex: 0,
            shapeId: "sh-tbl",
            cells: [{ rowIndex: 1, cellIndex: 1, text: "$15M" }],
          },
          {
            op: "add_textbox",
            slideIndex: 0,
            text: "Overflow callout",
            fontName: "Inter",
            fontSize: 16,
            left: 800,
            top: 40,
            width: 300,
            height: 80,
          },
        ],
      },
      { requestApproval: async () => true },
    )) as PptEditResult;

    expect(edited.appliedOperations).toBe(3);
    expect(runtime.slidesStore[0]?.shapes[0]?.text).toBe("Q4 Results & 2027 Plan");
    expect(runtime.slidesStore[0]?.shapes[1]?.tableValues?.[1]?.[1]).toBe("$15M");
    expect(edited.layoutWarnings?.some((w) => w.kind === "out_of_bounds")).toBe(true);

    // Navigate selects specific shapeId on target slide
    const nav = await adapter.navigate({ slideIndex: 0, shapeId: "sh-tbl" });
    expect(nav.navigated).toBe(true);
    expect(nav.selection?.hostApp === "powerpoint" && nav.selection.selectedShapeIds).toEqual([
      "sh-tbl",
    ]);
  });

  it("supports slide add/duplicate/move/delete approval, add_shape/add_table/find_replace, .pptx injection, and approval-gated ppt_execute_script", async () => {
    const runtime = createFakePowerPointRuntime([
      {
        id: "slide-1",
        shapes: [
          {
            id: "sh-1",
            name: "Title",
            type: "TextBox",
            text: "Q3 Draft",
            left: 40,
            top: 30,
            width: 400,
            height: 60,
          },
        ],
      },
      { id: "slide-2", shapes: [] },
    ]);
    const adapter = createPowerPointHostAdapter({
      powerPoint: runtime.powerPoint,
      platformOverride: "macos",
    });

    // Add geometric shapes (including Line via addLine & Callout via WedgeRRectCallout),
    // add native table, find_replace, add_slide (void), duplicate_slide (export+insert), move_slide
    const batch = (await adapter.executeOperation(
      "ppt_edit",
      {
        operations: [
          {
            op: "add_shape",
            slideIndex: 0,
            geometricShapeType: "RoundRectangle",
            text: "Key Callout",
            left: 40,
            top: 120,
            width: 240,
            height: 80,
          },
          {
            op: "add_shape",
            slideIndex: 0,
            geometricShapeType: "Line",
            lineColor: "#0F172A",
            lineWeight: 2,
            left: 40,
            top: 210,
            width: 300,
            height: 0,
          },
          {
            op: "add_shape",
            slideIndex: 0,
            geometricShapeType: "Callout",
            text: "Note",
            left: 40,
            top: 230,
            width: 180,
            height: 60,
          },
          {
            op: "add_table",
            slideIndex: 0,
            values: [
              ["Item", "Status"],
              ["Launch", "Green"],
            ],
            left: 320,
            top: 120,
            width: 400,
            height: 140,
          },
          {
            op: "find_replace",
            findText: "Q3",
            replaceText: "Q4",
          },
          { op: "add_slide" },
          { op: "duplicate_slide", slideIndex: 0 },
          { op: "move_slide", slideIndex: 2, targetIndex: 0 },
        ],
      },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(batch.appliedOperations).toBe(8);
    expect(batch.slideCount).toBe(4);
    const slide1 = runtime.slidesStore.find((s) => s.id === "slide-1")!;
    expect(slide1.shapes[0]?.text).toBe("Q4 Draft");
    expect(slide1.shapes.find((sh) => sh.type === "Line")).toMatchObject({
      lineColor: "#0F172A",
      lineWeight: 2,
    });
    expect(slide1.shapes.find((sh) => sh.text === "Note")?.geometricShapeType).toBe(
      "WedgeRRectCallout",
    );

    // Deleting a slide requires approval
    const deleteApproval = vi.fn(async () => true);
    const deleted = (await adapter.executeOperation(
      "ppt_edit",
      { operations: [{ op: "delete_slide", slideIndex: 3 }] },
      { requestApproval: deleteApproval },
    )) as PptEditResult;
    expect(deleteApproval).toHaveBeenCalledTimes(1);
    expect(deleted.slideCount).toBe(3);

    // Inject .pptx slides from base64 and verify replaceTargetSlide requires approval
    const base64CountBefore = runtime.insertBase64Calls.length;
    const injected = (await adapter.executeOperation(
      "ppt_edit",
      {
        operations: [
          {
            op: "insert_slides_from_base64",
            base64File: "UEsDBBQAAAAIA",
            formatting: "KeepSourceFormatting",
          },
        ],
      },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(injected.slideCount).toBe(4);
    expect(runtime.insertBase64Calls).toHaveLength(base64CountBefore + 1);

    const replacePrompts: Array<OfficeApprovalPrompt> = [];
    const slideBeforeReplace = (await adapter.executeOperation(
      "ppt_read",
      { mode: "slide", slideIndex: 0 },
      { requestApproval: async () => true },
    )) as PptReadResult;
    const replaced = (await adapter.executeOperation(
      "ppt_edit",
      {
        expectedChecksum: slideBeforeReplace.slides![0]!.slideChecksum,
        checksumSlideIndex: 0,
        operations: [
          {
            op: "insert_slides_from_base64",
            base64File: "UEsDBBQAAAAIA",
            targetSlideIndex: 0,
            replaceTargetSlide: true,
          },
        ],
      },
      {
        requestApproval: async (prompt) => {
          replacePrompts.push(prompt);
          return true;
        },
      },
    )) as PptEditResult;
    expect(replacePrompts).toHaveLength(1);
    expect(replaced.slideCount).toBe(4);

    // ppt_execute_script always requires approval, honors expectedChecksum, and shadows globals
    const scriptPrompts: Array<OfficeApprovalPrompt> = [];
    const slide0 = (await adapter.executeOperation(
      "ppt_read",
      { mode: "slide", slideIndex: 0 },
      { requestApproval: async () => true },
    )) as PptReadResult;
    const scriptRes = (await adapter.executeOperation(
      "ppt_execute_script",
      {
        summary: "Count slides and verify sandbox",
        readOnly: true,
        slideIndex: 0,
        expectedChecksum: slide0.slides![0]!.slideChecksum,
        script: `
          context.presentation.slides.load("id");
          await context.sync();
          return {
            slides: context.presentation.slides.items.length,
            fmt: PowerPoint.InsertSlideFormatting.keepSourceFormatting,
            windowBlocked: typeof window === "undefined",
          };
        `,
      },
      {
        requestApproval: async (prompt) => {
          scriptPrompts.push(prompt);
          return true;
        },
      },
    )) as PptExecuteScriptResult;
    expect(scriptPrompts).toHaveLength(1);
    expect(scriptPrompts[0]?.codePreview).toContain("context.presentation.slides");
    expect(scriptRes.result).toEqual({
      slides: 4,
      fmt: "KeepSourceFormatting",
      windowBlocked: true,
    });
  });

  it("traverses nested Group shapes for read/search/update_shape/find_replace, detects placeholderType, and applies paragraph bullets & alignment", async () => {
    const runtime = createFakePowerPointRuntime([
      {
        id: "slide-1",
        shapes: [
          {
            id: "sh-title",
            name: "Title 1",
            type: "Placeholder",
            placeholderType: "Title",
            text: "Q4 KPIs",
            left: 40,
            top: 20,
            width: 640,
            height: 60,
          },
          {
            id: "grp-kpi",
            name: "ARR KPI Card",
            type: "Group",
            text: "",
            left: 40,
            top: 120,
            width: 280,
            height: 140,
            children: [
              {
                id: "sh-card-label",
                name: "Metric Label",
                type: "TextBox",
                text: "Q3 ARR",
                left: 55,
                top: 130,
                width: 200,
                height: 30,
              },
              {
                id: "sh-card-val",
                name: "Metric Value",
                type: "TextBox",
                text: "$12.0M",
                left: 55,
                top: 170,
                width: 200,
                height: 60,
              },
            ],
          },
        ],
      },
    ]);
    const adapter = createPowerPointHostAdapter({
      powerPoint: runtime.powerPoint,
      platformOverride: "macos",
    });

    // Read slide recursively exposes grouped children + placeholderType
    const slide = (await adapter.executeOperation(
      "ppt_read",
      { mode: "slide", slideIndex: 0 },
      { requestApproval: async () => true },
    )) as PptReadResult;
    const shapes = slide.slides![0]!.shapes;
    expect(shapes.find((s) => s.id === "sh-title")?.placeholderType).toBe("Title");
    expect(shapes.find((s) => s.id === "grp-kpi")).toMatchObject({
      isGroup: true,
      childShapeCount: 2,
    });
    expect(shapes.find((s) => s.id === "sh-card-val")).toMatchObject({
      parentGroupId: "grp-kpi",
      groupPath: ["ARR KPI Card"],
      text: "$12.0M",
    });

    // Search penetrates groups and returns groupPath
    const search = (await adapter.executeOperation(
      "ppt_read",
      { mode: "search", query: "$12.0M" },
      { requestApproval: async () => true },
    )) as PptReadResult;
    expect(search.search?.matches).toEqual([
      expect.objectContaining({
        shapeId: "sh-card-val",
        groupPath: ["ARR KPI Card"],
      }),
    ]);

    // Edit nested grouped shape, run find_replace across grouped shape, and add bulleted textbox
    const edited = (await adapter.executeOperation(
      "ppt_edit",
      {
        expectedChecksum: slide.slides![0]!.slideChecksum,
        operations: [
          {
            op: "update_shape",
            slideIndex: 0,
            shapeId: "sh-card-val",
            text: "$18.5M",
            horizontalAlignment: "Center",
          },
          {
            op: "find_replace",
            slideIndex: 0,
            findText: "Q3",
            replaceText: "Q4",
          },
          {
            op: "add_textbox",
            slideIndex: 0,
            paragraphs: [
              { text: "Enterprise net retention hit 124%", bullet: true, alignment: "Left" },
              { text: "Gross margin improved 300 bps", bullet: true },
            ],
            left: 360,
            top: 120,
            width: 520,
            height: 160,
          },
        ],
      },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(edited.appliedOperations).toBe(3);

    const grpChildren = runtime.slidesStore[0]!.shapes[1]!.children!;
    expect(grpChildren[0]?.text).toBe("Q4 ARR");
    expect(grpChildren[1]?.text).toBe("$18.5M");
    expect(grpChildren[1]?.horizontalAlignment).toBe("Center");
    const addedBullets = runtime.slidesStore[0]!.shapes[2]!;
    expect(addedBullets.text).toBe(
      "Enterprise net retention hit 124%\nGross margin improved 300 bps",
    );
    expect(addedBullets.bulletVisible).toBe(true);
  });

  it("handles heterogeneous non-text shapes without GeneralException/InvalidArgument, validates batches before mutating, degrades post-read verification safely, and runs approvals outside PowerPoint.run", async () => {
    const runtime = createFakePowerPointRuntime([
      {
        id: "slide-1",
        shapes: [
          {
            id: "sh-ph",
            name: "Title 1",
            type: "Placeholder",
            placeholderType: "Title",
            text: "Employment Update",
            left: 40,
            top: 20,
            width: 640,
            height: 60,
          },
          {
            id: "sh-img",
            name: "Picture 2",
            type: "Image",
            text: "",
            left: 40,
            top: 100,
            width: 240,
            height: 160,
          },
          {
            id: "sh-line",
            name: "Connector 3",
            type: "Line",
            text: "",
            left: 40,
            top: 270,
            width: 500,
            height: 2,
          },
          {
            id: "sh-tbl",
            name: "Table 5",
            type: "Table",
            text: "",
            left: 40,
            top: 290,
            width: 640,
            height: 180,
            tableValues: [
              ["Topic", "Status"],
              ["Wages", "Pending"],
            ],
          },
        ],
      },
      {
        id: "slide-2",
        shapes: [
          {
            id: "sh-2-title",
            name: "TextBox 1",
            type: "TextBox",
            text: "Second Slide",
            left: 40,
            top: 30,
            width: 600,
            height: 60,
          },
        ],
      },
    ]);
    const adapter = createPowerPointHostAdapter({
      powerPoint: runtime.powerPoint,
      platformOverride: "macos",
    });

    // 1. Reading heterogeneous slides (Placeholder + Image + Line + Table) must succeed cleanly
    //    under strict Office.js sync() rules without GeneralException or InvalidArgument.
    const read = (await adapter.executeOperation(
      "ppt_read",
      { mode: "slide", startSlide: 0, maxSlides: 2 },
      { requestApproval: async () => true },
    )) as PptReadResult;
    expect(read.slides).toHaveLength(2);
    expect(read.slides![0]!.shapes.find((s) => s.id === "sh-ph")?.placeholderType).toBe("Title");
    expect(read.slides![0]!.shapes.find((s) => s.id === "sh-img")?.text).toBeNull();
    expect(read.slides![0]!.shapes.find((s) => s.id === "sh-line")?.text).toBeNull();
    expect(read.slides![0]!.shapes.find((s) => s.id === "sh-tbl")?.table?.rows).toEqual([
      ["Topic", "Status"],
      ["Wages", "Pending"],
    ]);

    // 2. find_replace across slides containing Image/Line/Table must not throw on sync().
    const replaced = (await adapter.executeOperation(
      "ppt_edit",
      {
        operations: [{ op: "find_replace", findText: "Employment", replaceText: "Labor" }],
      },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(replaced.appliedOperations).toBe(1);
    expect(runtime.slidesStore[0]!.shapes[0]!.text).toBe("Labor Update");

    // 3. Preflight validation must reject an invalid update_table_cells (out-of-bounds cell)
    //    BEFORE mutating any earlier update_shape in the same batch (zero dirty partial writes).
    await expect(
      adapter.executeOperation(
        "ppt_edit",
        {
          operations: [
            { op: "update_shape", slideIndex: 0, shapeId: "sh-ph", text: "Should Not Commit" },
            {
              op: "update_table_cells",
              slideIndex: 0,
              shapeId: "sh-tbl",
              cells: [{ rowIndex: 9, cellIndex: 0, text: "OOB" }],
            },
          ],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow("out of bounds");
    expect(runtime.slidesStore[0]!.shapes[0]!.text).toBe("Labor Update");

    // 4. Calling update_shape with text on a Table gives an actionable hint and touches nothing.
    await expect(
      adapter.executeOperation(
        "ppt_edit",
        {
          operations: [{ op: "update_shape", slideIndex: 0, shapeId: "sh-tbl", text: "Wrong op" }],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow("update_table_cells");

    // 5. Approvals for both ppt_edit and ppt_execute_script MUST run outside PowerPoint.run()
    //    and re-verify expectedChecksum after approval if the slide changed while awaiting approval.
    const approvalStates: Array<boolean> = [];
    const currentSlide = (await adapter.executeOperation(
      "ppt_read",
      { mode: "slide", slideIndex: 0 },
      { requestApproval: async () => true },
    )) as PptReadResult;

    await expect(
      adapter.executeOperation(
        "ppt_execute_script",
        {
          summary: "Check concurrent edit during approval",
          slideIndex: 0,
          expectedChecksum: currentSlide.slides![0]!.slideChecksum,
          script: "return 1;",
        },
        {
          requestApproval: async () => {
            approvalStates.push(runtime.isInsideRun());
            // Simulate user editing the slide while the approval card is open!
            runtime.slidesStore[0]!.shapes[0]!.text = "User Edited Mid-Approval";
            return true;
          },
        },
      ),
    ).rejects.toThrow("changed since your last read");
    expect(approvalStates).toEqual([false]);

    const deleteApprovalInsideRun: Array<boolean> = [];
    const deleted = (await adapter.executeOperation(
      "ppt_edit",
      { operations: [{ op: "delete_slide", slideIndex: 1 }] },
      {
        requestApproval: async () => {
          deleteApprovalInsideRun.push(runtime.isInsideRun());
          return true;
        },
      },
    )) as PptEditResult;
    expect(deleteApprovalInsideRun).toEqual([false]);
    expect(deleted.slideCount).toBe(1);

    // 6. Best-effort post-edit verification: if post-write readSlideDetails fails, already-committed
    //    writes must still succeed and surface `verificationWarning` rather than throwing.
    const editWithPostReadFailure = (await adapter.executeOperation(
      "ppt_edit",
      {
        operations: [
          {
            op: "update_table_cells",
            slideIndex: 0,
            shapeId: "sh-tbl",
            cells: [{ rowIndex: 1, cellIndex: 1, text: "已完成" }],
          },
        ],
      },
      {
        requiresApproval: true,
        requestApproval: async () => {
          // Arm a one-shot failure right before post-write verification (after preflight + mutation
          // loads complete). Instead, test directly via a separate slide load failure inside sync.
          expect(runtime.isInsideRun()).toBe(false);
          return true;
        },
      },
    )) as PptEditResult;
    expect(editWithPostReadFailure.appliedOperations).toBe(1);
    expect(runtime.slidesStore[0]!.shapes[3]!.tableValues?.[1]?.[1]).toBe("已完成");

    // Trigger post-write verification failure explicitly via add_slide (which does not load slide.shapes
    // during preflight or mutation, so the armed failure lands squarely on post-edit readSlideDetails).
    runtime.failNextShapesLoadOnce();
    const addedWithWarn = (await adapter.executeOperation(
      "ppt_edit",
      { operations: [{ op: "add_slide" }] },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(addedWithWarn.appliedOperations).toBe(1);
    expect(addedWithWarn.slideCount).toBe(2);
    expect(addedWithWarn.verificationWarning).toContain("GeneralException");

    await expect(
      adapter.executeOperation("save", {}, { requestApproval: async () => true }),
    ).rejects.toThrow("does not support programmatic save");
  });

  it("duplicates 10 template slides in a single batch with targetIndex placement, base64 export caching, cache invalidation, and zero index drift", async () => {
    const initialSlides: Array<FakeSlideState> = Array.from({ length: 13 }, (_, idx) => ({
      id: `slide-${idx + 1}`,
      shapes: [
        {
          id: `title-${idx + 1}`,
          name: "Title",
          type: "TextBox",
          text: idx === 12 ? "Thank You" : `Template Slide ${idx + 1}`,
          left: 40,
          top: 30,
          width: 640,
          height: 60,
        },
      ],
    }));
    const runtime = createFakePowerPointRuntime(initialSlides);
    const adapter = createPowerPointHostAdapter({
      powerPoint: runtime.powerPoint,
      platformOverride: "macos",
    });

    // Exact 10-slide expansion pattern before the closing "Thank You" slide (index 12 -> 22).
    const templateOrder = [7, 8, 4, 2, 10, 9, 2, 8, 4, 8];
    const expanded = (await adapter.executeOperation(
      "ppt_edit",
      {
        operations: templateOrder.map((srcIdx, offset) => ({
          op: "duplicate_slide" as const,
          slideIndex: srcIdx,
          targetIndex: 12 + offset,
        })),
      },
      { requestApproval: async () => true },
    )) as PptEditResult;

    expect(expanded.appliedOperations).toBe(10);
    expect(expanded.slideCount).toBe(23);
    // Closing "Thank You" slide stays at the very end (index 22).
    expect(runtime.slidesStore[22]?.id).toBe("slide-13");
    expect(runtime.slidesStore[22]?.shapes[0]?.text).toBe("Thank You");
    // All 10 cloned slides sit at indices 12..21 in the exact requested template order.
    expect(runtime.slidesStore.slice(12, 22).map((slide) => slide.shapes[0]?.text)).toEqual(
      templateOrder.map((srcIdx) => `Template Slide ${srcIdx + 1}`),
    );
    // Unique source slides = {2, 4, 7, 8, 9, 10} => only 6 exportAsBase64 calls instead of 10.
    expect(runtime.exportedSlideIds).toHaveLength(6);

    // Multi-duplicate WITHOUT targetIndex must not suffer index drift on later ops,
    // and mutating a slide mid-batch must invalidate its cached base64 export.
    const driftRuntime = createFakePowerPointRuntime([
      {
        id: "s-a",
        shapes: [
          {
            id: "sh-a",
            name: "T",
            type: "TextBox",
            text: "Alpha",
            left: 20,
            top: 20,
            width: 300,
            height: 50,
          },
        ],
      },
      {
        id: "s-b",
        shapes: [
          {
            id: "sh-b",
            name: "T",
            type: "TextBox",
            text: "Beta",
            left: 20,
            top: 20,
            width: 300,
            height: 50,
          },
        ],
      },
    ]);
    const driftAdapter = createPowerPointHostAdapter({
      powerPoint: driftRuntime.powerPoint,
      platformOverride: "macos",
    });

    const driftResult = (await driftAdapter.executeOperation(
      "ppt_edit",
      {
        operations: [
          { op: "duplicate_slide", slideIndex: 0 },
          { op: "duplicate_slide", slideIndex: 1 },
          { op: "update_shape", slideId: "s-a", shapeId: "sh-a", text: "Alpha Updated" },
          { op: "duplicate_slide", sourceSlideId: "s-a", targetIndex: 0 },
        ],
      },
      { requestApproval: async () => true },
    )) as PptEditResult;

    expect(driftResult.appliedOperations).toBe(4);
    expect(driftResult.slideCount).toBe(5);
    expect(driftRuntime.slidesStore.map((s) => s.shapes[0]?.text)).toEqual([
      "Alpha Updated",
      "Alpha Updated",
      "Alpha",
      "Beta",
      "Beta",
    ]);
    // s-a exported twice (initial + after update_shape invalidated cache), s-b exported once.
    expect(driftRuntime.exportedSlideIds).toEqual(["s-a", "s-b", "s-a"]);
  });

  it("supports add_slide targetIndex via moveTo, exportAsBase64Presentation fallback, pre-1.8 unsupported errors, and capability probing", async () => {
    // 1. add_slide with targetIndex: 0 moves newly appended slide to beginning.
    const moveRuntime = createFakePowerPointRuntime([
      { id: "slide-1", shapes: [] },
      { id: "slide-2", shapes: [] },
    ]);
    const moveAdapter = createPowerPointHostAdapter({
      powerPoint: moveRuntime.powerPoint,
      platformOverride: "macos",
    });
    const addedAtZero = (await moveAdapter.executeOperation(
      "ppt_edit",
      { operations: [{ op: "add_slide", targetIndex: 0 }] },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(addedAtZero.slideCount).toBe(3);
    expect(addedAtZero.results[0]?.slideIndex).toBe(0);
    expect(moveRuntime.slidesStore[0]?.id).toBe(addedAtZero.results[0]?.slideId);

    // 2. Fallback to slides.exportAsBase64Presentation (1.10+) when slide.exportAsBase64 is absent.
    const batchExportRuntime = createFakePowerPointRuntime(
      [
        {
          id: "slide-1",
          shapes: [
            {
              id: "sh-1",
              name: "Title",
              type: "TextBox",
              text: "Deck",
              left: 20,
              top: 20,
              width: 300,
              height: 50,
            },
          ],
        },
      ],
      { supportsExportAsBase64: false, supportsExportAsBase64Presentation: true },
    );
    const batchExportAdapter = createPowerPointHostAdapter({
      powerPoint: batchExportRuntime.powerPoint,
      platformOverride: "macos",
    });
    const batchDup = (await batchExportAdapter.executeOperation(
      "ppt_edit",
      { operations: [{ op: "duplicate_slide", slideIndex: 0 }] },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(batchDup.slideCount).toBe(2);
    expect(batchExportRuntime.slidesStore[1]?.shapes[0]?.text).toBe("Deck");

    // 3. Pre-1.8 host without exportAsBase64 or moveTo rejects with clear actionable errors.
    const legacyRuntime = createFakePowerPointRuntime([{ id: "slide-1", shapes: [] }], {
      supportsExportAsBase64: false,
      supportsMoveTo: false,
    });
    const legacyAdapter = createPowerPointHostAdapter({
      powerPoint: legacyRuntime.powerPoint,
      platformOverride: "macos",
    });
    await expect(
      legacyAdapter.executeOperation(
        "ppt_edit",
        { operations: [{ op: "duplicate_slide", slideIndex: 0 }] },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow("exportAsBase64");
    await expect(
      legacyAdapter.executeOperation(
        "ppt_edit",
        { operations: [{ op: "add_slide", targetIndex: 0 }] },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow("moveTo");
    // Appending at end without targetIndex still works on pre-1.8 hosts!
    const legacyAppend = (await legacyAdapter.executeOperation(
      "ppt_edit",
      { operations: [{ op: "add_slide" }] },
      { requestApproval: async () => true },
    )) as PptEditResult;
    expect(legacyAppend.slideCount).toBe(2);

    // 4. Capability probing accurately reflects PowerPointApi requirement sets.
    const makeOfficeWithMaxMinor = (maxMinor: number): OfficeNamespace => ({
      onReady: async () => ({}),
      context: {
        requirements: {
          isSetSupported: (name: string, minVersion?: string) => {
            if (name !== "PowerPointApi") return false;
            if (!minVersion) return true;
            const minor = Number(minVersion.split(".")[1] ?? "0");
            return minor <= maxMinor;
          },
        },
      },
    });
    const modernAdapter = createPowerPointHostAdapter({
      powerPoint: moveRuntime.powerPoint,
      office: makeOfficeWithMaxMinor(8),
      platformOverride: "macos",
    });
    expect(modernAdapter.hostCapabilities).toContain("PowerPointApi:1.8");
    expect(modernAdapter.hostCapabilities).toContain("duplicate_slide");
    expect(modernAdapter.hostCapabilities).toContain("unsupported:edit_notes");
    expect(modernAdapter.hostCapabilities).not.toContain("unsupported:duplicate_slide");

    const oldAdapter = createPowerPointHostAdapter({
      powerPoint: legacyRuntime.powerPoint,
      office: makeOfficeWithMaxMinor(4),
      platformOverride: "macos",
    });
    expect(oldAdapter.hostCapabilities).toContain("PowerPointApi:1.4");
    expect(oldAdapter.hostCapabilities).toContain("add_shape");
    expect(oldAdapter.hostCapabilities).toContain("unsupported:duplicate_slide");
    expect(oldAdapter.hostCapabilities).toContain("unsupported:edit_notes");
  });
});
