import { describe, expect, it } from "@effect/vitest";

import {
  computeWordHeadingPathFromIr,
  deriveSelectionContextFromIr,
  extractFlatOpcXmlParts,
  findMergedCellAnchor,
  parseWordOoxmlToIr,
  projectSelectionOntoIr,
  searchWordIr,
  sliceBlocksForSelection,
} from "./wordOoxmlIr.logic.ts";

function buildFlatOpcFixture(parts: {
  readonly documentXml: string;
  readonly stylesXml?: string;
  readonly numberingXml?: string;
  readonly footnotesXml?: string;
  readonly endnotesXml?: string;
  readonly documentRelsXml?: string;
  readonly includeBinaryMedia?: boolean;
}): string {
  const blocks: Array<string> = [
    `<pkg:part pkg:name="/word/document.xml" pkg:contentType="application/xml"><pkg:xmlData>${parts.documentXml}</pkg:xmlData></pkg:part>`,
  ];
  if (parts.stylesXml) {
    blocks.push(
      `<pkg:part pkg:name="/word/styles.xml" pkg:contentType="application/xml"><pkg:xmlData>${parts.stylesXml}</pkg:xmlData></pkg:part>`,
    );
  }
  if (parts.numberingXml) {
    blocks.push(
      `<pkg:part pkg:name="/word/numbering.xml" pkg:contentType="application/xml"><pkg:xmlData>${parts.numberingXml}</pkg:xmlData></pkg:part>`,
    );
  }
  if (parts.footnotesXml) {
    blocks.push(
      `<pkg:part pkg:name="/word/footnotes.xml" pkg:contentType="application/xml"><pkg:xmlData>${parts.footnotesXml}</pkg:xmlData></pkg:part>`,
    );
  }
  if (parts.endnotesXml) {
    blocks.push(
      `<pkg:part pkg:name="/word/endnotes.xml" pkg:contentType="application/xml"><pkg:xmlData>${parts.endnotesXml}</pkg:xmlData></pkg:part>`,
    );
  }
  if (parts.documentRelsXml) {
    blocks.push(
      `<pkg:part pkg:name="/word/_rels/document.xml.rels" pkg:contentType="application/xml"><pkg:xmlData>${parts.documentRelsXml}</pkg:xmlData></pkg:part>`,
    );
  }
  if (parts.includeBinaryMedia) {
    blocks.push(
      `<pkg:part pkg:name="/word/media/image1.png" pkg:contentType="image/png"><pkg:binaryData>${"A".repeat(120_000)}</pkg:binaryData></pkg:part>`,
    );
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">${blocks.join("")}</pkg:package>`;
}

describe("wordOoxmlIr.logic", () => {
  it("extracts Flat OPC XML parts while skipping binary /word/media/* parts", () => {
    const ooxml = buildFlatOpcFixture({
      documentXml: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>`,
      includeBinaryMedia: true,
    });

    const parts = extractFlatOpcXmlParts(ooxml);
    expect(parts).not.toBeNull();
    expect(parts?.documentXml).toContain("<w:t>Hello</w:t>");
    expect(parts?.documentXml).not.toContain("AAAA");
  });

  it("parses headings via styles.xml, lists via numbering.xml, checkboxes, revisions, comments, and deduplicated AlternateContent textboxes", () => {
    const stylesXml = `
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="a3">
          <w:name w:val="标题 1"/>
          <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
        </w:style>
        <w:style w:type="paragraph" w:styleId="CustomSub">
          <w:name w:val="Section Subheading"/>
          <w:basedOn w:val="Heading2"/>
        </w:style>
        <w:style w:type="paragraph" w:styleId="Heading2">
          <w:name w:val="heading 2"/>
          <w:pPr><w:outlineLvl w:val="1"/></w:pPr>
        </w:style>
      </w:styles>`;

    const numberingXml = `
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="10">
          <w:lvl w:ilvl="0">
            <w:start w:val="1"/>
            <w:numFmt w:val="decimal"/>
            <w:lvlText w:val="%1."/>
          </w:lvl>
          <w:lvl w:ilvl="1">
            <w:start w:val="1"/>
            <w:numFmt w:val="lowerLetter"/>
            <w:lvlText w:val="(%2)"/>
          </w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="20">
          <w:lvl w:ilvl="0">
            <w:numFmt w:val="bullet"/>
            <w:lvlText w:val="\uF0B7"/>
          </w:lvl>
        </w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num>
      </w:numbering>`;

    const documentXml = `
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"
                  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="a3"/></w:pPr>
            <w:r><w:t>一、马锡五审判方式</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:pStyle w:val="CustomSub"/></w:pPr>
            <w:r><w:t>背景材料</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
            <w:commentRangeStart w:id="c7"/>
            <w:r><w:t>深入群众调查，</w:t></w:r>
            <w:del w:author="Alice" w:date="2026-05-01T00:00:00Z"><w:r><w:delText>闭门审案</w:delText></w:r></w:del>
            <w:ins w:author="Bob" w:date="2026-05-02T00:00:00Z"><w:r><w:t>就地审理</w:t></w:r></w:ins>
            <w:commentRangeEnd w:id="c7"/>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr>
            <w:sdt>
              <w:sdtPr><w14:checkbox><w14:checked w14:val="1"/></w14:checkbox></w:sdtPr>
              <w:sdtContent><w:r><w:t>☑ 已核对原档</w:t></w:r></w:sdtContent>
            </w:sdt>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
            <w:r><w:t>附注段落</w:t></w:r>
            <mc:AlternateContent>
              <mc:Choice><w:drawing><w:txbxContent><w:p><w:r><w:t>Callout box note</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice>
              <mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Callout box note</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback>
            </mc:AlternateContent>
          </w:p>
        </w:body>
      </w:document>`;

    const ir = parseWordOoxmlToIr(buildFlatOpcFixture({ documentXml, stylesXml, numberingXml }));
    expect(ir).not.toBeNull();
    expect(ir!.irSource).toBe("ooxml");
    // Textbox nested <w:p> must NOT advance global paragraphIndex!
    expect(ir!.totalParagraphs).toBe(5);
    expect(ir!.blocks).toHaveLength(5);

    expect(ir!.headings).toEqual([
      { blockIndex: 0, paragraphIndex: 0, level: 1, style: "标题 1", text: "一、马锡五审判方式" },
      { blockIndex: 1, paragraphIndex: 1, level: 2, style: "Section Subheading", text: "背景材料" },
    ]);

    const item1 = ir!.blocks[2]!;
    expect(item1.kind).toBe("paragraph");
    if (item1.kind === "paragraph") {
      expect(item1.list).toEqual({ level: 0, marker: "1.", ordered: true });
      // Visible text includes <w:ins>, excludes <w:del>.
      expect(item1.text).toBe("深入群众调查，就地审理");
      expect(item1.commentIds).toEqual(["c7"]);
      expect(item1.revisions).toEqual([
        { type: "del", author: "Alice", date: "2026-05-01T00:00:00.000Z", text: "闭门审案" },
        { type: "ins", author: "Bob", date: "2026-05-02T00:00:00.000Z", text: "就地审理" },
      ]);
    }
    expect(ir!.ooxmlTrackedChanges).toHaveLength(2);

    const item2 = ir!.blocks[3]!;
    if (item2.kind === "paragraph") {
      expect(item2.list).toEqual({ level: 1, marker: "(a)", ordered: true });
      expect(item2.checkboxes).toEqual([{ checked: true, label: "已核对原档" }]);
    }

    const item3 = ir!.blocks[4]!;
    if (item3.kind === "paragraph") {
      expect(item3.list).toEqual({ level: 0, marker: "•", ordered: false });
      expect(item3.paragraphIndex).toBe(4);
      // AlternateContent Fallback must NOT duplicate the textbox.
      expect(item3.textBoxes).toEqual(["Callout box note"]);
    }

    expect(computeWordHeadingPathFromIr(ir!, 4)).toEqual(["一、马锡五审判方式", "背景材料"]);
  });

  it("parses merged-cell tables (gridSpan + vMerge), projects non-contiguous column selection, and searches across paragraphs & cells", () => {
    const documentXml = `
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>研讨记录</w:t></w:r></w:p>
          <w:tbl>
            <w:tr>
              <w:trPr><w:tblHeader/></w:trPr>
              <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>记录关键词、材料出处和组内分歧</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>状态</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>史料组</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>☐ 待填</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>☑ 已完成</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
          <w:p><w:r><w:t>结语：巡回审判原则</w:t></w:r></w:p>
        </w:body>
      </w:document>`;

    const baseIr = parseWordOoxmlToIr(buildFlatOpcFixture({ documentXml }))!;
    expect(baseIr.blocks).toHaveLength(3);
    expect(baseIr.totalParagraphs).toBe(13); // 1 heading + 2 + 3 + 3 + 3 table cells + 1 footer para
    expect(baseIr.totalTables).toBe(1);

    const tableBlock = baseIr.blocks[1]!;
    expect(tableBlock.kind).toBe("table");
    if (tableBlock.kind !== "table") return;

    expect(tableBlock.rowCount).toBe(4);
    expect(tableBlock.columnCount).toBe(3);
    expect(tableBlock.hasMergedCells).toBe(true);
    expect(tableBlock.emptyRowIndices).toEqual([3]);
    expect(tableBlock.rows[0]?.isHeader).toBe(true);
    // Row 0: physical cell 0 spans cols 0..1 (colSpan 2); physical cell 1 is logical col 2!
    expect(tableBlock.rows[0]?.cells[0]).toMatchObject({
      cellIndex: 0,
      colIndex: 0,
      colSpan: 2,
      paragraphIndices: [1],
    });
    expect(tableBlock.rows[0]?.cells[1]).toMatchObject({
      cellIndex: 1,
      colIndex: 2,
      paragraphIndices: [2],
    });
    // Row 1 cell 0 restarts vertical merge -> rowSpan 2; Row 2 cell 0 is mergedContinuation!
    expect(tableBlock.rows[1]?.cells[0]).toMatchObject({
      cellIndex: 0,
      colIndex: 0,
      rowSpan: 2,
      text: "史料组",
    });
    expect(tableBlock.rows[2]?.cells[0]).toMatchObject({
      cellIndex: 0,
      colIndex: 0,
      mergedContinuation: true,
    });
    expect(findMergedCellAnchor(tableBlock, 2, 0)).toEqual({ rowIndex: 1, cellIndex: 0 });
    expect(tableBlock.rows[1]?.cells[2]?.checkboxes).toEqual([{ checked: false, label: "待填" }]);
    expect(tableBlock.rows[2]?.cells[2]?.checkboxes).toEqual([{ checked: true, label: "已完成" }]);

    // Non-contiguous column selection: middle column of rows 1 & 2 (paragraphIndices 4 and 7)
    const projected = projectSelectionOntoIr(baseIr, new Set([4, 7]));
    expect(projected.selectionLocation).toEqual({
      blockIndex: 1,
      bodyStartParagraph: 4,
      bodyEndParagraph: 7,
      headingPath: ["研讨记录"],
      inTable: true,
      tableIndex: 0,
    });

    const projTable = projected.blocks[1]!;
    if (projTable.kind === "table") {
      expect(projTable.selected).toBe(true);
      expect(projTable.selectedRowRange).toEqual({ start: 1, end: 2 });
      expect(projTable.selectedColRange).toEqual({ start: 1, end: 1 });
      expect(projTable.rows[1]?.cells[1]?.selected).toBe(true);
      expect(projTable.rows[2]?.cells[1]?.selected).toBe(true);
      expect(projTable.rows[1]?.cells[0]?.selected).toBeUndefined();
      expect(projTable.rows[1]?.cells[2]?.selected).toBeUndefined();
    }

    const selCtx = deriveSelectionContextFromIr(projected, "", 2);
    expect(selCtx).toMatchObject({
      hostApp: "word",
      hasTable: true,
      tableRowCount: 4,
      tableColumnCount: 3,
      tableRowIndex: 1,
      tableRowEndIndex: 2,
      tableCellIndex: 1,
      tableEmptyRowCount: 1,
    });

    // Block slicing around selection includes heading before + table + footer para after
    const window = sliceBlocksForSelection(projected, {
      contextBefore: 2,
      contextAfter: 2,
      maxBlocks: 10,
    });
    expect(window.startBlock).toBe(0);
    expect(window.blocks).toHaveLength(3);
    expect(window.truncated).toBe(false);

    // Search hits both table cells and paragraphs with exact coordinates
    const search = searchWordIr(projected, { query: "史料组" });
    expect(search.totalMatches).toBe(1);
    expect(search.matches[0]).toEqual({
      blockIndex: 1,
      blockKind: "table",
      paragraphIndex: 3,
      tableCell: { tableIndex: 0, rowIndex: 1, cellIndex: 0, colIndex: 0 },
      style: "TableCell",
      text: "史料组",
      occurrences: 1,
      headingPath: ["研讨记录"],
    });
  });

  it("extracts footnotes, endnotes, hyperlinks via document.xml.rels, bookmarks, cross-references, image placeholders, and custom styles", () => {
    const footnotesXml = `
      <w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote>
        <w:footnote w:id="1"><w:p><w:r><w:t>See Exhibit A for full fee schedule.</w:t></w:r></w:p></w:footnote>
      </w:footnotes>`;
    const endnotesXml = `
      <w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:endnote w:id="2"><w:p><w:r><w:t>Amended on Nov 2026.</w:t></w:r></w:p></w:endnote>
      </w:endnotes>`;
    const documentRelsXml = `
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId9" Target="https://example.com/sla"/>
      </Relationships>`;
    const stylesXml = `
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="ClauseBody">
          <w:name w:val="Clause Body"/>
        </w:style>
      </w:styles>`;
    const documentXml = `
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="ClauseBody"/></w:pPr>
            <w:bookmarkStart w:id="0" w:name="sec_liability"/>
            <w:bookmarkStart w:id="1" w:name="_GoBack"/>
            <w:r><w:t>Refer to </w:t></w:r>
            <w:hyperlink r:id="rId9"><w:r><w:t>SLA Terms</w:t></w:r></w:hyperlink>
            <w:r><w:t> and </w:t></w:r>
            <w:r><w:fldChar w:fldCharType="begin"/></w:r>
            <w:r><w:instrText> REF sec_liability \\h </w:instrText></w:r>
            <w:r><w:fldChar w:fldCharType="separate"/></w:r>
            <w:r><w:t>Section 4.2</w:t></w:r>
            <w:r><w:fldChar w:fldCharType="end"/></w:r>
            <w:r><w:footnoteReference w:id="1"/></w:r>
            <w:r><w:endnoteReference w:id="2"/></w:r>
            <w:r>
              <w:drawing>
                <wp:inline><wp:docPr id="1" name="Picture 1" descr="Architecture Diagram"/></wp:inline>
              </w:drawing>
            </w:r>
          </w:p>
        </w:body>
      </w:document>`;

    const ir = parseWordOoxmlToIr(
      buildFlatOpcFixture({
        documentXml,
        stylesXml,
        footnotesXml,
        endnotesXml,
        documentRelsXml,
      }),
    )!;

    expect(ir.styles).toEqual(["Clause Body"]);
    expect(ir.footnotes).toEqual([
      { id: "1", kind: "footnote", text: "See Exhibit A for full fee schedule." },
      { id: "2", kind: "endnote", text: "Amended on Nov 2026." },
    ]);

    const p = ir.blocks[0]!;
    expect(p.kind).toBe("paragraph");
    if (p.kind === "paragraph") {
      // Field instruction text must NOT leak into visible paragraph text.
      expect(p.text).toBe("Refer to SLA Terms and Section 4.2");
      expect(p.links).toEqual([{ text: "SLA Terms", url: "https://example.com/sla" }]);
      expect(p.bookmarks).toEqual(["sec_liability"]);
      expect(p.crossRefs).toEqual(["REF sec_liability \\h"]);
      expect(p.footnoteRefs).toEqual([
        { id: "1", kind: "footnote", text: "See Exhibit A for full fee schedule." },
        { id: "2", kind: "endnote", text: "Amended on Nov 2026." },
      ]);
      expect(p.images).toEqual([{ alt: "Architecture Diagram", name: "Picture 1" }]);
    }
  });
});
