import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import {
  extractCsvThumbnail,
  extractDocxThumbnail,
  extractMarkdownThumbnail,
  extractPptxThumbnail,
  extractXlsxThumbnail,
} from "./documentThumbnail.logic";

async function buildSampleDocxBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Project Proposal</w:t></w:r></w:p>
    <w:p><w:r><w:t>Executive summary and delivery milestones.</w:t></w:r></w:p>
  </w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

async function buildSamplePptxBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  const slideCount = 5;
  const sldIds = Array.from(
    { length: slideCount },
    (_unused, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`,
  ).join("");
  const rels = Array.from(
    { length: slideCount },
    (_unused, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`,
  ).join("");
  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIds}</p:sldIdLst>
</p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
  );
  for (let i = 1; i <= slideCount; i += 1) {
    zip.file(
      `ppt/slides/slide${i}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${i === 1 ? "Q4 Strategy &amp; Roadmap" : `Slide ${i}`}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`,
    );
  }
  return zip.generateAsync({ type: "uint8array" });
}

async function buildSampleXlsxBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>Item</t></is></c>
      <c r="B1" t="inlineStr"><is><t>Planned</t></is></c>
      <c r="C1" t="inlineStr"><is><t>Actual</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>Design</t></is></c>
      <c r="B2"><v>12000</v></c>
      <c r="C2"><v>11500</v></c>
    </row>
  </sheetData>
</worksheet>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

describe("documentThumbnail.logic", () => {
  it("extracts real title and paragraphs from DOCX documents", async () => {
    const preview = await extractDocxThumbnail(await buildSampleDocxBytes());
    expect(preview).not.toBeNull();
    expect(preview?.kind).toBe("document");
    if (preview?.kind === "document") {
      expect(preview.title).toBe("Project Proposal");
      expect(preview.lines).toEqual(["Executive summary and delivery milestones."]);
    }
  });

  it("extracts slide 1 title and slide count from PPTX decks", async () => {
    const preview = await extractPptxThumbnail(await buildSamplePptxBytes());
    expect(preview).not.toBeNull();
    expect(preview?.kind).toBe("slides");
    if (preview?.kind === "slides") {
      expect(preview.slideCount).toBe(5);
      expect(preview.title).toBe("Q4 Strategy & Roadmap");
    }
  });

  it("extracts real header columns and data rows from XLSX workbooks", async () => {
    const preview = await extractXlsxThumbnail(await buildSampleXlsxBytes());
    expect(preview).not.toBeNull();
    expect(preview?.kind).toBe("spreadsheet");
    if (preview?.kind === "spreadsheet") {
      expect(preview.headers).toEqual(["Item", "Planned", "Actual"]);
      expect(preview.rows).toEqual([["Design", "12000", "11500"]]);
    }
  });

  it("extracts headings, checklists, and strips YAML frontmatter from Markdown", () => {
    const preview = extractMarkdownThumbnail(`---
name: Q4 Plan
---

# Q4 Product Roadmap

Focus on executive experience and reliability.

- [x] Finalize milestone schedule
- [ ] Review budget variance
`);
    expect(preview).toEqual({
      kind: "document",
      title: "Q4 Product Roadmap",
      lines: ["Focus on executive experience and reliability."],
      checklists: [
        { checked: true, text: "Finalize milestone schedule" },
        { checked: false, text: "Review budget variance" },
      ],
    });
  });

  it("extracts CSV headers and rows including quoted cells with commas", () => {
    const preview = extractCsvThumbnail(
      'Item,Planned,Actual\n"Design, Brand",12000,11500\n"Cloud ""Prod""",8000,8400',
    );
    expect(preview).toEqual({
      kind: "spreadsheet",
      headers: ["Item", "Planned", "Actual"],
      rows: [
        ["Design, Brand", "12000", "11500"],
        ['Cloud "Prod"', "8000", "8400"],
      ],
      sheetCount: 1,
    });
  });

  it("ignores headings inside fenced code blocks when extracting Markdown thumbnails", () => {
    const preview = extractMarkdownThumbnail(
      [
        "```bash",
        "# not a document title",
        "echo ok",
        "```",
        "",
        "# Actual Title",
        "Summary line.",
      ].join("\n"),
    );
    expect(preview).toEqual({
      kind: "document",
      title: "Actual Title",
      lines: ["Summary line."],
      checklists: [],
    });
  });
});
