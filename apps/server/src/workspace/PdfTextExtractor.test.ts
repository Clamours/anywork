// @effect-diagnostics nodeBuiltinImport:off
import * as NodeZlib from "node:zlib";

import { describe, expect, it } from "vite-plus/test";

import { extractPdfPages } from "./PdfTextExtractor.ts";

function buildPdf(
  objects: ReadonlyArray<{ readonly num: number; readonly content: string | Buffer }>,
): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.5\n", "latin1")];
  for (const obj of objects) {
    chunks.push(Buffer.from(`${obj.num} 0 obj\n`, "latin1"));
    chunks.push(typeof obj.content === "string" ? Buffer.from(obj.content, "latin1") : obj.content);
    chunks.push(Buffer.from("\nendobj\n", "latin1"));
  }
  chunks.push(Buffer.from("%%EOF\n", "latin1"));
  return Buffer.concat(chunks);
}

function makeStreamObject(dictEntries: string, rawData: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`<< ${dictEntries} /Length ${rawData.length} >>\nstream\n`, "latin1"),
    rawData,
    Buffer.from("\nendstream", "latin1"),
  ]);
}

describe("PdfTextExtractor", () => {
  it("extracts text across multiple uncompressed and FlateDecode pages", () => {
    const page1Stream = Buffer.from(
      "BT /F1 12 Tf 72 720 Td (Quarterly Revenue Summary) Tj 0 -18 Td [(Total ) -250 (Growth: 28%)] TJ ET",
      "latin1",
    );
    const page2Compressed = NodeZlib.deflateSync(
      Buffer.from(
        "BT /F1 12 Tf 72 720 Td (Board Approval Notes) Tj T* (Action \\(Urgent\\): Review Budget) Tj ET",
        "latin1",
      ),
    );

    const pdf = buildPdf([
      { num: 1, content: "<< /Type /Catalog /Pages 2 0 R >>" },
      {
        num: 2,
        content:
          "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 7 0 R >> >> >>",
      },
      { num: 3, content: "<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>" },
      { num: 4, content: "<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>" },
      { num: 5, content: makeStreamObject("", page1Stream) },
      { num: 6, content: makeStreamObject("/Filter /FlateDecode", page2Compressed) },
      { num: 7, content: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
    ]);

    const pages = extractPdfPages(pdf);
    expect(pages).toEqual([
      {
        pageNumber: 1,
        lines: ["Quarterly Revenue Summary", "Total Growth: 28%"],
      },
      {
        pageNumber: 2,
        lines: ["Board Approval Notes", "Action (Urgent): Review Budget"],
      },
    ]);
  });

  it("decodes CJK Unicode text via /ToUnicode beginbfchar and beginbfrange CMaps", () => {
    // Map <0001> -> 财 (U+8D22), <0002> -> 务 (U+52A1), <0010>..<0011> -> 报 (U+62A5), 告 (U+544A)
    const cmapSource = [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "2 beginbfchar",
      "<0001> <8D22>",
      "<0002> <52A1>",
      "endbfchar",
      "1 beginbfrange",
      "<0010> <0011> [<62A5> <544A>]",
      "endbfrange",
      "1 beginbfrange",
      "<0020> <0021> <0032>",
      "endbfrange",
      "endcmap",
    ].join("\n");
    const cmapCompressed = NodeZlib.deflateSync(Buffer.from(cmapSource, "latin1"));
    const pageStream = NodeZlib.deflateSync(
      Buffer.from("BT /F0 14 Tf 50 700 Td <000100020010001100200021> Tj ET", "latin1"),
    );

    const pdf = buildPdf([
      { num: 1, content: "<< /Type /Catalog /Pages 2 0 R >>" },
      { num: 2, content: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      {
        num: 3,
        content:
          "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F0 5 0 R >> >> /Contents 4 0 R >>",
      },
      { num: 4, content: makeStreamObject("/Filter /FlateDecode", pageStream) },
      { num: 5, content: "<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>" },
      { num: 6, content: makeStreamObject("/Filter /FlateDecode", cmapCompressed) },
    ]);

    const pages = extractPdfPages(pdf);
    expect(pages).toEqual([
      {
        pageNumber: 1,
        lines: ["财务报告23"],
      },
    ]);
  });

  it("expands PDF 1.5 compressed /ObjStm object streams", () => {
    const obj1Body = "<< /Type /Catalog /Pages 2 0 R >>";
    const obj2Body = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
    const obj3Body = "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>";
    const body = `${obj1Body} ${obj2Body} ${obj3Body}`;
    const offset2 = obj1Body.length + 1;
    const offset3 = offset2 + obj2Body.length + 1;
    const header = `1 0 2 ${offset2} 3 ${offset3}\n`;
    const objStmRaw = NodeZlib.deflateSync(Buffer.from(`${header}${body}`, "latin1"));
    const pageStream = Buffer.from(
      "BT /F1 12 Tf 72 720 Td (Compressed Object Stream Hit) Tj ET",
      "latin1",
    );

    const pdf = buildPdf([
      {
        num: 10,
        content: makeStreamObject(
          `/Type /ObjStm /N 3 /First ${header.length} /Filter /FlateDecode`,
          objStmRaw,
        ),
      },
      { num: 4, content: makeStreamObject("", pageStream) },
    ]);

    const pages = extractPdfPages(pdf);
    expect(pages).toEqual([
      {
        pageNumber: 1,
        lines: ["Compressed Object Stream Hit"],
      },
    ]);
  });

  it("returns empty array safely for non-PDF or corrupted buffers", () => {
    expect(extractPdfPages(Buffer.from("not a pdf at all"))).toEqual([]);
    expect(
      extractPdfPages(
        Buffer.from(
          "%PDF-1.7\n1 0 obj << /Filter /FlateDecode >>\nstream\nBADDATA\nendstream\nendobj",
        ),
      ),
    ).toEqual([]);
  });
});
