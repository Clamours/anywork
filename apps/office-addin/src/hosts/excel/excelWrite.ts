import type {
  ExcelEditInput,
  ExcelEditOpOutcome,
  ExcelEditResult,
  ExcelFormulaAuditFinding,
} from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalPreviewRow,
  type OfficeApprovalPrompt,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import {
  EXCEL_BULK_OVERWRITE_APPROVAL_THRESHOLD,
  computeRangeChecksum,
  countNonEmptyOverwrites,
  indexToColumnLetters,
  normalizeExcelMatrix,
  normalizeSheetAndAddress,
  parseA1RangeDimensions,
} from "../officeChecksum.logic.ts";
import type { ExcelNamespace, ExcelRequestContext } from "../officeGlobal.d.ts";
import {
  extractFormulaMatrix,
  findPostWriteFormulaErrors,
  validateExcelWriteTargetDimensions,
  type ExcelReadCache,
} from "./excelIr.logic.ts";
import { resolveExcelWorksheet } from "./excelRead.ts";

const EXCEL_BORDER_EDGES = [
  "EdgeTop",
  "EdgeBottom",
  "EdgeLeft",
  "EdgeRight",
  "InsideHorizontal",
  "InsideVertical",
] as const;

async function verifyExpectedChecksum(input: {
  readonly context: ExcelRequestContext;
  readonly expectedChecksum: string;
  readonly operations: ExcelEditInput["operations"];
  readonly activeSheetName: string;
  readonly cache: ExcelReadCache;
}): Promise<void> {
  const { context, expectedChecksum, operations, activeSheetName, cache } = input;
  const firstWrite = operations.find((op) => op.op === "write_range");

  if (firstWrite && firstWrite.op === "write_range") {
    const matrix = firstWrite.formulas ?? firstWrite.values;
    const normalized = normalizeSheetAndAddress(
      firstWrite.address,
      activeSheetName,
      firstWrite.sheetName,
    );
    const sheet = context.workbook.worksheets.getItem(normalized.sheetName);
    const baseRange = sheet.getRange(normalized.rangeAddress);
    baseRange.load(["address", "rowCount", "columnCount"]);
    await context.sync();
    const expectedRows = matrix?.length ?? baseRange.rowCount;
    const expectedCols = matrix?.[0]?.length ?? baseRange.columnCount;
    const checkRange =
      baseRange.rowCount === 1 &&
      baseRange.columnCount === 1 &&
      (expectedRows > 1 || expectedCols > 1)
        ? baseRange.getResizedRange(expectedRows - 1, expectedCols - 1)
        : baseRange;
    checkRange.load(["address", "values", "formulas"]);
    await context.sync();

    const finalAddr = normalizeSheetAndAddress(checkRange.address, normalized.sheetName);
    const currentChecksum = computeRangeChecksum({
      sheetName: finalAddr.sheetName,
      address: finalAddr.rangeAddress,
      values: normalizeExcelMatrix(checkRange.values),
      formulas: extractFormulaMatrix(checkRange.formulas),
    });
    if (currentChecksum === expectedChecksum) return;
    if (
      cache.matchesSubRange({
        checksum: expectedChecksum,
        sheetName: finalAddr.sheetName,
        rangeAddress: finalAddr.rangeAddress,
        currentChecksum,
      })
    ) {
      return;
    }
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Range ${finalAddr.fullAddress} changed since your last read (expected ${expectedChecksum}, found ${currentChecksum}).`,
      detail: {
        address: finalAddr.fullAddress,
        expectedChecksum,
        actualChecksum: currentChecksum,
      },
    });
  }

  const recorded = cache.get(expectedChecksum);
  if (!recorded) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Checksum ${expectedChecksum} is stale or unknown. Re-read with excel_read before retrying.`,
      detail: { expectedChecksum },
    });
  }
  const sheet = context.workbook.worksheets.getItem(recorded.sheetName);
  const range = sheet.getRange(recorded.rangeAddress);
  range.load(["values", "formulas"]);
  await context.sync();
  const currentChecksum = computeRangeChecksum({
    sheetName: recorded.sheetName,
    address: recorded.rangeAddress,
    values: normalizeExcelMatrix(range.values),
    formulas: extractFormulaMatrix(range.formulas),
  });
  if (currentChecksum !== expectedChecksum) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Range ${recorded.sheetName}!${recorded.rangeAddress} changed since your last read (expected ${expectedChecksum}, found ${currentChecksum}).`,
      detail: {
        address: `${recorded.sheetName}!${recorded.rangeAddress}`,
        expectedChecksum,
        actualChecksum: currentChecksum,
      },
    });
  }
}

export async function executeExcelEdit(
  excel: ExcelNamespace,
  input: ExcelEditInput,
  cache: ExcelReadCache,
  options: {
    readonly requiresApproval?: boolean;
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<ExcelEditResult> {
  const executeMutation = async (context: ExcelRequestContext): Promise<ExcelEditResult> => {
    const results: Array<ExcelEditOpOutcome> = [];
    const formulaErrors: Array<ExcelFormulaAuditFinding> = [];
    let latestChecksum: string | undefined;
    let totalOverwroteNonEmptyCells = 0;

    for (const op of input.operations) {
      const curActive = context.workbook.worksheets.getActiveWorksheet();
      curActive.load("name");
      await context.sync();

      switch (op.op) {
        case "write_range": {
          const matrix = (op.formulas ?? op.values)!;
          const normalized = normalizeSheetAndAddress(op.address, curActive.name, op.sheetName);
          const sheet = context.workbook.worksheets.getItem(normalized.sheetName);
          const baseRange = sheet.getRange(normalized.rangeAddress);
          baseRange.load(["address", "rowCount", "columnCount"]);
          await context.sync();

          const writeRange =
            baseRange.rowCount === matrix.length && baseRange.columnCount === matrix[0]!.length
              ? baseRange
              : baseRange.getResizedRange(
                  matrix.length - baseRange.rowCount,
                  matrix[0]!.length - baseRange.columnCount,
                );
          writeRange.load([
            "address",
            "rowIndex",
            "columnIndex",
            "rowCount",
            "columnCount",
            "values",
          ]);
          await context.sync();

          const existingValues = normalizeExcelMatrix(writeRange.values);
          const finalAddress = normalizeSheetAndAddress(writeRange.address, normalized.sheetName);

          totalOverwroteNonEmptyCells += countNonEmptyOverwrites(
            existingValues,
            normalizeExcelMatrix(matrix),
          );

          if (op.formulas) {
            writeRange.formulas = op.formulas.map((row) =>
              row.map((cell) => (cell === null ? "" : cell)),
            );
          } else if (op.values) {
            writeRange.values = op.values.map((row) =>
              row.map((cell) => (cell === null ? "" : cell)),
            );
          }
          if (op.numberFormats) {
            writeRange.numberFormat = op.numberFormats.map((row) => [...row]);
          }
          await context.sync();

          writeRange.load(["values", "formulas", "rowIndex", "columnIndex"]);
          await context.sync();

          const postValues = normalizeExcelMatrix(writeRange.values);
          const postFormulas = extractFormulaMatrix(writeRange.formulas);
          latestChecksum = computeRangeChecksum({
            sheetName: finalAddress.sheetName,
            address: finalAddress.rangeAddress,
            values: postValues,
            formulas: postFormulas,
          });
          cache.record({
            checksum: latestChecksum,
            sheetName: finalAddress.sheetName,
            rangeAddress: finalAddress.rangeAddress,
            values: postValues,
            formulas: postFormulas,
          });

          const parsed = parseA1RangeDimensions(finalAddress.rangeAddress);
          const newErrors = findPostWriteFormulaErrors({
            startRow:
              typeof writeRange.rowIndex === "number"
                ? writeRange.rowIndex
                : (parsed?.startRow ?? 0),
            startCol:
              typeof writeRange.columnIndex === "number"
                ? writeRange.columnIndex
                : (parsed?.startCol ?? 0),
            values: postValues,
            formulas: postFormulas,
          });
          for (const err of newErrors) {
            formulaErrors.push({
              ...err,
              address: `${finalAddress.sheetName}!${err.address}`,
            });
          }

          results.push({
            op: op.op,
            applied: true,
            sheetName: finalAddress.sheetName,
            address: finalAddress.rangeAddress,
            affectedCells: matrix.length * matrix[0]!.length,
            ...(newErrors.length > 0
              ? { detail: `${newErrors.length} formula error(s) detected` }
              : {}),
          });
          break;
        }

        case "clear_range": {
          const normalized = normalizeSheetAndAddress(op.address, curActive.name, op.sheetName);
          const sheet = context.workbook.worksheets.getItem(normalized.sheetName);
          const range = sheet.getRange(normalized.rangeAddress);
          range.load(["rowCount", "columnCount"]);
          await context.sync();
          const applyTo =
            op.applyTo === "all" ? "All" : op.applyTo === "formats" ? "Formats" : "Contents";
          if (typeof range.clear === "function") {
            range.clear(applyTo);
          } else {
            range.values = Array.from({ length: range.rowCount }, () =>
              Array.from({ length: range.columnCount }, () => ""),
            );
          }
          await context.sync();

          results.push({
            op: op.op,
            applied: true,
            sheetName: normalized.sheetName,
            address: normalized.rangeAddress,
            affectedCells: range.rowCount * range.columnCount,
          });
          break;
        }

        case "format_range": {
          const normalized = normalizeSheetAndAddress(op.address, curActive.name, op.sheetName);
          const sheet = context.workbook.worksheets.getItem(normalized.sheetName);
          const range = sheet.getRange(normalized.rangeAddress);
          range.load(["rowCount", "columnCount"]);
          await context.sync();

          if (op.numberFormat !== undefined) {
            range.numberFormat = Array.from({ length: range.rowCount }, () =>
              Array.from({ length: range.columnCount }, () => op.numberFormat!),
            );
          }
          if (op.fontName !== undefined) range.format.font.name = op.fontName;
          if (op.fontSize !== undefined) range.format.font.size = op.fontSize;
          if (op.bold !== undefined) range.format.font.bold = op.bold;
          if (op.italic !== undefined) range.format.font.italic = op.italic;
          if (op.underline !== undefined) range.format.font.underline = op.underline;
          if (op.fontColor !== undefined) range.format.font.color = op.fontColor;
          if (op.fillColor !== undefined) range.format.fill.color = op.fillColor;
          if (op.horizontalAlignment !== undefined) {
            range.format.horizontalAlignment = op.horizontalAlignment;
          }
          if (op.verticalAlignment !== undefined) {
            range.format.verticalAlignment = op.verticalAlignment;
          }
          if (op.wrapText !== undefined) range.format.wrapText = op.wrapText;
          if (op.columnWidth !== undefined) range.format.columnWidth = op.columnWidth;
          if (op.rowHeight !== undefined) range.format.rowHeight = op.rowHeight;

          if (
            op.borderStyle !== undefined ||
            op.borderColor !== undefined ||
            op.borderWeight !== undefined
          ) {
            if (!range.format.borders?.getItem) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: "This version of Microsoft Excel does not expose range.format.borders.",
              });
            }
            for (const edge of EXCEL_BORDER_EDGES) {
              if (edge === "InsideHorizontal" && range.rowCount <= 1) continue;
              if (edge === "InsideVertical" && range.columnCount <= 1) continue;
              const border = range.format.borders.getItem(edge);
              if (op.borderStyle !== undefined) border.style = op.borderStyle;
              if (op.borderColor !== undefined) border.color = op.borderColor;
              if (op.borderWeight !== undefined) border.weight = op.borderWeight;
            }
          }
          if (op.merge === true) {
            if (typeof range.merge !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: "This version of Microsoft Excel does not expose range.merge().",
              });
            }
            range.merge(false);
          } else if (op.merge === false) {
            if (typeof range.unmerge !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: "This version of Microsoft Excel does not expose range.unmerge().",
              });
            }
            range.unmerge();
          }
          if (op.autoFitColumns) range.format.autofitColumns();
          if (op.autoFitRows) range.format.autofitRows();
          await context.sync();

          results.push({
            op: op.op,
            applied: true,
            sheetName: normalized.sheetName,
            address: normalized.rangeAddress,
            affectedCells: range.rowCount * range.columnCount,
          });
          break;
        }

        case "insert_rows_columns":
        case "delete_rows_columns": {
          const sheet = resolveExcelWorksheet(context, op.sheetName);
          sheet.load("name");
          await context.sync();
          const addr =
            op.dimension === "rows"
              ? `${op.index + 1}:${op.index + op.count}`
              : `${indexToColumnLetters(op.index)}:${indexToColumnLetters(op.index + op.count - 1)}`;
          const target = sheet.getRange(addr);
          if (op.op === "insert_rows_columns") {
            if (typeof target.insert !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: "This Excel version does not support range.insert().",
              });
            }
            target.insert(op.dimension === "rows" ? "Down" : "Right");
          } else {
            if (typeof target.delete !== "function") {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: "This Excel version does not support range.delete().",
              });
            }
            target.delete(op.dimension === "rows" ? "Up" : "Left");
          }
          await context.sync();
          results.push({
            op: op.op,
            applied: true,
            sheetName: sheet.name,
            address: addr,
            detail: `${op.op === "insert_rows_columns" ? "inserted" : "deleted"} ${op.count} ${op.dimension}`,
          });
          break;
        }

        case "sort_range": {
          const normalized = normalizeSheetAndAddress(op.address, curActive.name, op.sheetName);
          const range = context.workbook.worksheets
            .getItem(normalized.sheetName)
            .getRange(normalized.rangeAddress);
          if (!range.sort) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: "This Excel version does not support range.sort.apply().",
            });
          }
          range.sort.apply(
            op.fields.map((f) => ({ key: f.columnIndex, ascending: f.ascending !== false })),
            false,
            op.hasHeaders !== false,
          );
          await context.sync();
          results.push({
            op: op.op,
            applied: true,
            sheetName: normalized.sheetName,
            address: normalized.rangeAddress,
          });
          break;
        }

        case "filter_range": {
          const sheet = resolveExcelWorksheet(context, op.sheetName);
          sheet.load("name");
          await context.sync();
          if (!sheet.autoFilter) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: "This Excel version does not support worksheet.autoFilter.",
            });
          }
          if (op.action === "clear") {
            sheet.autoFilter.remove();
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: sheet.name,
              detail: "cleared filter",
            });
          } else {
            const normalized = normalizeSheetAndAddress(op.address!, sheet.name, op.sheetName);
            const targetSheet = context.workbook.worksheets.getItem(normalized.sheetName);
            const range = targetSheet.getRange(normalized.rangeAddress);
            if (op.columnIndex !== undefined && op.values && op.values.length > 0) {
              targetSheet.autoFilter!.apply(range, op.columnIndex, {
                filterOn: "Values",
                values: [...op.values],
              });
            } else {
              targetSheet.autoFilter!.apply(range);
            }
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: normalized.sheetName,
              address: normalized.rangeAddress,
            });
          }
          break;
        }

        case "conditional_format": {
          const normalized = normalizeSheetAndAddress(op.address, curActive.name, op.sheetName);
          const range = context.workbook.worksheets
            .getItem(normalized.sheetName)
            .getRange(normalized.rangeAddress);
          if (!range.conditionalFormats) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: "This Excel version does not support range.conditionalFormats.",
            });
          }
          if (op.action === "clear") {
            range.conditionalFormats.clearAll();
          } else {
            const ruleType = op.ruleType ?? "cell_value";
            if (ruleType === "color_scale") {
              range.conditionalFormats.add("ColorScale");
            } else if (ruleType === "data_bar") {
              range.conditionalFormats.add("DataBar");
            } else if (ruleType === "custom_formula") {
              const cf = range.conditionalFormats.add("Custom");
              if (cf.custom) {
                cf.custom.rule = { formula: op.formula1 ?? "=TRUE" };
                if (op.fillColor) cf.custom.format.fill.color = op.fillColor;
                if (op.fontColor) cf.custom.format.font.color = op.fontColor;
                if (op.bold !== undefined) cf.custom.format.font.bold = op.bold;
              }
            } else {
              const cf = range.conditionalFormats.add("CellValue");
              if (cf.cellValue) {
                cf.cellValue.rule = {
                  formula1: op.formula1 ?? "0",
                  ...(op.formula2 !== undefined ? { formula2: op.formula2 } : {}),
                  operator: op.operator ?? "GreaterThan",
                };
                if (op.fillColor) cf.cellValue.format.fill.color = op.fillColor;
                if (op.fontColor) cf.cellValue.format.font.color = op.fontColor;
                if (op.bold !== undefined) cf.cellValue.format.font.bold = op.bold;
              }
            }
          }
          await context.sync();
          results.push({
            op: op.op,
            applied: true,
            sheetName: normalized.sheetName,
            address: normalized.rangeAddress,
          });
          break;
        }

        case "data_validation": {
          const normalized = normalizeSheetAndAddress(op.address, curActive.name, op.sheetName);
          const range = context.workbook.worksheets
            .getItem(normalized.sheetName)
            .getRange(normalized.rangeAddress);
          if (!range.dataValidation) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: "This Excel version does not support range.dataValidation.",
            });
          }
          if (op.action === "clear") {
            range.dataValidation.clear();
          } else {
            const ruleType = op.ruleType ?? "list";
            if (ruleType === "list") {
              const source = op.values ? op.values.join(",") : (op.formula1 ?? "");
              range.dataValidation.rule = {
                list: { inCellDropDown: true, source },
              };
            } else if (ruleType === "whole_number" || ruleType === "decimal") {
              const key = ruleType === "whole_number" ? "wholeNumber" : "decimal";
              range.dataValidation.rule = {
                [key]: {
                  formula1: Number(op.formula1 ?? "0"),
                  ...(op.formula2 !== undefined ? { formula2: Number(op.formula2) } : {}),
                  operator: op.operator ?? "GreaterThan",
                },
              };
            } else {
              range.dataValidation.rule = {
                date: {
                  formula1: op.formula1 ?? "2020-01-01",
                  ...(op.formula2 !== undefined ? { formula2: op.formula2 } : {}),
                  operator: op.operator ?? "GreaterThan",
                },
              };
            }
            if (op.errorMessage && range.dataValidation.errorAlert) {
              range.dataValidation.errorAlert.showAlert = true;
              range.dataValidation.errorAlert.message = op.errorMessage;
            }
          }
          await context.sync();
          results.push({
            op: op.op,
            applied: true,
            sheetName: normalized.sheetName,
            address: normalized.rangeAddress,
          });
          break;
        }

        case "manage_sheet": {
          const sheets = context.workbook.worksheets;
          switch (op.action) {
            case "create": {
              const created = sheets.add(op.sheetName);
              created.activate();
              created.load("name");
              await context.sync();
              results.push({
                op: op.op,
                applied: true,
                sheetName: created.name,
                detail: "created",
              });
              break;
            }
            case "rename": {
              const sheet = sheets.getItem(op.sheetName);
              sheet.name = op.newName!;
              await context.sync();
              results.push({
                op: op.op,
                applied: true,
                sheetName: op.newName!,
                detail: `renamed from ${op.sheetName}`,
              });
              break;
            }
            case "activate": {
              const sheet = sheets.getItem(op.sheetName);
              sheet.activate();
              await context.sync();
              results.push({
                op: op.op,
                applied: true,
                sheetName: op.sheetName,
                detail: "activated",
              });
              break;
            }
            case "delete": {
              const sheet = sheets.getItem(op.sheetName);
              sheet.delete();
              await context.sync();
              results.push({
                op: op.op,
                applied: true,
                sheetName: op.sheetName,
                detail: "deleted",
              });
              break;
            }
            case "copy": {
              const sheet = sheets.getItem(op.sheetName);
              const copied = sheet.copy();
              if (op.newName) copied.name = op.newName;
              copied.activate();
              copied.load("name");
              await context.sync();
              results.push({ op: op.op, applied: true, sheetName: copied.name, detail: "copied" });
              break;
            }
            case "freeze": {
              const sheet = sheets.getItem(op.sheetName);
              sheet.freezePanes.unfreeze();
              if ((op.freezeRows ?? 0) > 0) sheet.freezePanes.freezeRows(op.freezeRows!);
              if ((op.freezeColumns ?? 0) > 0) sheet.freezePanes.freezeColumns(op.freezeColumns!);
              await context.sync();
              results.push({
                op: op.op,
                applied: true,
                sheetName: op.sheetName,
                detail: "frozen panes",
              });
              break;
            }
            case "unfreeze": {
              const sheet = sheets.getItem(op.sheetName);
              sheet.freezePanes.unfreeze();
              await context.sync();
              results.push({
                op: op.op,
                applied: true,
                sheetName: op.sheetName,
                detail: "unfrozen panes",
              });
              break;
            }
          }
          break;
        }

        case "manage_table": {
          const sheet = resolveExcelWorksheet(context, op.sheetName);
          sheet.load("name");
          await context.sync();
          if (op.action === "create") {
            const normalized = normalizeSheetAndAddress(
              op.sourceAddress!,
              sheet.name,
              op.sheetName,
            );
            const targetSheet = context.workbook.worksheets.getItem(normalized.sheetName);
            const table = targetSheet.tables.add(normalized.rangeAddress, op.hasHeaders !== false);
            if (op.tableName) table.name = op.tableName;
            table.load("name");
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: normalized.sheetName,
              address: normalized.rangeAddress,
              detail: `created table ${table.name}`,
            });
          } else if (op.action === "add_rows") {
            const table = sheet.tables.getItem(op.tableName!);
            if (!table.rows) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationUnsupportedOperationError",
                message: "This Excel version does not support table.rows.add().",
              });
            }
            const cleanRows = (op.values ?? []).map((row) =>
              row.map((cell) => (cell === null ? "" : cell)),
            );
            table.rows.add(undefined, cleanRows);
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: sheet.name,
              affectedCells: cleanRows.length * (cleanRows[0]?.length ?? 0),
              detail: `added ${cleanRows.length} row(s) to ${op.tableName}`,
            });
          } else {
            const table = sheet.tables.getItem(op.tableName!);
            table.delete();
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: sheet.name,
              detail: `deleted table ${op.tableName}`,
            });
          }
          break;
        }

        case "manage_chart": {
          const sheet = resolveExcelWorksheet(context, op.sheetName);
          sheet.load("name");
          await context.sync();
          if (op.action === "create") {
            const normalized = normalizeSheetAndAddress(
              op.sourceAddress!,
              sheet.name,
              op.sheetName,
            );
            const targetSheet = context.workbook.worksheets.getItem(normalized.sheetName);
            const sourceRange = targetSheet.getRange(normalized.rangeAddress);
            const chart = targetSheet.charts.add(
              op.chartType ?? "ColumnClustered",
              sourceRange,
              "Auto",
            );
            if (op.chartName) chart.name = op.chartName;
            if (op.chartTitle) chart.title.text = op.chartTitle;
            if (op.left !== undefined) chart.left = op.left;
            if (op.top !== undefined) chart.top = op.top;
            if (op.width !== undefined) chart.width = op.width;
            if (op.height !== undefined) chart.height = op.height;
            chart.load("name");
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: normalized.sheetName,
              address: normalized.rangeAddress,
              detail: `created chart ${chart.name}`,
            });
          } else if (op.action === "update") {
            const chart = sheet.charts.getItem(op.chartName!);
            if (op.chartType !== undefined) chart.chartType = op.chartType;
            if (op.chartTitle !== undefined) chart.title.text = op.chartTitle;
            if (op.left !== undefined) chart.left = op.left;
            if (op.top !== undefined) chart.top = op.top;
            if (op.width !== undefined) chart.width = op.width;
            if (op.height !== undefined) chart.height = op.height;
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: sheet.name,
              detail: `updated chart ${op.chartName}`,
            });
          } else {
            const chart = sheet.charts.getItem(op.chartName!);
            chart.delete();
            await context.sync();
            results.push({
              op: op.op,
              applied: true,
              sheetName: sheet.name,
              detail: `deleted chart ${op.chartName}`,
            });
          }
          break;
        }

        case "find_replace": {
          const sheet = resolveExcelWorksheet(context, op.sheetName);
          sheet.load("name");
          await context.sync();
          const targetRange = op.address
            ? sheet.getRange(normalizeSheetAndAddress(op.address, sheet.name).rangeAddress)
            : sheet.getUsedRangeOrNullObject(false);
          targetRange.load(["isNullObject", "address", "values", "formulas"]);
          await context.sync();

          let replacedCount = 0;
          if (!targetRange.isNullObject) {
            if (typeof targetRange.replaceAll === "function") {
              const countRes = targetRange.replaceAll(op.findText, op.replaceText, {
                completeMatch: op.matchEntireCell === true,
                matchCase: op.matchCase === true,
              });
              await context.sync();
              replacedCount = countRes.value;
            } else {
              const prevValues = targetRange.values;
              const nextValues = prevValues.map((row) =>
                row.map((cell) => {
                  if (typeof cell !== "string") return cell;
                  if (op.matchEntireCell) {
                    const eq = op.matchCase
                      ? cell === op.findText
                      : cell.toLowerCase() === op.findText.toLowerCase();
                    if (eq) {
                      replacedCount += 1;
                      return op.replaceText;
                    }
                    return cell;
                  }
                  const re = new RegExp(
                    op.findText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                    op.matchCase ? "g" : "gi",
                  );
                  if (re.test(cell)) {
                    replacedCount += 1;
                    return cell.replace(re, op.replaceText);
                  }
                  return cell;
                }),
              );
              if (replacedCount > 0) {
                targetRange.values = nextValues;
                await context.sync();
              }
            }
          }
          results.push({
            op: op.op,
            applied: true,
            sheetName: sheet.name,
            ...(op.address ? { address: op.address } : {}),
            affectedCells: replacedCount,
            detail: `${replacedCount} cell(s) updated`,
          });
          break;
        }
      }
    }

    const finalActive = context.workbook.worksheets.getActiveWorksheet();
    finalActive.load("name");
    await context.sync();

    return {
      appliedOperations: results.length,
      activeSheetName: finalActive.name,
      overwroteNonEmptyCells: totalOverwroteNonEmptyCells,
      ...(latestChecksum ? { rangeChecksum: latestChecksum } : {}),
      results,
      ...(formulaErrors.length > 0 ? { formulaErrors } : {}),
    };
  };

  type Phase1Result =
    | { readonly kind: "done"; readonly result: ExcelEditResult }
    | {
        readonly kind: "needs_approval";
        readonly targetSummary: string;
        readonly prompt: OfficeApprovalPrompt;
      };

  // Phase 1: Preflight scan & checksum check. If no approval is required, apply immediately
  // inside the same Excel.run(); otherwise exit Excel.run() before prompting the user.
  throwIfOfficeAborted(options.signal);
  const phase1 = await excel.run(async (context): Promise<Phase1Result> => {
    const activeStart = context.workbook.worksheets.getActiveWorksheet();
    activeStart.load("name");
    await context.sync();

    if (input.expectedChecksum) {
      await verifyExpectedChecksum({
        context,
        expectedChecksum: input.expectedChecksum,
        operations: input.operations,
        activeSheetName: activeStart.name,
        cache,
      });
    }

    let estimatedOverwrites = 0;
    let needsApproval = options.requiresApproval === true;
    const approvalReasons: Array<string> = [];
    const previewRows: Array<OfficeApprovalPreviewRow> = [];

    for (const op of input.operations) {
      if (op.op === "write_range") {
        const matrix = op.formulas ?? op.values;
        if (!matrix || matrix.length === 0 || (matrix[0]?.length ?? 0) === 0) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "write_range requires a non-empty values or formulas matrix.",
          });
        }
        const normalized = normalizeSheetAndAddress(op.address, activeStart.name, op.sheetName);
        const sheet = context.workbook.worksheets.getItem(normalized.sheetName);
        const baseRange = sheet.getRange(normalized.rangeAddress);
        baseRange.load(["address", "rowCount", "columnCount"]);
        await context.sync();

        const dimCheck = validateExcelWriteTargetDimensions({
          address: normalized.fullAddress,
          targetRows: baseRange.rowCount,
          targetCols: baseRange.columnCount,
          matrixRows: matrix.length,
          matrixCols: matrix[0]!.length,
        });
        if (!dimCheck.ok) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: dimCheck.message,
          });
        }

        const targetRange = dimCheck.needsResize
          ? baseRange.getResizedRange(
              matrix.length - baseRange.rowCount,
              matrix[0]!.length - baseRange.columnCount,
            )
          : baseRange;
        targetRange.load(["address", "values"]);
        await context.sync();

        const existingValues = normalizeExcelMatrix(targetRange.values);
        const nextValues = normalizeExcelMatrix(matrix);
        const overwrote = countNonEmptyOverwrites(existingValues, nextValues);
        estimatedOverwrites += overwrote;

        const finalAddr = normalizeSheetAndAddress(targetRange.address, normalized.sheetName);
        const parsedStart = parseA1RangeDimensions(finalAddr.rangeAddress);
        for (let r = 0; r < nextValues.length && previewRows.length < 6; r += 1) {
          const nextRow = nextValues[r] ?? [];
          const prevRow = existingValues[r] ?? [];
          for (let c = 0; c < nextRow.length && previewRows.length < 6; c += 1) {
            const beforeVal = prevRow[c] ?? null;
            const afterVal = nextRow[c] ?? null;
            if (beforeVal === afterVal) continue;
            const cellLabel = parsedStart
              ? `${finalAddr.sheetName}!${indexToColumnLetters(parsedStart.startCol + c)}${parsedStart.startRow + r + 1}`
              : `(${r + 1},${c + 1})`;
            previewRows.push({
              label: cellLabel,
              before: beforeVal === null ? "∅" : String(beforeVal),
              after: afterVal === null ? "∅" : String(afterVal),
            });
          }
        }
      } else if (op.op === "manage_sheet" && op.action === "delete") {
        needsApproval = true;
        approvalReasons.push(`Delete worksheet "${op.sheetName}"`);
      } else if (op.op === "delete_rows_columns") {
        needsApproval = true;
        approvalReasons.push(`Delete ${op.count} ${op.dimension} at index ${op.index + 1}`);
      } else if (op.op === "manage_table" && op.action === "delete") {
        needsApproval = true;
        approvalReasons.push(`Delete Excel Table "${op.tableName ?? ""}"`);
      } else if (op.op === "manage_chart" && op.action === "delete") {
        needsApproval = true;
        approvalReasons.push(`Delete Excel Chart "${op.chartName ?? ""}"`);
      }
    }

    if (estimatedOverwrites > EXCEL_BULK_OVERWRITE_APPROVAL_THRESHOLD) {
      needsApproval = true;
      approvalReasons.push(
        `Overwriting ${estimatedOverwrites} non-empty cells exceeds the ${EXCEL_BULK_OVERWRITE_APPROVAL_THRESHOLD}-cell safety threshold`,
      );
    }

    if (needsApproval) {
      const targetSummary = input.operations
        .map((o) => ("address" in o && o.address ? o.address : o.op))
        .slice(0, 3)
        .join(", ");
      return {
        kind: "needs_approval",
        targetSummary,
        prompt: {
          operation: "excel_edit",
          summary: `Apply ${input.operations.length} Excel edit operation${input.operations.length === 1 ? "" : "s"}`,
          target: targetSummary,
          ...(estimatedOverwrites > 0 ? { affectedCells: estimatedOverwrites } : {}),
          reason:
            input.reason ??
            (approvalReasons.join("; ") ||
              "User confirmation is required before applying these workbook changes."),
          ...(previewRows.length > 0 ? { previewRows } : {}),
        },
      };
    }

    const result = await executeMutation(context);
    return { kind: "done", result };
  });

  if (phase1.kind === "done") {
    return phase1.result;
  }

  // Phase 2: Await human approval strictly outside Excel.run().
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    phase1.prompt,
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: `User declined Excel edit (${phase1.targetSummary}).`,
    });
  }

  // Phase 3: Fresh Excel.run() — re-verify checksum (if set) before applying mutations.
  return excel.run(async (context): Promise<ExcelEditResult> => {
    if (input.expectedChecksum) {
      const activeStart = context.workbook.worksheets.getActiveWorksheet();
      activeStart.load("name");
      await context.sync();
      await verifyExpectedChecksum({
        context,
        expectedChecksum: input.expectedChecksum,
        operations: input.operations,
        activeSheetName: activeStart.name,
        cache,
      });
    }
    return executeMutation(context);
  });
}
