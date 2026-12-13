import { describe, expect, it } from "vite-plus/test";

import {
  detectFileRefTarget,
  parseMarkdownBlocks,
  parseMarkdownInline,
  serializeTableToCsv,
  serializeTableToMarkdown,
  tokenizeCodeBlock,
} from "./markdownParser.logic.ts";

describe("markdownParser.logic", () => {
  it("parses display math, inline math, headings, lists, and code blocks", () => {
    const md = [
      "### Variance Bound",
      "",
      "Given $Y = \\text{adv}_{\\text{rloo}}$, consider:",
      "",
      "$$",
      "\\operatorname{Var}(Y - \\hat{d}_t) < \\operatorname{Var}(Y)",
      "$$",
      "",
      "- [x] Inspect `src/trainer.py:42`",
      "- [ ] Implement Direction A",
      "",
      "```ts",
      "export const x = 1;",
      "```",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "math_display",
      "list",
      "code",
    ]);

    const mathBlock = blocks[2];
    expect(mathBlock?.kind === "math_display" && mathBlock.tex).toBe(
      "\\operatorname{Var}(Y - \\hat{d}_t) < \\operatorname{Var}(Y)",
    );

    const listBlock = blocks[3];
    if (listBlock?.kind === "list") {
      expect(listBlock.items[0]?.checked).toBe(true);
      expect(listBlock.items[1]?.checked).toBe(false);
    }

    const inlineTokens = parseMarkdownInline("Given $Y = 1$ and `src/trainer.py:42`");
    expect(inlineTokens.some((t) => t.kind === "math_inline" && t.tex === "Y = 1")).toBe(true);
    const codeToken = inlineTokens.find((t) => t.kind === "code");
    expect(codeToken?.kind === "code" && codeToken.fileRef).toEqual({
      filePath: "src/trainer.py",
      line: 42,
    });
  });

  it("parses GFM tables and serializes to Markdown and CSV", () => {
    const md = ["| Model | Score |", "| --- | --- |", "| A | 0.82 |", "| B, fast | 0.91 |"].join(
      "\n",
    );

    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    const table = blocks[0];
    expect(table?.kind).toBe("table");
    if (table?.kind === "table") {
      expect(serializeTableToMarkdown(table.headers, table.rows)).toContain("| Model | Score |");
      expect(serializeTableToCsv(table.headers, table.rows)).toContain('"B, fast",0.91');
    }
  });

  it("recognizes file path citations and ignores http links or plain identifiers", () => {
    expect(detectFileRefTarget("apps/server/src/http.ts:120:4")).toEqual({
      filePath: "apps/server/src/http.ts",
      line: 120,
      column: 4,
    });
    expect(detectFileRefTarget("https://anywork.im/docs")).toBeNull();
    expect(detectFileRefTarget("myVariableName")).toBeNull();
  });

  it("handles streaming unclosed fences, LaTeX delimiters, and empty input gracefully", () => {
    expect(parseMarkdownBlocks("")).toEqual([]);
    const streaming = parseMarkdownBlocks(
      "Inline \\(a + b\\)\n\n\\[\n\\sum_{i=1}^n x_i\n\\]\n\n```python\ndef partial():",
    );
    expect(streaming.map((b) => b.kind)).toEqual(["paragraph", "math_display", "code"]);
    if (streaming[0]?.kind === "paragraph") {
      const tokens = parseMarkdownInline(streaming[0].text);
      expect(tokens.some((t) => t.kind === "math_inline" && t.tex === "a + b")).toBe(true);
    }
    if (streaming[2]?.kind === "code") {
      expect(streaming[2].language).toBe("python");
      expect(streaming[2].code).toBe("def partial():");
    }
  });

  it("parses nested inline code and LaTeX math inside bold, escaped dollars, metadata fences, and h5/h6 headings", () => {
    const boldWithCode = parseMarkdownInline(
      "**固定 `w = 1`（仓库默认 `state_baseline_w = 1.0`）：**",
    );
    expect(boldWithCode).toHaveLength(1);
    const bold1 = boldWithCode[0];
    expect(bold1?.kind).toBe("bold");
    if (bold1?.kind === "bold") {
      expect(bold1.children.filter((t) => t.kind === "code").map((t) => t.text)).toEqual([
        "w = 1",
        "state_baseline_w = 1.0",
      ]);
    }

    const boldWithMath = parseMarkdownInline(
      "**使用最优缩放 $w^* = \\text{Cov}(Y, \\hat{d}_t)/\\text{Var}(\\hat{d}_t)$：**",
    );
    expect(boldWithMath).toHaveLength(1);
    const bold2 = boldWithMath[0];
    expect(bold2?.kind).toBe("bold");
    if (bold2?.kind === "bold") {
      expect(
        bold2.children.some(
          (t) =>
            t.kind === "math_inline" &&
            t.tex === "w^* = \\text{Cov}(Y, \\hat{d}_t)/\\text{Var}(\\hat{d}_t)",
        ),
      ).toBe(true);
    }

    const escapedDollars = parseMarkdownInline("Costs \\$5 and \\$10");
    expect(escapedDollars.some((t) => t.kind === "math_inline")).toBe(false);
    expect(escapedDollars.map((t) => (t.kind === "text" ? t.text : "")).join("")).toBe(
      "Costs $5 and $10",
    );

    const blocks = parseMarkdownBlocks(
      '##### Deep Heading\n\n```ts title="demo.ts"\nconst a = 1;\n```',
    );
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "code"]);
    if (blocks[0]?.kind === "heading") {
      expect(blocks[0].level).toBe(5);
    }
    if (blocks[1]?.kind === "code") {
      expect(blocks[1].language).toBe("ts");
      expect(blocks[1].code).toBe("const a = 1;");
    }
  });

  it("tokenizes code blocks into keywords, functions, numbers, strings, types, and comments", () => {
    const tokens = tokenizeCodeBlock(
      'const value: TaxRule = clamp(12, -3, "ok"); // result\n',
      "ts",
    );
    expect(tokens.some((t) => t.kind === "keyword" && t.text === "const")).toBe(true);
    expect(tokens.some((t) => t.kind === "type" && t.text === "TaxRule")).toBe(true);
    expect(tokens.some((t) => t.kind === "fn" && t.text === "clamp")).toBe(true);
    expect(tokens.some((t) => t.kind === "number" && t.text === "12")).toBe(true);
    expect(tokens.some((t) => t.kind === "number" && t.text === "-3")).toBe(true);
    expect(tokens.some((t) => t.kind === "string" && t.text === '"ok"')).toBe(true);
    expect(tokens.some((t) => t.kind === "comment" && t.text === "// result")).toBe(true);
    expect(tokens.map((t) => t.text).join("")).toBe(
      'const value: TaxRule = clamp(12, -3, "ok"); // result\n',
    );
  });
});
