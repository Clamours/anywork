import { describe, expect, it, vi } from "@effect/vitest";
import type {
  ExcelEditResult,
  ExcelExecuteScriptResult,
  ExcelReadResult,
  ExcelReviewResult,
} from "@t3tools/contracts";

import { createExcelHostAdapter } from "./excelAdapter.ts";
import { parseA1RangeDimensions } from "./officeChecksum.logic.ts";
import { OfficeAdapterError, type OfficeApprovalPrompt } from "./OfficeHostAdapter.ts";
import type {
  ExcelComment,
  ExcelNamespace,
  ExcelRange,
  ExcelRequestContext,
  ExcelWorksheet,
} from "./officeGlobal.d.ts";

interface FakeCommentState {
  id: string;
  content: string;
  authorName: string;
  resolved: boolean;
  cellAddress: string;
  replies: Array<{ id: string; content: string; authorName: string }>;
}

function makeFakeExcel() {
  const freezeCalls: Array<string> = [];
  const bordersApplied: Record<string, { style: string; color: string; weight?: string }> = {};
  const commentsStore: Array<FakeCommentState> = [];
  let merged = false;
  const state = {
    activeSheetName: "Sheet1",
    sheets: new Map<
      string,
      {
        name: string;
        position: number;
        values: Array<Array<string | number | boolean>>;
        formulas: Array<Array<string | number | boolean>>;
        numberFormat: Array<Array<string>>;
        selectedAddress: string;
        bold: boolean;
        fontName: string;
        fontSize: number;
        wrapText: boolean;
        verticalAlignment: string;
      }
    >([
      [
        "Sheet1",
        {
          name: "Sheet1",
          position: 0,
          values: [
            ["Metric", "Q1", "Q2"],
            ["Revenue", 100, 120],
            ["Margin", 40, "#DIV/0!"],
          ],
          formulas: [
            ["Metric", "Q1", "Q2"],
            ["Revenue", 100, 120],
            ["Margin", "=B2*0.4", "=C2/0"],
          ],
          numberFormat: [
            ["General", "General", "General"],
            ["General", "$#,##0", "$#,##0"],
            ["General", "$#,##0", "$#,##0"],
          ],
          selectedAddress: "Sheet1!A1:C3",
          bold: false,
          fontName: "Calibri",
          fontSize: 11,
          wrapText: false,
          verticalAlignment: "Bottom",
        },
      ],
    ]),
  };

  let activeRunDepth = 0;
  const makeRange = (sheetName: string, address: string): ExcelRange => {
    const sheet = state.sheets.get(sheetName)!;
    const parsed = parseA1RangeDimensions(address);
    const sliceMatrix = <T>(matrix: Array<Array<T>>): Array<Array<T>> => {
      if (!parsed) return matrix;
      return matrix
        .slice(parsed.startRow, parsed.endRow + 1)
        .map((row) => row.slice(parsed.startCol, parsed.endCol + 1));
    };
    const writeMatrix = <T>(matrix: Array<Array<T>>, next: Array<Array<T>>): Array<Array<T>> => {
      if (!parsed) return next;
      const copy = matrix.map((row) => [...row]);
      for (let r = 0; r < next.length; r += 1) {
        const targetRow = copy[parsed.startRow + r];
        if (!targetRow) continue;
        const srcRow = next[r] ?? [];
        for (let c = 0; c < srcRow.length; c += 1) {
          targetRow[parsed.startCol + c] = srcRow[c]!;
        }
      }
      return copy;
    };
    const range: ExcelRange = {
      address: address.includes("!") ? address : `${sheetName}!${address}`,
      rowIndex: parsed?.startRow ?? 0,
      columnIndex: parsed?.startCol ?? 0,
      get rowCount() {
        return parsed?.rows ?? sheet.values.length;
      },
      get columnCount() {
        return parsed?.columns ?? sheet.values[0]?.length ?? 0;
      },
      get values() {
        return sliceMatrix(sheet.values);
      },
      set values(next) {
        sheet.values = writeMatrix(sheet.values, next);
      },
      get formulas() {
        return sliceMatrix(sheet.formulas);
      },
      set formulas(next) {
        sheet.formulas = writeMatrix(sheet.formulas, next);
        // Simulate formula evaluation for error detection tests.
        const evaluated = next.map((row) =>
          row.map((cell) => {
            if (typeof cell === "string" && cell.includes("/0")) return "#DIV/0!";
            if (typeof cell === "string" && cell.includes("#REF!")) return "#REF!";
            return cell;
          }),
        );
        sheet.values = writeMatrix(sheet.values, evaluated);
      },
      get text() {
        return sliceMatrix(sheet.values).map((row) => row.map((v) => String(v)));
      },
      get numberFormat() {
        return sliceMatrix(sheet.numberFormat);
      },
      set numberFormat(next) {
        sheet.numberFormat = writeMatrix(sheet.numberFormat, next);
      },
      isNullObject: false,
      format: {
        font: {
          get name() {
            return sheet.fontName;
          },
          set name(value: string) {
            sheet.fontName = value;
          },
          get size() {
            return sheet.fontSize;
          },
          set size(value: number) {
            sheet.fontSize = value;
          },
          get bold() {
            return sheet.bold;
          },
          set bold(value: boolean) {
            sheet.bold = value;
          },
          italic: false,
          underline: "None",
          color: "#000000",
          load() {
            return this;
          },
        },
        fill: {
          color: "#FFFFFF",
          load() {
            return this;
          },
        },
        borders: {
          getItem(index: string) {
            bordersApplied[index] ??= { style: "None", color: "#000000" };
            return bordersApplied[index]!;
          },
        },
        horizontalAlignment: "General",
        get verticalAlignment() {
          return sheet.verticalAlignment;
        },
        set verticalAlignment(value: string) {
          sheet.verticalAlignment = value;
        },
        get wrapText() {
          return sheet.wrapText;
        },
        set wrapText(value: boolean) {
          sheet.wrapText = value;
        },
        columnWidth: 10,
        rowHeight: 15,
        load() {
          return this;
        },
        autofitColumns: vi.fn(),
        autofitRows: vi.fn(),
      },
      load() {
        return range;
      },
      select() {
        sheet.selectedAddress = range.address;
      },
      getCell(row: number, col: number) {
        const absR = (parsed?.startRow ?? 0) + row;
        const absC = (parsed?.startCol ?? 0) + col;
        const colLetter = String.fromCharCode(65 + absC);
        const cellRange = makeRange(sheetName, `${colLetter}${absR + 1}`);
        // Mark header row bold with dark navy fill for includeFormatting tests.
        if (absR === 0) {
          cellRange.format.font.bold = true;
          cellRange.format.fill.color = "#1E293B";
        }
        return cellRange;
      },
      getResizedRange(deltaRows: number, deltaCols: number) {
        const startR = parsed?.startRow ?? 0;
        const startC = parsed?.startCol ?? 0;
        const endR = (parsed?.endRow ?? 0) + deltaRows;
        const endC = (parsed?.endCol ?? 0) + deltaCols;
        const colLetter = (c: number) => String.fromCharCode(65 + c);
        return makeRange(
          sheetName,
          `${colLetter(startC)}${startR + 1}:${colLetter(endC)}${endR + 1}`,
        );
      },
      merge() {
        merged = true;
      },
      unmerge() {
        merged = false;
      },
      clear() {
        const rows = parsed?.rows ?? 1;
        const cols = parsed?.columns ?? 1;
        const empty = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ""));
        sheet.values = writeMatrix(sheet.values, empty);
        sheet.formulas = writeMatrix(sheet.formulas, empty);
      },
    };
    return range;
  };

  const makeComment = (item: FakeCommentState): ExcelComment => ({
    id: item.id,
    get content() {
      return item.content;
    },
    set content(v: string) {
      item.content = v;
    },
    authorName: item.authorName,
    get resolved() {
      return item.resolved;
    },
    set resolved(v: boolean) {
      item.resolved = v;
    },
    getLocation() {
      return makeRange(state.activeSheetName, item.cellAddress);
    },
    replies: {
      get items() {
        return item.replies.map((r) => ({
          ...r,
          load() {
            return this;
          },
        }));
      },
      load() {
        return this;
      },
      add(content: string) {
        const reply = { id: `reply-${item.replies.length + 1}`, content, authorName: "Agent" };
        item.replies.push(reply);
        return {
          ...reply,
          load() {
            return this;
          },
        };
      },
    },
    delete() {
      const idx = commentsStore.findIndex((c) => c.id === item.id);
      if (idx >= 0) commentsStore.splice(idx, 1);
    },
    load() {
      return this;
    },
  });

  const makeWorksheet = (sheetName: string): ExcelWorksheet => {
    const entry = state.sheets.get(sheetName);
    if (!entry) throw new Error(`Worksheet ${sheetName} not found`);
    const ws: ExcelWorksheet = {
      get name() {
        return entry.name;
      },
      set name(next) {
        state.sheets.delete(entry.name);
        entry.name = next;
        state.sheets.set(next, entry);
      },
      position: entry.position,
      visibility: "Visible",
      tables: {
        items: [],
        load() {
          return this;
        },
        add(address) {
          return {
            name: "Table1",
            getRange: () =>
              makeRange(entry.name, typeof address === "string" ? address : address.address),
            getHeaderRowRange: () => makeRange(entry.name, "A1:C1"),
            delete: vi.fn(),
            load() {
              return this;
            },
          };
        },
        getItem() {
          return {
            name: "Table1",
            getRange: () => makeRange(entry.name, "A1:C3"),
            getHeaderRowRange: () => makeRange(entry.name, "A1:C1"),
            delete: vi.fn(),
            load() {
              return this;
            },
          };
        },
      },
      charts: {
        items: [],
        load() {
          return this;
        },
        add() {
          return {
            name: "Chart1",
            chartType: "ColumnClustered",
            title: { text: "" },
            delete: vi.fn(),
            load() {
              return this;
            },
          };
        },
        getItem() {
          return {
            name: "Chart1",
            chartType: "ColumnClustered",
            title: { text: "" },
            delete: vi.fn(),
            load() {
              return this;
            },
          };
        },
      },
      pivotTables: {
        items:
          entry.name === "Sheet1"
            ? [
                {
                  name: "SalesPivot",
                  layout: {
                    getRange: () => makeRange(entry.name, "E1:G6"),
                  },
                  rowHierarchies: {
                    items: [{ name: "Region" }],
                    load() {
                      return this;
                    },
                  },
                  columnHierarchies: {
                    items: [{ name: "Quarter" }],
                    load() {
                      return this;
                    },
                  },
                  dataHierarchies: {
                    items: [{ name: "Sum of Revenue" }],
                    load() {
                      return this;
                    },
                  },
                  load() {
                    return this;
                  },
                },
              ]
            : [],
        load() {
          return this;
        },
      },
      freezePanes: {
        freezeRows(count: number) {
          freezeCalls.push(`rows:${count}`);
        },
        freezeColumns(count: number) {
          freezeCalls.push(`cols:${count}`);
        },
        unfreeze() {
          freezeCalls.push("unfreeze");
        },
      },
      onSelectionChanged: {
        add() {
          return { remove: vi.fn() };
        },
      },
      load() {
        return ws;
      },
      activate() {
        state.activeSheetName = entry.name;
      },
      delete() {
        state.sheets.delete(entry.name);
      },
      copy() {
        const copyName = `${entry.name} (2)`;
        state.sheets.set(copyName, { ...entry, name: copyName, position: state.sheets.size });
        return makeWorksheet(copyName);
      },
      getRange(address = "A1:C3") {
        return makeRange(entry.name, address);
      },
      getUsedRangeOrNullObject() {
        return makeRange(entry.name, "A1:C3");
      },
    };
    return ws;
  };

  const excel = {
    BorderIndex: { edgeBottom: "EdgeBottom" },
    async run<T>(batch: (context: ExcelRequestContext) => Promise<T>): Promise<T> {
      const context: ExcelRequestContext = {
        workbook: {
          name: "Q3-Model.xlsx",
          worksheets: {
            get items() {
              return [...state.sheets.keys()].map((name) => makeWorksheet(name));
            },
            load() {
              return this;
            },
            getActiveWorksheet() {
              return makeWorksheet(state.activeSheetName);
            },
            getItem(key) {
              return makeWorksheet(key);
            },
            add(name = `Sheet${state.sheets.size + 1}`) {
              state.sheets.set(name, {
                name,
                position: state.sheets.size,
                values: [[""]],
                formulas: [[""]],
                numberFormat: [["General"]],
                selectedAddress: `${name}!A1`,
                bold: false,
                fontName: "Calibri",
                fontSize: 11,
                wrapText: false,
                verticalAlignment: "Bottom",
              });
              return makeWorksheet(name);
            },
          },
          names: {
            items: [
              {
                name: "RevenueCell",
                formula: "=Sheet1!$B$2",
                value: 100,
                load() {
                  return this;
                },
                getRangeOrNullObject: () => makeRange("Sheet1", "B2"),
              },
            ],
            load() {
              return this;
            },
            getItemOrNullObject(name: string) {
              if (name === "RevenueCell") {
                return {
                  name: "RevenueCell",
                  formula: "=Sheet1!$B$2",
                  value: 100,
                  isNullObject: false,
                  load() {
                    return this;
                  },
                  getRangeOrNullObject: () => makeRange("Sheet1", "B2"),
                };
              }
              return {
                name,
                formula: "",
                value: "",
                isNullObject: true,
                load() {
                  return this;
                },
              };
            },
          },
          comments: {
            get items() {
              return commentsStore.map(makeComment);
            },
            load() {
              return this;
            },
            add(addr, content) {
              const cellAddress = typeof addr === "string" ? addr : addr.address;
              const entry: FakeCommentState = {
                id: `comment-${commentsStore.length + 1}`,
                content,
                authorName: "Analyst",
                resolved: false,
                cellAddress,
                replies: [],
              };
              commentsStore.push(entry);
              return makeComment(entry);
            },
            getItem(id: string) {
              const found = commentsStore.find((c) => c.id === id);
              if (!found) throw new Error(`Comment ${id} not found`);
              return makeComment(found);
            },
          },
          load() {
            return this;
          },
          getSelectedRange() {
            return makeRange(
              state.activeSheetName,
              state.sheets.get(state.activeSheetName)!.selectedAddress,
            );
          },
        },
        async sync() {},
      };
      activeRunDepth += 1;
      try {
        return await batch(context);
      } finally {
        activeRunDepth -= 1;
      }
    },
  } as unknown as ExcelNamespace;

  return {
    excel,
    state,
    freezeCalls,
    bordersApplied,
    commentsStore,
    isMerged: () => merged,
    isInsideRun: () => activeRunDepth > 0,
  };
}

describe("createExcelHostAdapter", () => {
  it("reads ranges/outline/search/audit with checksums, rejects mismatched dimensions, and detects post-write formula errors", async () => {
    const { excel } = makeFakeExcel();
    const adapter = createExcelHostAdapter({
      excel,
      office: {
        onReady: async () => ({ host: "Excel", platform: "Mac" }),
        context: { platform: "Mac", document: { url: "file:///tmp/Q3-Model.xlsx" } },
      },
    });

    const outline = (await adapter.executeOperation(
      "excel_read",
      { mode: "outline" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(outline.mode).toBe("outline");
    expect(outline.outline?.sheets[0]?.name).toBe("Sheet1");
    expect(outline.outline?.namedRanges[0]?.name).toBe("RevenueCell");

    const search = (await adapter.executeOperation(
      "excel_read",
      { mode: "search", query: "Revenue" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(search.search?.totalMatches).toBe(1);
    expect(search.search?.matches[0]?.address).toBe("A2");

    const read = (await adapter.executeOperation(
      "excel_read",
      { mode: "range", address: "A1:C3" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(read.range?.sheetName).toBe("Sheet1");
    expect(read.range?.rangeChecksum).toMatch(/^xl_/);
    expect(read.range?.displayTexts?.[0]).toEqual(["Metric", "Q1", "Q2"]);

    // Reject stale checksum before mutating
    await expect(
      adapter.executeOperation(
        "excel_edit",
        {
          expectedChecksum: "xl_stale_checksum",
          operations: [
            {
              op: "write_range",
              address: "A1:C3",
              values: [
                ["a", "b", "c"],
                ["d", 1, 2],
                ["e", 3, 4],
              ],
            },
          ],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toMatchObject({ errorTag: "OfficeAutomationConflictError" });

    // Reject mismatched multi-cell dimensions cleanly
    await expect(
      adapter.executeOperation(
        "excel_edit",
        {
          operations: [{ op: "write_range", address: "A1:D5", values: [[1, 2]] }],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toMatchObject({ errorTag: "OfficeAutomationExecutionError" });

    // Batch write + format with enclosing sub-range checksum verification
    const written = (await adapter.executeOperation(
      "excel_edit",
      {
        expectedChecksum: read.range!.rangeChecksum,
        operations: [
          {
            op: "write_range",
            address: "A1:C3",
            values: [
              ["Metric", "Q1", "Q2"],
              ["Revenue", 110, 130],
              ["Margin", 44, 52],
            ],
          },
          {
            op: "format_range",
            address: "A1:C1",
            fontName: "Inter",
            fontSize: 14,
            bold: true,
            wrapText: true,
            verticalAlignment: "Center",
            borderStyle: "Continuous",
            borderColor: "#1E293B",
            borderWeight: "Thin",
            merge: true,
          },
        ],
      },
      { requestApproval: async () => true },
    )) as ExcelEditResult;
    expect(written.appliedOperations).toBe(2);
    expect(written.rangeChecksum).not.toBe(read.range!.rangeChecksum);

    // Writing a formula that evaluates to #DIV/0! surfaces automatic post-write formulaErrors
    const badFormulaWrite = (await adapter.executeOperation(
      "excel_edit",
      {
        expectedChecksum: written.rangeChecksum,
        operations: [{ op: "write_range", address: "C3", formulas: [["=C2/0"]] }],
      },
      { requestApproval: async () => true },
    )) as ExcelEditResult;
    expect(badFormulaWrite.formulaErrors?.[0]).toMatchObject({
      address: "Sheet1!C3",
      kind: "error_value",
      value: "#DIV/0!",
    });

    // Navigate by namedRange selects B2 cleanly
    const navRes = await adapter.navigate({ namedRange: "RevenueCell" });
    expect(navRes.navigated).toBe(true);
    expect(navRes.selection?.hostApp === "excel" && navRes.selection.address).toContain("B2");
  });

  it("audits formulas, manages comments via excel_review, enforces approval on sheet deletion, and runs approval-gated scripts", async () => {
    const { excel, state, freezeCalls, commentsStore, isInsideRun } = makeFakeExcel();
    const adapter = createExcelHostAdapter({ excel, platformOverride: "macos" });

    const audit = (await adapter.executeOperation(
      "excel_read",
      { mode: "audit" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(audit.audit?.formulaCount).toBe(2);
    expect(audit.audit?.findings[0]).toMatchObject({ address: "C3", kind: "error_value" });

    // Comment review lifecycle: add -> read -> reply -> resolve -> reopen -> delete (with approval)
    const addedComment = (await adapter.executeOperation(
      "excel_review",
      { action: "add_comment", cellAddress: "C3", content: "Fix division by zero" },
      { requestApproval: async () => true },
    )) as ExcelReviewResult;
    expect(addedComment.commentId).toBe("comment-1");

    const replied = (await adapter.executeOperation(
      "excel_review",
      { action: "reply_comment", commentId: "comment-1", content: "Wrapped with IFERROR" },
      { requestApproval: async () => true },
    )) as ExcelReviewResult;
    expect(replied.replyId).toBe("reply-1");

    const resolved = (await adapter.executeOperation(
      "excel_review",
      { action: "resolve_comment", commentId: "comment-1" },
      { requestApproval: async () => true },
    )) as ExcelReviewResult;
    expect(resolved.resolved).toBe(true);

    const commentsRead = (await adapter.executeOperation(
      "excel_read",
      { mode: "comments" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(commentsRead.comments?.totalComments).toBe(1);
    expect(commentsRead.comments?.items[0]?.replies).toHaveLength(1);

    const deleteCommentApproval = vi.fn(async () => {
      expect(isInsideRun()).toBe(false);
      return true;
    });
    await adapter.executeOperation(
      "excel_review",
      { action: "delete_comment", commentId: "comment-1" },
      { requestApproval: deleteCommentApproval },
    );
    expect(deleteCommentApproval).toHaveBeenCalledTimes(1);
    expect(commentsStore).toHaveLength(0);

    // Sheet delete requires approval outside Excel.run() and preserves sheet on rejection
    const rejectApproval = vi.fn(async () => {
      expect(isInsideRun()).toBe(false);
      return false;
    });
    await expect(
      adapter.executeOperation(
        "excel_edit",
        { operations: [{ op: "manage_sheet", action: "delete", sheetName: "Sheet1" }] },
        { requiresApproval: true, requestApproval: rejectApproval },
      ),
    ).rejects.toBeInstanceOf(OfficeAdapterError);
    expect(rejectApproval).toHaveBeenCalledTimes(1);
    expect(state.sheets.has("Sheet1")).toBe(true);

    // Copy + freeze/unfreeze in one batch
    await adapter.executeOperation(
      "excel_edit",
      {
        operations: [
          { op: "manage_sheet", action: "copy", sheetName: "Sheet1", newName: "Backup" },
          {
            op: "manage_sheet",
            action: "freeze",
            sheetName: "Sheet1",
            freezeRows: 1,
            freezeColumns: 1,
          },
          { op: "manage_sheet", action: "unfreeze", sheetName: "Sheet1" },
        ],
      },
      { requestApproval: async () => true },
    );
    expect(state.sheets.has("Backup")).toBe(true);
    expect(freezeCalls).toEqual(["unfreeze", "rows:1", "cols:1", "unfreeze"]);

    // excel_execute_script enforces checksum before approval and always prompts with codePreview
    const read = (await adapter.executeOperation(
      "excel_read",
      { mode: "range", sheetName: "Sheet1", address: "A1:C3" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;

    const prompts: Array<OfficeApprovalPrompt> = [];
    const scriptOut = (await adapter.executeOperation(
      "excel_execute_script",
      {
        summary: "Read active sheet count and test sandbox",
        readOnly: true,
        expectedChecksum: read.range!.rangeChecksum,
        args: { label: "Q4" },
        script: `
          const sheets = context.workbook.worksheets;
          sheets.load("items/name");
          await context.sync();
          return {
            names: sheets.items.map((s) => s.name),
            edge: Excel.BorderIndex.edgeBottom,
            label: args.label,
            windowBlocked: typeof window === "undefined",
          };
        `,
      },
      {
        requestApproval: async (prompt) => {
          expect(isInsideRun()).toBe(false);
          prompts.push(prompt);
          return true;
        },
      },
    )) as ExcelExecuteScriptResult;

    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.codePreview).toContain("context.workbook.worksheets");
    expect(scriptOut.result).toEqual({
      names: ["Sheet1", "Backup"],
      edge: "EdgeBottom",
      label: "Q4",
      windowBlocked: true,
    });

    const skippedApproval = vi.fn(async () => true);
    await expect(
      adapter.executeOperation(
        "excel_execute_script",
        {
          summary: "Stale script",
          expectedChecksum: "xl_unknown_checksum",
          script: "return 1;",
        },
        { requestApproval: skippedApproval },
      ),
    ).rejects.toMatchObject({ errorTag: "OfficeAutomationConflictError" });
    expect(skippedApproval).not.toHaveBeenCalled();
  });

  it("traces cross-sheet dependencies, reads compact cellStyles with includeFormatting, and exposes rich PivotTable summaries in outline", async () => {
    const { excel, state } = makeFakeExcel();
    state.sheets.set("Assumptions", {
      name: "Assumptions",
      position: 1,
      values: [
        ["Driver", "Rate"],
        ["MarginRate", 0.4],
      ],
      formulas: [
        ["Driver", "Rate"],
        ["MarginRate", 0.4],
      ],
      numberFormat: [
        ["General", "General"],
        ["General", "0.0%"],
      ],
      selectedAddress: "Assumptions!B2",
      bold: false,
      fontName: "Calibri",
      fontSize: 11,
      wrapText: false,
      verticalAlignment: "Bottom",
    });
    // Reference Assumptions!B2 from Sheet1!B3
    state.sheets.get("Sheet1")!.formulas[2]![1] = "=B2*Assumptions!B2";

    const adapter = createExcelHostAdapter({ excel, platformOverride: "macos" });

    // Rich PivotTable structure in outline
    const outline = (await adapter.executeOperation(
      "excel_read",
      { mode: "outline" },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(outline.outline?.sheets[0]?.pivotTables).toEqual([
      {
        name: "SalesPivot",
        locationAddress: "E1:G6",
        rowFields: ["Region"],
        columnFields: ["Quarter"],
        dataFields: ["Sum of Revenue"],
      },
    ]);

    // Compact cellStyles via includeFormatting: true
    const formatted = (await adapter.executeOperation(
      "excel_read",
      { mode: "range", address: "A1:C3", includeFormatting: true },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(formatted.range?.cellStyles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ address: "A1", bold: true, fillColor: "#1E293B" }),
        expect.objectContaining({ address: "B2", numberFormat: "$#,##0" }),
      ]),
    );

    // Cross-sheet dependency trace on Sheet1!B3 -> finds Sheet1!B2 and Assumptions!B2
    const trace = (await adapter.executeOperation(
      "excel_read",
      { mode: "trace", sheetName: "Sheet1", address: "B3", traceDirection: "both", traceDepth: 2 },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(trace.trace?.precedents.map((p) => `${p.sheetName}!${p.address}`)).toEqual([
      "Sheet1!B2",
      "Assumptions!B2",
    ]);

    // Downstream trace from Assumptions!B2 -> finds Sheet1!B3!
    const downTrace = (await adapter.executeOperation(
      "excel_read",
      {
        mode: "trace",
        sheetName: "Assumptions",
        address: "B2",
        traceDirection: "dependents",
        traceDepth: 2,
      },
      { requestApproval: async () => true },
    )) as ExcelReadResult;
    expect(downTrace.trace?.dependents).toEqual([
      expect.objectContaining({
        sheetName: "Sheet1",
        address: "B3",
        formula: "=B2*Assumptions!B2",
      }),
    ]);
  });

  it("saves a backed Excel workbook via workbook.save('Save') and rejects unsaved workbooks", async () => {
    const saveBehaviors: Array<string | undefined> = [];
    const excel: ExcelNamespace = {
      async run(batch) {
        const context: ExcelRequestContext = {
          workbook: {
            name: "Model.xlsx",
            worksheets: {} as never,
            names: {} as never,
            load() {
              return this;
            },
            getSelectedRange: () => ({}) as never,
            save(behavior) {
              saveBehaviors.push(behavior);
            },
          },
          async sync() {},
        };
        return batch(context);
      },
    };

    const adapter = createExcelHostAdapter({
      excel,
      office: {
        onReady: async () => ({}),
        context: { document: { url: "/Users/alice/Downloads/Model.xlsx" } },
      },
      platformOverride: "macos",
    });

    const saved = await adapter.executeOperation("save", {}, { requestApproval: async () => true });
    expect(saveBehaviors).toEqual(["Save"]);
    expect(saved).toEqual({
      saved: true,
      hostApp: "excel",
      documentTitle: "Model.xlsx",
      documentUrl: "/Users/alice/Downloads/Model.xlsx",
    });

    const unsavedAdapter = createExcelHostAdapter({
      excel,
      office: { onReady: async () => ({}), context: { document: { url: "" } } },
      platformOverride: "macos",
    });
    await expect(
      unsavedAdapter.executeOperation("save", {}, { requestApproval: async () => true }),
    ).rejects.toThrow("has not been saved to a file location yet");
  });
});
