import { describe, expect, it } from "vite-plus/test";

import { renderMobileOfficeHtml, type MobileOfficeHtmlTheme } from "./mobileOfficeHtml";
import {
  bytesToBase64,
  mobileOfficeDocumentKind,
  parseMobileOfficePreview,
} from "./mobileOfficePreview.logic";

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
function makeZip(files: Readonly<Record<string, string | Uint8Array>>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  const entries = Object.entries(files);

  for (const [name, content] of entries) {
    const nameBytes = encoder.encode(name);
    const dataBytes = typeof content === "string" ? encoder.encode(content) : content;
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

const TEST_THEME: MobileOfficeHtmlTheme = {
  isDark: false,
  screenBg: "#F7F7F7",
  cardBg: "#FFFFFF",
  subtleBg: "#F1F5F9",
  border: "#E2E8F0",
  foreground: "#0F172A",
  secondaryForeground: "#334155",
  mutedForeground: "#64748B",
  linkColor: "#2563EB",
};

const TEST_LABELS = {
  slideLabel: (n: number) => `Slide ${n}`,
  speakerNotesLabel: "Speaker notes",
  emptyDocLabel: "Empty doc",
  emptySheetLabel: "Empty sheet",
  emptyDeckLabel: "Empty deck",
};

describe("mobileOfficePreview.logic", () => {
  it("identifies Office OOXML extensions and encodes base64 cleanly", () => {
    expect(mobileOfficeDocumentKind("report.docx")).toBe("docx");
    expect(mobileOfficeDocumentKind("Budget.XLSX")).toBe("xlsx");
    expect(mobileOfficeDocumentKind("Deck.pptx")).toBe("pptx");
    expect(mobileOfficeDocumentKind("notes.md")).toBeNull();
    expect(bytesToBase64(new Uint8Array([72, 101, 108, 108, 111]))).toBe("SGVsbG8=");
  });

  it("parses DOCX rich headings, styled runs, lists, links, embedded images, and merged tables", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bytes = makeZip({
      "word/styles.xml": `<?xml version="1.0"?>
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="CustomH1">
          <w:name w:val="Heading 1"/>
        </w:style>
      </w:styles>`,
      "word/numbering.xml": `<?xml version="1.0"?>
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="1">
          <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="7"><w:abstractNumId w:val="1"/></w:num>
      </w:numbering>`,
      "word/_rels/document.xml.rels": `<?xml version="1.0"?>
      <Relationships>
        <Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/q4" TargetMode="External"/>
        <Relationship Id="rIdBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
        <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/>
      </Relationships>`,
      "word/media/chart.png": pngBytes,
      "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="CustomH1"/><w:jc w:val="center"/></w:pPr>
            <w:r><w:t>Q4 Plan</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr>
            <w:r><w:rPr><w:b/><w:color w:val="1D4ED8"/></w:rPr><w:t>Deliver</w:t></w:r>
            <w:r><w:t> mobile &amp; desktop </w:t></w:r>
            <w:hyperlink r:id="rIdLink"><w:r><w:t>parity</w:t></w:r></w:hyperlink>
            <w:hyperlink r:id="rIdBad"><w:r><w:t> safe</w:t></w:r></w:hyperlink>
          </w:p>
          <w:p>
            <w:r>
              <w:drawing>
                <wp:inline>
                  <wp:extent cx="1905000" cy="952500"/>
                  <wp:docPr id="1" name="Chart" descr="Q4 Revenue Chart"/>
                  <a:blip r:embed="rIdImg"/>
                </wp:inline>
              </w:drawing>
            </w:r>
          </w:p>
          <w:tbl>
            <w:tr>
              <w:trPr><w:tblHeader/></w:trPr>
              <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="DBEAFE"/></w:tcPr><w:p><w:r><w:t>Overview</w:t></w:r></w:p></w:tc>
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
    expect(preview.kind).toBe("docx");
    if (preview.kind !== "docx") return;
    expect(preview.truncated).toBe(false);
    expect(preview.blocks[0]).toMatchObject({
      type: "heading",
      level: 1,
      text: "Q4 Plan",
      align: "center",
    });
    expect(preview.blocks[1]).toMatchObject({
      type: "paragraph",
      list: { kind: "ordered", level: 0, numId: "7" },
      runs: [
        { text: "Deliver", bold: true, color: "#1D4ED8" },
        { text: " mobile & desktop " },
        { text: "parity", href: "https://example.com/q4" },
        { text: " safe" },
      ],
    });
    expect(preview.blocks[2]).toMatchObject({
      type: "image",
      alt: "Q4 Revenue Chart",
      widthPx: 200,
      dataUri: `data:image/png;base64,${bytesToBase64(pngBytes)}`,
    });
    expect(preview.blocks[3]).toMatchObject({
      type: "table",
      rows: [["Overview"], ["NPS", "70"]],
      richRows: [
        [{ text: "Overview", colSpan: 2, rowSpan: 1, fill: "#DBEAFE", header: true }],
        [
          { text: "NPS", colSpan: 1, rowSpan: 1 },
          { text: "70", colSpan: 1, rowSpan: 1 },
        ],
      ],
    });

    const html = renderMobileOfficeHtml({
      model: preview,
      theme: TEST_THEME,
      labels: TEST_LABELS,
    });
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain('<ol class="doc-list">');
    expect(html).toContain('colspan="2"');
    expect(html).toContain("https://example.com/q4");
    expect(html).not.toContain("javascript:");
  });

  it("parses XLSX sheets with shared strings, styles, number formats, column widths, and merged cells", async () => {
    const bytes = makeZip({
      "xl/workbook.xml": `<?xml version="1.0"?>
      <workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Summary" r:id="rId1"/></sheets>
      </workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
      "xl/styles.xml": `<?xml version="1.0"?>
      <styleSheet>
        <fonts>
          <font/>
          <font><b/></font>
        </fonts>
        <fills>
          <fill><patternFill patternType="none"/></fill>
          <fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>
        </fills>
        <cellXfs>
          <xf numFmtId="0" fontId="0" fillId="0"/>
          <xf numFmtId="0" fontId="1" fillId="1"><alignment horizontal="center"/></xf>
          <xf numFmtId="9" fontId="0" fillId="0"/>
        </cellXfs>
      </styleSheet>`,
      "xl/sharedStrings.xml": `<?xml version="1.0"?>
      <sst>
        <si><t>Quarterly Report</t><rPh sb="0" eb="1"><t>rubi</t></rPh></si>
        <si><t>Growth</t></si>
      </sst>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0"?>
      <worksheet>
        <cols><col min="1" max="2" width="16"/></cols>
        <sheetData>
          <row r="1">
            <c r="A1" t="s" s="1"><v>0</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>1</v></c>
            <c r="B2" s="2"><v>0.38</v></c>
          </row>
        </sheetData>
        <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
      </worksheet>`,
    });

    const preview = await parseMobileOfficePreview("budget.xlsx", bytes);
    expect(preview.kind).toBe("xlsx");
    if (preview.kind !== "xlsx") return;
    expect(preview.sheets[0]?.rows).toEqual([
      ["Quarterly Report", ""],
      ["Growth", "38%"],
    ]);
    expect(preview.sheets[0]?.richRows[0]?.[0]).toMatchObject({
      text: "Quarterly Report",
      bold: true,
      fill: "#DBEAFE",
      align: "center",
      colSpan: 2,
    });
    expect(preview.sheets[0]?.richRows[0]?.[1]).toMatchObject({ mergedHidden: true });
    expect(preview.sheets[0]?.colWidths).toEqual([144, 144]);
  });

  it("parses PPTX slides in presentation order with embedded images, tables, notes, and escapes XSS", async () => {
    const bytes = makeZip({
      "ppt/presentation.xml": `<?xml version="1.0"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId2"/>
          <p:sldId id="257" r:id="rId1"/>
        </p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/>
      </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<?xml version="1.0"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<?xml version="1.0"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>Executive Summary</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>&lt;script&gt;alert(1)&lt;/script&gt;</a:t></a:r></a:p></p:txBody>
            </p:sp>
          </p:spTree>
        </p:cSld>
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
    expect(preview.kind).toBe("pptx");
    if (preview.kind !== "pptx") return;
    expect(preview.aspectRatio).toBeCloseTo(16 / 9, 2);
    expect(preview.slides).toMatchObject([
      {
        number: 1,
        title: "Executive Summary",
        bullets: ["<script>alert(1)</script>"],
        notes: "Emphasize enterprise retention.",
      },
      {
        number: 2,
        title: "Next Steps",
        bullets: [],
        notes: null,
      },
    ]);

    const html = renderMobileOfficeHtml({
      model: preview,
      theme: TEST_THEME,
      labels: TEST_LABELS,
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    const malicious = makeZip({
      "word/document.xml": `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document/>`,
    });
    await expect(parseMobileOfficePreview("evil.docx", malicious)).rejects.toThrow(
      /XML declarations/,
    );
  });
});
