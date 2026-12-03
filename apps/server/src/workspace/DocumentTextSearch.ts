// @effect-diagnostics nodeBuiltinImport:off - direct fs/path/zip reading for document full-text search
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ProjectContentMatch, ProjectSearchContentsInput } from "@t3tools/contracts";
import { SaxesParser } from "saxes";
import yauzl from "yauzl";

import { extractPdfPages } from "./PdfTextExtractor.ts";

export const SEARCHABLE_DOCUMENT_EXTENSIONS = [".docx", ".xlsx", ".pptx", ".pdf"] as const;
export type SearchableDocumentExtension = (typeof SEARCHABLE_DOCUMENT_EXTENSIONS)[number];

export interface DocumentTextSegment {
  readonly lineNumber: number;
  readonly locationLabel: string;
  readonly text: string;
}

interface CachedDocumentEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly approxBytes: number;
  readonly segments: ReadonlyArray<DocumentTextSegment>;
}

export interface DocumentTextSearchCache {
  readonly getOrExtract: (
    absolutePath: string,
    extension: SearchableDocumentExtension,
    preStat?: { readonly mtimeMs: number; readonly size: number },
  ) => Promise<ReadonlyArray<DocumentTextSegment> | undefined>;
  readonly invalidate: (absolutePath: string) => void;
  readonly clear: () => void;
}

const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const MAX_XML_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_SEGMENTS_PER_DOCUMENT = 25_000;
const MAX_MATCHES_PER_DOCUMENT = 100;
const MAX_DISCOVERED_DOCUMENTS = 400;
const MAX_WALKED_DIRECTORIES = 4_000;
const DOCUMENT_SEARCH_CONCURRENCY = 4;
const CACHE_MAX_ENTRIES = MAX_DISCOVERED_DOCUMENTS;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const SNIPPET_MAX_LENGTH = 240;
const SNIPPET_LEADING_CONTEXT = 64;

const SKIPPED_WALK_DIRS = new Set([
  ".git",
  ".t3",
  ".anywork",
  "node_modules",
  ".next",
  ".turbo",
  "dist",
  "build",
  "coverage",
  ".venv",
  "__pycache__",
]);

const WORD_CHARACTER = /[\p{Letter}\p{Mark}\p{Number}_]/u;

function getSearchableDocumentExtension(filePath: string): SearchableDocumentExtension | undefined {
  const lower = filePath.toLowerCase();
  for (const extension of SEARCHABLE_DOCUMENT_EXTENSIONS) {
    if (lower.endsWith(extension)) return extension;
  }
  return undefined;
}

export function isSearchableDocumentPath(filePath: string): boolean {
  return getSearchableDocumentExtension(filePath) !== undefined;
}

function escapeRegExp(input: string): string {
  return input.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

function codePointAt(line: string, index: number): string | undefined {
  const codePoint = line.codePointAt(index);
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint);
}

function codePointBefore(line: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const previousCodeUnit = line.charCodeAt(index - 1);
  const previousIndex =
    previousCodeUnit >= 0xdc00 && previousCodeUnit <= 0xdfff ? index - 2 : index - 1;
  return codePointAt(line, previousIndex);
}

function isWholeWordRange(
  line: string,
  range: { readonly start: number; readonly end: number },
): boolean {
  if (range.end <= range.start) return false;
  const isWord = (character: string | undefined) =>
    character !== undefined && WORD_CHARACTER.test(character);
  const leftIsBoundary =
    range.start === 0 ||
    !isWord(codePointBefore(line, range.start)) ||
    !isWord(codePointAt(line, range.start));
  const rightIsBoundary =
    range.end >= line.length ||
    !isWord(codePointAt(line, range.end)) ||
    !isWord(codePointBefore(line, range.end));
  return leftIsBoundary && rightIsBoundary;
}

const MAX_TOTAL_ZIP_XML_BYTES = 32 * 1024 * 1024;
const MAX_REGEX_QUERY_LENGTH = 256;

// Reject patterns prone to catastrophic backtracking (nested quantifiers, backreferences, lookbehinds).
function isSafeSearchRegex(pattern: string): boolean {
  if (pattern.length > MAX_REGEX_QUERY_LENGTH) return false;
  if (/\\[1-9]/.test(pattern)) return false;
  if (/\(\?<[=!]/.test(pattern)) return false;
  // Detect repeated quantified groups such as `(a+)+`, `(.*a){2,}`, `(\w+)*`.
  let groupHasQuantifierStack: boolean[] = [];
  let inCharClass = false;
  let escaped = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "]") {
      inCharClass = false;
      continue;
    }
    if (inCharClass) continue;
    if (ch === "(") {
      groupHasQuantifierStack.push(false);
    } else if (ch === ")") {
      const hadInnerQuantifier = groupHasQuantifierStack.pop() ?? false;
      const next = pattern[i + 1];
      const hasOuterQuantifier = next === "+" || next === "*" || next === "{";
      if (hadInnerQuantifier && hasOuterQuantifier) {
        return false;
      }
      if ((hadInnerQuantifier || hasOuterQuantifier) && groupHasQuantifierStack.length > 0) {
        groupHasQuantifierStack[groupHasQuantifierStack.length - 1] = true;
      }
    } else if ((ch === "+" || ch === "*" || ch === "{") && groupHasQuantifierStack.length > 0) {
      groupHasQuantifierStack[groupHasQuantifierStack.length - 1] = true;
    }
  }
  return true;
}

function readZipEntries(
  absolutePath: string,
  shouldRead: (entryName: string) => boolean,
): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const entries = new Map<string, string>();
    yauzl.open(absolutePath, { lazyEntries: true, autoClose: true }, (openErr, zipFile) => {
      if (openErr || !zipFile) {
        resolve(entries);
        return;
      }

      let finished = false;
      let cumulativeBytes = 0;
      const done = () => {
        if (finished) return;
        finished = true;
        resolve(entries);
      };

      zipFile.on("error", done);
      zipFile.on("end", done);

      zipFile.on("entry", (entry: yauzl.Entry) => {
        if (
          cumulativeBytes >= MAX_TOTAL_ZIP_XML_BYTES ||
          entry.fileName.endsWith("/") ||
          entry.uncompressedSize > MAX_XML_ENTRY_BYTES ||
          cumulativeBytes + entry.uncompressedSize > MAX_TOTAL_ZIP_XML_BYTES ||
          !shouldRead(entry.fileName)
        ) {
          zipFile.readEntry();
          return;
        }

        zipFile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            zipFile.readEntry();
            return;
          }
          const chunks: Buffer[] = [];
          let entryBytes = 0;
          let exceeded = false;
          let advanced = false;
          const advance = () => {
            if (advanced) return;
            advanced = true;
            zipFile.readEntry();
          };
          stream.on("data", (chunk: Buffer) => {
            entryBytes += chunk.length;
            if (
              entryBytes > MAX_XML_ENTRY_BYTES ||
              cumulativeBytes + entryBytes > MAX_TOTAL_ZIP_XML_BYTES
            ) {
              exceeded = true;
              stream.destroy();
              advance();
              return;
            }
            chunks.push(chunk);
          });
          stream.on("error", advance);
          stream.on("close", advance);
          stream.on("end", () => {
            if (!exceeded) {
              cumulativeBytes += entryBytes;
              entries.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            }
            advance();
          });
        });
      });

      zipFile.readEntry();
    });
  });
}

function xmlLocalName(name: string): string {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

function parseWordXmlParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const parser = new SaxesParser();
  const paragraphStack: string[] = [];
  let textDepth = 0;
  let deletedDepth = 0;

  parser.on("opentag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "del" || local === "delText") {
      deletedDepth += 1;
      return;
    }
    if (deletedDepth > 0) return;
    if (local === "p") {
      paragraphStack.push("");
    } else if (paragraphStack.length > 0 && local === "t") {
      textDepth += 1;
    } else if (paragraphStack.length > 0 && (local === "tab" || local === "br" || local === "cr")) {
      paragraphStack[paragraphStack.length - 1] += " ";
    }
  });

  parser.on("text", (text) => {
    if (paragraphStack.length > 0 && textDepth > 0 && deletedDepth === 0) {
      paragraphStack[paragraphStack.length - 1] += text;
    }
  });

  parser.on("closetag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "del" || local === "delText") {
      deletedDepth = Math.max(0, deletedDepth - 1);
      return;
    }
    if (local === "t") {
      textDepth = Math.max(0, textDepth - 1);
    } else if (local === "p") {
      const completed = paragraphStack.pop() ?? "";
      const normalized = completed.replace(/\s+/g, " ").trim();
      if (normalized.length > 0) paragraphs.push(normalized);
      if (paragraphStack.length === 0) {
        textDepth = 0;
      }
    }
  });

  parser.on("error", () => {});
  parser.write(xml).close();
  return paragraphs;
}

async function extractDocxSegments(absolutePath: string): Promise<DocumentTextSegment[]> {
  const xmlFiles = await readZipEntries(
    absolutePath,
    (name) =>
      name === "word/document.xml" ||
      name === "word/comments.xml" ||
      /^word\/(?:header|footer)\d*\.xml$/i.test(name),
  );

  const segments: DocumentTextSegment[] = [];
  const documentXml = xmlFiles.get("word/document.xml");
  if (documentXml) {
    const paragraphs = parseWordXmlParagraphs(documentXml);
    for (let i = 0; i < paragraphs.length && segments.length < MAX_SEGMENTS_PER_DOCUMENT; i += 1) {
      segments.push({
        lineNumber: i + 1,
        locationLabel: `¶ ${i + 1}`,
        text: paragraphs[i]!,
      });
    }
  }

  const auxEntries = [...xmlFiles.entries()]
    .filter(([name]) => name !== "word/document.xml")
    .toSorted(([a], [b]) => a.localeCompare(b));
  for (const [name, xml] of auxEntries) {
    if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) break;
    const isComment = name === "word/comments.xml";
    const isHeader = name.toLowerCase().includes("header");
    const paragraphs = parseWordXmlParagraphs(xml);
    for (let i = 0; i < paragraphs.length && segments.length < MAX_SEGMENTS_PER_DOCUMENT; i += 1) {
      segments.push({
        lineNumber: segments.length + 1,
        locationLabel: isComment ? `Comment ${i + 1}` : isHeader ? "Header" : "Footer",
        text: paragraphs[i]!,
      });
    }
  }

  return segments;
}

function parsePresentationParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const parser = new SaxesParser();
  const paragraphStack: string[] = [];
  let textDepth = 0;
  let slideNumFieldDepth = 0;

  parser.on("opentag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "p") {
      paragraphStack.push("");
    } else if (paragraphStack.length > 0 && local === "fld" && tag.attributes.type === "slidenum") {
      slideNumFieldDepth += 1;
    } else if (paragraphStack.length > 0 && local === "t" && slideNumFieldDepth === 0) {
      textDepth += 1;
    } else if (paragraphStack.length > 0 && (local === "br" || local === "tab")) {
      paragraphStack[paragraphStack.length - 1] += " ";
    }
  });

  parser.on("text", (text) => {
    if (paragraphStack.length > 0 && textDepth > 0 && slideNumFieldDepth === 0) {
      paragraphStack[paragraphStack.length - 1] += text;
    }
  });

  parser.on("closetag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "fld") {
      slideNumFieldDepth = Math.max(0, slideNumFieldDepth - 1);
    } else if (local === "t") {
      textDepth = Math.max(0, textDepth - 1);
    } else if (local === "p") {
      const completed = paragraphStack.pop() ?? "";
      const normalized = completed.replace(/\s+/g, " ").trim();
      if (normalized.length > 0) paragraphs.push(normalized);
      if (paragraphStack.length === 0) {
        textDepth = 0;
      }
    }
  });

  parser.on("error", () => {});
  parser.write(xml).close();
  return paragraphs;
}

function parseNotesSlideTarget(relsXml: string): string | undefined {
  const match = /Target=["']([^"']*notesSlide\d+\.xml)["']/i.exec(relsXml);
  if (!match) return undefined;
  const raw = match[1]!.replace(/^\.\.\//, "ppt/");
  return raw.startsWith("ppt/") ? raw : `ppt/notesSlides/${NodePath.posix.basename(raw)}`;
}

async function extractPptxSegments(absolutePath: string): Promise<DocumentTextSegment[]> {
  const xmlFiles = await readZipEntries(
    absolutePath,
    (name) =>
      /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/i.test(name),
  );

  const slides = [...xmlFiles.keys()]
    .map((name) => {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
      return match ? { name, slideNumber: Number(match[1]) } : undefined;
    })
    .filter((entry): entry is { name: string; slideNumber: number } => entry !== undefined)
    .toSorted((a, b) => a.slideNumber - b.slideNumber);

  const segments: DocumentTextSegment[] = [];
  const consumedNotes = new Set<string>();

  for (const slide of slides) {
    if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) break;
    const xml = xmlFiles.get(slide.name);
    if (xml) {
      for (const text of parsePresentationParagraphs(xml)) {
        if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) break;
        segments.push({
          lineNumber: slide.slideNumber,
          locationLabel: `Slide ${slide.slideNumber}`,
          text,
        });
      }
    }

    const relsPath = `ppt/slides/_rels/slide${slide.slideNumber}.xml.rels`;
    const relsXml = xmlFiles.get(relsPath);
    const notesPath =
      (relsXml ? parseNotesSlideTarget(relsXml) : undefined) ??
      `ppt/notesSlides/notesSlide${slide.slideNumber}.xml`;
    const notesXml = xmlFiles.get(notesPath);
    if (notesXml && !consumedNotes.has(notesPath)) {
      consumedNotes.add(notesPath);
      for (const text of parsePresentationParagraphs(notesXml)) {
        if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) break;
        segments.push({
          lineNumber: slide.slideNumber,
          locationLabel: `Slide ${slide.slideNumber} · Notes`,
          text,
        });
      }
    }
  }

  return segments;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const parser = new SaxesParser();
  let inItem = false;
  let inText = false;
  let inPhonetic = false;
  let current = "";

  parser.on("opentag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "si") {
      inItem = true;
      current = "";
    } else if (inItem && local === "rPh") {
      inPhonetic = true;
    } else if (inItem && !inPhonetic && local === "t") {
      inText = true;
    }
  });

  parser.on("text", (text) => {
    if (inItem && inText && !inPhonetic) {
      current += text;
    }
  });

  parser.on("closetag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "rPh") {
      inPhonetic = false;
    } else if (local === "t") {
      inText = false;
    } else if (local === "si") {
      strings.push(current);
      inItem = false;
      inText = false;
      current = "";
    }
  });

  parser.on("error", () => {});
  parser.write(xml).close();
  return strings;
}

function parseWorkbookSheets(
  workbookXml: string | undefined,
  relsXml: string | undefined,
): Array<{ readonly name: string; readonly targetPath: string }> {
  if (!workbookXml) return [];
  const relTargets = new Map<string, string>();
  if (relsXml) {
    const relParser = new SaxesParser();
    relParser.on("opentag", (tag) => {
      if (xmlLocalName(tag.name) !== "Relationship") return;
      const id = tag.attributes.Id;
      const target = tag.attributes.Target;
      if (typeof id === "string" && typeof target === "string") {
        const cleaned = target.replace(/^\/+/, "");
        const normalized = cleaned.startsWith("xl/") ? cleaned : `xl/${cleaned}`;
        relTargets.set(id, normalized);
      }
    });
    relParser.on("error", () => {});
    relParser.write(relsXml).close();
  }

  const sheets: Array<{ readonly name: string; readonly targetPath: string }> = [];
  const wbParser = new SaxesParser();
  let index = 0;
  wbParser.on("opentag", (tag) => {
    if (xmlLocalName(tag.name) !== "sheet") return;
    index += 1;
    const name = typeof tag.attributes.name === "string" ? tag.attributes.name : `Sheet${index}`;
    const relId =
      typeof tag.attributes["r:id"] === "string"
        ? tag.attributes["r:id"]
        : typeof tag.attributes.id === "string"
          ? tag.attributes.id
          : undefined;
    const targetPath =
      (relId ? relTargets.get(relId) : undefined) ?? `xl/worksheets/sheet${index}.xml`;
    sheets.push({ name, targetPath });
  });
  wbParser.on("error", () => {});
  wbParser.write(workbookXml).close();
  return sheets;
}

function parseWorksheetCells(
  sheetName: string,
  xml: string,
  sharedStrings: ReadonlyArray<string>,
  segments: DocumentTextSegment[],
): void {
  const parser = new SaxesParser();
  let currentRow = 1;
  let cellRef = "";
  let cellType = "";
  let inValue = false;
  let inInlineStr = false;
  let inInlineText = false;
  let valueText = "";

  parser.on("opentag", (tag) => {
    if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) return;
    const local = xmlLocalName(tag.name);
    if (local === "row") {
      const rAttr = Number(tag.attributes.r);
      currentRow = Number.isFinite(rAttr) && rAttr > 0 ? rAttr : currentRow + 1;
    } else if (local === "c") {
      cellRef = typeof tag.attributes.r === "string" ? tag.attributes.r : `R${currentRow}`;
      cellType = typeof tag.attributes.t === "string" ? tag.attributes.t : "";
      valueText = "";
      inValue = false;
      inInlineStr = false;
      inInlineText = false;
    } else if (local === "v") {
      inValue = true;
    } else if (local === "is") {
      inInlineStr = true;
    } else if (inInlineStr && local === "t") {
      inInlineText = true;
    }
  });

  parser.on("text", (text) => {
    if (inValue || (inInlineStr && inInlineText)) {
      valueText += text;
    }
  });

  parser.on("closetag", (tag) => {
    const local = xmlLocalName(tag.name);
    if (local === "v") {
      inValue = false;
    } else if (local === "t") {
      inInlineText = false;
    } else if (local === "is") {
      inInlineStr = false;
    } else if (local === "c") {
      if (segments.length < MAX_SEGMENTS_PER_DOCUMENT) {
        let resolved = valueText;
        if (cellType === "s") {
          const idx = Number(valueText.trim());
          resolved = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "b") {
          resolved =
            valueText.trim() === "1" ? "TRUE" : valueText.trim() === "0" ? "FALSE" : valueText;
        }
        const normalized = resolved.replace(/\s+/g, " ").trim();
        if (normalized.length > 0) {
          const rowMatch = /(\d+)$/.exec(cellRef);
          const lineNumber = rowMatch ? Math.max(1, Number(rowMatch[1])) : Math.max(1, currentRow);
          segments.push({
            lineNumber,
            locationLabel: `${sheetName}!${cellRef}`,
            text: normalized,
          });
        }
      }
      cellRef = "";
      cellType = "";
      valueText = "";
    }
  });

  parser.on("error", () => {});
  parser.write(xml).close();
}

async function extractXlsxSegments(absolutePath: string): Promise<DocumentTextSegment[]> {
  const xmlFiles = await readZipEntries(
    absolutePath,
    (name) =>
      name === "xl/sharedStrings.xml" ||
      name === "xl/workbook.xml" ||
      name === "xl/_rels/workbook.xml.rels" ||
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  );

  const sharedStringsXml = xmlFiles.get("xl/sharedStrings.xml");
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  let sheets = parseWorkbookSheets(
    xmlFiles.get("xl/workbook.xml"),
    xmlFiles.get("xl/_rels/workbook.xml.rels"),
  );
  if (sheets.length === 0) {
    sheets = [...xmlFiles.keys()]
      .map((name) => {
        const match = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(name);
        return match
          ? { name: `Sheet${match[1]}`, targetPath: name, order: Number(match[1]) }
          : undefined;
      })
      .filter(
        (item): item is { name: string; targetPath: string; order: number } => item !== undefined,
      )
      .toSorted((a, b) => a.order - b.order);
  }

  const segments: DocumentTextSegment[] = [];
  for (const sheet of sheets) {
    if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) break;
    const sheetXml = xmlFiles.get(sheet.targetPath);
    if (!sheetXml) continue;
    parseWorksheetCells(sheet.name, sheetXml, sharedStrings, segments);
  }
  return segments;
}

async function extractPdfSegments(absolutePath: string): Promise<DocumentTextSegment[]> {
  const buffer = await NodeFSP.readFile(absolutePath);
  const pages = extractPdfPages(buffer);
  const segments: DocumentTextSegment[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      if (segments.length >= MAX_SEGMENTS_PER_DOCUMENT) return segments;
      segments.push({
        lineNumber: page.pageNumber,
        locationLabel: `P.${page.pageNumber}`,
        text: line,
      });
    }
  }
  return segments;
}

async function extractDocumentSegments(
  absolutePath: string,
  extension: SearchableDocumentExtension,
): Promise<ReadonlyArray<DocumentTextSegment>> {
  try {
    switch (extension) {
      case ".docx":
        return await extractDocxSegments(absolutePath);
      case ".pptx":
        return await extractPptxSegments(absolutePath);
      case ".xlsx":
        return await extractXlsxSegments(absolutePath);
      case ".pdf":
        return await extractPdfSegments(absolutePath);
    }
  } catch {
    return [];
  }
}

interface InFlightDocumentExtraction {
  readonly mtimeMs: number;
  readonly size: number;
  readonly state: { invalidated: boolean };
  readonly promise: Promise<ReadonlyArray<DocumentTextSegment>>;
}

export function createDocumentTextSearchCache(options?: {
  readonly extract?: (
    absolutePath: string,
    extension: SearchableDocumentExtension,
  ) => Promise<ReadonlyArray<DocumentTextSegment>>;
}): DocumentTextSearchCache {
  const entries = new Map<string, CachedDocumentEntry>();
  const inFlight = new Map<string, InFlightDocumentExtraction>();
  const extract = options?.extract ?? extractDocumentSegments;
  let totalApproxBytes = 0;

  const evictOldest = () => {
    while (entries.size > CACHE_MAX_ENTRIES || totalApproxBytes > CACHE_MAX_BYTES) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = entries.get(oldestKey);
      entries.delete(oldestKey);
      if (oldest) totalApproxBytes -= oldest.approxBytes;
    }
  };

  return {
    getOrExtract: async (absolutePath, extension, preStat) => {
      let mtimeMs: number;
      let size: number;
      if (preStat !== undefined) {
        mtimeMs = preStat.mtimeMs;
        size = preStat.size;
      } else {
        let stat: Awaited<ReturnType<typeof NodeFSP.stat>>;
        try {
          stat = await NodeFSP.stat(absolutePath);
        } catch {
          const existing = entries.get(absolutePath);
          if (existing) {
            entries.delete(absolutePath);
            totalApproxBytes -= existing.approxBytes;
          }
          return undefined;
        }
        if (!stat.isFile()) {
          return undefined;
        }
        mtimeMs = stat.mtimeMs;
        size = stat.size;
      }
      if (size === 0 || size > MAX_DOCUMENT_BYTES) {
        return undefined;
      }

      const cached = entries.get(absolutePath);
      if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
        entries.delete(absolutePath);
        entries.set(absolutePath, cached);
        return cached.segments;
      }

      const existingInFlight = inFlight.get(absolutePath);
      if (
        existingInFlight &&
        !existingInFlight.state.invalidated &&
        existingInFlight.mtimeMs === mtimeMs &&
        existingInFlight.size === size
      ) {
        return await existingInFlight.promise;
      }

      const state = { invalidated: false };
      let record: InFlightDocumentExtraction;
      const promise = Promise.resolve()
        .then(() => extract(absolutePath, extension))
        .then((segments) => {
          if (!state.invalidated) {
            let approxBytes = 64;
            for (const segment of segments) {
              approxBytes += (segment.text.length + segment.locationLabel.length) * 2 + 24;
            }
            const previous = entries.get(absolutePath);
            if (previous) {
              entries.delete(absolutePath);
              totalApproxBytes -= previous.approxBytes;
            }
            entries.set(absolutePath, {
              mtimeMs,
              size,
              approxBytes,
              segments,
            });
            totalApproxBytes += approxBytes;
            evictOldest();
          }
          return segments;
        })
        .finally(() => {
          if (inFlight.get(absolutePath) === record) {
            inFlight.delete(absolutePath);
          }
        });
      record = {
        mtimeMs,
        size,
        state,
        promise,
      };
      inFlight.set(absolutePath, record);
      return await promise;
    },

    invalidate: (absolutePath) => {
      const pending = inFlight.get(absolutePath);
      if (pending) {
        pending.state.invalidated = true;
        inFlight.delete(absolutePath);
      }
      const existing = entries.get(absolutePath);
      if (!existing) return;
      entries.delete(absolutePath);
      totalApproxBytes -= existing.approxBytes;
    },

    clear: () => {
      for (const pending of inFlight.values()) {
        pending.state.invalidated = true;
      }
      inFlight.clear();
      entries.clear();
      totalApproxBytes = 0;
    },
  };
}

function windowSnippet(
  text: string,
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
): {
  readonly lineContent: string;
  readonly matchRanges: Array<{ readonly start: number; readonly end: number }>;
} {
  if (text.length <= SNIPPET_MAX_LENGTH) {
    return {
      lineContent: text,
      matchRanges: ranges.map((range) => ({ start: range.start, end: range.end })),
    };
  }

  const first = ranges[0];
  const rawStart = first ? Math.max(0, first.start - SNIPPET_LEADING_CONTEXT) : 0;
  const start =
    rawStart > 0 && rawStart + SNIPPET_MAX_LENGTH > text.length
      ? Math.max(0, text.length - SNIPPET_MAX_LENGTH)
      : rawStart;
  const end = Math.min(text.length, start + SNIPPET_MAX_LENGTH);
  const hasPrefix = start > 0;
  const hasSuffix = end < text.length;
  const prefixOffset = hasPrefix ? 1 : 0;
  const lineContent = `${hasPrefix ? "…" : ""}${text.slice(start, end)}${hasSuffix ? "…" : ""}`;

  const shiftedRanges: Array<{ readonly start: number; readonly end: number }> = [];
  for (const range of ranges) {
    if (range.end <= start || range.start >= end) continue;
    const clippedStart = Math.max(range.start, start) - start + prefixOffset;
    const clippedEnd = Math.min(range.end, end) - start + prefixOffset;
    if (clippedEnd > clippedStart) {
      shiftedRanges.push({ start: clippedStart, end: clippedEnd });
    }
  }

  return { lineContent, matchRanges: shiftedRanges };
}

function compileMatcher(input: Omit<ProjectSearchContentsInput, "cwd">): {
  readonly regex: RegExp;
  readonly literalLower?: string | undefined;
  readonly regexFallbackError?: string | undefined;
} {
  const flags = input.caseSensitive ? "gu" : "giu";
  if (input.useRegex) {
    if (!isSafeSearchRegex(input.query)) {
      return {
        regex: new RegExp(escapeRegExp(input.query), flags),
        literalLower: input.caseSensitive ? undefined : input.query.toLowerCase(),
        regexFallbackError:
          "Regular expression is too complex for document search; using literal match.",
      };
    }
    try {
      return { regex: new RegExp(input.query, flags) };
    } catch (error) {
      const regexFallbackError = error instanceof Error ? error.message : "Invalid regex";
      return {
        regex: new RegExp(escapeRegExp(input.query), flags),
        literalLower: input.caseSensitive ? undefined : input.query.toLowerCase(),
        regexFallbackError,
      };
    }
  }
  return {
    regex: new RegExp(escapeRegExp(input.query), flags),
    literalLower: input.caseSensitive ? undefined : input.query.toLowerCase(),
  };
}

function findSegmentRanges(
  text: string,
  regex: RegExp,
  literalLower: string | undefined,
  literalExact: string | undefined,
  wholeWord: boolean,
): Array<{ readonly start: number; readonly end: number }> {
  if (literalLower !== undefined && !text.toLowerCase().includes(literalLower)) {
    return [];
  }
  if (literalExact !== undefined && !text.includes(literalExact)) {
    return [];
  }
  regex.lastIndex = 0;
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  while (true) {
    const match = regex.exec(text);
    if (!match) break;
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      if (regex.lastIndex > text.length) break;
      continue;
    }
    const range = { start: match.index, end: match.index + match[0].length };
    if (!wholeWord || isWholeWordRange(text, range)) {
      ranges.push(range);
    }
  }
  return ranges;
}

export async function discoverSearchableDocuments(options: {
  readonly cwd: string;
  readonly isIgnored: (relativePath: string) => boolean;
  readonly signal?: AbortSignal | undefined;
}): Promise<string[]> {
  if (options.signal?.aborted) return [];
  const found: string[] = [];
  const queue: string[] = [""];
  let visitedDirs = 0;

  while (
    queue.length > 0 &&
    found.length < MAX_DISCOVERED_DOCUMENTS &&
    visitedDirs < MAX_WALKED_DIRECTORIES
  ) {
    if (options.signal?.aborted) return [];
    const currentRel = queue.shift()!;
    visitedDirs += 1;
    const currentAbs = currentRel ? NodePath.join(options.cwd, currentRel) : options.cwd;
    const dirents = await NodeFSP.readdir(currentAbs, { withFileTypes: true }).catch(
      () => undefined,
    );
    if (options.signal?.aborted) return [];
    if (!dirents) continue;
    dirents.sort((left, right) => String(left.name).localeCompare(String(right.name)));

    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue;
      const name = String(dirent.name);
      const childRel = currentRel ? `${currentRel}/${name}` : name;
      if (dirent.isDirectory()) {
        if (SKIPPED_WALK_DIRS.has(name)) continue;
        if (options.isIgnored(childRel)) continue;
        queue.push(childRel);
      } else if (dirent.isFile() && isSearchableDocumentPath(name)) {
        if (options.isIgnored(childRel)) continue;
        found.push(childRel);
        if (found.length >= MAX_DISCOVERED_DOCUMENTS) break;
      }
    }
  }

  return found.toSorted((a, b) => a.localeCompare(b));
}

export async function searchWorkspaceDocuments(options: {
  readonly cwd: string;
  readonly candidatePaths: ReadonlyArray<string>;
  readonly cache: DocumentTextSearchCache;
  readonly input: Omit<ProjectSearchContentsInput, "cwd">;
  readonly maxMatches: number;
  readonly signal?: AbortSignal | undefined;
}): Promise<{
  readonly matches: ProjectContentMatch[];
  readonly truncated: boolean;
  readonly regexFallbackError?: string | undefined;
}> {
  if (options.signal?.aborted || options.candidatePaths.length === 0 || options.maxMatches <= 0) {
    return { matches: [], truncated: false };
  }

  const { regex, literalLower, regexFallbackError } = compileMatcher(options.input);
  const literalExact =
    !options.input.useRegex && options.input.caseSensitive ? options.input.query : undefined;
  const matcherFlags = regex.flags;
  const matcherSource = regex.source;

  const perFileResults = new Array<ProjectContentMatch[]>(options.candidatePaths.length);
  let nextIndex = 0;
  let totalCollected = 0;
  let truncated = false;

  const signal = options.signal;
  let onAbort: (() => void) | undefined;
  const abortPromise =
    signal === undefined
      ? undefined
      : new Promise<undefined>((resolve) => {
          if (signal.aborted) {
            resolve(undefined);
            return;
          }
          onAbort = () => resolve(undefined);
          signal.addEventListener("abort", onAbort, { once: true });
        });

  const awaitOrAbort = <T>(promise: Promise<T>): Promise<T | undefined> =>
    abortPromise === undefined ? promise : Promise.race([promise, abortPromise]);

  const worker = async () => {
    const workerRegex = new RegExp(matcherSource, matcherFlags);
    while (true) {
      if (signal?.aborted) return;
      if (totalCollected > options.maxMatches) {
        truncated = true;
        return;
      }
      const index = nextIndex;
      nextIndex += 1;
      if (index >= options.candidatePaths.length) return;

      const relativePath = options.candidatePaths[index]!;
      const extension = getSearchableDocumentExtension(relativePath);
      if (!extension) continue;

      const absolutePath = NodePath.join(options.cwd, relativePath);
      const linkStat = await awaitOrAbort(NodeFSP.lstat(absolutePath).catch(() => null));
      if (signal?.aborted) return;
      if (
        !linkStat ||
        !linkStat.isFile() ||
        linkStat.isSymbolicLink() ||
        linkStat.size === 0 ||
        linkStat.size > MAX_DOCUMENT_BYTES
      ) {
        continue;
      }
      const segments = await awaitOrAbort(
        options.cache.getOrExtract(absolutePath, extension, {
          mtimeMs: linkStat.mtimeMs,
          size: linkStat.size,
        }),
      );
      if (signal?.aborted) return;
      if (!segments || segments.length === 0) continue;

      const fileMatches: ProjectContentMatch[] = [];
      for (const segment of segments) {
        if (signal?.aborted) return;
        const ranges = findSegmentRanges(
          segment.text,
          workerRegex,
          literalLower,
          literalExact,
          options.input.wholeWord,
        );
        if (ranges.length === 0) continue;

        const snippet = windowSnippet(segment.text, ranges);
        if (options.input.wholeWord && snippet.matchRanges.length === 0) continue;

        fileMatches.push({
          path: relativePath,
          lineNumber: segment.lineNumber,
          lineContent: snippet.lineContent,
          matchRanges: snippet.matchRanges,
          locationLabel: segment.locationLabel,
        });
        totalCollected += 1;

        if (fileMatches.length >= MAX_MATCHES_PER_DOCUMENT) {
          truncated = true;
          break;
        }
        if (totalCollected > options.maxMatches) {
          truncated = true;
          break;
        }
      }

      if (fileMatches.length > 0) {
        perFileResults[index] = fileMatches;
      }
    }
  };

  try {
    const workerCount = Math.min(DOCUMENT_SEARCH_CONCURRENCY, options.candidatePaths.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }

  if (signal?.aborted) {
    return { matches: [], truncated: false };
  }

  const matches: ProjectContentMatch[] = [];
  for (const fileMatches of perFileResults) {
    if (!fileMatches) continue;
    for (const match of fileMatches) {
      if (matches.length >= options.maxMatches) {
        truncated = true;
        break;
      }
      matches.push(match);
    }
    if (matches.length >= options.maxMatches) break;
  }

  return {
    matches,
    truncated,
    ...(regexFallbackError !== undefined ? { regexFallbackError } : {}),
  };
}
