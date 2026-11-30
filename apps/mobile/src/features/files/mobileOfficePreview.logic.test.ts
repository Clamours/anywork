import { describe, expect, it } from "vite-plus/test";

import { mobileOfficeDocumentKind, parseMobileOfficePreview } from "./mobileOfficePreview.logic";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a valid uncompressed (STORE) PKZIP archive without external dependencies. */
function makeZip(files: Readonly<Record<string, string>>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  const entries = Object.entries(files);

  for (const [name, content] of entries) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);
    const checksum = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);
    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

describe("mobileOfficePreview.logic", () => {
  it("identifies Office OOXML extensions", () => {
    expect(mobileOfficeDocumentKind("report.docx")).toBe("docx");
    expect(mobileOfficeDocumentKind("Budget.XLSX")).toBe("xlsx");
    expect(mobileOfficeDocumentKind("Deck.pptx")).toBe("pptx");
    expect(mobileOfficeDocumentKind("notes.md")).toBeNull();
  });

  it("parses DOCX headings, paragraphs, and tables", async () => {
    const bytes = makeZip({
      "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>Q4 Plan</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:t>Deliver mobile &amp; desktop parity.</w:t></w:r>
          </w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>NPS</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>70</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`,
    });

    const preview = await parseMobileOfficePreview("plan.docx", bytes);
    expect(preview).toEqual({
      kind: "docx",
      truncated: false,
      blocks: [
        { type: "heading", level: 1, text: "Q4 Plan" },
        { type: "paragraph", text: "Deliver mobile & desktop parity." },
        {
          type: "table",
          rows: [
            ["Metric", "Target"],
            ["NPS", "70"],
          ],
        },
      ],
    });
  });

  it("parses XLSX workbook sheets, shared strings (excluding phonetic ruby), and inline strings", async () => {
    const bytes = makeZip({
      "xl/workbook.xml": `<?xml version="1.0"?>
      <workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Summary" r:id="rId1"/></sheets>
      </workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
      "xl/sharedStrings.xml": `<?xml version="1.0"?>
      <sst>
        <si><t>Quarter</t><rPh sb="0" eb="1"><t>rubi</t></rPh></si>
        <si><t>Revenue</t></si>
      </sst>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0"?>
      <worksheet>
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="s"><v>1</v></c>
          </row>
          <row r="2">
            <c r="A2" t="inlineStr"><is><t>Q4</t></is></c>
            <c r="B2"><v>42000</v></c>
          </row>
        </sheetData>
      </worksheet>`,
    });

    const preview = await parseMobileOfficePreview("budget.xlsx", bytes);
    expect(preview).toEqual({
      kind: "xlsx",
      truncated: false,
      sheets: [
        {
          name: "Summary",
          rows: [
            ["Quarter", "Revenue"],
            ["Q4", "42000"],
          ],
          truncated: false,
        },
      ],
    });
  });

  it("parses PPTX slides in presentation order with speaker notes and rejects DOCTYPE/ENTITY", async () => {
    const bytes = makeZip({
      "ppt/presentation.xml": `<?xml version="1.0"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId2"/>
          <p:sldId id="257" r:id="rId1"/>
        </p:sldIdLst>
      </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<?xml version="1.0"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<?xml version="1.0"?>
      <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:p><a:r><a:t>Executive Summary</a:t></a:r></a:p>
        <a:p><a:r><a:t>Growth +38% YoY</a:t></a:r></a:p>
      </p:sld>`,
      "ppt/slides/_rels/slide1.xml.rels": `<?xml version="1.0"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`,
      "ppt/notesSlides/notesSlide1.xml": `<?xml version="1.0"?>
      <p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:p><a:r><a:t>Emphasize enterprise retention.</a:t></a:r></a:p>
        <a:p><a:r><a:t>1</a:t></a:r></a:p>
      </p:notes>`,
      "ppt/slides/slide2.xml": `<?xml version="1.0"?>
      <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:p><a:r><a:t>Next Steps</a:t></a:r></a:p>
      </p:sld>`,
    });

    const preview = await parseMobileOfficePreview("deck.pptx", bytes);
    expect(preview).toEqual({
      kind: "pptx",
      truncated: false,
      slides: [
        {
          number: 1,
          title: "Executive Summary",
          bullets: ["Growth +38% YoY"],
          notes: "Emphasize enterprise retention.",
        },
        {
          number: 2,
          title: "Next Steps",
          bullets: [],
          notes: null,
        },
      ],
    });

    const malicious = makeZip({
      "word/document.xml": `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document/>`,
    });
    await expect(parseMobileOfficePreview("evil.docx", malicious)).rejects.toThrow(
      /XML declarations/,
    );
  });
});
