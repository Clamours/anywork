import type {
  WordBlock,
  WordEditInput,
  WordEditOpOutcome,
  WordEditOperation,
  WordEditResult,
  WordTableBlock,
} from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalPreviewRow,
  type OfficeApprovalPrompt,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import type {
  WordComment,
  WordNamespace,
  WordParagraph,
  WordRequestContext,
  WordTable,
  WordTableCell,
} from "../officeGlobal.d.ts";
import {
  insertFormattedIntoBody,
  insertFormattedIntoTarget,
  tryApplySurgicalDiffToRange,
  withOptionalTrackChanges,
} from "./wordCommon.ts";
import {
  findMergedCellAnchor,
  normalizeWordTableRows,
  sliceTableBlockRows,
  type WordDocumentIr,
} from "./wordOoxmlIr.logic.ts";
import { loadWordDocumentSnapshot } from "./wordSnapshot.ts";

const WORD_BULK_REPLACE_APPROVAL_THRESHOLD = 5;
const WORD_LONG_OVERWRITE_CHARS = 500;
const WORD_TABLE_OVERWRITE_CELLS_APPROVAL_THRESHOLD = 5;
const MAX_AFFECTED_BLOCKS_RETURNED = 12;

function getTableFromIr(ir: WordDocumentIr, tableIndex: number): WordTableBlock | null {
  for (const block of ir.blocks) {
    if (block.kind === "table" && block.tableIndex === tableIndex) {
      return block;
    }
  }
  return null;
}

function getParagraphTextFromIr(ir: WordDocumentIr, paragraphIndex: number): string {
  const owner = ir.paragraphIndexMap.get(paragraphIndex);
  if (owner?.kind === "paragraph") {
    const block = ir.blocks[owner.blockIndex];
    if (block?.kind === "paragraph") return block.text;
  }
  return "";
}

function assertChecksumMatches(ir: WordDocumentIr, expectedChecksum: string | undefined): void {
  if (!expectedChecksum) return;
  if (ir.documentChecksum === expectedChecksum) return;
  for (const block of ir.blocks) {
    if (block.kind === "table" && block.tableChecksum === expectedChecksum) {
      return;
    }
  }
  throw new OfficeAdapterError({
    errorTag: "OfficeAutomationConflictError",
    message: `Document changed since your last read (expected ${expectedChecksum}, found ${ir.documentChecksum}). Call word_read to refresh before editing.`,
    detail: {
      expectedChecksum,
      actualChecksum: ir.documentChecksum,
    },
  });
}

function applyParagraphStyle(
  paragraph: WordParagraph,
  style: string | undefined,
  styleBuiltIn: string | undefined,
): void {
  if (style !== undefined) {
    paragraph.style = style;
  } else if (styleBuiltIn !== undefined) {
    paragraph.styleBuiltIn = styleBuiltIn;
  }
}

async function resolveTableCellHandle(
  context: WordRequestContext,
  table: WordTable,
  tableIndex: number,
  rowIndex: number,
  cellIndex: number,
): Promise<WordTableCell> {
  // Prefer physical rows.items[rowIndex].cells.items[cellIndex] which works on merged-cell tables.
  if (table.rows) {
    table.rows.load("items");
    await context.sync();
    const row = table.rows.items[rowIndex];
    if (!row) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: `Row index ${rowIndex} is out of bounds in table #${tableIndex} (${table.rows.items.length} rows).`,
      });
    }
    if (row.cells) {
      row.cells.load("items");
      await context.sync();
      const cell = row.cells.items[cellIndex];
      if (!cell) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Cell index ${cellIndex} is out of bounds in table #${tableIndex} row ${rowIndex} (${row.cells.items.length} cells).`,
        });
      }
      return cell;
    }
  }

  if (typeof table.getCell === "function") {
    return table.getCell(rowIndex, cellIndex);
  }

  throw new OfficeAdapterError({
    errorTag: "OfficeAutomationUnsupportedOperationError",
    message:
      "This version of Microsoft Word does not support accessing table cells via rows.cells or getCell().",
  });
}

interface PreflightPlan {
  readonly needsApproval: boolean;
  readonly summary: string;
  readonly target: string;
  readonly reason: string;
  readonly previewRows: Array<OfficeApprovalPreviewRow>;
  readonly commentHandles: ReadonlyMap<string, WordComment>;
}

async function preflightValidateAndCheckApproval(
  context: WordRequestContext,
  ir: WordDocumentIr,
  operations: ReadonlyArray<WordEditOperation>,
  options: {
    readonly forceApproval?: boolean;
    readonly reason?: string;
  },
): Promise<PreflightPlan> {
  let needsApproval = options.forceApproval === true;
  const approvalReasons: Array<string> = [];
  const previewRows: Array<OfficeApprovalPreviewRow> = [];
  const deletedParagraphs = new Set<number>();
  const commentHandles = new Map<string, WordComment>();
  let commentsLoaded = false;
  let overwrittenTableCells = 0;

  const ensureCommentHandle = async (commentId: string): Promise<WordComment> => {
    const cached = commentHandles.get(commentId);
    if (cached) return cached;
    if (!commentsLoaded) {
      const body = context.document.body;
      if (typeof body.getComments !== "function") {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message:
            "This version of Microsoft Word does not support reading or editing comment anchors via Office.js (requires WordApi 1.4+).",
        });
      }
      const commentsCol = body.getComments();
      commentsCol.load("items");
      await context.sync();
      for (const c of commentsCol.items) {
        c.load(["id", "authorName", "content", "resolved"]);
      }
      if (commentsCol.items.length > 0) {
        await context.sync();
      }
      for (const c of commentsCol.items) {
        if (c.id) commentHandles.set(c.id, c);
      }
      commentsLoaded = true;
    }
    const found = commentHandles.get(commentId);
    if (!found) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: `Comment "${commentId}" was not found. Call word_read(mode: "review") to refresh comment IDs.`,
      });
    }
    if (typeof found.getRange !== "function") {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationUnsupportedOperationError",
        message:
          "This version of Microsoft Word does not support comment.getRange() for direct anchor edits.",
      });
    }
    return found;
  };

  for (const op of operations) {
    switch (op.op) {
      case "replace_paragraph": {
        if (deletedParagraphs.has(op.paragraphIndex)) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph index ${op.paragraphIndex} was deleted earlier in the same batch.`,
          });
        }
        if (op.paragraphIndex < 0 || op.paragraphIndex >= ir.totalParagraphs) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph index ${op.paragraphIndex} is out of bounds (${ir.totalParagraphs} paragraphs).`,
          });
        }
        const owner = ir.paragraphIndexMap.get(op.paragraphIndex);
        if (owner?.kind === "table_cell") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph ${op.paragraphIndex} belongs to table #${owner.tableIndex} (row ${owner.rowIndex}, cell ${owner.cellIndex}). Use op "update_table_cells" with { tableIndex: ${owner.tableIndex}, cells: [{ rowIndex: ${owner.rowIndex}, cellIndex: ${owner.cellIndex}, text }] } instead.`,
          });
        }
        const existingText = getParagraphTextFromIr(ir, op.paragraphIndex);
        if (
          existingText.length > WORD_LONG_OVERWRITE_CHARS &&
          (op.format === "html" || op.format === "ooxml" || op.diffMode === "replace")
        ) {
          needsApproval = true;
          approvalReasons.push(
            `Overwriting ${existingText.length}-char paragraph #${op.paragraphIndex}`,
          );
          if (previewRows.length < 5) {
            previewRows.push({
              label: `Paragraph #${op.paragraphIndex + 1}`,
              before: existingText.slice(0, 140),
              after: op.text.slice(0, 140) || "∅",
            });
          }
        }
        break;
      }

      case "delete_paragraph": {
        if (deletedParagraphs.has(op.paragraphIndex)) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph index ${op.paragraphIndex} is deleted more than once in the same batch.`,
          });
        }
        if (op.paragraphIndex < 0 || op.paragraphIndex >= ir.totalParagraphs) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph index ${op.paragraphIndex} is out of bounds (${ir.totalParagraphs} paragraphs).`,
          });
        }
        const owner = ir.paragraphIndexMap.get(op.paragraphIndex);
        if (owner?.kind === "table_cell") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph ${op.paragraphIndex} belongs to table #${owner.tableIndex} (row ${owner.rowIndex}, cell ${owner.cellIndex}). Clear the cell with "update_table_cells" or remove the row with "delete_table_rows".`,
          });
        }
        deletedParagraphs.add(op.paragraphIndex);
        const existingText = getParagraphTextFromIr(ir, op.paragraphIndex);
        if (existingText.length > WORD_LONG_OVERWRITE_CHARS) {
          needsApproval = true;
          approvalReasons.push(
            `Deleting ${existingText.length}-char paragraph #${op.paragraphIndex}`,
          );
          if (previewRows.length < 5) {
            previewRows.push({
              label: `Delete paragraph #${op.paragraphIndex + 1}`,
              before: existingText.slice(0, 140),
              after: "∅",
            });
          }
        }
        break;
      }

      case "insert_paragraph": {
        if (op.position === "before" || op.position === "after") {
          if (
            op.paragraphIndex === undefined ||
            op.paragraphIndex < 0 ||
            op.paragraphIndex >= ir.totalParagraphs
          ) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Paragraph index ${op.paragraphIndex ?? "(missing)"} is out of bounds (${ir.totalParagraphs} paragraphs).`,
            });
          }
          if (deletedParagraphs.has(op.paragraphIndex)) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Cannot insert ${op.position} paragraph ${op.paragraphIndex} after deleting it in the same batch.`,
            });
          }
        } else if (op.position === "before_table" || op.position === "after_table") {
          if (op.tableIndex === undefined || getTableFromIr(ir, op.tableIndex) === null) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Table index ${op.tableIndex ?? "(missing)"} is out of bounds (${ir.totalTables} tables).`,
            });
          }
        }
        break;
      }

      case "replace_body": {
        needsApproval = true;
        approvalReasons.push("Replacing the entire Word document body requires confirmation.");
        previewRows.push({
          label: "Document body",
          before: `${ir.totalParagraphs} paragraphs (${ir.totalChars} chars)`,
          after: op.text.slice(0, 140) || "∅",
        });
        break;
      }

      case "replace_comment_anchor": {
        await ensureCommentHandle(op.commentId);
        break;
      }

      case "update_table_cells": {
        const table = getTableFromIr(ir, op.tableIndex);
        if (!table) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Table index ${op.tableIndex} is out of bounds (${ir.totalTables} tables).`,
          });
        }
        for (const edit of op.cells) {
          const row = table.rows[edit.rowIndex];
          if (!row) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Row index ${edit.rowIndex} is out of bounds in table #${op.tableIndex} (${table.rowCount} rows).`,
            });
          }
          const cell = row.cells.find((candidate) => candidate.cellIndex === edit.cellIndex);
          if (!cell) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Cell index ${edit.cellIndex} is out of bounds in table #${op.tableIndex} row ${edit.rowIndex} (${row.cells.length} physical cells).`,
            });
          }
          if (cell.mergedContinuation === true) {
            const anchor = findMergedCellAnchor(table, edit.rowIndex, cell.colIndex);
            const anchorHint = anchor
              ? `anchor cell (rowIndex: ${anchor.rowIndex}, cellIndex: ${anchor.cellIndex})`
              : "its top-most anchor cell";
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Cell (table #${op.tableIndex}, row ${edit.rowIndex}, cell ${edit.cellIndex}) is a vertical merge continuation covered by ${anchorHint}. Edit the anchor cell instead.`,
            });
          }
          const existing = cell.text.trim();
          if (existing.length > 0 && existing !== edit.text.trim()) {
            overwrittenTableCells += 1;
            if (previewRows.length < 5) {
              previewRows.push({
                label: `Table #${op.tableIndex} R${edit.rowIndex + 1}C${edit.cellIndex + 1}`,
                before: existing.slice(0, 120),
                after: edit.text.trim().slice(0, 120) || "∅",
              });
            }
          }
        }
        break;
      }

      case "add_table_rows": {
        const table = getTableFromIr(ir, op.tableIndex);
        if (!table) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Table index ${op.tableIndex} is out of bounds (${ir.totalTables} tables).`,
          });
        }
        const normalized = normalizeWordTableRows(
          op.values,
          table.columnCount > 0 ? table.columnCount : undefined,
        );
        if ("error" in normalized) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: normalized.error,
          });
        }
        if (
          (op.insertLocation === "before_row" || op.insertLocation === "after_row") &&
          (op.rowIndex === undefined || op.rowIndex < 0 || op.rowIndex >= table.rowCount)
        ) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Row index ${op.rowIndex ?? "(missing)"} is out of bounds in table #${op.tableIndex} (${table.rowCount} rows).`,
          });
        }
        break;
      }

      case "delete_table_rows": {
        const table = getTableFromIr(ir, op.tableIndex);
        if (!table) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Table index ${op.tableIndex} is out of bounds (${ir.totalTables} tables).`,
          });
        }
        const uniqueRows = [...new Set(op.rowIndices)].sort((a, b) => a - b);
        for (const rIdx of uniqueRows) {
          if (rIdx < 0 || rIdx >= table.rowCount) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Row index ${rIdx} is out of bounds in table #${op.tableIndex} (${table.rowCount} rows).`,
            });
          }
        }
        if (uniqueRows.length >= table.rowCount) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Cannot delete all ${table.rowCount} rows of table #${op.tableIndex}; leave at least one row.`,
          });
        }
        const nonEmptyRows = uniqueRows.filter((rIdx) => {
          const row = table.rows[rIdx];
          return row ? row.cells.some((c) => c.text.trim().length > 0) : false;
        });
        if (nonEmptyRows.length > 0) {
          needsApproval = true;
          approvalReasons.push(
            `Deleting ${nonEmptyRows.length} non-empty row(s) from table #${op.tableIndex}`,
          );
          for (const rIdx of nonEmptyRows.slice(0, 3)) {
            if (previewRows.length >= 5) break;
            const row = table.rows[rIdx]!;
            previewRows.push({
              label: `Delete Table #${op.tableIndex} Row ${rIdx + 1}`,
              before: row.cells
                .map((c) => c.text.trim())
                .filter(Boolean)
                .join(" | ")
                .slice(0, 120),
              after: "∅",
            });
          }
        }
        break;
      }

      case "insert_table": {
        const normalized = normalizeWordTableRows(op.values);
        if ("error" in normalized) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: normalized.error,
          });
        }
        if (
          (op.insertLocation === "before_paragraph" || op.insertLocation === "after_paragraph") &&
          (op.paragraphIndex === undefined ||
            op.paragraphIndex < 0 ||
            op.paragraphIndex >= ir.totalParagraphs)
        ) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Paragraph index ${op.paragraphIndex ?? "(missing)"} is out of bounds (${ir.totalParagraphs} paragraphs).`,
          });
        }
        break;
      }

      case "find_replace": {
        const matches = context.document.body.search(op.findText, {
          ...(op.matchCase !== undefined ? { matchCase: op.matchCase } : {}),
          ...(op.matchWholeWord !== undefined ? { matchWholeWord: op.matchWholeWord } : {}),
        });
        matches.load("text");
        await context.sync();
        if (matches.items.length > WORD_BULK_REPLACE_APPROVAL_THRESHOLD) {
          needsApproval = true;
          approvalReasons.push(
            `Replacing ${matches.items.length} matches of "${op.findText}" exceeds safety threshold (${WORD_BULK_REPLACE_APPROVAL_THRESHOLD})`,
          );
          if (previewRows.length < 5) {
            previewRows.push({
              label: `Replace ${matches.items.length}×`,
              before: op.findText,
              after: op.replaceText || "∅",
            });
          }
        }
        break;
      }

      case "format_paragraph": {
        if (op.paragraphIndex !== undefined) {
          if (deletedParagraphs.has(op.paragraphIndex)) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Paragraph index ${op.paragraphIndex} was deleted earlier in the same batch.`,
            });
          }
          if (op.paragraphIndex < 0 || op.paragraphIndex >= ir.totalParagraphs) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Paragraph index ${op.paragraphIndex} is out of bounds (${ir.totalParagraphs} paragraphs).`,
            });
          }
        }
        break;
      }
    }
  }

  if (overwrittenTableCells > WORD_TABLE_OVERWRITE_CELLS_APPROVAL_THRESHOLD) {
    needsApproval = true;
    approvalReasons.push(
      `Overwriting ${overwrittenTableCells} non-empty table cells exceeds threshold (${WORD_TABLE_OVERWRITE_CELLS_APPROVAL_THRESHOLD})`,
    );
  }

  return {
    needsApproval,
    summary: `Apply ${operations.length} Word edit operation${operations.length === 1 ? "" : "s"}`,
    target: operations
      .map((o) => o.op)
      .slice(0, 3)
      .join(", "),
    reason:
      options.reason ??
      (approvalReasons.join("; ") || "Confirm applying the requested edits to this Word document."),
    previewRows,
    commentHandles,
  };
}

/**
 * Pre-resolve all referenced paragraph & table indices to native Office.js proxy handles
 * BEFORE any mutating operation runs, eliminating index drift across multi-op batches.
 */
async function preResolveNativeHandles(
  context: WordRequestContext,
  operations: ReadonlyArray<WordEditOperation>,
): Promise<{
  readonly paragraphHandles: ReadonlyMap<number, WordParagraph>;
  readonly tableHandles: ReadonlyMap<number, WordTable>;
}> {
  const neededParagraphs = new Set<number>();
  const neededTables = new Set<number>();

  for (const op of operations) {
    switch (op.op) {
      case "replace_paragraph":
      case "delete_paragraph":
        neededParagraphs.add(op.paragraphIndex);
        break;
      case "insert_paragraph":
        if (
          (op.position === "before" || op.position === "after") &&
          op.paragraphIndex !== undefined
        ) {
          neededParagraphs.add(op.paragraphIndex);
        } else if (
          (op.position === "before_table" || op.position === "after_table") &&
          op.tableIndex !== undefined
        ) {
          neededTables.add(op.tableIndex);
        }
        break;
      case "insert_table":
        if (
          (op.insertLocation === "before_paragraph" || op.insertLocation === "after_paragraph") &&
          op.paragraphIndex !== undefined
        ) {
          neededParagraphs.add(op.paragraphIndex);
        }
        break;
      case "format_paragraph":
        if (op.paragraphIndex !== undefined) {
          neededParagraphs.add(op.paragraphIndex);
        }
        break;
      case "update_table_cells":
      case "add_table_rows":
      case "delete_table_rows":
        neededTables.add(op.tableIndex);
        break;
      case "replace_body":
      case "replace_comment_anchor":
      case "find_replace":
        break;
    }
  }

  const body = context.document.body;
  if (neededParagraphs.size > 0) {
    body.paragraphs.load(["text", "style"]);
  }
  if (neededTables.size > 0) {
    body.tables.load("items");
  }
  if (neededParagraphs.size > 0 || neededTables.size > 0) {
    await context.sync();
  }

  const paragraphHandles = new Map<number, WordParagraph>();
  for (const idx of neededParagraphs) {
    const handle = body.paragraphs.items[idx];
    if (handle) paragraphHandles.set(idx, handle);
  }
  const tableHandles = new Map<number, WordTable>();
  for (const idx of neededTables) {
    const handle = body.tables.items[idx];
    if (handle) tableHandles.set(idx, handle);
  }

  return { paragraphHandles, tableHandles };
}

export async function executeWordEdit(
  word: WordNamespace,
  input: WordEditInput,
  options: {
    readonly documentUrl?: string;
    readonly requiresApproval?: boolean;
    readonly defaultTrackChanges: boolean;
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<WordEditResult> {
  const useTrackChanges = input.useTrackChanges ?? options.defaultTrackChanges;

  const executeMutation = async (
    context: WordRequestContext,
    initialSnapshot: Awaited<ReturnType<typeof loadWordDocumentSnapshot>>,
    preflight: Awaited<ReturnType<typeof preflightValidateAndCheckApproval>>,
  ): Promise<WordEditResult> => {
    const body = context.document.body;

    // Pre-resolve native Office.js proxy handles so earlier inserts/deletes never drift later ops.
    const { paragraphHandles, tableHandles } = await preResolveNativeHandles(
      context,
      input.operations,
    );

    const touchedTableIndices = new Set<number>();
    const touchedParagraphIndices = new Set<number>();

    const { result: outcomes, trackChangesApplied } = await withOptionalTrackChanges(
      context.document,
      () => context.sync(),
      useTrackChanges,
      async (): Promise<Array<WordEditOpOutcome>> => {
        const opOutcomes: Array<WordEditOpOutcome> = [];

        for (const op of input.operations) {
          switch (op.op) {
            case "replace_paragraph": {
              const paragraph = paragraphHandles.get(op.paragraphIndex);
              if (!paragraph) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Paragraph index ${op.paragraphIndex} is out of bounds.`,
                });
              }
              paragraph.load("text");
              await context.sync();
              const format = op.format ?? "text";
              const diffMode = op.diffMode ?? "auto";
              if (format === "text") {
                const oldText = paragraph.text;
                const surgical = await tryApplySurgicalDiffToRange(
                  paragraph,
                  oldText,
                  op.text,
                  diffMode,
                  () => context.sync(),
                );
                if (surgical.outcome === "noop") {
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: 0,
                    editStrategy: "surgical_diff",
                    surgicalOpCount: 0,
                  });
                } else if (surgical.outcome === "surgical") {
                  touchedParagraphIndices.add(op.paragraphIndex);
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: 1,
                    editStrategy: "surgical_diff",
                    surgicalOpCount: surgical.opCount,
                  });
                } else {
                  paragraph.insertText(op.text, "Replace");
                  await context.sync();
                  touchedParagraphIndices.add(op.paragraphIndex);
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: 1,
                    editStrategy: "full_replace",
                  });
                }
              } else {
                insertFormattedIntoTarget(paragraph.getRange("Whole"), format, op.text, "Replace");
                await context.sync();
                touchedParagraphIndices.add(op.paragraphIndex);
                opOutcomes.push({
                  op: op.op,
                  applied: true,
                  affectedParagraphs: 1,
                  editStrategy: "full_replace",
                });
              }
              break;
            }

            case "insert_paragraph": {
              const format = op.format ?? "text";
              if (op.position === "start_body" || op.position === "end_body") {
                const loc = op.position === "start_body" ? "Start" : "End";
                if (
                  format === "text" &&
                  (op.style !== undefined || op.styleBuiltIn !== undefined) &&
                  !op.text.includes("\n")
                ) {
                  const inserted = body.insertParagraph(op.text, loc);
                  applyParagraphStyle(inserted, op.style, op.styleBuiltIn);
                  await context.sync();
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: 1,
                    editStrategy: "insert",
                  });
                } else {
                  const count = insertFormattedIntoBody(body, format, op.text, loc);
                  await context.sync();
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: count,
                    editStrategy: "insert",
                  });
                }
                touchedParagraphIndices.add(
                  op.position === "start_body" ? 0 : Math.max(0, body.paragraphs.items.length),
                );
              } else if (op.position === "before" || op.position === "after") {
                const anchor = paragraphHandles.get(op.paragraphIndex!);
                if (!anchor) {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationExecutionError",
                    message: `Paragraph index ${op.paragraphIndex} is out of bounds.`,
                  });
                }
                const loc = op.position === "before" ? "Before" : "After";
                if (format === "text") {
                  const lines = op.text.split("\n");
                  const orderedLines = loc === "After" ? [...lines].reverse() : lines;
                  for (const line of orderedLines) {
                    if (typeof anchor.insertParagraph === "function") {
                      const created = anchor.insertParagraph(line, loc);
                      applyParagraphStyle(created, op.style, op.styleBuiltIn);
                    } else {
                      anchor.insertText(
                        loc === "Before" ? `${line}\n` : `\n${line}`,
                        loc === "Before" ? "Start" : "End",
                      );
                    }
                  }
                  await context.sync();
                  touchedParagraphIndices.add(
                    op.position === "before" ? op.paragraphIndex! : op.paragraphIndex! + 1,
                  );
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: lines.length,
                    editStrategy: "insert",
                  });
                } else {
                  insertFormattedIntoTarget(anchor.getRange("Whole"), format, op.text, loc);
                  await context.sync();
                  touchedParagraphIndices.add(op.paragraphIndex!);
                  opOutcomes.push({
                    op: op.op,
                    applied: true,
                    affectedParagraphs: 1,
                    editStrategy: "insert",
                  });
                }
              } else {
                const tbl = tableHandles.get(op.tableIndex!);
                if (!tbl || typeof tbl.getRange !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationExecutionError",
                    message: `Table index ${op.tableIndex} cannot be targeted for ${op.position}.`,
                  });
                }
                const loc = op.position === "before_table" ? "Before" : "After";
                const range = tbl.getRange("Whole");
                if (format === "text" && typeof range.insertParagraph === "function") {
                  const created = range.insertParagraph(op.text, loc);
                  applyParagraphStyle(created, op.style, op.styleBuiltIn);
                } else {
                  insertFormattedIntoTarget(range, format, op.text, loc);
                }
                await context.sync();
                touchedTableIndices.add(op.tableIndex!);
                opOutcomes.push({
                  op: op.op,
                  applied: true,
                  affectedParagraphs: 1,
                  tableIndex: op.tableIndex!,
                  editStrategy: "insert",
                });
              }
              break;
            }

            case "delete_paragraph": {
              const target = paragraphHandles.get(op.paragraphIndex);
              if (!target) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Paragraph index ${op.paragraphIndex} is out of bounds.`,
                });
              }
              if (typeof target.delete === "function") {
                target.delete();
              } else {
                target.insertText("", "Replace");
              }
              await context.sync();
              opOutcomes.push({
                op: op.op,
                applied: true,
                affectedParagraphs: 1,
                editStrategy: "delete",
              });
              break;
            }

            case "replace_body": {
              const format = op.format ?? "text";
              const count = insertFormattedIntoBody(body, format, op.text, "Replace");
              await context.sync();
              opOutcomes.push({
                op: op.op,
                applied: true,
                affectedParagraphs: count,
                editStrategy: "full_replace",
              });
              break;
            }

            case "replace_comment_anchor": {
              const comment = preflight.commentHandles.get(op.commentId);
              if (!comment || typeof comment.getRange !== "function") {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Comment "${op.commentId}" is unavailable for anchor replacement.`,
                });
              }
              const anchorRange = comment.getRange();
              anchorRange.load("text");
              await context.sync();
              const existingText = anchorRange.text ?? "";
              const diffMode = op.diffMode ?? "auto";

              let editStrategy: "surgical_diff" | "full_replace" = "full_replace";
              let surgicalOpCount: number | undefined;
              const surgical = await tryApplySurgicalDiffToRange(
                anchorRange,
                existingText,
                op.text,
                diffMode,
                () => context.sync(),
              );
              if (surgical.outcome === "noop") {
                editStrategy = "surgical_diff";
                surgicalOpCount = 0;
              } else if (surgical.outcome === "surgical") {
                editStrategy = "surgical_diff";
                surgicalOpCount = surgical.opCount;
              } else {
                anchorRange.insertText(op.text, "Replace");
                await context.sync();
              }

              if (op.replyText !== undefined) {
                if (typeof comment.reply !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationUnsupportedOperationError",
                    message:
                      "This version of Microsoft Word does not support replying to comments via Office.js.",
                  });
                }
                comment.reply(op.replyText);
              }
              if (op.resolveComment === true) {
                comment.resolved = true;
              }
              if (op.replyText !== undefined || op.resolveComment === true) {
                await context.sync();
              }

              opOutcomes.push({
                op: op.op,
                applied: true,
                affectedParagraphs: 1,
                editStrategy,
                ...(surgicalOpCount !== undefined ? { surgicalOpCount } : {}),
                detail: `comment ${op.commentId}${op.resolveComment ? " (resolved)" : ""}`,
              });
              break;
            }

            case "update_table_cells": {
              const table = tableHandles.get(op.tableIndex);
              if (!table) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Table index ${op.tableIndex} is out of bounds.`,
                });
              }
              const diffMode = op.diffMode ?? "auto";
              let affectedCells = 0;
              let surgicalOpCount = 0;

              for (const cellEdit of op.cells) {
                const cell = await resolveTableCellHandle(
                  context,
                  table,
                  op.tableIndex,
                  cellEdit.rowIndex,
                  cellEdit.cellIndex,
                );
                const cellBody = cell.body;
                if (!cellBody) {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationUnsupportedOperationError",
                    message: "Target table cell does not expose a writable body in Office.js.",
                  });
                }
                const format = cellEdit.format ?? "text";
                if (format === "html") {
                  if (typeof cellBody.insertHtml !== "function") {
                    throw new OfficeAdapterError({
                      errorTag: "OfficeAutomationUnsupportedOperationError",
                      message:
                        "This version of Microsoft Word does not support cell.body.insertHtml().",
                    });
                  }
                  cellBody.insertHtml(cellEdit.text, "Replace");
                  await context.sync();
                  affectedCells += 1;
                } else {
                  let existingText = "";
                  if (typeof cellBody.load === "function") {
                    cellBody.load("text");
                    await context.sync();
                    existingText = cellBody.text ?? "";
                  } else {
                    cell.load("value");
                    await context.sync();
                    existingText = cell.value ?? "";
                  }

                  let appliedSurgically = false;
                  if (
                    existingText.trim().length > 0 &&
                    typeof cellBody.search === "function" &&
                    !cellEdit.text.includes("\n")
                  ) {
                    const surgical = await tryApplySurgicalDiffToRange(
                      {
                        insertText: (t, loc) => cellBody.insertText(t, loc),
                        search: (needle, opts) => cellBody.search!(needle, opts),
                      },
                      existingText,
                      cellEdit.text,
                      diffMode,
                      () => context.sync(),
                    );
                    if (surgical.outcome === "noop") {
                      appliedSurgically = true;
                    } else if (surgical.outcome === "surgical") {
                      appliedSurgically = true;
                      affectedCells += 1;
                      surgicalOpCount += surgical.opCount;
                    }
                  }

                  if (!appliedSurgically) {
                    cellBody.insertText(cellEdit.text, "Replace");
                    await context.sync();
                    affectedCells += 1;
                  }
                }
              }

              touchedTableIndices.add(op.tableIndex);
              opOutcomes.push({
                op: op.op,
                applied: true,
                tableIndex: op.tableIndex,
                affectedCells,
                ...(surgicalOpCount > 0 ? { surgicalOpCount } : {}),
              });
              break;
            }

            case "add_table_rows": {
              const table = tableHandles.get(op.tableIndex);
              if (!table) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Table index ${op.tableIndex} is out of bounds.`,
                });
              }
              const irTable = getTableFromIr(initialSnapshot.ir, op.tableIndex);
              const normalized = normalizeWordTableRows(
                op.values,
                irTable && irTable.columnCount > 0 ? irTable.columnCount : undefined,
              );
              if ("error" in normalized) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: normalized.error,
                });
              }
              const loc = op.insertLocation ?? "end";
              if (loc === "before_row" || loc === "after_row") {
                if (!table.rows) {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationUnsupportedOperationError",
                    message: "This version of Word does not support inserting relative to a row.",
                  });
                }
                table.rows.load("items");
                await context.sync();
                const anchorRow = table.rows.items[op.rowIndex!];
                if (!anchorRow || typeof anchorRow.insertRows !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationExecutionError",
                    message: `Row index ${op.rowIndex} cannot be used for ${loc}.`,
                  });
                }
                anchorRow.insertRows(
                  loc === "before_row" ? "Before" : "After",
                  normalized.rows.length,
                  normalized.rows,
                );
              } else {
                if (typeof table.addRows !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationUnsupportedOperationError",
                    message: "This version of Word does not support table.addRows().",
                  });
                }
                table.addRows(
                  loc === "start" ? "Start" : "End",
                  normalized.rows.length,
                  normalized.rows,
                );
              }
              await context.sync();
              touchedTableIndices.add(op.tableIndex);
              opOutcomes.push({
                op: op.op,
                applied: true,
                tableIndex: op.tableIndex,
                affectedRows: normalized.rows.length,
              });
              break;
            }

            case "delete_table_rows": {
              const table = tableHandles.get(op.tableIndex);
              if (!table) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: `Table index ${op.tableIndex} is out of bounds.`,
                });
              }
              const descending = [...new Set(op.rowIndices)].sort((a, b) => b - a);
              if (typeof table.deleteRows === "function") {
                for (const rIdx of descending) {
                  table.deleteRows(rIdx, 1);
                }
              } else if (table.rows) {
                table.rows.load("items");
                await context.sync();
                for (const rIdx of descending) {
                  const row = table.rows.items[rIdx];
                  if (!row || typeof row.delete !== "function") {
                    throw new OfficeAdapterError({
                      errorTag: "OfficeAutomationUnsupportedOperationError",
                      message: "This version of Word does not support deleting table rows.",
                    });
                  }
                  row.delete();
                }
              } else {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationUnsupportedOperationError",
                  message: "This version of Word does not support deleting table rows.",
                });
              }
              await context.sync();
              touchedTableIndices.add(op.tableIndex);
              opOutcomes.push({
                op: op.op,
                applied: true,
                tableIndex: op.tableIndex,
                affectedRows: descending.length,
              });
              break;
            }

            case "insert_table": {
              const normalized = normalizeWordTableRows(op.values);
              if ("error" in normalized) {
                throw new OfficeAdapterError({
                  errorTag: "OfficeAutomationExecutionError",
                  message: normalized.error,
                });
              }
              const loc =
                op.insertLocation ??
                (op.paragraphIndex !== undefined ? "after_paragraph" : "selection");
              let createdTable;
              if (loc === "start_body" || loc === "end_body") {
                if (typeof body.insertTable !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationUnsupportedOperationError",
                    message: "This version of Word does not support body.insertTable().",
                  });
                }
                createdTable = body.insertTable(
                  normalized.rows.length,
                  normalized.columnCount,
                  loc === "start_body" ? "Start" : "End",
                  normalized.rows,
                );
              } else if (loc === "before_paragraph" || loc === "after_paragraph") {
                const anchor = paragraphHandles.get(op.paragraphIndex!);
                if (!anchor || typeof anchor.insertTable !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationExecutionError",
                    message: `Paragraph index ${op.paragraphIndex} cannot be used for insert_table.`,
                  });
                }
                createdTable = anchor.insertTable(
                  normalized.rows.length,
                  normalized.columnCount,
                  loc === "before_paragraph" ? "Before" : "After",
                  normalized.rows,
                );
              } else {
                const selection = context.document.getSelection();
                if (typeof selection.insertTable !== "function") {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationUnsupportedOperationError",
                    message: "This version of Word does not support selection.insertTable().",
                  });
                }
                createdTable = selection.insertTable(
                  normalized.rows.length,
                  normalized.columnCount,
                  "After",
                  normalized.rows,
                );
              }
              if (op.headerRowCount !== undefined) {
                createdTable.headerRowCount = op.headerRowCount;
              }
              if (op.style !== undefined) {
                createdTable.style = op.style;
              }
              await context.sync();
              body.tables.load("items");
              await context.sync();
              const insertedTableIndex = Math.max(0, body.tables.items.length - 1);
              touchedTableIndices.add(insertedTableIndex);
              opOutcomes.push({
                op: op.op,
                applied: true,
                tableIndex: insertedTableIndex,
                affectedRows: normalized.rows.length,
                affectedCells: normalized.rows.length * normalized.columnCount,
              });
              break;
            }

            case "find_replace": {
              const matches = body.search(op.findText, {
                ...(op.matchCase !== undefined ? { matchCase: op.matchCase } : {}),
                ...(op.matchWholeWord !== undefined ? { matchWholeWord: op.matchWholeWord } : {}),
              });
              matches.load("text");
              await context.sync();
              const matchCount = matches.items.length;
              for (const range of matches.items) {
                range.insertText(op.replaceText, "Replace");
              }
              if (matchCount > 0) {
                await context.sync();
              }
              opOutcomes.push({
                op: op.op,
                applied: true,
                matchedCount: matchCount,
                replacedCount: matchCount,
              });
              break;
            }

            case "format_paragraph": {
              let targets: Array<WordParagraph> = [];
              if (op.paragraphIndex !== undefined) {
                const p = paragraphHandles.get(op.paragraphIndex);
                if (!p) {
                  throw new OfficeAdapterError({
                    errorTag: "OfficeAutomationExecutionError",
                    message: `Paragraph index ${op.paragraphIndex} is out of bounds.`,
                  });
                }
                targets = [p];
                touchedParagraphIndices.add(op.paragraphIndex);
              } else {
                const selection = context.document.getSelection();
                selection.paragraphs.load(["text", "style"]);
                await context.sync();
                targets = selection.paragraphs.items;
              }
              for (const p of targets) {
                applyParagraphStyle(p, op.style, op.styleBuiltIn);
                if (op.alignment !== undefined) p.alignment = op.alignment;
                if (op.bold !== undefined) p.font.bold = op.bold;
                if (op.italic !== undefined) p.font.italic = op.italic;
                if (op.fontColor !== undefined) p.font.color = op.fontColor;
              }
              await context.sync();
              opOutcomes.push({
                op: op.op,
                applied: true,
                affectedParagraphs: targets.length,
              });
              break;
            }
          }
        }

        return opOutcomes;
      },
    );

    // Reload IR snapshot after commit so callers immediately receive updated checksum & affectedBlocks.
    const postSnapshot = await loadWordDocumentSnapshot(
      context,
      options.documentUrl ? { documentUrl: options.documentUrl } : undefined,
    );

    const affectedBlockIndices = new Set<number>();
    for (const tIdx of touchedTableIndices) {
      const tbl = getTableFromIr(postSnapshot.ir, tIdx);
      if (tbl) affectedBlockIndices.add(tbl.blockIndex);
    }
    for (const pIdx of touchedParagraphIndices) {
      const owner = postSnapshot.ir.paragraphIndexMap.get(pIdx);
      if (owner) affectedBlockIndices.add(owner.blockIndex);
    }

    const affectedBlocks: Array<WordBlock> = [...affectedBlockIndices]
      .sort((a, b) => a - b)
      .slice(0, MAX_AFFECTED_BLOCKS_RETURNED)
      .map((blockIdx) => {
        const block = postSnapshot.ir.blocks[blockIdx]!;
        return block.kind === "table" && block.rows.length > 50
          ? sliceTableBlockRows(block, { startRow: 0, maxRows: 50 })
          : block;
      });

    return {
      appliedOperations: outcomes.length,
      trackChangesApplied,
      documentChecksum: postSnapshot.ir.documentChecksum,
      results: outcomes,
      ...(affectedBlocks.length > 0 ? { affectedBlocks } : {}),
    };
  };

  type Phase1Result =
    | { readonly kind: "done"; readonly result: WordEditResult }
    | {
        readonly kind: "needs_approval";
        readonly target: string;
        readonly prompt: OfficeApprovalPrompt;
      };

  // Phase 1: Preflight validation & checksum check. If no approval is required, apply
  // immediately in the same Word.run() batch; otherwise exit Word.run() before prompting.
  throwIfOfficeAborted(options.signal);
  const phase1 = await word.run(async (context): Promise<Phase1Result> => {
    const initialSnapshot = await loadWordDocumentSnapshot(
      context,
      options.documentUrl ? { documentUrl: options.documentUrl } : undefined,
    );
    assertChecksumMatches(initialSnapshot.ir, input.expectedChecksum);

    const preflight = await preflightValidateAndCheckApproval(
      context,
      initialSnapshot.ir,
      input.operations,
      {
        ...(options.requiresApproval !== undefined
          ? { forceApproval: options.requiresApproval }
          : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      },
    );

    if (preflight.needsApproval) {
      return {
        kind: "needs_approval",
        target: preflight.target,
        prompt: {
          operation: "word_edit",
          summary: preflight.summary,
          target: preflight.target,
          reason: preflight.reason,
          ...(preflight.previewRows.length > 0 ? { previewRows: preflight.previewRows } : {}),
        },
      };
    }

    const result = await executeMutation(context, initialSnapshot, preflight);
    return { kind: "done", result };
  });

  if (phase1.kind === "done") {
    return phase1.result;
  }

  // Phase 2: Await human approval strictly outside Word.run().
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    phase1.prompt,
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: `User declined Word edit (${phase1.target}).`,
    });
  }

  // Phase 3: Fresh Word.run() — re-verify checksum & resolve fresh handles before mutating.
  return word.run(async (context): Promise<WordEditResult> => {
    const freshSnapshot = await loadWordDocumentSnapshot(
      context,
      options.documentUrl ? { documentUrl: options.documentUrl } : undefined,
    );
    assertChecksumMatches(freshSnapshot.ir, input.expectedChecksum);
    const freshPreflight = await preflightValidateAndCheckApproval(
      context,
      freshSnapshot.ir,
      input.operations,
      {
        ...(options.requiresApproval !== undefined
          ? { forceApproval: options.requiresApproval }
          : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      },
    );
    return executeMutation(context, freshSnapshot, freshPreflight);
  });
}
