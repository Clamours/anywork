import JSZip from "jszip";
import { SaxesParser, type SaxesTagNS } from "saxes";

const MAX_THUMBNAIL_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_THUMBNAIL_XML_CHARS = 4 * 1024 * 1024;

export type DocumentThumbnailContent =
  | {
      readonly kind: "document";
      readonly title: string;
      readonly lines: ReadonlyArray<string>;
      readonly checklists: ReadonlyArray<{ readonly checked: boolean; readonly text: string }>;
    }
  | {
      readonly kind: "slides";
      readonly title: string;
      readonly subtitle: string | null;
      readonly bullets: ReadonlyArray<string>;
      readonly slideCount: number;
    }
  | {
      readonly kind: "spreadsheet";
      readonly headers: ReadonlyArray<string>;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
      readonly sheetCount: number;
    };

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function createSafeXmlParser(): SaxesParser<{ xmlns: true }> {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new Error("XML DOCTYPE declarations are not permitted.");
  });
  return parser;
}

function attrValue(tag: SaxesTagNS, localName: string): string | undefined {
  for (const attr of Object.values(tag.attributes)) {
    if (attr.local === localName) return attr.value;
  }
  return undefined;
}

function resolveZipTarget(basePart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const baseDir = basePart.includes("/") ? basePart.slice(0, basePart.lastIndexOf("/") + 1) : "";
  return new URL(target, `https://ooxml.invalid/${baseDir}`).pathname.replace(/^\/+/, "");
}

function parseRelationships(xml: string, basePart: string): ReadonlyMap<string, string> {
  const rels = new Map<string, string>();
  const parser = createSafeXmlParser();
  parser.on("opentag", (tag) => {
    if (tag.local !== "Relationship") return;
    const id = attrValue(tag, "Id");
    const target = attrValue(tag, "Target");
    if (!id || !target || attrValue(tag, "TargetMode") === "External") return;
    rels.set(id, resolveZipTarget(basePart, target));
  });
  parser.write(xml).close();
  return rels;
}

async function readBoundedXml(zip: JSZip, partPath: string): Promise<string | null> {
  const file = zip.file(partPath);
  if (!file || file.dir) return null;
  const text = await file.async("string");
  if (text.length > MAX_THUMBNAIL_XML_CHARS) return null;
  return text;
}

function extractParagraphTexts(
  xml: string,
  paragraphLocal: string,
  textLocal: string,
  maxParagraphs: number,
): string[] {
  const blocks: string[] = [];
  const stack: string[][] = [];
  let inText = false;
  const parser = createSafeXmlParser();
  parser.on("opentag", (tag) => {
    if (blocks.length >= maxParagraphs) return;
    if (tag.local === paragraphLocal) {
      stack.push([]);
    } else if (stack.length > 0 && tag.local === textLocal) {
      inText = true;
    }
  });
  parser.on("text", (chunk) => {
    if (inText && stack.length > 0) {
      stack[stack.length - 1]!.push(chunk);
    }
  });
  parser.on("closetag", (tag) => {
    if (tag.local === textLocal) {
      inText = false;
    } else if (tag.local === paragraphLocal) {
      const parts = stack.pop();
      if (!parts || blocks.length >= maxParagraphs) return;
      const line = normalizeWhitespace(parts.join(""));
      if (line.length > 0) blocks.push(line);
    }
  });
  parser.write(xml).close();
  return blocks;
}

export async function extractDocxThumbnail(
  bytes: ArrayBuffer | Uint8Array,
): Promise<DocumentThumbnailContent | null> {
  if (bytes.byteLength > MAX_THUMBNAIL_ARCHIVE_BYTES) return null;
  const zip = await JSZip.loadAsync(bytes);
  const xml = await readBoundedXml(zip, "word/document.xml");
  if (!xml) return null;
  const paragraphs = extractParagraphTexts(xml, "p", "t", 8);
  if (paragraphs.length === 0) return null;
  return {
    kind: "document",
    title: paragraphs[0]!.slice(0, 90),
    lines: paragraphs.slice(1, 6).map((line) => line.slice(0, 120)),
    checklists: [],
  };
}

export async function extractPptxThumbnail(
  bytes: ArrayBuffer | Uint8Array,
): Promise<DocumentThumbnailContent | null> {
  if (bytes.byteLength > MAX_THUMBNAIL_ARCHIVE_BYTES) return null;
  const zip = await JSZip.loadAsync(bytes);

  const orderedSlides: string[] = [];
  const presXml = await readBoundedXml(zip, "ppt/presentation.xml");
  const presRelsXml = await readBoundedXml(zip, "ppt/_rels/presentation.xml.rels");
  if (presXml && presRelsXml) {
    const rels = parseRelationships(presRelsXml, "ppt/presentation.xml");
    const parser = createSafeXmlParser();
    parser.on("opentag", (tag) => {
      if (tag.local !== "sldId") return;
      const rId = attrValue(tag, "id");
      const target = rId ? rels.get(rId) : undefined;
      if (target && zip.file(target)) orderedSlides.push(target);
    });
    parser.write(presXml).close();
  }

  if (orderedSlides.length === 0) {
    const fallback = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .toSorted((left, right) => {
        const leftNum = Number.parseInt(left.match(/slide(\d+)\.xml$/i)?.[1] ?? "0", 10);
        const rightNum = Number.parseInt(right.match(/slide(\d+)\.xml$/i)?.[1] ?? "0", 10);
        return leftNum - rightNum;
      });
    orderedSlides.push(...fallback);
  }

  if (orderedSlides.length === 0) return null;
  const xml = await readBoundedXml(zip, orderedSlides[0]!);
  if (!xml) return null;
  const lines = extractParagraphTexts(xml, "p", "t", 6);
  if (lines.length === 0) {
    return {
      kind: "slides",
      title: "",
      subtitle: null,
      bullets: [],
      slideCount: orderedSlides.length,
    };
  }
  return {
    kind: "slides",
    title: lines[0]!.slice(0, 80),
    subtitle: lines[1] ? lines[1].slice(0, 100) : null,
    bullets: lines.slice(2, 5).map((line) => line.slice(0, 90)),
    slideCount: orderedSlides.length,
  };
}

function columnRefToIndex(ref: string): number {
  const letters = ref.match(/^([A-Z]+)/i)?.[1]?.toUpperCase() ?? "";
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

function parseSharedStrings(xml: string): string[] {
  const sharedStrings: string[] = [];
  let inSi = false;
  let inPhonetic = false;
  let inText = false;
  let parts: string[] = [];
  const parser = createSafeXmlParser();
  parser.on("opentag", (tag) => {
    if (tag.local === "si") {
      inSi = true;
      parts = [];
    } else if (inSi && tag.local === "rPh") {
      inPhonetic = true;
    } else if (inSi && !inPhonetic && tag.local === "t") {
      inText = true;
    }
  });
  parser.on("text", (chunk) => {
    if (inSi && !inPhonetic && inText) parts.push(chunk);
  });
  parser.on("closetag", (tag) => {
    if (tag.local === "t") inText = false;
    else if (tag.local === "rPh") inPhonetic = false;
    else if (tag.local === "si") {
      sharedStrings.push(normalizeWhitespace(parts.join("")));
      inSi = false;
      inPhonetic = false;
      inText = false;
      parts = [];
    }
  });
  parser.write(xml).close();
  return sharedStrings;
}

export async function extractXlsxThumbnail(
  bytes: ArrayBuffer | Uint8Array,
): Promise<DocumentThumbnailContent | null> {
  if (bytes.byteLength > MAX_THUMBNAIL_ARCHIVE_BYTES) return null;
  const zip = await JSZip.loadAsync(bytes);

  const orderedSheets: string[] = [];
  const workbookXml = await readBoundedXml(zip, "xl/workbook.xml");
  const workbookRelsXml = await readBoundedXml(zip, "xl/_rels/workbook.xml.rels");
  if (workbookXml && workbookRelsXml) {
    const rels = parseRelationships(workbookRelsXml, "xl/workbook.xml");
    const parser = createSafeXmlParser();
    parser.on("opentag", (tag) => {
      if (tag.local !== "sheet") return;
      const rId = attrValue(tag, "id");
      const target = rId ? rels.get(rId) : undefined;
      if (target && zip.file(target)) orderedSheets.push(target);
    });
    parser.write(workbookXml).close();
  }
  if (orderedSheets.length === 0) {
    const fallback = Object.keys(zip.files)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .toSorted((left, right) => {
        const leftNum = Number.parseInt(left.match(/sheet(\d+)\.xml$/i)?.[1] ?? "0", 10);
        const rightNum = Number.parseInt(right.match(/sheet(\d+)\.xml$/i)?.[1] ?? "0", 10);
        return leftNum - rightNum;
      });
    orderedSheets.push(...fallback);
  }
  if (orderedSheets.length === 0) return null;

  const ssXml = await readBoundedXml(zip, "xl/sharedStrings.xml");
  const sharedStrings = ssXml ? parseSharedStrings(ssXml) : [];

  const sheetXml = await readBoundedXml(zip, orderedSheets[0]!);
  if (!sheetXml) return null;

  const parsedRows: string[][] = [];
  let inRow = false;
  let rowCells: string[] = [];
  let cellColIndex = -1;
  let cellType = "";
  let inValue = false;
  let inInline = false;
  let inPhonetic = false;
  let inInlineText = false;
  let valueBuf = "";
  let inlineBuf = "";

  const parser = createSafeXmlParser();
  parser.on("opentag", (tag) => {
    if (parsedRows.length >= 8) return;
    if (tag.local === "row") {
      inRow = true;
      rowCells = [];
      return;
    }
    if (!inRow) return;
    if (tag.local === "c") {
      const ref = attrValue(tag, "r") ?? "";
      cellColIndex = ref ? columnRefToIndex(ref) : rowCells.length;
      cellType = attrValue(tag, "t") ?? "";
      valueBuf = "";
      inlineBuf = "";
      inValue = false;
      inInline = false;
      inPhonetic = false;
      inInlineText = false;
      return;
    }
    if (cellColIndex < 0 || cellColIndex >= 4) return;
    if (tag.local === "v") inValue = true;
    else if (tag.local === "is") inInline = true;
    else if (inInline && tag.local === "rPh") inPhonetic = true;
    else if (inInline && !inPhonetic && tag.local === "t") inInlineText = true;
  });
  parser.on("text", (chunk) => {
    if (cellColIndex < 0 || cellColIndex >= 4) return;
    if (inValue) valueBuf += chunk;
    else if (inInlineText) inlineBuf += chunk;
  });
  parser.on("closetag", (tag) => {
    if (tag.local === "v") inValue = false;
    else if (tag.local === "rPh") inPhonetic = false;
    else if (tag.local === "t") inInlineText = false;
    else if (tag.local === "is") inInline = false;
    else if (tag.local === "c") {
      if (inRow && cellColIndex >= 0 && cellColIndex < 4) {
        let text = "";
        if (cellType === "s") {
          const idx = Number.parseInt(valueBuf.trim(), 10);
          text = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "inlineStr") {
          text = normalizeWhitespace(inlineBuf);
        } else {
          const raw = valueBuf.trim();
          text = raw.length > 0 && /^-?\d+\.\d{3,}$/.test(raw) ? Number(raw).toFixed(1) : raw;
        }
        while (rowCells.length <= cellColIndex) rowCells.push("");
        rowCells[cellColIndex] = text.slice(0, 28);
      }
      cellColIndex = -1;
    } else if (tag.local === "row") {
      if (inRow && parsedRows.length < 8 && rowCells.some((cell) => cell.length > 0)) {
        parsedRows.push(rowCells);
      }
      inRow = false;
      rowCells = [];
    }
  });
  parser.write(sheetXml).close();

  if (parsedRows.length === 0) return null;

  const firstNonEmptyCount = parsedRows[0]!.filter((cell) => cell.length > 0).length;
  const secondNonEmptyCount = (parsedRows[1] ?? []).filter((cell) => cell.length > 0).length;
  const headerRowIndex = firstNonEmptyCount === 1 && secondNonEmptyCount >= 2 ? 1 : 0;
  const headerRow = parsedRows[headerRowIndex] ?? [];
  const dataRows = parsedRows.slice(headerRowIndex + 1, headerRowIndex + 5);
  const colCount = Math.min(4, Math.max(headerRow.length, ...dataRows.map((row) => row.length), 1));
  const pad = (row: ReadonlyArray<string>) =>
    Array.from({ length: colCount }, (_unused, index) => row[index] ?? "");

  return {
    kind: "spreadsheet",
    headers: pad(headerRow),
    rows: dataRows.map(pad),
    sheetCount: orderedSheets.length,
  };
}

function parseDelimitedRow(line: string, delimiter: "," | "\t", maxCols: number): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length && cells.length < maxCols; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"' && current.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(current.trim().slice(0, 28));
      current = "";
    } else {
      current += ch;
    }
  }
  if (cells.length < maxCols) {
    cells.push(current.trim().slice(0, 28));
  }
  return cells;
}

export function extractCsvThumbnail(text: string): DocumentThumbnailContent | null {
  const rawLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6);
  if (rawLines.length === 0) return null;
  const delimiter: "," | "\t" = rawLines[0]!.includes("\t") ? "\t" : ",";
  const headers = parseDelimitedRow(rawLines[0]!, delimiter, 4);
  const rows = rawLines.slice(1, 5).map((line) => parseDelimitedRow(line, delimiter, 4));
  const colCount = Math.min(4, Math.max(headers.length, ...rows.map((r) => r.length), 1));
  const pad = (row: ReadonlyArray<string>) =>
    Array.from({ length: colCount }, (_unused, index) => row[index] ?? "");
  return {
    kind: "spreadsheet",
    headers: pad(headers),
    rows: rows.map(pad),
    sheetCount: 1,
  };
}

export function extractMarkdownThumbnail(text: string): DocumentThumbnailContent | null {
  const withoutFrontmatter = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const rawLines = withoutFrontmatter.split(/\r?\n/);
  let title = "";
  const lines: string[] = [];
  const checklists: Array<{ readonly checked: boolean; readonly text: string }> = [];
  let activeFence: "`" | "~" | null = null;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0] as "`" | "~";
      if (activeFence === null) {
        activeFence = marker;
      } else if (activeFence === marker) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence !== null) continue;
    if (trimmed.length === 0 || trimmed === "---" || /^\|[\s:|-]+\|$/.test(trimmed)) {
      continue;
    }
    const headingMatch = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (headingMatch && !title) {
      title = headingMatch[1]!.replace(/[*_`]/g, "").trim().slice(0, 80);
      continue;
    }
    const checkMatch = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (checkMatch) {
      if (checklists.length < 4) {
        checklists.push({
          checked: checkMatch[1]!.toLowerCase() === "x",
          text: checkMatch[2]!.replace(/[*_`]/g, "").trim().slice(0, 72),
        });
      }
      continue;
    }
    const cleaned = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*+]\s+/, "• ")
      .replace(/^>\s+/, "")
      .replace(/\|/g, " · ")
      .replace(/[*_`]/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length === 0) continue;
    if (!title) {
      title = cleaned.slice(0, 80);
    } else if (lines.length < 4) {
      lines.push(cleaned.slice(0, 110));
    }
    if (title && lines.length >= 4 && checklists.length >= 4) break;
  }

  if (!title && lines.length === 0 && checklists.length === 0) return null;
  return {
    kind: "document",
    title,
    lines,
    checklists,
  };
}
