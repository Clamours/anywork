import { describe, expect, it } from "vite-plus/test";

import { DOCX_OUTLINE_MAX_DISPLAY_DEPTH, extractDocxOutlineHeadings } from "./docxOutline.logic";

describe("extractDocxOutlineHeadings", () => {
  it("extracts body headings in order, normalizes depth from the shallowest level, and skips blank or non-body paragraphs", () => {
    const headings = extractDocxOutlineHeadings([
      { story: "header", paraId: "h0", text: "Header title", outlineLevel: 0 },
      { story: "body", paraId: "p0", text: "   ", outlineLevel: 1 },
      { story: "body", paraId: "p1", text: "Normal paragraph", outlineLevel: null },
      { story: "body", paraId: "p2", text: "  背景与目标  ", outlineLevel: 1 },
      { story: "body", paraId: "p3", text: "系统架构", outlineLevel: 2 },
      { story: "body", paraId: "p4", text: "深层子节", outlineLevel: 8 },
    ]);

    expect(headings).toEqual([
      { paraId: "p2", text: "背景与目标", level: 1, displayDepth: 0 },
      { paraId: "p3", text: "系统架构", level: 2, displayDepth: 1 },
      {
        paraId: "p4",
        text: "深层子节",
        level: 8,
        displayDepth: DOCX_OUTLINE_MAX_DISPLAY_DEPTH,
      },
    ]);
  });

  it("prepends ordered Word numbering markers once while ignoring bullet markers", () => {
    const headings = extractDocxOutlineHeadings([
      {
        story: "body",
        paraId: "p1",
        text: "引言",
        outlineLevel: 0,
        list: { marker: "1.", format: "decimal" },
      },
      {
        story: "body",
        paraId: "p2",
        text: "1.1 已有编号标题",
        outlineLevel: 1,
        list: { marker: "1.1", format: "decimal" },
      },
      {
        story: "body",
        paraId: "p3",
        text: "无序列表标题",
        outlineLevel: 1,
        list: { marker: "•", format: "bullet" },
      },
    ]);

    expect(headings).toEqual([
      { paraId: "p1", text: "1. 引言", level: 0, displayDepth: 0 },
      { paraId: "p2", text: "1.1 已有编号标题", level: 1, displayDepth: 1 },
      { paraId: "p3", text: "无序列表标题", level: 1, displayDepth: 1 },
    ]);
  });

  it("returns an empty array when a document has no headings", () => {
    expect(
      extractDocxOutlineHeadings([
        { story: "body", paraId: "p1", text: "Body only", outlineLevel: null },
        { story: "body", paraId: "p2", text: "Invalid level", outlineLevel: 9 },
      ]),
    ).toEqual([]);
  });
});
