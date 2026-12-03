// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  createDocumentTextSearchCache,
  discoverSearchableDocuments,
  searchWorkspaceDocuments,
} from "./DocumentTextSearch.ts";

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(
  files: ReadonlyArray<{ readonly name: string; readonly content: string }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.from(file.content, "utf8");
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildMinimalPdf(pageTexts: ReadonlyArray<string>): Buffer {
  const parts: string[] = ["%PDF-1.4\n"];
  const kidsRefs = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  parts.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  parts.push(
    `2 0 obj\n<< /Type /Pages /Kids [${kidsRefs}] /Count ${pageTexts.length} >>\nendobj\n`,
  );
  pageTexts.forEach((text, index) => {
    const pageObj = 3 + index * 2;
    const streamObj = pageObj + 1;
    const streamBody = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    parts.push(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /Contents ${streamObj} 0 R >>\nendobj\n`,
    );
    parts.push(
      `${streamObj} 0 obj\n<< /Length ${streamBody.length} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    );
  });
  parts.push("%%EOF\n");
  return Buffer.from(parts.join(""), "latin1");
}

function buildSampleDocx(paragraphs: ReadonlyArray<string>, commentText?: string): Buffer {
  const bodyXml = paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("");
  const entries: Array<{ name: string; content: string }> = [
    {
      name: "word/document.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`,
    },
  ];
  if (commentText) {
    entries.push({
      name: "word/comments.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1"><w:p><w:r><w:t>${commentText}</w:t></w:r></w:p></w:comment></w:comments>`,
    });
  }
  return buildStoredZip(entries);
}

function buildSamplePptx(
  slides: ReadonlyArray<{ readonly lines: ReadonlyArray<string>; readonly notes?: string }>,
): Buffer {
  const entries: Array<{ name: string; content: string }> = [];
  slides.forEach((slide, idx) => {
    const num = idx + 1;
    const paras = slide.lines.map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("");
    entries.push({
      name: `ppt/slides/slide${num}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>${paras}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });
    if (slide.notes) {
      entries.push({
        name: `ppt/notesSlides/notesSlide${num}.xml`,
        content: `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${slide.notes}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      });
    }
  });
  return buildStoredZip(entries);
}

function buildSampleXlsx(): Buffer {
  return buildStoredZip([
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: "xl/sharedStrings.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Northstar Launch Budget</t></si><si><t>Marketing</t></si></sst>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="4"><c r="A4" t="s"><v>1</v></c><c r="B4" t="inlineStr"><is><t>Northstar Q4 Allocation</t></is></c></row></sheetData></worksheet>`,
    },
  ]);
}

const withTempWorkspace = (prefix = "t3-doc-search-") =>
  Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );

describe("DocumentTextSearch", () => {
  it.live(
    "extracts and searches .docx, .xlsx, .pptx, and .pdf with human-readable location labels",
    () =>
      Effect.gen(function* () {
        const cwd = yield* withTempWorkspace();
        yield* Effect.promise(() =>
          NodeFSP.mkdir(NodePath.join(cwd, "decks"), { recursive: true }),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(cwd, "proposal.docx"),
            buildSampleDocx(
              ["Intro paragraph", "Northstar kickoff milestone"],
              "Double-check Northstar legal signoff",
            ),
          ),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(cwd, "budget.xlsx"), buildSampleXlsx()),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(cwd, "decks/pitch.pptx"),
            buildSamplePptx([
              { lines: ["Cover Slide"] },
              { lines: ["Northstar Roadmap"], notes: "Mention Northstar pricing in Q4" },
            ]),
          ),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(cwd, "handout.pdf"),
            buildMinimalPdf(["Agenda Overview", "Appendix: Northstar Metrics"]),
          ),
        );

        const candidates = yield* Effect.promise(() =>
          discoverSearchableDocuments({ cwd, isIgnored: () => false }),
        );
        expect(candidates).toEqual([
          "budget.xlsx",
          "decks/pitch.pptx",
          "handout.pdf",
          "proposal.docx",
        ]);

        const cache = createDocumentTextSearchCache();
        const result = yield* Effect.promise(() =>
          searchWorkspaceDocuments({
            cwd,
            candidatePaths: candidates,
            cache,
            input: {
              query: "northstar",
              limit: 50,
              caseSensitive: false,
              wholeWord: true,
              useRegex: false,
            },
            maxMatches: 50,
          }),
        );

        expect(result.truncated).toBe(false);
        expect(
          result.matches.map((match) => ({
            path: match.path,
            lineNumber: match.lineNumber,
            locationLabel: match.locationLabel,
            matched: match.matchRanges.map((range) =>
              match.lineContent.slice(range.start, range.end),
            ),
          })),
        ).toEqual([
          {
            path: "budget.xlsx",
            lineNumber: 1,
            locationLabel: "Budget!A1",
            matched: ["Northstar"],
          },
          {
            path: "budget.xlsx",
            lineNumber: 4,
            locationLabel: "Budget!B4",
            matched: ["Northstar"],
          },
          {
            path: "decks/pitch.pptx",
            lineNumber: 2,
            locationLabel: "Slide 2",
            matched: ["Northstar"],
          },
          {
            path: "decks/pitch.pptx",
            lineNumber: 2,
            locationLabel: "Slide 2 · Notes",
            matched: ["Northstar"],
          },
          { path: "handout.pdf", lineNumber: 2, locationLabel: "P.2", matched: ["Northstar"] },
          { path: "proposal.docx", lineNumber: 2, locationLabel: "¶ 2", matched: ["Northstar"] },
          {
            path: "proposal.docx",
            lineNumber: 3,
            locationLabel: "Comment 1",
            matched: ["Northstar"],
          },
        ]);
      }),
  );

  it.live(
    "supports whole-word, case-sensitive, ReDoS/invalid regex fallback, nested paragraphs, symlink skip, and cache invalidation",
    () =>
      Effect.gen(function* () {
        const cwd = yield* withTempWorkspace();
        const outside = yield* withTempWorkspace("t3-doc-outside-");
        const docPath = NodePath.join(cwd, "long.docx");
        const longParagraph = `${"alpha ".repeat(40)}TargetPhrase${" beta".repeat(40)}`;
        yield* Effect.promise(() =>
          NodeFSP.writeFile(docPath, buildSampleDocx([longParagraph, "targetphraseX"])),
        );

        // Symlinked docx pointing outside the workspace must be ignored by discovery and search.
        const outsideDoc = NodePath.join(outside, "secret.docx");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(outsideDoc, buildSampleDocx(["TargetPhrase secret"])),
        );
        yield* Effect.promise(() => NodeFSP.symlink(outsideDoc, NodePath.join(cwd, "linked.docx")));
        expect(
          yield* Effect.promise(() => discoverSearchableDocuments({ cwd, isIgnored: () => false })),
        ).toEqual(["long.docx"]);

        const cache = createDocumentTextSearchCache();
        const windowed = yield* Effect.promise(() =>
          searchWorkspaceDocuments({
            cwd,
            candidatePaths: ["long.docx", "linked.docx"],
            cache,
            input: {
              query: "TargetPhrase",
              limit: 20,
              caseSensitive: true,
              wholeWord: true,
              useRegex: false,
            },
            maxMatches: 20,
          }),
        );
        expect(windowed.matches).toHaveLength(1);
        const hit = windowed.matches[0]!;
        expect(hit.path).toBe("long.docx");
        expect(hit.lineContent.startsWith("…")).toBe(true);
        expect(hit.lineContent.endsWith("…")).toBe(true);
        expect(hit.lineContent.slice(hit.matchRanges[0]!.start, hit.matchRanges[0]!.end)).toBe(
          "TargetPhrase",
        );

        // Invalid and unsafe nested-quantifier regexes fall back cleanly to literal search.
        for (const pattern of ["[unclosed", "(a+)+$"]) {
          const fallback = yield* Effect.promise(() =>
            searchWorkspaceDocuments({
              cwd,
              candidatePaths: ["long.docx"],
              cache,
              input: {
                query: pattern,
                limit: 20,
                caseSensitive: false,
                wholeWord: false,
                useRegex: true,
              },
              maxMatches: 20,
            }),
          );
          expect(fallback.regexFallbackError).toBeTruthy();
        }

        // Nested <w:p> inside a drawing textbox preserves both outer and inner paragraph text.
        const nestedDocx = buildStoredZip([
          {
            name: "word/document.xml",
            content:
              '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>OuterBefore </w:t></w:r><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>InnerTextbox</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r><w:r><w:t>OuterAfter</w:t></w:r></w:p></w:body></w:document>',
          },
        ]);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(cwd, "nested.docx"), nestedDocx),
        );
        const nestedSearch = yield* Effect.promise(() =>
          searchWorkspaceDocuments({
            cwd,
            candidatePaths: ["nested.docx"],
            cache,
            input: {
              query: "OuterAfter",
              limit: 10,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            },
            maxMatches: 10,
          }),
        );
        expect(nestedSearch.matches).toHaveLength(1);
        expect(nestedSearch.matches[0]?.lineContent).toContain("OuterBefore");
        expect(nestedSearch.matches[0]?.lineContent).toContain("OuterAfter");

        // Updating the file changes size/mtime and invalidates the cached segments.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(docPath, buildSampleDocx(["Updated FreshKeyword content"])),
        );
        const refreshed = yield* Effect.promise(() =>
          searchWorkspaceDocuments({
            cwd,
            candidatePaths: ["long.docx"],
            cache,
            input: {
              query: "FreshKeyword",
              limit: 20,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            },
            maxMatches: 20,
          }),
        );
        expect(refreshed.matches).toHaveLength(1);
        expect(refreshed.matches[0]?.locationLabel).toBe("¶ 1");
      }),
  );

  it.live(
    "deduplicates concurrent document extractions, guards invalidation races, and exits promptly on AbortSignal",
    () =>
      Effect.gen(function* () {
        const cwd = yield* withTempWorkspace("t3-doc-abort-");
        const docPath = NodePath.join(cwd, "report.docx");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(docPath, buildSampleDocx(["Concurrent alpha keyword"])),
        );

        let extractCalls = 0;
        let releaseExtract: (() => void) | undefined;
        let extractStarted: (() => void) | undefined;
        const startedPromise = new Promise<void>((resolve) => {
          extractStarted = resolve;
        });
        const releasePromise = new Promise<void>((resolve) => {
          releaseExtract = resolve;
        });

        const cache = createDocumentTextSearchCache({
          extract: async () => {
            extractCalls += 1;
            extractStarted?.();
            await releasePromise;
            return [{ lineNumber: 1, locationLabel: "¶ 1", text: "Concurrent alpha keyword" }];
          },
        });

        const p1 = cache.getOrExtract(docPath, ".docx");
        const p2 = cache.getOrExtract(docPath, ".docx");
        const p3 = cache.getOrExtract(docPath, ".docx");
        yield* Effect.promise(() => startedPromise);
        releaseExtract?.();
        const [r1, r2, r3] = yield* Effect.promise(() => Promise.all([p1, p2, p3]));
        expect(extractCalls).toBe(1);
        expect(r1).toEqual(r2);
        expect(r2).toEqual(r3);

        // Pre-aborted discovery returns empty immediately.
        const abortedDiscovery = yield* Effect.promise(() =>
          discoverSearchableDocuments({
            cwd,
            isIgnored: () => false,
            signal: AbortSignal.abort(),
          }),
        );
        expect(abortedDiscovery).toEqual([]);

        // Interrupting an Effect-wrapped searchWorkspaceDocuments aborts immediately without waiting.
        let neverResolveStarted: (() => void) | undefined;
        const slowStarted = new Promise<void>((resolve) => {
          neverResolveStarted = resolve;
        });
        let finishSlow: (() => void) | undefined;
        const slowDone = new Promise<void>((resolve) => {
          finishSlow = resolve;
        });
        let observedSignal: AbortSignal | undefined;
        const slowCache = createDocumentTextSearchCache({
          extract: async () => {
            neverResolveStarted?.();
            await slowDone;
            return [{ lineNumber: 1, locationLabel: "¶ 1", text: "Slow needle" }];
          },
        });
        const searchFiber = yield* Effect.forkChild(
          Effect.promise((signal) => {
            observedSignal = signal;
            return searchWorkspaceDocuments({
              cwd,
              candidatePaths: ["report.docx"],
              cache: slowCache,
              input: {
                query: "needle",
                limit: 10,
                caseSensitive: false,
                wholeWord: false,
                useRegex: false,
              },
              maxMatches: 10,
              signal,
            });
          }),
        );
        yield* Effect.promise(() => slowStarted);
        yield* Fiber.interrupt(searchFiber);
        expect(observedSignal?.aborted).toBe(true);

        // Invalidating while slow extraction is still pending prevents caching stale segments.
        slowCache.invalidate(docPath);
        finishSlow?.();
        yield* Effect.promise(() => slowDone);
      }),
  );
});
