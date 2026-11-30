import { describe, expect, it } from "@effect/vitest";

import {
  auditSheetMatrix,
  computeRangeChecksum,
  countNonEmptyOverwrites,
  normalizeSheetAndAddress,
  parseA1RangeDimensions,
  shouldRequireWriteApproval,
} from "./officeChecksum.logic.ts";

describe("officeChecksum.logic", () => {
  it("normalizes quoted and unquoted sheet addresses and parses A1 dimensions", () => {
    expect(normalizeSheetAndAddress("'Q3 P&L'!B2:D5", "Sheet1")).toEqual({
      sheetName: "Q3 P&L",
      rangeAddress: "B2:D5",
      fullAddress: "'Q3 P&L'!B2:D5",
    });
    expect(normalizeSheetAndAddress("A1:C10", "Summary")).toEqual({
      sheetName: "Summary",
      rangeAddress: "A1:C10",
      fullAddress: "Summary!A1:C10",
    });
    expect(parseA1RangeDimensions("Sheet1!$B$2:$D$5")).toEqual({
      startCol: 1,
      startRow: 1,
      endCol: 3,
      endRow: 4,
      rows: 4,
      columns: 3,
      cellCount: 12,
    });
  });

  it("computes deterministic checksums that change on value or formula edits", () => {
    const base = computeRangeChecksum({
      sheetName: "Sheet1",
      address: "A1:B2",
      values: [
        ["Rev", 100],
        ["Cost", 60],
      ],
      formulas: [
        [null, null],
        [null, "=B1*0.6"],
      ],
    });
    const same = computeRangeChecksum({
      sheetName: "Sheet1",
      address: "A1:B2",
      values: [
        ["Rev", 100],
        ["Cost", 60],
      ],
      formulas: [
        [null, null],
        [null, "=B1*0.6"],
      ],
    });
    const mutated = computeRangeChecksum({
      sheetName: "Sheet1",
      address: "A1:B2",
      values: [
        ["Rev", 105],
        ["Cost", 60],
      ],
      formulas: [
        [null, null],
        [null, "=B1*0.6"],
      ],
    });
    expect(base).toBe(same);
    expect(base).not.toBe(mutated);
  });

  it("triggers bulk overwrite approval only above the safety threshold", () => {
    const existing = Array.from({ length: 6 }, (_, r) =>
      Array.from({ length: 5 }, (_, c) => r * 5 + c + 1),
    );
    const next = existing.map((row) => row.map((cell) => cell + 100));
    expect(countNonEmptyOverwrites(existing, next)).toBe(30);
    expect(
      shouldRequireWriteApproval({ existingValues: existing, nextValues: next }).required,
    ).toBe(true);
    expect(
      shouldRequireWriteApproval({
        existingValues: [[1, 2]],
        nextValues: [[3, 4]],
      }).required,
    ).toBe(false);
    expect(
      shouldRequireWriteApproval({
        existingValues: [[null, null]],
        nextValues: [[1, 2]],
        requiresApproval: true,
      }).required,
    ).toBe(true);
  });

  it("audits formula errors and hardcoded overrides inside formula columns", () => {
    const audit = auditSheetMatrix({
      startRow: 1,
      startCol: 1,
      values: [
        [10, 20],
        [12, 24],
        [14, 999],
        [16, "#DIV/0!"],
      ],
      formulas: [
        [null, "=B2*2"],
        [null, "=B3*2"],
        [null, null],
        [null, "=B5/0"],
      ],
      includeHardcodedInFormulaColumns: true,
    });
    expect(audit.formulaCount).toBe(3);
    expect(audit.findings).toEqual([
      {
        address: "C5",
        kind: "error_value",
        value: "#DIV/0!",
        formula: "=B5/0",
        detail: "Cell evaluates to #DIV/0!",
      },
      {
        address: "C4",
        kind: "hardcoded_in_formula_column",
        value: 999,
        formula: null,
        detail: "Hardcoded value 999 in a column where 3/4 numeric cells use formulas.",
      },
    ]);
  });
});
