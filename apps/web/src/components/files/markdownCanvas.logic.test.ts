import { describe, expect, it } from "vite-plus/test";
import {
  countMarkdownTextChars,
  markdownToCanvasHtml,
  normalizeEditableLinkHref,
  splitMarkdownFrontmatter,
  summarizeMarkdownDocument,
  tiptapJsonToMarkdown,
  type TiptapJsonNode,
} from "./markdownCanvas.logic";

describe("markdownCanvas.logic", () => {
  it("splits and preserves YAML frontmatter", () => {
    const input = "---\ntitle: Q3 Plan\nowner: Alex\n---\n\n# Overview\n\nBody text.\n";
    const split = splitMarkdownFrontmatter(input);
    expect(split.frontmatter).toBe("---\ntitle: Q3 Plan\nowner: Alex\n---\n");
    expect(split.body).toBe("\n# Overview\n\nBody text.\n");

    const doc: TiptapJsonNode = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Overview" }] },
        { type: "paragraph", content: [{ type: "text", text: "Updated text." }] },
      ],
    };
    expect(tiptapJsonToMarkdown(doc, split.frontmatter)).toBe(
      "---\ntitle: Q3 Plan\nowner: Alex\n---\n# Overview\n\nUpdated text.\n",
    );
  });

  it("converts headings, inline styles, task lists, and code blocks to canvas HTML", () => {
    const md = [
      "# Weekly Brief",
      "",
      "Ship **bold**, *italic*, ~~strike~~, and `code`.",
      "",
      "- [x] Finalize deck",
      "- [ ] Send report",
      "",
      "> Key takeaway",
      "",
      "```ts",
      "const ok = true;",
      "```",
    ].join("\n");

    const html = markdownToCanvasHtml(md);
    expect(html).toContain("<h1>Weekly Brief</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<s>strike</s>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('data-checked="false"');
    expect(html).toContain("<blockquote><p>Key takeaway</p></blockquote>");
    expect(html).toContain('<pre><code class="language-ts">const ok = true;</code></pre>');
  });

  it("serializes Tiptap JSON nodes back to clean GFM markdown", () => {
    const doc: TiptapJsonNode = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Action Items" }] },
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Review budget" }] }],
            },
            {
              type: "taskItem",
              attrs: { checked: false },
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "Email " },
                    { type: "text", text: "stakeholders", marks: [{ type: "bold" }] },
                  ],
                },
              ],
            },
          ],
        },
        { type: "horizontalRule" },
      ],
    };

    expect(tiptapJsonToMarkdown(doc)).toBe(
      "## Action Items\n\n- [x] Review budget\n- [ ] Email **stakeholders**\n\n---\n",
    );
  });

  it("handles snake_case identifiers, $& in code spans, GFM tables, h5/h6, and strips javascript: URLs", () => {
    const md = [
      "##### Deep Heading",
      "",
      "Preserve my_snake_case_name and `$&` literally, and [safe](https://example.com) vs [bad](javascript:alert(1)).",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| ARR | $1.2M |",
    ].join("\n");

    const html = markdownToCanvasHtml(md);
    expect(html).toContain("<h5>Deep Heading</h5>");
    expect(html).toContain("my_snake_case_name");
    expect(html).not.toContain("<em>snake</em>");
    expect(html).toContain("<code>$&amp;</code>");
    expect(html).toContain('<a href="https://example.com">safe</a>');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<table><thead><tr><th>Metric</th><th>Value</th></tr></thead>");
  });

  it("round-trips inline underline, link+bold/code mark priority, edge whitespace, images, and aligned tables", () => {
    const html = markdownToCanvasHtml(
      "Keep <u>underlined</u> and <script>alert(1)</script> safe.\n\n![Diagram](assets/flow.png)\n\n| Col A | Col B | Col C |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n",
    );
    expect(html).toContain("<u>underlined</u>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('data-markdown-src="assets/flow.png"');
    expect(html).toContain('<th data-align="left">Col A</th>');
    expect(html).toContain('<th data-align="center">Col B</th>');
    expect(html).toContain('<th data-align="right">Col C</th>');

    const doc: TiptapJsonNode = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "note",
              marks: [{ type: "underline" }],
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "docs ",
              marks: [{ type: "link", attrs: { href: "https://example.com" } }, { type: "bold" }],
            },
            {
              type: "text",
              text: "api()",
              marks: [
                { type: "link", attrs: { href: "https://example.com/api" } },
                { type: "code" },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "image",
              attrs: {
                src: "/api/assets/signed-token",
                markdownSrc: "assets/flow.png",
                alt: "Diagram",
              },
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { textAlign: "left" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Col A" }] }],
                },
                {
                  type: "tableHeader",
                  attrs: { textAlign: "center" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Col B" }] }],
                },
                {
                  type: "tableHeader",
                  attrs: { textAlign: "right" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Col C" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "1" }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "2" }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "3" }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(tiptapJsonToMarkdown(doc)).toBe(
      [
        "<u>note</u> [**docs** ](https://example.com)[`api()`](https://example.com/api)",
        "",
        "![Diagram](assets/flow.png)",
        "",
        "| Col A | Col B | Col C |",
        "| :--- | :---: | ---: |",
        "| 1 | 2 | 3 |",
        "",
      ].join("\n"),
    );
  });

  it("counts visible characters, summarizes H1-H3 outline headings, and validates editable link URLs", () => {
    expect(countMarkdownTextChars("傍晚随笔\n\n不需要太多惊天动地的事")).toBe(15);
    expect(countMarkdownTextChars("Hello   world\n")).toBe(10);

    expect(
      summarizeMarkdownDocument(
        "---\ntitle: Notes\n---\n\n# Title\n\n#### Ignored H4\n\n## Section\n\n###   \n\nBody text.\n",
      ),
    ).toEqual({
      totalChars: 30,
      isEmpty: false,
      headings: [
        { index: 0, level: 1, text: "Title" },
        { index: 2, level: 2, text: "Section" },
      ],
    });
    expect(summarizeMarkdownDocument("")).toEqual({
      totalChars: 0,
      isEmpty: true,
      headings: [],
    });

    expect(normalizeEditableLinkHref("www.example.com/docs")).toBe("https://www.example.com/docs");
    expect(normalizeEditableLinkHref("docs/spec.md")).toBe("docs/spec.md");
    expect(normalizeEditableLinkHref("javascript:alert(1)")).toBeNull();
    expect(normalizeEditableLinkHref("//evil.example")).toBeNull();
  });
});
