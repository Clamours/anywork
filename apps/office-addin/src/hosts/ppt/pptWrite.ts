import {
  OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS,
  OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS,
  type PptEditInput,
  type PptEditOpOutcome,
  type PptEditOperation,
  type PptEditResult,
  type PptGeometricShapeType,
  type PptLayoutWarning,
  type PptParagraphAlignment,
  type PptParagraphInput,
} from "@t3tools/contracts";

import {
  OfficeAdapterError,
  formatOfficeHostError,
  throwIfOfficeAborted,
  type OfficeApprovalPreviewRow,
  type OfficeApprovalPrompt,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import type {
  PowerPointNamespace,
  PptAddSlideOptions,
  PptParagraphFormat,
  PptRequestContext,
  PptShape,
  PptSlide,
} from "../officeGlobal.d.ts";
import { normalizePptBase64Payload, replaceTextOccurrences } from "./pptIr.logic.ts";
import {
  canShapeHaveTextFrame,
  collectAllLeafShapeProxies,
  findShapeRecursive,
  isTableShapeType,
  loadPresentationDimensions,
  loadShapesMetadataSafely,
  readSlideDetails,
  resolveActiveSlideIndex,
  resolveShapeTable,
} from "./pptRead.ts";
import * as Schema from "effect/Schema";

const isOfficeAdapterError = Schema.is(OfficeAdapterError);

interface ShapeStyleInput {
  readonly fontName?: string | undefined;
  readonly fontSize?: number | undefined;
  readonly bold?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly fontColor?: string | undefined;
  readonly fillColor?: string | undefined;
  readonly lineColor?: string | undefined;
  readonly lineWeight?: number | undefined;
  readonly horizontalAlignment?: PptParagraphAlignment | undefined;
  readonly bulletVisible?: boolean | undefined;
  readonly left?: number | undefined;
  readonly top?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

const PPT_NOTES_UNSUPPORTED_MESSAGE =
  "Microsoft PowerPoint Office.js does not expose speaker notes (notesSlide). Speaker notes cannot be edited automatically via Office.js.";

function mapGeometricShapeTypeToOffice(
  shapeType: Exclude<PptGeometricShapeType, "Line">,
): PowerPoint.GeometricShapeType {
  if (shapeType === "Callout") {
    return "WedgeRRectCallout" as PowerPoint.GeometricShapeType;
  }
  return shapeType as PowerPoint.GeometricShapeType;
}

function resolveParagraphPayload(input: {
  readonly text?: string | undefined;
  readonly paragraphs?: ReadonlyArray<PptParagraphInput> | undefined;
  readonly horizontalAlignment?: PptParagraphAlignment | undefined;
  readonly bulletVisible?: boolean | undefined;
}): {
  readonly resolvedText?: string;
  readonly resolvedAlignment?: PptParagraphAlignment;
  readonly resolvedBullet?: boolean;
} {
  if (input.paragraphs && input.paragraphs.length > 0) {
    const resolvedText = input.paragraphs.map((p) => p.text).join("\n");
    const firstAlign = input.paragraphs.find((p) => p.alignment !== undefined)?.alignment;
    const anyBullet = input.paragraphs.some((p) => p.bullet === true);
    const allBulletFalse = input.paragraphs.every((p) => p.bullet === false);
    const resolvedAlignment = input.horizontalAlignment ?? firstAlign;
    const resolvedBullet =
      input.bulletVisible !== undefined
        ? input.bulletVisible
        : anyBullet
          ? true
          : allBulletFalse
            ? false
            : undefined;
    return {
      resolvedText,
      ...(resolvedAlignment !== undefined ? { resolvedAlignment } : {}),
      ...(resolvedBullet !== undefined ? { resolvedBullet } : {}),
    };
  }
  return {
    ...(input.text !== undefined ? { resolvedText: input.text } : {}),
    ...(input.horizontalAlignment !== undefined
      ? { resolvedAlignment: input.horizontalAlignment }
      : {}),
    ...(input.bulletVisible !== undefined ? { resolvedBullet: input.bulletVisible } : {}),
  };
}

function applyShapeStyleAndGeometry(
  shape: PptShape,
  style: ShapeStyleInput,
  includeGeometry: boolean,
  options?: { readonly assumeHasTextFrame?: boolean },
): void {
  if (includeGeometry) {
    if (style.left !== undefined) shape.left = style.left;
    if (style.top !== undefined) shape.top = style.top;
    if (style.width !== undefined) shape.width = style.width;
    if (style.height !== undefined) shape.height = style.height;
  }
  const hasFontStyle =
    style.fontName !== undefined ||
    style.fontSize !== undefined ||
    style.bold !== undefined ||
    style.italic !== undefined ||
    style.fontColor !== undefined;
  const hasParagraphStyle =
    style.horizontalAlignment !== undefined || style.bulletVisible !== undefined;
  const supportsTextFrame =
    options?.assumeHasTextFrame !== undefined
      ? options.assumeHasTextFrame
      : canShapeHaveTextFrame(shape.type);
  if (supportsTextFrame && shape.textFrame) {
    if (hasFontStyle) {
      const font = shape.textFrame.textRange.font;
      if (font) {
        if (style.fontName !== undefined) font.name = style.fontName;
        if (style.fontSize !== undefined) font.size = style.fontSize;
        if (style.bold !== undefined) font.bold = style.bold;
        if (style.italic !== undefined) font.italic = style.italic;
        if (style.fontColor !== undefined) font.color = style.fontColor;
      }
    }
    if (hasParagraphStyle) {
      const paragraphFormat = shape.textFrame.textRange.paragraphFormat;
      if (paragraphFormat) {
        if (style.horizontalAlignment !== undefined) {
          paragraphFormat.horizontalAlignment = style.horizontalAlignment;
        }
        if (style.bulletVisible !== undefined && paragraphFormat.bulletFormat) {
          paragraphFormat.bulletFormat.visible = style.bulletVisible;
        }
      }
    }
  }
  if (style.fillColor !== undefined && shape.fill?.setSolidColor) {
    shape.fill.setSolidColor(style.fillColor);
  }
  if ((style.lineColor !== undefined || style.lineWeight !== undefined) && shape.lineFormat) {
    if (style.lineColor !== undefined) {
      shape.lineFormat.color = style.lineColor;
      shape.lineFormat.visible = true;
    }
    if (style.lineWeight !== undefined) {
      shape.lineFormat.weight = style.lineWeight;
      shape.lineFormat.visible = style.lineWeight > 0;
    }
  }
}

function getFirstTargetedSlideIndex(
  operations: ReadonlyArray<PptEditOperation>,
  slides?: ReadonlyArray<PptSlide>,
): number | undefined {
  for (const op of operations) {
    if ("slideIndex" in op && op.slideIndex !== undefined) return op.slideIndex;
    if (slides) {
      const targetId =
        "slideId" in op && op.slideId !== undefined
          ? op.slideId
          : op.op === "duplicate_slide" && op.sourceSlideId !== undefined
            ? op.sourceSlideId
            : undefined;
      if (targetId !== undefined) {
        const idx = slides.findIndex((candidate) => candidate.id === targetId);
        if (idx >= 0) return idx;
      }
    }
    if (op.op === "insert_slides_from_base64" && op.targetSlideIndex !== undefined) {
      return op.targetSlideIndex;
    }
  }
  return undefined;
}

function validateBatchOperations(operations: ReadonlyArray<PptEditOperation>): void {
  if (operations.length === 0) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: "ppt_edit requires at least 1 operation.",
    });
  }
  if (operations.length > OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationPayloadTooLargeError",
      message: `ppt_edit accepts at most ${OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS} operations per batch (received ${operations.length}).`,
    });
  }
  let totalTableCellEdits = 0;
  for (const op of operations) {
    if (op.op === "add_textbox") {
      if (op.text === undefined && (!op.paragraphs || op.paragraphs.length === 0)) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: "add_textbox requires `text` or non-empty `paragraphs`.",
        });
      }
    } else if (op.op === "update_table_cells") {
      totalTableCellEdits += op.cells.length;
    } else if (op.op === "add_table") {
      if (op.values.length === 0 || (op.values[0]?.length ?? 0) === 0) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: "add_table requires a non-empty 2D `values` matrix.",
        });
      }
      const cols = op.values[0]!.length;
      if (op.values.some((row) => row.length !== cols)) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: "add_table requires all rows in `values` to have equal column counts.",
        });
      }
      totalTableCellEdits += op.values.length * cols;
    } else if (op.op === "insert_slides_from_base64") {
      if (!op.base64File) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message:
            "insert_slides_from_base64 requires base64File (or pptxFilePath resolved by the T3 server).",
        });
      }
      normalizePptBase64Payload(op.base64File);
      if (op.replaceTargetSlide === true && op.targetSlideIndex === undefined) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: "`targetSlideIndex` is required when `replaceTargetSlide` is true.",
        });
      }
    }
  }
  if (totalTableCellEdits > OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationPayloadTooLargeError",
      message: `Table cell edits (${totalTableCellEdits}) exceed the ${OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS}-cell batch limit.`,
    });
  }
}

async function verifyPptEditChecksum(input: {
  readonly context: PptRequestContext;
  readonly slides: ReadonlyArray<PptSlide>;
  readonly activeIndex: number;
  readonly slideWidth: number;
  readonly slideHeight: number;
  readonly editInput: PptEditInput;
}): Promise<void> {
  const { context, slides, activeIndex, slideWidth, slideHeight, editInput } = input;
  if (!editInput.expectedChecksum) return;
  const checkIdx =
    editInput.checksumSlideIndex ??
    getFirstTargetedSlideIndex(editInput.operations, slides) ??
    activeIndex;
  const checkSlide = slides[checkIdx];
  if (!checkSlide) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Slide ${checkIdx + 1} does not exist to verify checksum ${editInput.expectedChecksum}.`,
      detail: { expectedChecksum: editInput.expectedChecksum },
    });
  }
  const before = await readSlideDetails(context, checkSlide, checkIdx, {
    includeFormatting: false,
    slideWidth,
    slideHeight,
  });
  if (before.slideChecksum !== editInput.expectedChecksum) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Slide ${checkIdx + 1} changed since your last read (expected ${editInput.expectedChecksum}, found ${before.slideChecksum}).`,
      detail: {
        expectedChecksum: editInput.expectedChecksum,
        actualChecksum: before.slideChecksum,
      },
    });
  }
}

/**
 * Validate slide bounds, host API capabilities, target shapes, and table cell coordinates
 * BEFORE the first mutating `context.sync()` runs so invalid batches fail cleanly with zero
 * partial writes.
 */
async function preflightValidatePptOperations(input: {
  readonly context: PptRequestContext;
  readonly slides: ReadonlyArray<PptSlide>;
  readonly activeIndex: number;
  readonly operations: ReadonlyArray<PptEditOperation>;
}): Promise<void> {
  const { context, slides, activeIndex, operations } = input;
  let virtualSlideCount = slides.length;
  let indicesStable = true;
  const shapeLookupCache = new Map<string, PptShape | null>();
  const deletedShapeKeys = new Set<string>();
  const deletedSlideIds = new Set<string>();

  const requireInitialSlide = (
    slideIndex: number | undefined,
    slideId?: string | undefined,
  ): {
    readonly slide: PptSlide;
    readonly idx: number;
  } => {
    if (slideId !== undefined) {
      if (deletedSlideIds.has(slideId)) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Slide "${slideId}" was deleted by an earlier operation in this batch.`,
        });
      }
      const idx = slides.findIndex((candidate) => candidate.id === slideId);
      const slide = idx >= 0 ? slides[idx] : undefined;
      if (!slide) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Slide "${slideId}" does not exist (${slides.length} total).`,
        });
      }
      return { slide, idx };
    }
    const idx = slideIndex ?? activeIndex;
    const slide = slides[idx];
    if (!slide) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: `Slide ${idx + 1} does not exist (${slides.length} total).`,
      });
    }
    return { slide, idx };
  };

  const lookupShape = async (slide: PptSlide, shapeId: string): Promise<PptShape | null> => {
    const key = `${slide.id}:${shapeId}`;
    if (deletedShapeKeys.has(key)) return null;
    if (shapeLookupCache.has(key)) {
      return shapeLookupCache.get(key) ?? null;
    }
    const found = await findShapeRecursive(context, slide.shapes, shapeId);
    shapeLookupCache.set(key, found);
    return found;
  };

  let hasNonDuplicateOrderMutation = false;

  for (const op of operations) {
    switch (op.op) {
      case "update_shape": {
        if (!indicesStable && op.slideId === undefined) break;
        const { slide, idx } = requireInitialSlide(op.slideIndex, op.slideId);
        const shape = await lookupShape(slide, op.shapeId);
        if (!shape) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
          });
        }
        const payload = resolveParagraphPayload(op);
        if (payload.resolvedText !== undefined) {
          if (isTableShapeType(shape.type)) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Shape "${op.shapeId}" on Slide ${idx + 1} is a Table. Use op "update_table_cells" with { slideIndex: ${idx}, shapeId: "${op.shapeId}", cells: [...] } instead of "update_shape".`,
            });
          }
          if (!canShapeHaveTextFrame(shape.type) || !shape.textFrame) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Shape "${op.shapeId}" (type "${shape.type}") on Slide ${idx + 1} does not support editable text.`,
            });
          }
        }
        break;
      }

      case "add_textbox": {
        if (indicesStable || op.slideId !== undefined) {
          requireInitialSlide(op.slideIndex, op.slideId);
        }
        break;
      }

      case "add_shape": {
        const probeSlide =
          indicesStable || op.slideId !== undefined
            ? requireInitialSlide(op.slideIndex, op.slideId).slide
            : slides[0];
        if (probeSlide) {
          if (op.geometricShapeType === "Line") {
            if (typeof probeSlide.shapes.addLine !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message:
                  "This PowerPoint host does not support shapes.addLine() (PowerPointApi 1.4+). Use ppt_execute_script instead.",
              });
            }
          } else if (typeof probeSlide.shapes.addGeometricShape !== "function") {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message:
                "This PowerPoint host does not support shapes.addGeometricShape() (PowerPointApi 1.4+). Use ppt_execute_script or add_textbox instead.",
            });
          }
        }
        break;
      }

      case "add_table": {
        const probeSlide =
          indicesStable || op.slideId !== undefined
            ? requireInitialSlide(op.slideIndex, op.slideId).slide
            : slides[0];
        if (probeSlide && typeof probeSlide.shapes.addTable !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message:
              "This PowerPoint host does not support shapes.addTable() (PowerPointApi 1.8+). Use insert_slides_from_base64 or ppt_execute_script instead.",
          });
        }
        break;
      }

      case "update_table_cells": {
        if (!indicesStable && op.slideId === undefined) break;
        const { slide, idx } = requireInitialSlide(op.slideIndex, op.slideId);
        const shape = await lookupShape(slide, op.shapeId);
        if (!shape || !isTableShapeType(shape.type)) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Table shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
          });
        }
        const table = resolveShapeTable(shape);
        if (!table) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: `Table shape "${op.shapeId}" on Slide ${idx + 1} does not expose shape.getTable() on this PowerPoint host (requires PowerPointApi 1.8+).`,
          });
        }
        if (typeof table.getCellOrNullObject !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: `Table shape "${op.shapeId}" does not expose table.getCellOrNullObject() for cell edits on this host.`,
          });
        }
        const checkedCells = op.cells.map((edit) => {
          const cell = table.getCellOrNullObject!(edit.rowIndex, edit.cellIndex);
          cell.load?.(["isNullObject"]);
          return { edit, cell };
        });
        if (checkedCells.length > 0) {
          await context.sync();
          for (const { edit, cell } of checkedCells) {
            if (cell.isNullObject) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `Table cell (${edit.rowIndex}, ${edit.cellIndex}) is out of bounds on shape "${op.shapeId}".`,
              });
            }
          }
        }
        break;
      }

      case "delete_shape": {
        if (!indicesStable && op.slideId === undefined) break;
        const { slide, idx } = requireInitialSlide(op.slideIndex, op.slideId);
        const shape = await lookupShape(slide, op.shapeId);
        if (!shape) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
          });
        }
        deletedShapeKeys.add(`${slide.id}:${op.shapeId}`);
        break;
      }

      case "edit_notes": {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message: PPT_NOTES_UNSUPPORTED_MESSAGE,
        });
      }

      case "find_replace": {
        if (
          (indicesStable || op.slideId !== undefined) &&
          (op.slideIndex !== undefined || op.slideId !== undefined)
        ) {
          requireInitialSlide(op.slideIndex, op.slideId);
        }
        break;
      }

      case "add_slide": {
        if (op.targetIndex !== undefined) {
          if (op.targetIndex > virtualSlideCount) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `targetIndex (${op.targetIndex}) is out of bounds for ${virtualSlideCount + 1} slide(s).`,
            });
          }
          if (
            op.targetIndex < virtualSlideCount &&
            slides.length > 0 &&
            typeof slides[0]?.moveTo !== "function"
          ) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message:
                "This PowerPoint host does not support slide.moveTo() (PowerPointApi 1.8+), so add_slide cannot reposition to targetIndex. Omit targetIndex to append at the end.",
            });
          }
        }
        virtualSlideCount += 1;
        indicesStable = false;
        hasNonDuplicateOrderMutation = true;
        break;
      }

      case "duplicate_slide": {
        if (typeof context.presentation.insertSlidesFromBase64 !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message:
              "This PowerPoint host does not support presentation.insertSlidesFromBase64() (PowerPointApi 1.2+), required for duplicate_slide.",
          });
        }
        if (op.targetIndex !== undefined && op.targetIndex > virtualSlideCount) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `targetIndex (${op.targetIndex}) is out of bounds for ${virtualSlideCount + 1} slide(s).`,
          });
        }
        let probeSlide: PptSlide | undefined;
        if (op.sourceSlideId !== undefined) {
          probeSlide = requireInitialSlide(undefined, op.sourceSlideId).slide;
        } else if (
          indicesStable ||
          (!hasNonDuplicateOrderMutation &&
            (op.slideIndex === undefined || op.slideIndex < slides.length))
        ) {
          probeSlide = requireInitialSlide(op.slideIndex, undefined).slide;
        } else {
          if (op.slideIndex !== undefined && op.slideIndex >= virtualSlideCount) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Slide ${op.slideIndex + 1} does not exist (${virtualSlideCount} total).`,
            });
          }
          probeSlide = slides[0];
        }
        if (probeSlide) {
          const canExportSingle = typeof probeSlide.exportAsBase64 === "function";
          const canExportBatch =
            typeof context.presentation.slides.exportAsBase64Presentation === "function";
          if (!canExportSingle && !canExportBatch) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message:
                "This PowerPoint host does not support slide.exportAsBase64() (PowerPointApi 1.8+). Use add_slide or insert_slides_from_base64 instead.",
            });
          }
        }
        virtualSlideCount += 1;
        indicesStable = false;
        break;
      }

      case "move_slide": {
        if (op.targetIndex >= virtualSlideCount) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `targetIndex (${op.targetIndex}) is out of bounds for ${virtualSlideCount} slide(s).`,
          });
        }
        const probeSlide =
          indicesStable || op.slideId !== undefined
            ? requireInitialSlide(op.slideIndex, op.slideId).slide
            : slides[0];
        if (probeSlide && typeof probeSlide.moveTo !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: "This PowerPoint host does not support slide.moveTo() (PowerPointApi 1.8+).",
          });
        }
        indicesStable = false;
        hasNonDuplicateOrderMutation = true;
        break;
      }

      case "delete_slide": {
        if (indicesStable || op.slideId !== undefined) {
          const { slide } = requireInitialSlide(op.slideIndex, op.slideId);
          deletedSlideIds.add(slide.id);
        }
        virtualSlideCount = Math.max(0, virtualSlideCount - 1);
        indicesStable = false;
        hasNonDuplicateOrderMutation = true;
        break;
      }

      case "insert_slides_from_base64": {
        if (typeof context.presentation.insertSlidesFromBase64 !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message:
              "This PowerPoint host does not support presentation.insertSlidesFromBase64() (PowerPointApi 1.2+).",
          });
        }
        if (
          indicesStable &&
          op.targetSlideIndex !== undefined &&
          op.targetSlideIndex >= virtualSlideCount
        ) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `targetSlideIndex ${op.targetSlideIndex} is out of bounds (${virtualSlideCount} total slides).`,
          });
        }
        indicesStable = false;
        hasNonDuplicateOrderMutation = true;
        break;
      }
    }
  }
}

interface PartialPptEditFailure {
  readonly kind: "failed_partial";
  readonly error: unknown;
  readonly failedOpIndex: number;
  readonly failedOp: string;
  readonly undoActions: ReadonlyArray<() => Promise<void>>;
  readonly appliedResults: ReadonlyArray<PptEditOpOutcome>;
}

type PptMutationOutcome =
  | { readonly kind: "done"; readonly result: PptEditResult }
  | PartialPptEditFailure;

async function handlePartialPptFailure(failure: PartialPptEditFailure): Promise<never> {
  let rolledBack = false;
  if (
    failure.undoActions.length > 0 &&
    failure.undoActions.length === failure.appliedResults.length
  ) {
    try {
      for (const undoStep of [...failure.undoActions].reverse()) {
        await undoStep();
      }
      rolledBack = true;
    } catch {
      rolledBack = false;
    }
  }

  const baseErrorTag = isOfficeAdapterError(failure.error)
    ? failure.error.errorTag
    : "OfficeAutomationExecutionError";
  const baseMessage = isOfficeAdapterError(failure.error)
    ? failure.error.message
    : formatOfficeHostError(failure.error).message;
  const baseDetail = isOfficeAdapterError(failure.error)
    ? failure.error.detail
    : formatOfficeHostError(failure.error).detail;

  const progressNote = rolledBack
    ? `Rolled back ${failure.appliedResults.length} earlier edit(s).`
    : `${failure.appliedResults.length} earlier edit(s) remained applied before the failure.`;

  throw new OfficeAdapterError({
    errorTag: baseErrorTag,
    message: `Operation #${failure.failedOpIndex + 1} (${failure.failedOp}) failed: ${baseMessage} ${progressNote}`,
    detail: {
      ...(typeof baseDetail === "object" && baseDetail !== null ? baseDetail : {}),
      failedOperationIndex: failure.failedOpIndex,
      failedOperation: failure.failedOp,
      rolledBack,
      partialAppliedOperations: rolledBack ? 0 : failure.appliedResults.length,
      appliedResults: failure.appliedResults,
    },
  });
}

export async function executePptEdit(
  ppt: PowerPointNamespace,
  input: PptEditInput,
  options: {
    readonly requiresApproval?: boolean;
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<PptEditResult> {
  validateBatchOperations(input.operations);

  const hasDeleteSlide = input.operations.some((op) => op.op === "delete_slide");
  const hasReplaceSlide = input.operations.some(
    (op) => op.op === "insert_slides_from_base64" && op.replaceTargetSlide === true,
  );
  const needsApproval = hasDeleteSlide || hasReplaceSlide || options.requiresApproval === true;

  const buildApprovalPrompt = (
    activeIndex: number,
    slides: ReadonlyArray<PptSlide>,
  ): OfficeApprovalPrompt => {
    const previewRows: Array<OfficeApprovalPreviewRow> = [];
    for (const op of input.operations.slice(0, 6)) {
      if (op.op === "delete_slide") {
        const idxById =
          op.slideId !== undefined ? slides.findIndex((s) => s.id === op.slideId) : -1;
        const idx = idxById >= 0 ? idxById : (op.slideIndex ?? activeIndex);
        previewRows.push({
          label: `Slide ${idx + 1}`,
          before: "Existing slide",
          after: "(deleted)",
        });
      } else if (op.op === "insert_slides_from_base64" && op.replaceTargetSlide) {
        previewRows.push({
          label: `Slide ${(op.targetSlideIndex ?? 0) + 1}`,
          before: "Existing slide",
          after: "Replaced by .pptx import",
        });
      } else if (op.op === "update_shape") {
        const resolved = resolveParagraphPayload(op);
        previewRows.push({
          label: op.shapeId,
          before: "Existing shape",
          after: (resolved.resolvedText ?? "(style/geometry update)").slice(0, 100),
        });
      } else if (op.op === "delete_shape") {
        previewRows.push({
          label: op.shapeId,
          before: "Existing shape",
          after: "(deleted)",
        });
      }
    }
    const firstSlide = getFirstTargetedSlideIndex(input.operations, slides) ?? activeIndex;
    const summary = hasDeleteSlide
      ? "Delete slide(s) in presentation"
      : hasReplaceSlide
        ? "Replace slide(s) from .pptx"
        : `Apply ${input.operations.length} PowerPoint edit${input.operations.length === 1 ? "" : "s"}`;
    return {
      operation: "ppt_edit",
      summary,
      target: `Slide ${firstSlide + 1}`,
      reason:
        input.reason ??
        (hasDeleteSlide || hasReplaceSlide
          ? "Deleting or replacing slides permanently removes their shapes and speaker notes."
          : "Applying PowerPoint edits requires confirmation in the Office task pane."),
      ...(previewRows.length > 0 ? { previewRows } : {}),
    };
  };

  const executeMutation = async (
    context: PptRequestContext,
    initialSlides: ReadonlyArray<PptSlide>,
    initialActiveIndex: number,
    slideWidth: number,
    slideHeight: number,
  ): Promise<PptMutationOutcome> => {
    const initialSlideCount = initialSlides.length;
    const initialSlideIds = initialSlides.map((slide) => slide.id);
    const undoActions: Array<() => Promise<void>> = [];
    const results: Array<PptEditOpOutcome> = [];
    const touchedSlideIds = new Set<string>();
    const exportedSlideBase64Cache = new Map<string, string>();
    let hasNonDuplicateOrderMutation = false;
    let lastTouchedSlideId: string | undefined;

    const resolveSlide = async (
      slideIndex: number | undefined,
      slideId?: string | undefined,
    ): Promise<{
      readonly slides: ReadonlyArray<PptSlide>;
      readonly slide: PptSlide;
      readonly idx: number;
    }> => {
      const state = await resolveActiveSlideIndex(context);
      if (slideId !== undefined) {
        const idx = state.slides.findIndex((candidate) => candidate.id === slideId);
        const slide = idx >= 0 ? state.slides[idx] : undefined;
        if (!slide) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Slide "${slideId}" does not exist (${state.slides.length} total).`,
          });
        }
        return { slides: state.slides, slide, idx };
      }
      const idx = slideIndex ?? state.activeIndex;
      const slide = state.slides[idx];
      if (!slide) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Slide ${idx + 1} does not exist (${state.slides.length} total).`,
        });
      }
      return { slides: state.slides, slide, idx };
    };

    for (let opIndex = 0; opIndex < input.operations.length; opIndex += 1) {
      const op = input.operations[opIndex]!;
      try {
        switch (op.op) {
          case "update_shape": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            const targetShape = await findShapeRecursive(context, slide.shapes, op.shapeId);
            if (!targetShape) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `Shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
              });
            }
            const payload = resolveParagraphPayload(op);
            const supportsText =
              canShapeHaveTextFrame(targetShape.type) && targetShape.textFrame !== undefined;
            if (payload.resolvedText !== undefined && !supportsText) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: isTableShapeType(targetShape.type)
                  ? `Shape "${op.shapeId}" on Slide ${idx + 1} is a Table. Use op "update_table_cells" instead of "update_shape".`
                  : `Editable text shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
              });
            }
            let previousText = "";
            let previousAlignment:
              | NonNullable<PptParagraphFormat["horizontalAlignment"]>
              | undefined;
            let previousBullet: boolean | undefined;
            if (supportsText && targetShape.textFrame) {
              try {
                targetShape.textFrame.textRange.load("text");
                targetShape.textFrame.textRange.paragraphFormat?.load?.("horizontalAlignment");
                targetShape.textFrame.textRange.paragraphFormat?.bulletFormat?.load?.("visible");
                await context.sync();
                previousText = targetShape.textFrame.textRange.text ?? "";
                const rawAlignment =
                  targetShape.textFrame.textRange.paragraphFormat?.horizontalAlignment;
                if (typeof rawAlignment === "string") {
                  previousAlignment = rawAlignment;
                }
                const rawBullet =
                  targetShape.textFrame.textRange.paragraphFormat?.bulletFormat?.visible;
                if (typeof rawBullet === "boolean") {
                  previousBullet = rawBullet;
                }
              } catch {
                try {
                  targetShape.textFrame.textRange.load("text");
                  await context.sync();
                  previousText = targetShape.textFrame.textRange.text ?? "";
                } catch {
                  previousText = "";
                }
              }
            }
            const previousGeometry = {
              left: targetShape.left,
              top: targetShape.top,
              width: targetShape.width,
              height: targetShape.height,
            };

            if (payload.resolvedText !== undefined && supportsText && targetShape.textFrame) {
              targetShape.textFrame.textRange.text = payload.resolvedText;
            }
            applyShapeStyleAndGeometry(
              targetShape,
              {
                ...op,
                horizontalAlignment: payload.resolvedAlignment,
                bulletVisible: payload.resolvedBullet,
              },
              true,
            );
            await context.sync();
            exportedSlideBase64Cache.delete(slide.id);

            const capturedSlideId = slide.id;
            const capturedShapeId = targetShape.id;
            const updatedText = payload.resolvedText !== undefined;
            const updatedAlign = payload.resolvedAlignment !== undefined;
            const updatedBullet = payload.resolvedBullet !== undefined;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                const undoSlide = undoCtx.presentation.slides.items.find(
                  (s) => s.id === capturedSlideId,
                );
                if (!undoSlide) return;
                const undoShape = await findShapeRecursive(
                  undoCtx,
                  undoSlide.shapes,
                  capturedShapeId,
                );
                if (!undoShape) return;
                if (updatedText && undoShape.textFrame) {
                  undoShape.textFrame.textRange.text = previousText;
                }
                if (
                  updatedAlign &&
                  previousAlignment !== undefined &&
                  undoShape.textFrame?.textRange.paragraphFormat
                ) {
                  undoShape.textFrame.textRange.paragraphFormat.horizontalAlignment =
                    previousAlignment;
                }
                if (
                  updatedBullet &&
                  previousBullet !== undefined &&
                  undoShape.textFrame?.textRange.paragraphFormat?.bulletFormat
                ) {
                  undoShape.textFrame.textRange.paragraphFormat.bulletFormat.visible =
                    previousBullet;
                }
                if (op.left !== undefined && previousGeometry.left !== undefined) {
                  undoShape.left = previousGeometry.left;
                }
                if (op.top !== undefined && previousGeometry.top !== undefined) {
                  undoShape.top = previousGeometry.top;
                }
                if (op.width !== undefined && previousGeometry.width !== undefined) {
                  undoShape.width = previousGeometry.width;
                }
                if (op.height !== undefined && previousGeometry.height !== undefined) {
                  undoShape.height = previousGeometry.height;
                }
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(slide.id);
            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: slide.id,
              shapeId: targetShape.id,
            });
            break;
          }

          case "add_textbox": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            const payload = resolveParagraphPayload(op);
            const createdShape = slide.shapes.addTextBox(payload.resolvedText ?? "", {
              left: op.left ?? 60,
              top: op.top ?? 120,
              width: op.width ?? 600,
              height: op.height ?? 140,
            });
            // Avoid reading `createdShape.type` before sync (throws PropertyNotLoaded in Office.js).
            applyShapeStyleAndGeometry(
              createdShape,
              {
                ...op,
                horizontalAlignment: payload.resolvedAlignment,
                bulletVisible: payload.resolvedBullet,
              },
              false,
              { assumeHasTextFrame: true },
            );
            createdShape.load("id");
            await context.sync();
            exportedSlideBase64Cache.delete(slide.id);

            const capturedSlideId = slide.id;
            const createdId = createdShape.id;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                const undoSlide = undoCtx.presentation.slides.items.find(
                  (s) => s.id === capturedSlideId,
                );
                if (!undoSlide) return;
                const undoShape = await findShapeRecursive(undoCtx, undoSlide.shapes, createdId);
                undoShape?.delete();
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(slide.id);
            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: slide.id,
              shapeId: createdId,
            });
            break;
          }

          case "add_shape": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            const isLine = op.geometricShapeType === "Line";
            let createdShape: PptShape;
            if (isLine) {
              if (typeof slide.shapes.addLine !== "function") {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationUnsupportedOperationError",
                  message:
                    "This PowerPoint host does not support shapes.addLine() (PowerPointApi 1.4+). Use ppt_execute_script instead.",
                });
              }
              createdShape = slide.shapes.addLine("Straight", {
                left: op.left ?? 100,
                top: op.top ?? 140,
                width: op.width ?? 220,
                height: op.height ?? 0,
              });
            } else {
              if (typeof slide.shapes.addGeometricShape !== "function") {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationUnsupportedOperationError",
                  message:
                    "This PowerPoint host does not support shapes.addGeometricShape() (PowerPointApi 1.4+). Use ppt_execute_script or add_textbox instead.",
                });
              }
              createdShape = slide.shapes.addGeometricShape(
                mapGeometricShapeTypeToOffice(op.geometricShapeType),
                {
                  left: op.left ?? 100,
                  top: op.top ?? 140,
                  width: op.width ?? 220,
                  height: op.height ?? 100,
                },
              );
              if (op.text !== undefined && createdShape.textFrame) {
                createdShape.textFrame.textRange.text = op.text;
              }
            }
            // Avoid reading `createdShape.type` before sync (throws PropertyNotLoaded in Office.js).
            applyShapeStyleAndGeometry(createdShape, op, false, {
              assumeHasTextFrame: !isLine,
            });
            createdShape.load("id");
            await context.sync();
            exportedSlideBase64Cache.delete(slide.id);

            const capturedSlideId = slide.id;
            const createdId = createdShape.id;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                const undoSlide = undoCtx.presentation.slides.items.find(
                  (s) => s.id === capturedSlideId,
                );
                if (!undoSlide) return;
                const undoShape = await findShapeRecursive(undoCtx, undoSlide.shapes, createdId);
                undoShape?.delete();
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(slide.id);
            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: slide.id,
              shapeId: createdId,
              detail: op.geometricShapeType,
            });
            break;
          }

          case "add_table": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            if (typeof slide.shapes.addTable !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message:
                  "This PowerPoint host does not support shapes.addTable() (PowerPointApi 1.8+). Use insert_slides_from_base64 or ppt_execute_script instead.",
              });
            }
            const rowCount = op.values.length;
            const columnCount = op.values[0]!.length;
            const createdTable = slide.shapes.addTable(rowCount, columnCount, {
              values: op.values.map((row) => [...row]),
              ...(op.left !== undefined ? { left: op.left } : {}),
              ...(op.top !== undefined ? { top: op.top } : {}),
              ...(op.width !== undefined ? { width: op.width } : {}),
              ...(op.height !== undefined ? { height: op.height } : {}),
            });
            createdTable.load("id");
            await context.sync();
            exportedSlideBase64Cache.delete(slide.id);

            const capturedSlideId = slide.id;
            const createdId = createdTable.id;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                const undoSlide = undoCtx.presentation.slides.items.find(
                  (s) => s.id === capturedSlideId,
                );
                if (!undoSlide) return;
                const undoShape = await findShapeRecursive(undoCtx, undoSlide.shapes, createdId);
                undoShape?.delete();
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(slide.id);
            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: slide.id,
              shapeId: createdId,
              affectedCount: rowCount * columnCount,
              detail: `${rowCount}×${columnCount} table`,
            });
            break;
          }

          case "update_table_cells": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            const targetShape = await findShapeRecursive(context, slide.shapes, op.shapeId);
            if (!targetShape || !isTableShapeType(targetShape.type)) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `Table shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
              });
            }
            const table = resolveShapeTable(targetShape);
            if (!table) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: `Table shape "${op.shapeId}" on Slide ${idx + 1} does not expose shape.getTable() on this PowerPoint host (requires PowerPointApi 1.8+).`,
              });
            }
            if (typeof table.getCellOrNullObject !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: `Table shape "${op.shapeId}" does not expose table.getCellOrNullObject() for editable cells on this host.`,
              });
            }

            const previousCells: Array<{
              readonly rowIndex: number;
              readonly cellIndex: number;
              readonly text: string;
            }> = [];

            const loadedCells = op.cells.map((edit) => {
              const cell = table.getCellOrNullObject!(edit.rowIndex, edit.cellIndex);
              cell.load?.(["isNullObject", "text"]);
              return { edit, cell };
            });
            await context.sync();
            for (const { edit, cell } of loadedCells) {
              if (cell.isNullObject) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Table cell (${edit.rowIndex}, ${edit.cellIndex}) is out of bounds on shape "${op.shapeId}".`,
                });
              }
              const prev = String(cell.text ?? "");
              previousCells.push({
                rowIndex: edit.rowIndex,
                cellIndex: edit.cellIndex,
                text: prev,
              });
              cell.text = edit.text;
            }
            await context.sync();
            exportedSlideBase64Cache.delete(slide.id);

            const capturedSlideId = slide.id;
            const capturedShapeId = targetShape.id;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                const undoSlide = undoCtx.presentation.slides.items.find(
                  (s) => s.id === capturedSlideId,
                );
                if (!undoSlide) return;
                const undoShape = await findShapeRecursive(
                  undoCtx,
                  undoSlide.shapes,
                  capturedShapeId,
                );
                const undoTable = undoShape ? resolveShapeTable(undoShape) : null;
                if (!undoTable || typeof undoTable.getCellOrNullObject !== "function") return;
                const undoCells = previousCells.map((prev) => {
                  const cell = undoTable.getCellOrNullObject!(prev.rowIndex, prev.cellIndex);
                  cell.load?.("isNullObject");
                  return { prev, cell };
                });
                await undoCtx.sync();
                for (const { prev, cell } of undoCells) {
                  if (!cell.isNullObject) {
                    cell.text = prev.text;
                  }
                }
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(slide.id);
            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: slide.id,
              shapeId: targetShape.id,
              affectedCount: op.cells.length,
            });
            break;
          }

          case "delete_shape": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            const targetShape = await findShapeRecursive(context, slide.shapes, op.shapeId);
            if (!targetShape) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `Shape "${op.shapeId}" was not found on Slide ${idx + 1}.`,
              });
            }
            targetShape.delete();
            await context.sync();
            exportedSlideBase64Cache.delete(slide.id);
            touchedSlideIds.add(slide.id);
            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: slide.id,
              shapeId: op.shapeId,
            });
            break;
          }

          case "edit_notes": {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: PPT_NOTES_UNSUPPORTED_MESSAGE,
            });
          }

          case "find_replace": {
            let targetSlides: ReadonlyArray<{ readonly slide: PptSlide; readonly idx: number }>;
            if (op.slideId !== undefined || op.slideIndex !== undefined) {
              const resolved = await resolveSlide(op.slideIndex, op.slideId);
              targetSlides = [{ slide: resolved.slide, idx: resolved.idx }];
            } else {
              const state = await resolveActiveSlideIndex(context);
              targetSlides = state.slides.map((slide, idx) => ({ slide, idx }));
            }

            const matchCase = op.matchCase === true;
            let replacedCount = 0;
            const shapeRestores: Array<{
              readonly slideId: string;
              readonly shapeId: string;
              readonly previousText: string;
            }> = [];

            for (const { slide } of targetSlides) {
              const leafShapes = await collectAllLeafShapeProxies(context, slide.shapes);
              const loadedMeta = await loadShapesMetadataSafely(context, leafShapes, {
                includeFormatting: false,
              });

              let slideModified = false;
              for (const shape of leafShapes) {
                const currentText = loadedMeta.texts.get(shape.id);
                if (
                  typeof currentText !== "string" ||
                  currentText.length === 0 ||
                  !shape.textFrame
                ) {
                  continue;
                }
                const replaced = replaceTextOccurrences(
                  currentText,
                  op.findText,
                  op.replaceText,
                  matchCase,
                );
                if (replaced.count > 0) {
                  shapeRestores.push({
                    slideId: slide.id,
                    shapeId: shape.id,
                    previousText: currentText,
                  });
                  shape.textFrame.textRange.text = replaced.nextText;
                  replacedCount += replaced.count;
                  slideModified = true;
                }
              }
              if (slideModified) {
                await context.sync();
                exportedSlideBase64Cache.delete(slide.id);
                touchedSlideIds.add(slide.id);
                lastTouchedSlideId = slide.id;
              }
            }

            if (shapeRestores.length > 0) {
              undoActions.push(async () => {
                await ppt.run(async (undoCtx) => {
                  undoCtx.presentation.slides.load("id");
                  await undoCtx.sync();
                  for (const item of shapeRestores) {
                    const s = undoCtx.presentation.slides.items.find(
                      (sl) => sl.id === item.slideId,
                    );
                    if (!s) continue;
                    const sh = await findShapeRecursive(undoCtx, s.shapes, item.shapeId);
                    if (sh?.textFrame) sh.textFrame.textRange.text = item.previousText;
                  }
                  await undoCtx.sync();
                });
              });
            }

            const singleTarget = targetSlides.length === 1 ? targetSlides[0] : undefined;
            results.push({
              op: op.op,
              applied: replacedCount > 0,
              ...(singleTarget !== undefined
                ? { slideIndex: singleTarget.idx, slideId: singleTarget.slide.id }
                : {}),
              affectedCount: replacedCount,
            });
            break;
          }

          case "add_slide": {
            const beforeState = await resolveActiveSlideIndex(context);
            if (op.targetIndex !== undefined && op.targetIndex > beforeState.slides.length) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `targetIndex (${op.targetIndex}) is out of bounds for ${beforeState.slides.length + 1} slide(s).`,
              });
            }
            const beforeIds = new Set(beforeState.slides.map((s) => s.id));
            const addOptions: PptAddSlideOptions = {
              ...(op.slideMasterId ? { slideMasterId: op.slideMasterId } : {}),
              ...(op.layoutId ? { layoutId: op.layoutId } : {}),
            };
            // Official Office.js `slides.add()` returns `void` and appends the slide to the end.
            if (addOptions.slideMasterId !== undefined || addOptions.layoutId !== undefined) {
              context.presentation.slides.add(addOptions);
            } else {
              context.presentation.slides.add();
            }
            await context.sync();

            const afterAdd = await resolveActiveSlideIndex(context);
            const createdSlide =
              afterAdd.slides.find((s) => !beforeIds.has(s.id)) ??
              afterAdd.slides[afterAdd.slides.length - 1];
            if (!createdSlide) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: "PowerPoint slides.add() did not create a new slide.",
              });
            }

            const createdId = createdSlide.id;
            let finalIdx = afterAdd.slides.findIndex((s) => s.id === createdId);

            if (op.targetIndex !== undefined && op.targetIndex !== finalIdx) {
              if (typeof createdSlide.moveTo !== "function") {
                // Roll back the appended slide if we cannot reposition it as requested.
                createdSlide.delete();
                await context.sync();
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationUnsupportedOperationError",
                  message:
                    "This PowerPoint host does not support slide.moveTo() (PowerPointApi 1.8+), so add_slide cannot reposition to targetIndex. Omit targetIndex to append at the end.",
                });
              }
              const clampedTarget = Math.max(
                0,
                Math.min(op.targetIndex, afterAdd.slides.length - 1),
              );
              createdSlide.moveTo(clampedTarget);
              await context.sync();
              const afterMove = await resolveActiveSlideIndex(context);
              finalIdx = afterMove.slides.findIndex((s) => s.id === createdId);
            }

            if (finalIdx >= 0) {
              context.presentation.setSelectedSlides?.([createdId]);
              await context.sync();
            }

            hasNonDuplicateOrderMutation = true;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                undoCtx.presentation.slides.items.find((s) => s.id === createdId)?.delete();
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(createdId);
            lastTouchedSlideId = createdId;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: finalIdx >= 0 ? finalIdx : afterAdd.slides.length - 1,
              slideId: createdId,
            });
            break;
          }

          case "duplicate_slide": {
            if (typeof context.presentation.insertSlidesFromBase64 !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message:
                  "This PowerPoint host does not support presentation.insertSlidesFromBase64() (PowerPointApi 1.2+), required for duplicate_slide.",
              });
            }

            const liveState = await resolveActiveSlideIndex(context);
            if (op.targetIndex !== undefined && op.targetIndex > liveState.slides.length) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `targetIndex (${op.targetIndex}) is out of bounds for ${liveState.slides.length + 1} slide(s).`,
              });
            }

            let sourceSlide: PptSlide | undefined;
            if (op.sourceSlideId !== undefined) {
              sourceSlide = liveState.slides.find((s) => s.id === op.sourceSlideId);
              if (!sourceSlide) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Slide "${op.sourceSlideId}" does not exist (${liveState.slides.length} total).`,
                });
              }
            } else if (op.slideIndex !== undefined) {
              // Resolve against pre-batch slide IDs when only duplicate_slide ops have run so
              // multi-slide duplicate batches do not suffer mid-batch index drift.
              const stableId =
                !hasNonDuplicateOrderMutation && op.slideIndex < initialSlideIds.length
                  ? initialSlideIds[op.slideIndex]
                  : undefined;
              sourceSlide =
                (stableId !== undefined
                  ? liveState.slides.find((s) => s.id === stableId)
                  : undefined) ?? liveState.slides[op.slideIndex];
              if (!sourceSlide) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Slide ${op.slideIndex + 1} does not exist (${liveState.slides.length} total).`,
                });
              }
            } else {
              sourceSlide = liveState.slides[liveState.activeIndex];
              if (!sourceSlide) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Slide ${liveState.activeIndex + 1} does not exist (${liveState.slides.length} total).`,
                });
              }
            }

            let exportedBase64 = exportedSlideBase64Cache.get(sourceSlide.id);
            if (exportedBase64 === undefined) {
              let rawBase64: string;
              if (typeof sourceSlide.exportAsBase64 === "function") {
                const exported = sourceSlide.exportAsBase64();
                await context.sync();
                rawBase64 = exported.value;
              } else if (
                typeof context.presentation.slides.exportAsBase64Presentation === "function"
              ) {
                const exported = context.presentation.slides.exportAsBase64Presentation([
                  sourceSlide.id,
                ]);
                await context.sync();
                rawBase64 = exported.value;
              } else {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationUnsupportedOperationError",
                  message:
                    "This PowerPoint host does not support slide.exportAsBase64() (PowerPointApi 1.8+). Use add_slide or insert_slides_from_base64 instead.",
                });
              }
              const cleaned = typeof rawBase64 === "string" ? rawBase64.replace(/\s+/g, "") : "";
              if (cleaned.length === 0) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `PowerPoint returned empty base64 data when exporting slide "${sourceSlide.id}".`,
                });
              }
              exportedBase64 = cleaned;
              exportedSlideBase64Cache.set(sourceSlide.id, exportedBase64);
            }

            const beforeIds = new Set(liveState.slides.map((s) => s.id));
            // `insertSlidesFromBase64` inserts immediately AFTER `targetSlideId`, or at index 0
            // when `targetSlideId` is omitted.
            const targetSlideId =
              op.targetIndex === undefined
                ? sourceSlide.id
                : op.targetIndex === 0
                  ? undefined
                  : liveState.slides[op.targetIndex - 1]!.id;

            context.presentation.insertSlidesFromBase64(exportedBase64, {
              formatting: op.formatting ?? "KeepSourceFormatting",
              ...(targetSlideId !== undefined ? { targetSlideId } : {}),
            });
            await context.sync();

            const afterClone = await resolveActiveSlideIndex(context);
            const clonedSlide = afterClone.slides.find((s) => !beforeIds.has(s.id));
            if (!clonedSlide) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: "PowerPoint insertSlidesFromBase64() did not create a duplicated slide.",
              });
            }

            const clonedId = clonedSlide.id;
            const newIdx = afterClone.slides.findIndex((s) => s.id === clonedId);
            if (newIdx >= 0) {
              context.presentation.setSelectedSlides?.([clonedId]);
              await context.sync();
            }

            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                undoCtx.presentation.slides.items.find((s) => s.id === clonedId)?.delete();
                await undoCtx.sync();
              });
            });

            touchedSlideIds.add(clonedId);
            lastTouchedSlideId = clonedId;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: newIdx >= 0 ? newIdx : afterClone.slides.length - 1,
              slideId: clonedId,
            });
            break;
          }

          case "move_slide": {
            const { slides, slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            if (op.targetIndex >= slides.length) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `targetIndex (${op.targetIndex}) is out of bounds for ${slides.length} slide(s).`,
              });
            }
            if (typeof slide.moveTo !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message:
                  "This PowerPoint host does not support slide.moveTo() (PowerPointApi 1.8+).",
              });
            }
            slide.moveTo(op.targetIndex);
            context.presentation.setSelectedSlides?.([slide.id]);
            await context.sync();
            hasNonDuplicateOrderMutation = true;

            const movedId = slide.id;
            const originalIdx = idx;
            undoActions.push(async () => {
              await ppt.run(async (undoCtx) => {
                undoCtx.presentation.slides.load("id");
                await undoCtx.sync();
                const undoSlide = undoCtx.presentation.slides.items.find((s) => s.id === movedId);
                if (undoSlide?.moveTo) {
                  undoSlide.moveTo(originalIdx);
                  await undoCtx.sync();
                }
              });
            });

            lastTouchedSlideId = slide.id;
            results.push({
              op: op.op,
              applied: true,
              slideIndex: op.targetIndex,
              slideId: slide.id,
            });
            break;
          }

          case "delete_slide": {
            const { slide, idx } = await resolveSlide(op.slideIndex, op.slideId);
            const deletedId = slide.id;
            slide.delete();
            await context.sync();
            hasNonDuplicateOrderMutation = true;
            exportedSlideBase64Cache.delete(deletedId);
            touchedSlideIds.delete(deletedId);
            results.push({
              op: op.op,
              applied: true,
              slideIndex: idx,
              slideId: deletedId,
            });
            break;
          }

          case "insert_slides_from_base64": {
            if (typeof context.presentation.insertSlidesFromBase64 !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message:
                  "This PowerPoint host does not support presentation.insertSlidesFromBase64() (PowerPointApi 1.2+).",
              });
            }
            const cleanedBase64 = normalizePptBase64Payload(op.base64File!);
            const state = await resolveActiveSlideIndex(context);
            if (op.targetSlideIndex !== undefined && op.targetSlideIndex >= state.slides.length) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `targetSlideIndex ${op.targetSlideIndex} is out of bounds (${state.slides.length} total slides).`,
              });
            }
            const beforeSlideIds = new Set(state.slides.map((s) => s.id));
            const targetSlideId =
              op.targetSlideIndex !== undefined
                ? state.slides[op.targetSlideIndex]!.id
                : op.insertAtBeginning === true
                  ? undefined
                  : state.slides[state.slides.length - 1]?.id;

            context.presentation.insertSlidesFromBase64(cleanedBase64, {
              formatting: op.formatting ?? "KeepSourceFormatting",
              ...(targetSlideId !== undefined ? { targetSlideId } : {}),
              ...(op.sourceSlideIds !== undefined
                ? { sourceSlideIds: [...op.sourceSlideIds] }
                : {}),
            });
            await context.sync();
            hasNonDuplicateOrderMutation = true;

            const afterInsert = await resolveActiveSlideIndex(context);
            const insertedSlides = afterInsert.slides.filter((s) => !beforeSlideIds.has(s.id));
            const insertedSlideIds = insertedSlides.map((s) => s.id);

            let replacedTargetSlide = false;
            if (
              op.replaceTargetSlide === true &&
              targetSlideId !== undefined &&
              insertedSlideIds.length > 0
            ) {
              const original = afterInsert.slides.find((s) => s.id === targetSlideId);
              if (original) {
                original.delete();
                await context.sync();
                exportedSlideBase64Cache.delete(targetSlideId);
                touchedSlideIds.delete(targetSlideId);
                replacedTargetSlide = true;
              }
            }

            const firstInsertedId = insertedSlideIds[0];
            if (firstInsertedId) {
              context.presentation.setSelectedSlides?.([firstInsertedId]);
              await context.sync();
              for (const id of insertedSlideIds) touchedSlideIds.add(id);
              lastTouchedSlideId = firstInsertedId;
            }

            if (!replacedTargetSlide && insertedSlideIds.length > 0) {
              const idsToDelete = [...insertedSlideIds];
              undoActions.push(async () => {
                await ppt.run(async (undoCtx) => {
                  undoCtx.presentation.slides.load("id");
                  await undoCtx.sync();
                  for (const id of idsToDelete) {
                    undoCtx.presentation.slides.items.find((item) => item.id === id)?.delete();
                  }
                  await undoCtx.sync();
                });
              });
            }

            const postInsert = await resolveActiveSlideIndex(context);
            const insertedIdx = firstInsertedId
              ? postInsert.slides.findIndex((s) => s.id === firstInsertedId)
              : postInsert.activeIndex;

            results.push({
              op: op.op,
              applied: insertedSlideIds.length > 0,
              ...(insertedIdx >= 0 ? { slideIndex: insertedIdx } : {}),
              ...(firstInsertedId ? { slideId: firstInsertedId } : {}),
              affectedCount: insertedSlideIds.length,
              detail: replacedTargetSlide
                ? `inserted ${insertedSlideIds.length} slide(s), replaced target`
                : `inserted ${insertedSlideIds.length} slide(s)`,
            });
            break;
          }
        }
      } catch (error) {
        if (results.length === 0) {
          throw error;
        }
        return {
          kind: "failed_partial",
          error,
          failedOpIndex: opIndex,
          failedOp: op.op,
          undoActions,
          appliedResults: results,
        };
      }
    }

    // 3. Best-effort post-edit geometry & checksum verification.
    // Already-committed writes must NEVER be misreported as failed if post-read verification throws.
    let finalSlideCount = initialSlideCount;
    let finalActiveIndex = initialActiveIndex;
    const layoutWarnings: Array<PptLayoutWarning> = [];
    let finalChecksum: string | undefined;
    let verificationWarning: string | undefined;

    try {
      const finalState = await resolveActiveSlideIndex(context);
      finalSlideCount = finalState.slides.length;
      finalActiveIndex = finalState.activeIndex;

      for (const slideId of touchedSlideIds) {
        const idx = finalState.slides.findIndex((s) => s.id === slideId);
        if (idx < 0) continue;
        const details = await readSlideDetails(context, finalState.slides[idx]!, idx, {
          includeFormatting: false,
          slideWidth,
          slideHeight,
        });
        if (details.layoutWarnings) {
          layoutWarnings.push(...details.layoutWarnings);
        }
        if (slideId === lastTouchedSlideId) {
          finalChecksum = details.slideChecksum;
        }
      }

      if (!finalChecksum && finalState.slides[finalState.activeIndex]) {
        const activeDetails = await readSlideDetails(
          context,
          finalState.slides[finalState.activeIndex]!,
          finalState.activeIndex,
          { includeFormatting: false, slideWidth, slideHeight },
        );
        finalChecksum = activeDetails.slideChecksum;
      }
    } catch (verifyError) {
      verificationWarning = `Post-edit verification skipped (${formatOfficeHostError(verifyError).message}). Edits were already applied.`;
    }

    return {
      kind: "done",
      result: {
        appliedOperations: results.filter((r) => r.applied).length,
        slideCount: finalSlideCount,
        activeSlideIndex: finalActiveIndex,
        ...(finalChecksum ? { slideChecksum: finalChecksum } : {}),
        results,
        ...(layoutWarnings.length > 0 ? { layoutWarnings } : {}),
        ...(verificationWarning ? { verificationWarning } : {}),
      },
    };
  };

  type Phase1Outcome =
    | PptMutationOutcome
    | { readonly kind: "needs_approval"; readonly prompt: OfficeApprovalPrompt };

  // Phase 1: Checksum verification + preflight validation. If no approval is needed, commit in
  // the same PowerPoint.run(); otherwise exit PowerPoint.run() before prompting the user.
  throwIfOfficeAborted(options.signal);
  const phase1 = await ppt.run(async (context): Promise<Phase1Outcome> => {
    const initial = await resolveActiveSlideIndex(context);
    const { slideWidth, slideHeight } = await loadPresentationDimensions(context);
    await verifyPptEditChecksum({
      context,
      slides: initial.slides,
      activeIndex: initial.activeIndex,
      slideWidth,
      slideHeight,
      editInput: input,
    });
    await preflightValidatePptOperations({
      context,
      slides: initial.slides,
      activeIndex: initial.activeIndex,
      operations: input.operations,
    });

    if (needsApproval) {
      return {
        kind: "needs_approval",
        prompt: buildApprovalPrompt(initial.activeIndex, initial.slides),
      };
    }

    return executeMutation(context, initial.slides, initial.activeIndex, slideWidth, slideHeight);
  });

  if (phase1.kind === "done") {
    return phase1.result;
  }
  if (phase1.kind === "failed_partial") {
    return handlePartialPptFailure(phase1);
  }

  // Phase 2: Await human approval strictly outside PowerPoint.run().
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    phase1.prompt,
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: "User declined PowerPoint edits in the Office task pane.",
    });
  }

  // Phase 3: Fresh PowerPoint.run() — re-verify checksum & targets, then commit mutations.
  const phase3 = await ppt.run(async (context): Promise<PptMutationOutcome> => {
    const fresh = await resolveActiveSlideIndex(context);
    const { slideWidth, slideHeight } = await loadPresentationDimensions(context);
    await verifyPptEditChecksum({
      context,
      slides: fresh.slides,
      activeIndex: fresh.activeIndex,
      slideWidth,
      slideHeight,
      editInput: input,
    });
    await preflightValidatePptOperations({
      context,
      slides: fresh.slides,
      activeIndex: fresh.activeIndex,
      operations: input.operations,
    });
    return executeMutation(context, fresh.slides, fresh.activeIndex, slideWidth, slideHeight);
  });

  if (phase3.kind === "failed_partial") {
    return handlePartialPptFailure(phase3);
  }
  return phase3.result;
}
