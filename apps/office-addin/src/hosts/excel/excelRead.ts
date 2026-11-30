import {
  OFFICE_AUTOMATION_MAX_READ_CELLS,
  type ExcelCellStyleEntry,
  type ExcelChartSummary,
  type ExcelCommentInfo,
  type ExcelPivotTableSummary,
  type ExcelRangeSnapshot,
  type ExcelReadInput,
  type ExcelReadResult,
  type ExcelSearchMatch,
  type ExcelSheetSummary,
  type ExcelTableSummary,
  type OfficeSelectionContext,
} from "@t3tools/contracts";

import { OfficeAdapterError, deriveDocumentTitle } from "../OfficeHostAdapter.ts";
import {
  computeRangeChecksum,
  indexToColumnLetters,
  normalizeExcelMatrix,
  normalizeSheetAndAddress,
  parseA1RangeDimensions,
} from "../officeChecksum.logic.ts";
import type {
  ExcelNamespace,
  ExcelRange,
  ExcelRequestContext,
  ExcelWorksheet,
} from "../officeGlobal.d.ts";
import {
  auditExcelSheetDeep,
  buildCompactCellStyleEntry,
  extractDisplayTextMatrix,
  extractFormulaMatrix,
  searchExcelSheetMatrix,
  summarizeExcelSelectionPreview,
  traceWorkbookDependencies,
  type ExcelReadCache,
  type LoadedExcelSheetMatrix,
} from "./excelIr.logic.ts";

const MAX_SELECTION_PREVIEW_ROWS = 6;
const MAX_SELECTION_PREVIEW_COLS = 10;
const MAX_FORMATTING_STYLE_CELLS = 400;

export function resolveExcelWorksheet(
  context: ExcelRequestContext,
  sheetName: string | undefined,
): ExcelWorksheet {
  return sheetName
    ? context.workbook.worksheets.getItem(sheetName)
    : context.workbook.worksheets.getActiveWorksheet();
}

export async function loadExcelSelectionContext(
  context: ExcelRequestContext,
): Promise<Extract<OfficeSelectionContext, { readonly hostApp: "excel" }>> {
  const sheet = context.workbook.worksheets.getActiveWorksheet();
  const range = context.workbook.getSelectedRange();
  sheet.load("name");
  range.load(["address", "rowCount", "columnCount"]);
  await context.sync();

  const normalized = normalizeSheetAndAddress(range.address, sheet.name);
  const previewRows = Math.min(Math.max(1, range.rowCount), MAX_SELECTION_PREVIEW_ROWS);
  const previewCols = Math.min(Math.max(1, range.columnCount), MAX_SELECTION_PREVIEW_COLS);
  const previewRange =
    range.rowCount > previewRows || range.columnCount > previewCols
      ? range.getResizedRange(previewRows - range.rowCount, previewCols - range.columnCount)
      : range;

  let previewMeta: ReturnType<typeof summarizeExcelSelectionPreview> | null = null;
  let hasMergedCells = false;
  try {
    previewRange.load(["values", "formulas", "text"]);
    const mergedAreas =
      typeof previewRange.getMergedAreasOrNullObject === "function"
        ? previewRange.getMergedAreasOrNullObject()
        : null;
    mergedAreas?.load("isNullObject");
    await context.sync();
    previewMeta = summarizeExcelSelectionPreview({
      rawValues: Array.isArray(previewRange.values) ? previewRange.values : [],
      ...(Array.isArray(previewRange.text) ? { rawText: previewRange.text } : {}),
      ...(Array.isArray(previewRange.formulas) ? { rawFormulas: previewRange.formulas } : {}),
    });
    hasMergedCells = mergedAreas !== null && mergedAreas.isNullObject === false;
  } catch {
    // Minimal Excel host or active edit mode may skip preview loads safely.
  }

  return {
    hostApp: "excel",
    sheetName: normalized.sheetName,
    address: normalized.rangeAddress,
    rowCount: range.rowCount,
    columnCount: range.columnCount,
    ...(previewMeta?.preview ? { preview: previewMeta.preview } : {}),
    ...(previewMeta?.headerPreview ? { headerPreview: previewMeta.headerPreview } : {}),
    ...(previewMeta?.hasFormulas
      ? { hasFormulas: true, formulaCount: previewMeta.formulaCount }
      : {}),
    ...(hasMergedCells ? { hasMergedCells: true } : {}),
  };
}

async function loadMergedRangeAddresses(
  context: ExcelRequestContext,
  range: ExcelRange,
  sheetName: string,
): Promise<Array<string>> {
  if (typeof range.getMergedAreasOrNullObject !== "function") return [];
  try {
    const merged = range.getMergedAreasOrNullObject();
    merged.load("isNullObject");
    await context.sync();
    if (merged.isNullObject) return [];
    merged.areas.load("items/address");
    await context.sync();
    return merged.areas.items.map(
      (area) => normalizeSheetAndAddress(area.address, sheetName).rangeAddress,
    );
  } catch {
    return [];
  }
}

async function loadCompactCellStyles(input: {
  readonly context: ExcelRequestContext;
  readonly range: ExcelRange;
  readonly startRow: number;
  readonly startCol: number;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly numberFormats?: ReadonlyArray<ReadonlyArray<string>>;
}): Promise<{
  readonly cellStyles: Array<ExcelCellStyleEntry>;
  readonly truncated: boolean;
}> {
  if (typeof input.range.getCell !== "function") {
    return { cellStyles: [], truncated: false };
  }
  const totalCells = input.rowCount * input.columnCount;
  const truncated = totalCells > MAX_FORMATTING_STYLE_CELLS;
  const maxRows = truncated
    ? Math.max(1, Math.floor(MAX_FORMATTING_STYLE_CELLS / Math.max(1, input.columnCount)))
    : input.rowCount;
  const maxCols = truncated
    ? Math.min(input.columnCount, MAX_FORMATTING_STYLE_CELLS)
    : input.columnCount;

  const cellHandles: Array<{
    readonly r: number;
    readonly c: number;
    readonly cell: ExcelRange;
  }> = [];
  try {
    for (let r = 0; r < maxRows; r += 1) {
      for (let c = 0; c < maxCols; c += 1) {
        const cell = input.range.getCell(r, c);
        cell.format.load?.("horizontalAlignment");
        cell.format.fill.load?.("color");
        cell.format.font.load?.(["bold", "italic", "size", "color"]);
        cellHandles.push({ r, c, cell });
      }
    }
    if (cellHandles.length > 0) {
      await input.context.sync();
    }
  } catch {
    return { cellStyles: [], truncated };
  }

  const cellStyles: Array<ExcelCellStyleEntry> = [];
  for (const { r, c, cell } of cellHandles) {
    const address = `${indexToColumnLetters(input.startCol + c)}${input.startRow + r + 1}`;
    const entry = buildCompactCellStyleEntry({
      address,
      fillColor: cell.format.fill.color,
      fontColor: cell.format.font.color,
      bold: cell.format.font.bold,
      italic: cell.format.font.italic,
      ...(cell.format.font.size !== undefined ? { fontSize: cell.format.font.size } : {}),
      horizontalAlignment: cell.format.horizontalAlignment,
      ...(input.numberFormats?.[r]?.[c] !== undefined
        ? { numberFormat: input.numberFormats[r]![c]! }
        : {}),
    });
    if (entry) {
      cellStyles.push(entry);
    }
  }

  return { cellStyles, truncated };
}

async function readRangeToSnapshot(input: {
  readonly context: ExcelRequestContext;
  readonly range: ExcelRange;
  readonly sheetName: string;
  readonly maxCells: number;
  readonly includeFormulas: boolean;
  readonly includeDisplayText: boolean;
  readonly includeNumberFormats: boolean;
  readonly includeMergedAreas: boolean;
  readonly includeFormatting: boolean;
  readonly tableName?: string;
  readonly cache: ExcelReadCache;
}): Promise<ExcelRangeSnapshot> {
  const { context, range, maxCells } = input;
  range.load(["address", "rowCount", "columnCount"]);
  await context.sync();

  const totalCells = range.rowCount * range.columnCount;
  const truncated = totalCells > maxCells;
  const clampedRows = truncated
    ? Math.max(1, Math.floor(maxCells / Math.max(1, range.columnCount)))
    : range.rowCount;
  const clampedCols = truncated ? Math.min(range.columnCount, maxCells) : range.columnCount;

  const readRange = truncated
    ? range.getResizedRange(clampedRows - range.rowCount, clampedCols - range.columnCount)
    : range;

  const props = [
    "address",
    "rowIndex",
    "columnIndex",
    "rowCount",
    "columnCount",
    "values",
    "formulas",
  ];
  if (input.includeDisplayText) props.push("text");
  if (input.includeNumberFormats || input.includeFormatting) props.push("numberFormat");

  try {
    readRange.load(props);
    await context.sync();
  } catch {
    // Fallback if a minimal test host omits `text` or `numberFormat`.
    readRange.load(["address", "rowCount", "columnCount", "values", "formulas"]);
    await context.sync();
  }

  const values = normalizeExcelMatrix(readRange.values);
  const formulas = extractFormulaMatrix(readRange.formulas);
  const displayTexts = input.includeDisplayText
    ? extractDisplayTextMatrix(readRange.text, values)
    : undefined;
  const normalizedAddress = normalizeSheetAndAddress(readRange.address, input.sheetName);
  const rangeChecksum = computeRangeChecksum({
    sheetName: normalizedAddress.sheetName,
    address: normalizedAddress.rangeAddress,
    values,
    formulas,
  });

  input.cache.record({
    checksum: rangeChecksum,
    sheetName: normalizedAddress.sheetName,
    rangeAddress: normalizedAddress.rangeAddress,
    values,
    formulas,
  });

  const mergedRanges = input.includeMergedAreas
    ? await loadMergedRangeAddresses(context, readRange, normalizedAddress.sheetName)
    : [];

  let cellStyles: Array<ExcelCellStyleEntry> = [];
  let cellStylesTruncated = false;
  if (input.includeFormatting) {
    const parsed = parseA1RangeDimensions(readRange.address);
    const loadedStyles = await loadCompactCellStyles({
      context,
      range: readRange,
      startRow:
        typeof readRange.rowIndex === "number" ? readRange.rowIndex : (parsed?.startRow ?? 0),
      startCol:
        typeof readRange.columnIndex === "number" ? readRange.columnIndex : (parsed?.startCol ?? 0),
      rowCount: readRange.rowCount,
      columnCount: readRange.columnCount,
      ...(Array.isArray(readRange.numberFormat) ? { numberFormats: readRange.numberFormat } : {}),
    });
    cellStyles = loadedStyles.cellStyles;
    cellStylesTruncated = loadedStyles.truncated;
  }

  return {
    sheetName: normalizedAddress.sheetName,
    address: normalizedAddress.rangeAddress,
    rowCount: readRange.rowCount,
    columnCount: readRange.columnCount,
    truncated,
    rangeChecksum,
    values,
    ...(input.includeFormulas ? { formulas } : {}),
    ...(displayTexts ? { displayTexts } : {}),
    ...(input.includeNumberFormats && Array.isArray(readRange.numberFormat)
      ? { numberFormats: readRange.numberFormat }
      : {}),
    ...(mergedRanges.length > 0 ? { mergedRanges } : {}),
    ...(input.includeFormatting ? { cellStyles } : {}),
    ...(cellStylesTruncated ? { cellStylesTruncated: true } : {}),
    ...(input.tableName ? { tableName: input.tableName } : {}),
  };
}

function toIsoDateOrNull(value: Date | string | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function executeExcelRead(
  excel: ExcelNamespace,
  input: ExcelReadInput,
  cache: ExcelReadCache,
  options?: { readonly documentUrl?: string },
): Promise<ExcelReadResult> {
  const mode = input.mode ?? "selection";
  const maxCells = input.maxCells ?? OFFICE_AUTOMATION_MAX_READ_CELLS;
  const includeFormulas = input.includeFormulas !== false;
  const includeDisplayText = input.includeDisplayText !== false;
  const includeNumberFormats = input.includeNumberFormats === true;
  const includeMergedAreas = input.includeMergedAreas !== false;
  const includeFormatting = input.includeFormatting === true;

  return excel.run(async (context): Promise<ExcelReadResult> => {
    context.workbook.load("name");
    const active = context.workbook.worksheets.getActiveWorksheet();
    active.load("name");
    await context.sync();

    const workbookName =
      deriveDocumentTitle(options?.documentUrl, context.workbook.name) ?? "Workbook";
    const selection = await loadExcelSelectionContext(context);

    if (mode === "outline") {
      const sheets = context.workbook.worksheets;
      sheets.load("items/name,items/position,items/visibility");
      const names = context.workbook.names;
      names.load("items/name,items/formula");
      await context.sync();

      const sheetHandles = sheets.items.map((sheet) => {
        const used = sheet.getUsedRangeOrNullObject(true);
        used.load(["isNullObject", "address", "rowCount", "columnCount"]);
        sheet.tables.load("items/name");
        sheet.charts.load("items/name,items/chartType");
        const pivotTables = sheet.pivotTables;
        try {
          pivotTables?.load("items/name");
        } catch {
          // Optional pivotTables support.
        }
        const frozenLoc =
          typeof sheet.freezePanes?.getLocationOrNullObject === "function"
            ? sheet.freezePanes.getLocationOrNullObject()
            : null;
        try {
          frozenLoc?.load(["isNullObject", "rowCount", "columnCount"]);
        } catch {
          // Optional freezePanes inspection.
        }
        return { sheet, used, frozenLoc, pivotTables };
      });
      await context.sync();

      // Load richer table ranges/headers, chart titles, and PivotTable structures in one second batch.
      const tableMetaBySheet = new Map<
        string,
        Array<{
          readonly name: string;
          readonly range: ExcelRange;
          readonly headerRange: ExcelRange | null;
        }>
      >();
      const chartTitleBySheet = new Map<
        string,
        Array<{
          readonly name: string;
          readonly chartType: string;
          readonly titleObj: { readonly text?: string } | null;
        }>
      >();
      const pivotMetaBySheet = new Map<
        string,
        Array<{
          readonly name: string;
          readonly locRange: ExcelRange | null;
          readonly rowHierarchies?: { readonly items: ReadonlyArray<{ readonly name: string }> };
          readonly columnHierarchies?: { readonly items: ReadonlyArray<{ readonly name: string }> };
          readonly dataHierarchies?: { readonly items: ReadonlyArray<{ readonly name: string }> };
        }>
      >();

      let needsDetailSync = false;
      for (const entry of sheetHandles) {
        const tList: Array<{
          readonly name: string;
          readonly range: ExcelRange;
          readonly headerRange: ExcelRange | null;
        }> = [];
        for (const tbl of entry.sheet.tables.items) {
          try {
            const tblRange = tbl.getRange();
            tblRange.load(["address", "rowCount", "columnCount"]);
            const headerRange =
              typeof tbl.getHeaderRowRange === "function" ? tbl.getHeaderRowRange() : null;
            headerRange?.load("values");
            tList.push({ name: tbl.name, range: tblRange, headerRange });
            needsDetailSync = true;
          } catch {
            // Keep minimal table name fallback.
          }
        }
        tableMetaBySheet.set(entry.sheet.name, tList);

        const cList: Array<{
          readonly name: string;
          readonly chartType: string;
          readonly titleObj: { readonly text?: string } | null;
        }> = [];
        for (const chart of entry.sheet.charts.items) {
          try {
            chart.title?.load?.("text");
            needsDetailSync = true;
            cList.push({
              name: chart.name,
              chartType: chart.chartType,
              titleObj: chart.title ?? null,
            });
          } catch {
            cList.push({ name: chart.name, chartType: chart.chartType, titleObj: null });
          }
        }
        chartTitleBySheet.set(entry.sheet.name, cList);

        const pList: Array<{
          readonly name: string;
          readonly locRange: ExcelRange | null;
          readonly rowHierarchies?: { readonly items: ReadonlyArray<{ readonly name: string }> };
          readonly columnHierarchies?: { readonly items: ReadonlyArray<{ readonly name: string }> };
          readonly dataHierarchies?: { readonly items: ReadonlyArray<{ readonly name: string }> };
        }> = [];
        for (const pivot of entry.pivotTables?.items ?? []) {
          try {
            const locRange =
              typeof pivot.layout?.getRange === "function" ? pivot.layout.getRange() : null;
            locRange?.load("address");
            pivot.rowHierarchies?.load("items/name");
            pivot.columnHierarchies?.load("items/name");
            pivot.dataHierarchies?.load("items/name");
            needsDetailSync = true;
            pList.push({
              name: pivot.name,
              locRange,
              ...(pivot.rowHierarchies ? { rowHierarchies: pivot.rowHierarchies } : {}),
              ...(pivot.columnHierarchies ? { columnHierarchies: pivot.columnHierarchies } : {}),
              ...(pivot.dataHierarchies ? { dataHierarchies: pivot.dataHierarchies } : {}),
            });
          } catch {
            pList.push({ name: pivot.name, locRange: null });
          }
        }
        pivotMetaBySheet.set(entry.sheet.name, pList);
      }
      if (needsDetailSync) {
        try {
          await context.sync();
        } catch {
          // Gracefully degrade if minimal host omits nested loads.
        }
      }

      const sheetSummaries: Array<ExcelSheetSummary> = sheetHandles.map(
        ({ sheet, used, frozenLoc, pivotTables }) => {
          const tableDetails = tableMetaBySheet.get(sheet.name) ?? [];
          const tables: Array<ExcelTableSummary> =
            tableDetails.length > 0
              ? tableDetails.map((t) => {
                  const headers =
                    t.headerRange && Array.isArray(t.headerRange.values?.[0])
                      ? t.headerRange.values[0].map((v) => String(v ?? "").trim())
                      : undefined;
                  return {
                    name: t.name,
                    ...(typeof t.range.address === "string"
                      ? {
                          address: normalizeSheetAndAddress(t.range.address, sheet.name)
                            .rangeAddress,
                        }
                      : {}),
                    ...(typeof t.range.rowCount === "number" ? { rowCount: t.range.rowCount } : {}),
                    ...(typeof t.range.columnCount === "number"
                      ? { columnCount: t.range.columnCount }
                      : {}),
                    ...(headers && headers.length > 0 ? { headers } : {}),
                  };
                })
              : sheet.tables.items.map((t) => ({ name: t.name }));

          const chartDetails = chartTitleBySheet.get(sheet.name) ?? [];
          const charts: Array<ExcelChartSummary> =
            chartDetails.length > 0
              ? chartDetails.map((c) => ({
                  name: c.name,
                  ...(c.chartType ? { chartType: c.chartType } : {}),
                  ...(c.titleObj && typeof c.titleObj.text === "string"
                    ? { title: c.titleObj.text || null }
                    : {}),
                }))
              : sheet.charts.items.map((c) => ({
                  name: c.name,
                  ...(c.chartType ? { chartType: c.chartType } : {}),
                }));

          const pivotDetails = pivotMetaBySheet.get(sheet.name) ?? [];
          const pivotSummaries: Array<ExcelPivotTableSummary> =
            pivotDetails.length > 0
              ? pivotDetails.map((p) => {
                  const rowFields = p.rowHierarchies?.items?.map((h) => h.name) ?? [];
                  const columnFields = p.columnHierarchies?.items?.map((h) => h.name) ?? [];
                  const dataFields = p.dataHierarchies?.items?.map((h) => h.name) ?? [];
                  const locAddr =
                    p.locRange && typeof p.locRange.address === "string"
                      ? normalizeSheetAndAddress(p.locRange.address, sheet.name).rangeAddress
                      : undefined;
                  return {
                    name: p.name,
                    ...(locAddr ? { locationAddress: locAddr } : {}),
                    ...(rowFields.length > 0 ? { rowFields } : {}),
                    ...(columnFields.length > 0 ? { columnFields } : {}),
                    ...(dataFields.length > 0 ? { dataFields } : {}),
                  };
                })
              : (pivotTables?.items?.map((p) => ({ name: p.name })) ?? []);
          const pivotNames = pivotSummaries.map((p) => p.name);
          const frozenRows =
            frozenLoc && frozenLoc.isNullObject === false && typeof frozenLoc.rowCount === "number"
              ? frozenLoc.rowCount
              : undefined;
          const frozenColumns =
            frozenLoc &&
            frozenLoc.isNullObject === false &&
            typeof frozenLoc.columnCount === "number"
              ? frozenLoc.columnCount
              : undefined;

          return {
            id: `${sheet.position}:${sheet.name}`,
            name: sheet.name,
            position: sheet.position,
            visibility: sheet.visibility,
            usedRangeAddress: used.isNullObject
              ? null
              : normalizeSheetAndAddress(used.address, sheet.name).rangeAddress,
            rowCount: used.isNullObject ? 0 : used.rowCount,
            columnCount: used.isNullObject ? 0 : used.columnCount,
            ...(frozenRows !== undefined && frozenRows > 0 ? { frozenRows } : {}),
            ...(frozenColumns !== undefined && frozenColumns > 0 ? { frozenColumns } : {}),
            tables,
            charts,
            ...(pivotNames.length > 0 ? { pivotTableNames: pivotNames } : {}),
            ...(pivotSummaries.length > 0 ? { pivotTables: pivotSummaries } : {}),
          };
        },
      );

      return {
        mode: "outline",
        workbookName,
        activeSheetName: active.name,
        selection,
        outline: {
          sheets: sheetSummaries,
          namedRanges: names.items.map((item) => ({
            name: item.name,
            formula: typeof item.formula === "string" ? item.formula : null,
            comment: null,
          })),
        },
      };
    }

    if (mode === "trace") {
      const normalizedTarget = input.address
        ? normalizeSheetAndAddress(input.address, active.name, input.sheetName)
        : {
            sheetName: input.sheetName ?? selection.sheetName,
            rangeAddress: selection.address,
          };

      context.workbook.worksheets.load("items/name");
      await context.sync();

      const loadedSheets: Array<LoadedExcelSheetMatrix> = [];
      const scanAll = input.allSheets !== false;
      const targetSheets = scanAll
        ? context.workbook.worksheets.items
        : [resolveExcelWorksheet(context, normalizedTarget.sheetName)];

      for (const sheet of targetSheets) {
        const used = sheet.getUsedRangeOrNullObject(false);
        used.load([
          "isNullObject",
          "address",
          "rowIndex",
          "columnIndex",
          "rowCount",
          "columnCount",
        ]);
        await context.sync();
        if (used.isNullObject) continue;

        const scanRows =
          used.rowCount * used.columnCount > maxCells
            ? Math.max(1, Math.floor(maxCells / Math.max(1, used.columnCount)))
            : used.rowCount;
        const scanRange =
          scanRows < used.rowCount ? used.getResizedRange(scanRows - used.rowCount, 0) : used;
        scanRange.load(["values", "formulas"]);
        await context.sync();

        const parsed = parseA1RangeDimensions(used.address);
        loadedSheets.push({
          sheetName: sheet.name,
          startRow: typeof used.rowIndex === "number" ? used.rowIndex : (parsed?.startRow ?? 0),
          startCol:
            typeof used.columnIndex === "number" ? used.columnIndex : (parsed?.startCol ?? 0),
          values: normalizeExcelMatrix(scanRange.values),
          formulas: extractFormulaMatrix(scanRange.formulas),
        });
      }

      const trace = traceWorkbookDependencies({
        sheets: loadedSheets,
        targetSheet: normalizedTarget.sheetName,
        targetAddress: normalizedTarget.rangeAddress,
        direction: input.traceDirection ?? "both",
        maxDepth: input.traceDepth ?? 2,
        maxNodes: input.maxResults ?? 60,
      });

      return {
        mode: "trace",
        workbookName,
        activeSheetName: active.name,
        selection,
        trace,
      };
    }

    if (mode === "search") {
      if (!input.query) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: "`query` is required when `excel_read` uses `mode: 'search'`.",
        });
      }
      const matchCase = input.matchCase === true;
      const searchFormulas = input.searchFormulas !== false;
      const maxResults = input.maxResults ?? 40;
      const scanAll = input.allSheets !== false && !input.sheetName;

      let targetSheets: Array<ExcelWorksheet>;
      if (scanAll) {
        context.workbook.worksheets.load("items/name");
        await context.sync();
        targetSheets = context.workbook.worksheets.items;
      } else {
        const sheet = resolveExcelWorksheet(context, input.sheetName);
        sheet.load("name");
        await context.sync();
        targetSheets = [sheet];
      }

      const allMatches: Array<ExcelSearchMatch> = [];
      let truncated = false;

      for (const sheet of targetSheets) {
        if (allMatches.length >= maxResults) {
          truncated = true;
          break;
        }
        const used = sheet.getUsedRangeOrNullObject(false);
        used.load([
          "isNullObject",
          "address",
          "rowIndex",
          "columnIndex",
          "rowCount",
          "columnCount",
        ]);
        await context.sync();
        if (used.isNullObject) continue;

        const scanRows =
          used.rowCount * used.columnCount > maxCells
            ? Math.max(1, Math.floor(maxCells / Math.max(1, used.columnCount)))
            : used.rowCount;
        const scanRange =
          scanRows < used.rowCount ? used.getResizedRange(scanRows - used.rowCount, 0) : used;
        try {
          scanRange.load(["values", "formulas", "text"]);
          await context.sync();
        } catch {
          scanRange.load(["values", "formulas"]);
          await context.sync();
        }

        const values = normalizeExcelMatrix(scanRange.values);
        const formulas = extractFormulaMatrix(scanRange.formulas);
        const displayTexts = extractDisplayTextMatrix(scanRange.text, values);
        const parsed = parseA1RangeDimensions(used.address);
        const found = searchExcelSheetMatrix({
          sheetName: sheet.name,
          startRow: typeof used.rowIndex === "number" ? used.rowIndex : (parsed?.startRow ?? 0),
          startCol:
            typeof used.columnIndex === "number" ? used.columnIndex : (parsed?.startCol ?? 0),
          values,
          formulas,
          displayTexts,
          query: input.query,
          matchCase,
          searchFormulas,
          maxMatches: maxResults - allMatches.length,
        });
        allMatches.push(...found.matches);
        if (found.truncated) {
          truncated = true;
          break;
        }
      }

      return {
        mode: "search",
        workbookName,
        activeSheetName: active.name,
        selection,
        search: {
          query: input.query,
          totalMatches: allMatches.length,
          truncated,
          matches: allMatches,
        },
      };
    }

    if (mode === "audit") {
      const sheet = resolveExcelWorksheet(context, input.sheetName);
      sheet.load("name");
      await context.sync();

      const range = input.address
        ? sheet.getRange(normalizeSheetAndAddress(input.address, sheet.name).rangeAddress)
        : sheet.getUsedRangeOrNullObject(false);
      range.load([
        "isNullObject",
        "address",
        "rowIndex",
        "columnIndex",
        "rowCount",
        "columnCount",
        "values",
        "formulas",
      ]);
      await context.sync();

      if (range.isNullObject) {
        return {
          mode: "audit",
          workbookName,
          activeSheetName: active.name,
          selection,
          audit: {
            sheetName: sheet.name,
            scannedAddress: "",
            scannedCells: 0,
            formulaCount: 0,
            findings: [],
            truncated: false,
          },
        };
      }

      const parsed = parseA1RangeDimensions(range.address);
      const audit = auditExcelSheetDeep({
        startRow: typeof range.rowIndex === "number" ? range.rowIndex : (parsed?.startRow ?? 0),
        startCol:
          typeof range.columnIndex === "number" ? range.columnIndex : (parsed?.startCol ?? 0),
        values: normalizeExcelMatrix(range.values),
        formulas: extractFormulaMatrix(range.formulas),
        includeHardcodedInFormulaColumns: true,
        includeInconsistentFormulas: true,
      });
      const normalized = normalizeSheetAndAddress(range.address, sheet.name);
      return {
        mode: "audit",
        workbookName,
        activeSheetName: active.name,
        selection,
        audit: {
          sheetName: sheet.name,
          scannedAddress: normalized.rangeAddress,
          scannedCells: range.rowCount * range.columnCount,
          formulaCount: audit.formulaCount,
          findings: audit.findings,
          truncated: false,
        },
      };
    }

    if (mode === "comments") {
      const includeResolved = input.includeResolvedComments !== false;
      const maxResults = input.maxResults ?? 50;
      const collection =
        input.sheetName && !input.allSheets
          ? (context.workbook.worksheets.getItem(input.sheetName).comments ??
            context.workbook.comments)
          : context.workbook.comments;

      if (!collection || typeof collection.load !== "function") {
        return {
          mode: "comments",
          workbookName,
          activeSheetName: active.name,
          selection,
          comments: { supported: false, totalComments: 0, truncated: false, items: [] },
        };
      }

      collection.load(
        "items/id,items/authorName,items/authorEmail,items/creationDate,items/resolved,items/content",
      );
      await context.sync();

      const rawComments = collection.items ?? [];
      const loadedMeta = rawComments.map((cmt) => {
        const loc = typeof cmt.getLocation === "function" ? cmt.getLocation() : null;
        loc?.load("address");
        cmt.replies?.load?.(
          "items/id,items/authorName,items/authorEmail,items/creationDate,items/content",
        );
        return { cmt, loc };
      });
      if (loadedMeta.length > 0) {
        try {
          await context.sync();
        } catch {
          // Optional location/replies fields may not be supported on older Excel builds.
        }
      }

      const items: Array<ExcelCommentInfo> = [];
      let truncated = false;
      for (const { cmt, loc } of loadedMeta) {
        const resolved = cmt.resolved === true;
        if (!includeResolved && resolved) continue;
        const normalizedLoc = loc?.address
          ? normalizeSheetAndAddress(loc.address, input.sheetName ?? active.name)
          : { sheetName: input.sheetName ?? active.name, rangeAddress: "" };
        if (input.sheetName && normalizedLoc.sheetName !== input.sheetName) continue;
        if (items.length >= maxResults) {
          truncated = true;
          break;
        }
        items.push({
          id: cmt.id,
          sheetName: normalizedLoc.sheetName,
          cellAddress: normalizedLoc.rangeAddress,
          authorName: cmt.authorName ?? "Unknown",
          authorEmail: cmt.authorEmail ?? null,
          creationDate: toIsoDateOrNull(cmt.creationDate),
          resolved,
          content: cmt.content ?? "",
          replies: (cmt.replies?.items ?? []).map((r) => ({
            id: r.id,
            authorName: r.authorName ?? "Unknown",
            authorEmail: r.authorEmail ?? null,
            creationDate: toIsoDateOrNull(r.creationDate),
            content: r.content ?? "",
          })),
        });
      }

      return {
        mode: "comments",
        workbookName,
        activeSheetName: active.name,
        selection,
        comments: {
          supported: true,
          totalComments: items.length,
          truncated,
          items,
        },
      };
    }

    // mode === "selection" | "range"
    let targetSheet: ExcelWorksheet;
    let targetRange: ExcelRange;
    let resolvedTableName: string | undefined;

    if (mode === "range" && input.tableName) {
      const sheet = resolveExcelWorksheet(context, input.sheetName);
      sheet.load("name");
      const tbl = sheet.tables.getItem(input.tableName);
      targetRange = tbl.getRange();
      targetSheet = sheet;
      resolvedTableName = input.tableName;
      await context.sync();
    } else if (input.address) {
      const normalized = normalizeSheetAndAddress(input.address, active.name, input.sheetName);
      targetSheet = context.workbook.worksheets.getItem(normalized.sheetName);
      targetSheet.load("name");
      targetRange = targetSheet.getRange(normalized.rangeAddress);
      await context.sync();
    } else if (mode === "range") {
      targetSheet = resolveExcelWorksheet(context, input.sheetName);
      targetSheet.load("name");
      const used = targetSheet.getUsedRangeOrNullObject(false);
      used.load("isNullObject");
      await context.sync();
      targetRange = used.isNullObject ? targetSheet.getRange("A1") : used;
    } else {
      targetSheet = active;
      targetRange = context.workbook.getSelectedRange();
    }

    const snapshot = await readRangeToSnapshot({
      context,
      range: targetRange,
      sheetName: targetSheet.name,
      maxCells,
      includeFormulas,
      includeDisplayText,
      includeNumberFormats,
      includeMergedAreas,
      includeFormatting,
      ...(resolvedTableName ? { tableName: resolvedTableName } : {}),
      cache,
    });

    return {
      mode,
      workbookName,
      activeSheetName: active.name,
      selection,
      range: snapshot,
    };
  });
}
