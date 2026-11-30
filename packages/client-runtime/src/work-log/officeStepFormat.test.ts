import { mFallback } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import { describe, expect, it, vi } from "vite-plus/test";

import { formatOfficeOperationStep, formatOfficeTargetLabel } from "./officeStepFormat.ts";

describe("officeStepFormat", () => {
  it("resolves structured Word, Excel, PowerPoint, and review steps through i18n msg()", () => {
    const resolve = vi.fn((encoded: Parameters<MFunctionType>[0]) => mFallback(encoded));
    const typedResolve = resolve as unknown as MFunctionType;

    expect(
      formatOfficeOperationStep(
        {
          op: "update_table_cells",
          summary: "Updated 4 cells",
          affectedCount: 4,
          targetLabel: "Table 1",
        },
        typedResolve,
      ),
    ).toBe("Updated 4 cells");

    expect(
      formatOfficeOperationStep(
        {
          op: "update_table_cells",
          summary: "Updated 1 cell",
          affectedCount: 1,
          targetLabel: "Table 1",
        },
        typedResolve,
      ),
    ).toBe("Updated 1 cell");

    expect(
      formatOfficeOperationStep(
        {
          op: "replace_paragraph",
          summary: 'Replaced text: "最终结论"',
          textPreview: "最终结论",
          targetLabel: "P12",
        },
        typedResolve,
      ),
    ).toBe('Replaced paragraph: "最终结论"');

    expect(
      formatOfficeOperationStep(
        {
          op: "write_range",
          summary: "Wrote formulas",
          secondaryLabel: "formulas",
          targetLabel: "Sheet1!B2:B10",
        },
        typedResolve,
      ),
    ).toBe("Wrote formulas");

    expect(
      formatOfficeOperationStep(
        {
          op: "insert_rows_columns",
          summary: "Inserted 2 columns",
          affectedCount: 2,
          secondaryLabel: "columns",
        },
        typedResolve,
      ),
    ).toBe("Inserted 2 columns");

    expect(
      formatOfficeOperationStep(
        {
          op: "manage_chart",
          summary: 'add chart "Revenue"',
          secondaryLabel: "add",
          textPreview: "Revenue",
        },
        typedResolve,
      ),
    ).toBe('Added chart "Revenue"');

    expect(
      formatOfficeOperationStep(
        { op: "edit_notes", summary: "Edited speaker notes", targetLabel: "Slide 3" },
        typedResolve,
      ),
    ).toBe("Edited speaker notes");

    expect(
      formatOfficeOperationStep(
        {
          op: "add_comment",
          summary: 'add comment: "请核对出处"',
          textPreview: "请核对出处",
        },
        typedResolve,
      ),
    ).toBe('Added comment: "请核对出处"');

    expect(
      formatOfficeOperationStep(
        { op: "accept_all_changes", summary: "accept all changes" },
        typedResolve,
      ),
    ).toBe("Accepted all tracked changes");

    // Every single one of the 9 steps routed through resolve(msg(...)) rather than returning raw summary.
    expect(resolve).toHaveBeenCalledTimes(9);
  });

  it("localizes legacy steps that predate textPreview/secondaryLabel fields", () => {
    const resolve = vi.fn((encoded: Parameters<MFunctionType>[0]) => mFallback(encoded));
    const typedResolve = resolve as unknown as MFunctionType;

    expect(
      formatOfficeOperationStep(
        { op: "replace_paragraph", summary: 'Replaced text: "旧记录段落"' },
        typedResolve,
      ),
    ).toBe('Replaced paragraph: "旧记录段落"');

    expect(
      formatOfficeOperationStep(
        { op: "insert_paragraph", summary: 'Inserted paragraph: "新增段落"' },
        typedResolve,
      ),
    ).toBe('Inserted paragraph: "新增段落"');

    expect(
      formatOfficeOperationStep(
        { op: "format_paragraph", summary: "Formatted paragraph (Heading 1)" },
        typedResolve,
      ),
    ).toBe("Formatted paragraph (Heading 1)");

    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it("localizes structured target labels while preserving raw spreadsheet coordinates", () => {
    const resolve = vi.fn((encoded: Parameters<MFunctionType>[0]) => mFallback(encoded));
    const typedResolve = resolve as unknown as MFunctionType;

    expect(formatOfficeTargetLabel("Table 1", typedResolve)).toBe("Table 1");
    expect(formatOfficeTargetLabel("Table 2 · Row 4", typedResolve)).toBe("Table 2 · Row 4");
    expect(formatOfficeTargetLabel("P12", typedResolve)).toBe("P12");
    expect(formatOfficeTargetLabel("Slide 3", typedResolve)).toBe("Slide 3");
    expect(formatOfficeTargetLabel("Comment c-9", typedResolve)).toBe("Comment c-9");
    expect(formatOfficeTargetLabel("Blocks #1+", typedResolve)).toBe("Blocks #1+");
    expect(resolve).toHaveBeenCalledTimes(6);

    // Raw spreadsheet ranges bypass translation untouched.
    expect(formatOfficeTargetLabel("Sheet1!A1:D10", typedResolve)).toBe("Sheet1!A1:D10");
    expect(resolve).toHaveBeenCalledTimes(6);
  });
});
