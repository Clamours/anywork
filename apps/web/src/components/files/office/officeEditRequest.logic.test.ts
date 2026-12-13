import { describe, expect, it } from "vite-plus/test";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import {
  reviewCommentContextRecord,
  reviewCommentContextReference,
} from "~/lib/composerContextRecords";
import { formatInlineContextReference } from "~/lib/composerContextReferences";

import {
  buildDocxGroundingContext,
  buildOfficeBatchPayload,
  buildPdfGroundingContext,
  buildPptxGroundingContext,
  buildXlsxGroundingContext,
  describeDocxStory,
  type OfficeStagedEditRequest,
} from "./officeEditRequest.logic";

describe("describeDocxStory", () => {
  it("distinguishes document body, table cells, headers, and footers", () => {
    expect(describeDocxStory("body").code).toBe("body");
    expect(describeDocxStory("table:0:1:2").code).toBe("table");
    expect(describeDocxStory("header:default").code).toBe("header");
    expect(describeDocxStory("footer:first").code).toBe("footer");
  });
});

describe("buildDocxGroundingContext", () => {
  it("marks the exact selected span inside its enclosing paragraph without redundant boilerplate", () => {
    const result = buildDocxGroundingContext({
      page: 1,
      story: "body",
      selectedText: "复旦大学",
      paragraphText: "复旦大学研究生学位论文开题报告记录表",
      before: "",
      after: "研究生学位论文开题报告记录表",
    });

    expect(result.rangeLabel).toBe("Page 1 · Body");
    expect(result.groundingContext).toBe(
      "Selected: «复旦大学»\nContext: «复旦大学»研究生学位论文开题报告记录表",
    );
  });

  it("marks the exact occurrence when the selected word repeats within the same paragraph", () => {
    const result = buildDocxGroundingContext({
      page: 2,
      story: "body",
      selectedText: "复旦大学",
      paragraphText: "复旦大学计算机学院隶属于复旦大学。",
      before: "复旦大学计算机学院隶属于",
      after: "。",
    });

    expect(result.groundingContext).toBe(
      "Selected: «复旦大学»\nContext: 复旦大学计算机学院隶属于«复旦大学»。",
    );
  });

  it("returns the selected passage directly for multi-paragraph selections", () => {
    const result = buildDocxGroundingContext({
      page: 3,
      story: "body",
      selectedText: "1.选题有关的国内外研究综述\n本课题研究面向Office文档编辑智能体。",
      paragraphText: "1.选题有关的国内外研究综述",
      isMultiParagraph: true,
    });

    expect(result.rangeLabel).toBe("Page 3 · Body");
    expect(result.groundingContext).toBe(
      "1.选题有关的国内外研究综述\n本课题研究面向Office文档编辑智能体。",
    );
  });
});

describe("buildPdfGroundingContext", () => {
  it("marks the exact selected span inside surrounding PDF text on a single page", () => {
    const result = buildPdfGroundingContext({
      page: 2,
      selectedText: "verifiable rewards",
      before: "We train document agents with ",
      after: " across Word and PDF benchmarks.",
    });

    expect(result.rangeLabel).toBe("Page 2");
    expect(result.groundingContext).toBe(
      "Selected: «verifiable rewards»\nContext: We train document agents with «verifiable rewards» across Word and PDF benchmarks.",
    );
  });

  it("formats multi-page PDF selections with a page range and direct passage excerpt", () => {
    const result = buildPdfGroundingContext({
      page: 4,
      endPage: 5,
      selectedText: "Section 3 describes the rollout.\nSection 4 evaluates accuracy.",
    });

    expect(result.rangeLabel).toBe("Pages 4-5");
    expect(result.groundingContext).toBe(
      "Section 3 describes the rollout.\nSection 4 evaluates accuracy.",
    );
  });
});

describe("buildPptxGroundingContext", () => {
  it("marks inline text spans inside a slide text box alongside the cropped image name", () => {
    const result = buildPptxGroundingContext({
      slideNumber: 2,
      shapeName: "Title Box",
      fullStoryText: "31st Annual Summit Keynote",
      selectionStart: 5,
      selectionEnd: 11,
      imageFileName: "deck-slide-2.png",
    });

    expect(result.rangeLabel).toBe("Slide 2 · Title Box");
    expect(result.groundingContext).toBe(
      "Selected: «Annual»\nContext: 31st «Annual» Summit Keynote\nImage: deck-slide-2.png",
    );
  });
});

describe("buildXlsxGroundingContext", () => {
  it("includes both display values and formulas in the range table", () => {
    const result = buildXlsxGroundingContext({
      sheetName: "Budget",
      a1: "B2:C3",
      rows: [
        [
          { displayText: "12000", formula: null },
          { displayText: "15000", formula: "=B2*1.25" },
        ],
        [
          { displayText: "8400", formula: null },
          { displayText: "10500", formula: "=B3*1.25" },
        ],
      ],
    });

    expect(result.rangeLabel).toBe("Budget!B2:C3");
    expect(result.groundingContext).toBe(
      "| 12000 | 15000 (=B2*1.25) |\n| --- | --- |\n| 8400 | 10500 (=B3*1.25) |",
    );
  });
});

describe("buildOfficeBatchPayload", () => {
  it("packages multiple staged edit requests into structured T3 review comments that project cleanly for the AI provider", () => {
    const firstGrounding = buildDocxGroundingContext({
      page: 1,
      story: "body",
      selectedText: "复旦大学",
      paragraphText: "复旦大学研究生学位论文开题报告记录表",
      before: "",
      after: "研究生学位论文开题报告记录表",
    });
    const secondGrounding = buildDocxGroundingContext({
      page: 3,
      story: "body",
      selectedText: "1.选题有关的国内外研究综述\n本课题研究面向Office文档编辑智能体。",
      isMultiParagraph: true,
    });

    const items: OfficeStagedEditRequest[] = [
      {
        id: "office_docx_1",
        kind: "docx",
        filePath: "pdf2word/开题报告_v4.docx",
        fileName: "开题报告_v4.docx",
        sectionTitle: "Document edit request",
        locationBadge: "第 1 页 · 正文",
        rangeLabel: firstGrounding.rangeLabel,
        excerptPreview: "复旦大学",
        instruction: "请改为孵蛋大学",
        groundingContext: firstGrounding.groundingContext,
        startIndex: 0,
        endIndex: 4,
        anchor: { kind: "docx", page: 1, paraId: "p1", story: "body", fragmentRects: [] },
      },
      {
        id: "office_docx_2",
        kind: "docx",
        filePath: "pdf2word/开题报告_v4.docx",
        fileName: "开题报告_v4.docx",
        sectionTitle: "Document edit request",
        locationBadge: "第 3 页 · 正文",
        rangeLabel: secondGrounding.rangeLabel,
        excerptPreview: "1.选题有关的国内外研究综述...",
        instruction: "请适当精简",
        groundingContext: secondGrounding.groundingContext,
        startIndex: 0,
        endIndex: 34,
        anchor: { kind: "docx", page: 3, paraId: "p9", story: "body", fragmentRects: [] },
      },
    ];

    const payload = buildOfficeBatchPayload(items);
    expect(payload).not.toBeNull();
    expect(payload!.reviewComments).toHaveLength(2);
    expect(payload!.autoSend).toBe(true);

    const records = payload!.reviewComments.map(reviewCommentContextRecord);
    const prompt = payload!.reviewComments
      .map(
        (comment, index) =>
          `${index + 1}. ${formatInlineContextReference(reviewCommentContextReference(comment))} ${comment.text}`,
      )
      .join("\n");
    const projected = projectComposerContextForProvider({ text: prompt, records });

    expect(projected).toContain("file: pdf2word/开题报告_v4.docx");
    expect(projected).toContain("range: Page 1 · Body (0-4)");
    expect(projected).toContain("Selected: «复旦大学»");
    expect(projected).toContain("Context: «复旦大学»研究生学位论文开题报告记录表");
    expect(projected).toContain("请改为孵蛋大学");
    expect(projected).toContain("请适当精简");
  });

  it("packages staged PDF text edit requests with Word-consistent review comments", () => {
    const grounding = buildPdfGroundingContext({
      page: 1,
      selectedText: "Quarterly outlook",
      before: "FY26 ",
      after: " summary",
    });
    const payload = buildOfficeBatchPayload([
      {
        id: "office_pdf_1",
        kind: "pdf",
        filePath: ".anywork/inputs/main.pdf",
        fileName: "main.pdf",
        sectionTitle: "Document edit request",
        locationBadge: "第 1 页",
        rangeLabel: grounding.rangeLabel,
        excerptPreview: "Quarterly outlook",
        instruction: "Tighten the executive summary phrasing",
        groundingContext: grounding.groundingContext,
        startIndex: 5,
        endIndex: 22,
        anchor: {
          kind: "pdf",
          page: 1,
          pageFragments: [
            { pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }] },
          ],
        },
      },
    ]);

    expect(payload).not.toBeNull();
    expect(payload!.label).toBe("main.pdf · Page 1");
    expect(payload!.autoSend).toBe(true);
    expect(payload!.reviewComments).toEqual([
      expect.objectContaining({
        sectionId: "office:pdf:.anywork/inputs/main.pdf",
        sectionTitle: "Document edit request",
        filePath: ".anywork/inputs/main.pdf",
        rangeLabel: "Page 1",
        text: "Tighten the executive summary phrasing",
        diff: "Selected: «Quarterly outlook»\nContext: FY26 «Quarterly outlook» summary",
        fenceLanguage: "text",
      }),
    ]);
  });
});
