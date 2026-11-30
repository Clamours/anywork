import { describe, expect, it } from "@effect/vitest";

import {
  auditExcelSheetDeep,
  buildCompactCellStyleEntry,
  extractFormulaReferences,
  findPostWriteFormulaErrors,
  normalizeColumnFormulaPattern,
  searchExcelSheetMatrix,
  summarizeExcelSelectionPreview,
  traceWorkbookDependencies,
  validateExcelWriteTargetDimensions,
} from "./excelIr.logic.ts";

describe("excelIr.logic", () => {
  it("normalizes relative row references for column formula pattern matching while preserving absolute refs and literals", () => {
    const row2 = normalizeColumnFormulaPattern("=B2*$F$1", 2);
    const row3 = normalizeColumnFormulaPattern("=B3*$F$1", 3);
    const row4Diff = normalizeColumnFormulaPattern("=B4*$F$2", 4);
    expect(row2).toBe(row3);
    expect(row2).not.toBe(row4Diff);
    // String literals containing cell-like tokens stay intact.
    expect(normalizeColumnFormulaPattern('=IF(B2>0,"B2","OK")', 2)).toBe(
      normalizeColumnFormulaPattern('=IF(B3>0,"B2","OK")', 3),
    );
  });

  it("audits error values, hardcoded numbers in formula columns, and inconsistent formulas without flagging total rows", () => {
    const values = [
      ["Item", "Rev", "Margin"],
      ["A", 100, 40],
      ["B", 200, 80],
      ["C", 300, 105],
      ["D", 400, 160],
      ["E", 500, "#DIV/0!"],
      ["Total", 1500, 385],
    ];
    const formulas = [
      ["Item", "Rev", "Margin"],
      ["A", 100, "=B2*0.4"],
      ["B", 200, "=B3*0.4"],
      ["C", 300, "=B4*0.35"], // inconsistent formula
      ["D", 400, 160], // hardcoded number inside formula column
      ["E", 500, "=B6/0"], // error value
      ["Total", "=SUM(B2:B6)", "=SUM(C2:C6)"], // legitimate summary row
    ];

    const audit = auditExcelSheetDeep({
      values,
      formulas,
      startRow: 0,
      startCol: 0,
    });

    expect(audit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ address: "C6", kind: "error_value" }),
        expect.objectContaining({ address: "C5", kind: "hardcoded_in_formula_column" }),
        expect.objectContaining({ address: "C4", kind: "inconsistent_formula" }),
      ]),
    );
    // Total row (C7) must not be flagged as inconsistent_formula.
    expect(
      audit.findings.some((f) => f.address === "C7" && f.kind === "inconsistent_formula"),
    ).toBe(false);
  });

  it("validates write target dimensions: allows 1x1 anchor expansion and rejects mismatched multi-cell ranges", () => {
    expect(
      validateExcelWriteTargetDimensions({
        address: "B2",
        targetRows: 1,
        targetCols: 1,
        matrixRows: 4,
        matrixCols: 3,
      }),
    ).toEqual({ ok: true, needsResize: true });

    expect(
      validateExcelWriteTargetDimensions({
        address: "B2:D5",
        targetRows: 4,
        targetCols: 3,
        matrixRows: 4,
        matrixCols: 3,
      }),
    ).toEqual({ ok: true, needsResize: false });

    const mismatch = validateExcelWriteTargetDimensions({
      address: "B2:E6",
      targetRows: 5,
      targetCols: 4,
      matrixRows: 4,
      matrixCols: 3,
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.message).toContain("4×3");
      expect(mismatch.message).toContain("5×4");
    }
  });

  it("searches workbook values and formulas and detects post-write formula errors", () => {
    const search = searchExcelSheetMatrix({
      sheetName: "Forecast",
      startRow: 0,
      startCol: 0,
      values: [
        ["Metric", "Q1"],
        ["Gross Margin", 0.42],
      ],
      formulas: [
        ["Metric", "Q1"],
        ["Gross Margin", "=SUM(B3:B5)"],
      ],
      displayTexts: [
        ["Metric", "Q1"],
        ["Gross Margin", "42.0%"],
      ],
      query: "sum(",
      matchCase: false,
      searchFormulas: true,
      maxMatches: 10,
    });
    expect(search.truncated).toBe(false);
    expect(search.matches).toEqual([
      {
        sheetName: "Forecast",
        address: "B2",
        value: 0.42,
        formula: "=SUM(B3:B5)",
        displayText: "42.0%",
        headerContext: "Q1",
      },
    ]);

    const postWriteErrors = findPostWriteFormulaErrors({
      startRow: 1,
      startCol: 1,
      values: [
        [10, "#REF!"],
        ["#NAME?", 42],
      ],
      formulas: [
        ["=A2", "=#REF!+1"],
        ["=FOOBAR(A3)", 42],
      ],
    });
    expect(postWriteErrors).toHaveLength(2);
    expect(postWriteErrors.map((e) => e.address)).toEqual(["C2", "B3"]);
  });

  it("summarizes Excel selection previews with header, formula count, and row excerpts", () => {
    const summary = summarizeExcelSelectionPreview({
      rawValues: [
        ["Metric", "Q1", "Q2"],
        ["Revenue", 100, 120],
        ["Margin", 40, 48],
      ],
      rawFormulas: [
        ["Metric", "Q1", "Q2"],
        ["Revenue", 100, 120],
        ["Margin", "=B2*0.4", "=C2*0.4"],
      ],
    });
    expect(summary.headerPreview).toBe("Metric | Q1 | Q2");
    expect(summary.hasFormulas).toBe(true);
    expect(summary.formulaCount).toBe(2);
    expect(summary.preview).toContain("Revenue | 100 | 120");
  });

  it("extracts cross-sheet formula references while ignoring quoted strings and function names", () => {
    const refs = extractFormulaReferences(
      `=SUM('Q4 Forecast'!$B$2:$B$5) + Assumptions!B2 - LOG10(C3) + IF(A1="Z99", 0, 1)`,
      "Summary",
    );
    expect(refs).toEqual([
      expect.objectContaining({ sheetName: "Q4 Forecast", address: "B2:B5" }),
      expect.objectContaining({ sheetName: "Assumptions", address: "B2" }),
      expect.objectContaining({ sheetName: "Summary", address: "C3" }),
      expect.objectContaining({ sheetName: "Summary", address: "A1" }),
    ]);
  });

  it("traces cross-sheet precedents, downstream dependents, and detects circular references", () => {
    const trace = traceWorkbookDependencies({
      sheets: [
        {
          sheetName: "Assumptions",
          startRow: 0,
          startCol: 0,
          values: [
            ["Driver", "Value"],
            ["Growth", 0.2],
          ],
          formulas: [
            ["Driver", "Value"],
            ["Growth", 0.2],
          ],
        },
        {
          sheetName: "Forecast",
          startRow: 0,
          startCol: 0,
          values: [
            ["Base", "Next", "Total"],
            [100, 120, 120],
          ],
          formulas: [
            ["Base", "Next", "Total"],
            [100, "=A2*(1+Assumptions!B2)", "=B2"],
          ],
        },
      ],
      targetSheet: "Forecast",
      targetAddress: "B2",
      direction: "both",
      maxDepth: 2,
      maxNodes: 20,
    });

    expect(trace.targetValue).toBe(120);
    expect(trace.targetFormula).toBe("=A2*(1+Assumptions!B2)");
    expect(trace.precedents.map((p) => `${p.sheetName}!${p.address}`)).toEqual([
      "Forecast!A2",
      "Assumptions!B2",
    ]);
    expect(trace.dependents.map((d) => `${d.sheetName}!${d.address}`)).toEqual(["Forecast!C2"]);
    expect(trace.circularReferences).toEqual([]);

    // Cycle detection (A1 -> B1 -> A1)
    const cyclic = traceWorkbookDependencies({
      sheets: [
        {
          sheetName: "Loop",
          startRow: 0,
          startCol: 0,
          values: [[0, 0]],
          formulas: [["=B1+1", "=A1+1"]],
        },
      ],
      targetSheet: "Loop",
      targetAddress: "A1",
      direction: "precedents",
      maxDepth: 4,
      maxNodes: 20,
    });
    expect(cyclic.circularReferences.length).toBeGreaterThan(0);
  });

  it("builds compact cell style entries by filtering default cells and keeping highlighted/formatted ones", () => {
    expect(
      buildCompactCellStyleEntry({
        address: "A1",
        fillColor: "#FFFFFF",
        fontColor: "#000000",
        bold: false,
        italic: false,
        fontSize: 11,
        horizontalAlignment: "General",
        numberFormat: "General",
      }),
    ).toBeNull();

    expect(
      buildCompactCellStyleEntry({
        address: "B2",
        fillColor: "#ffff00",
        fontColor: "#0000ff",
        bold: true,
        numberFormat: "$#,##0",
      }),
    ).toEqual({
      address: "B2",
      fillColor: "#FFFF00",
      fontColor: "#0000FF",
      bold: true,
      numberFormat: "$#,##0",
    });
  });
});
