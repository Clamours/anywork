import { describe, expect, it } from "@effect/vitest";

import { getAddinStrings } from "../lib/i18n.ts";
import {
  buildSelectionChipDisplay,
  classifyOfficeUploadFile,
  formatOfficeFileSize,
} from "./taskPaneComposer.logic.ts";

describe("taskPaneComposer.logic", () => {
  it("builds rich selection chip displays for Word table, Word paragraph, Excel, and PowerPoint", () => {
    const zh = getAddinStrings("zh");
    const en = getAddinStrings("en");

    const wordTableEmpty = buildSelectionChipDisplay(
      {
        hostApp: "word",
        textPreview: "",
        paragraphCount: 1,
        hasTable: true,
        tableRowCount: 5,
        tableColumnCount: 1,
        tableRowIndex: 1,
        tableCellIndex: 0,
        tableHeaderPreview: "记录关键词、材料出处和组内分歧：",
      },
      zh,
    );
    expect(wordTableEmpty).toEqual({
      label: "表格 · 第 2 行",
      detail: "5×1",
      hasRichPreview: true,
      previewMeta: "5×1 · R2C1",
      headerPreview: "记录关键词、材料出处和组内分歧：",
      isEmptySelection: true,
    });

    const wordTableMultiRow = buildSelectionChipDisplay(
      {
        hostApp: "word",
        textPreview: "",
        paragraphCount: 3,
        hasTable: true,
        tableRowCount: 4,
        tableColumnCount: 1,
        tableRowIndex: 1,
        tableRowEndIndex: 3,
        tableCellIndex: 0,
        tableEmptyRowCount: 3,
        tableHeaderPreview: "记录关键词、材料出处和组内分歧：",
      },
      zh,
    );
    expect(wordTableMultiRow).toEqual({
      label: "表格 · 第 2–4 行",
      detail: "4×1",
      hasRichPreview: true,
      previewMeta: "4×1 · R2–4C1",
      headerPreview: "记录关键词、材料出处和组内分歧：",
      isEmptySelection: true,
    });

    const wordParagraph = buildSelectionChipDisplay(
      {
        hostApp: "word",
        textPreview: "Payment is due within 30 calendar days.",
        paragraphCount: 2,
        hasTable: false,
      },
      en,
    );
    expect(wordParagraph).toEqual({
      label: "2 paragraphs",
      hasRichPreview: true,
      previewMeta: "2 paragraphs",
      textExcerpt: "Payment is due within 30 calendar days.",
      isEmptySelection: false,
    });

    const excelRange = buildSelectionChipDisplay(
      {
        hostApp: "excel",
        sheetName: "Summary",
        address: "B2:D5",
        rowCount: 4,
        columnCount: 3,
        preview: "Revenue | Cost | Margin",
        headerPreview: "Metric | Q1 | Q2",
        hasFormulas: true,
        formulaCount: 3,
        hasMergedCells: true,
      },
      en,
    );
    expect(excelRange).toMatchObject({
      label: "Summary!B2:D5",
      detail: "(12)",
      hasRichPreview: true,
      previewMeta: "Summary!B2:D5 · 4×3 · ƒ(3) · merged",
      headerPreview: "Metric | Q1 | Q2",
      textExcerpt: "Revenue | Cost | Margin",
      isEmptySelection: false,
    });

    const pptSlide = buildSelectionChipDisplay(
      {
        hostApp: "powerpoint",
        slideIndex: 2,
        slideId: "slide-3",
        slideTitle: "Q4 Revenue Bridge",
        selectedShapeCount: 2,
        selectedShapeIds: ["shape-1", "shape-2"],
        selectedShapeNames: ["Title 1", "Summary Table"],
      },
      en,
    );
    expect(pptSlide).toMatchObject({
      label: "Slide 3",
      detail: "2",
      hasRichPreview: true,
      previewMeta: "Slide 3 · 2",
      headerPreview: "Q4 Revenue Bridge",
      textExcerpt: "Title 1, Summary Table",
      isEmptySelection: false,
    });
  });

  it("classifies image vs document uploads and enforces size limits cleanly", () => {
    expect(
      classifyOfficeUploadFile({ name: "chart.png", type: "image/png", size: 2048 }),
    ).toMatchObject({ ok: true, kind: "image", mimeType: "image/png" });

    expect(
      classifyOfficeUploadFile({ name: "brief.pdf", type: "application/pdf", size: 1024 * 500 }),
    ).toMatchObject({ ok: true, kind: "file", mimeType: "application/pdf" });

    expect(classifyOfficeUploadFile({ name: "notes.md", type: "", size: 512 })).toMatchObject({
      ok: true,
      kind: "file",
      mimeType: "application/octet-stream",
    });

    expect(
      classifyOfficeUploadFile({ name: "huge.png", type: "image/png", size: 11 * 1024 * 1024 }),
    ).toMatchObject({ ok: false, reason: "too_large" });

    expect(
      classifyOfficeUploadFile({ name: "empty.txt", type: "text/plain", size: 0 }),
    ).toMatchObject({ ok: false, reason: "empty" });
  });

  it("formats human-readable file sizes", () => {
    expect(formatOfficeFileSize(500)).toBe("500 B");
    expect(formatOfficeFileSize(2048)).toBe("2 KB");
    expect(formatOfficeFileSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
  });
});
