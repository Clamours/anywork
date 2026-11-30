import { describe, expect, it } from "@effect/vitest";

import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  serializeMarkdownTableToCsv,
  serializeMarkdownTableToMarkdown,
} from "./markdownParser.logic.ts";

describe("markdownParser.logic", () => {
  it("parses headings, lists, code fences, and GFM tables into structured blocks", () => {
    const md = [
      "## 审计结果",
      "",
      "| 单元格 | 问题 |",
      "| --- | --- |",
      "| Sheet1!B2 | #DIV/0! |",
      "",
      "- 修复公式 `=IFERROR(A2/B2, 0)`",
      "- 检查 `Sheet1!A1:J1`",
      "",
      "```excel",
      "=SUM(A1:J1)",
      "```",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "table", "list", "code"]);
    const tableBlock = blocks[1];
    expect(tableBlock?.kind).toBe("table");
    if (tableBlock?.kind === "table") {
      expect(tableBlock.headers.map((h) => h.text)).toEqual(["单元格", "问题"]);
      expect(tableBlock.rows.map((r) => r.cells.map((c) => c.text))).toEqual([
        ["Sheet1!B2", "#DIV/0!"],
      ]);
    }
    const codeBlock = blocks[3];
    expect(codeBlock?.kind).toBe("code");
    if (codeBlock?.kind === "code") {
      expect(codeBlock.language).toBe("excel");
      expect(codeBlock.code).toBe("=SUM(A1:J1)");
    }
  });

  it("extracts clickable cell, slide, Word paragraph, and Word table/row citations inline while keeping safe formatting", () => {
    const tokens = parseMarkdownInline(
      "已写入 **10 个数** 到 `Sheet1!A1:J1`，并参考 Slide 3、第 5 页、幻灯片 6、`第 7 张`、Paragraph 2、第 4 段、Table 1 Row 2 和 `表 2 第 3 行`。",
    );
    expect(tokens.some((t) => t.kind === "bold" && t.text === "10 个数")).toBe(true);
    expect(
      tokens.some(
        (t) =>
          t.kind === "citation" && t.target.sheetName === "Sheet1" && t.target.address === "A1:J1",
      ),
    ).toBe(true);
    expect(tokens.some((t) => t.kind === "citation" && t.target.slideIndex === 2)).toBe(true);
    expect(tokens.some((t) => t.kind === "citation" && t.target.slideIndex === 4)).toBe(true);
    expect(tokens.some((t) => t.kind === "citation" && t.target.slideIndex === 5)).toBe(true);
    expect(tokens.some((t) => t.kind === "citation" && t.target.slideIndex === 6)).toBe(true);
    expect(tokens.some((t) => t.kind === "citation" && t.target.paragraphIndex === 1)).toBe(true);
    expect(tokens.some((t) => t.kind === "citation" && t.target.paragraphIndex === 3)).toBe(true);
    expect(
      tokens.some(
        (t) => t.kind === "citation" && t.target.tableIndex === 0 && t.target.rowIndex === 1,
      ),
    ).toBe(true);
    expect(
      tokens.some(
        (t) => t.kind === "citation" && t.target.tableIndex === 1 && t.target.rowIndex === 2,
      ),
    ).toBe(true);
  });

  it("serializes parsed tables to Markdown and escaped CSV", () => {
    const headers = [{ text: "Region" }, { text: "Notes | Q1" }];
    const rows = [
      { cells: [{ text: "North, East" }, { text: 'Says "ok"' }] },
      { cells: [{ text: "West" }, { text: "A|B" }] },
    ];
    expect(serializeMarkdownTableToMarkdown(headers, rows)).toBe(
      [
        "| Region | Notes \\| Q1 |",
        "| --- | --- |",
        '| North, East | Says "ok" |',
        "| West | A\\|B |",
      ].join("\n"),
    );
    expect(serializeMarkdownTableToCsv(headers, rows)).toBe(
      ["Region,Notes | Q1", '"North, East","Says ""ok"""', "West,A|B"].join("\n"),
    );
  });
});
