import { boundedZip } from "@t3tools/client-runtime/zip/bounded-zip";

export type MobileOfficeDocumentKind = "docx" | "xlsx" | "pptx";

export type MobileDocxBlock =
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | { readonly type: "paragraph"; readonly text: string }
  | { readonly type: "table"; readonly rows: ReadonlyArray<ReadonlyArray<string>> };

export interface MobileXlsxSheet {
  readonly name: string;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly truncated: boolean;
}

export interface MobilePptxSlide {
  readonly number: number;
  readonly title: string | null;
  readonly bullets: ReadonlyArray<string>;
  readonly notes: string | null;
}

export type MobileOfficePreviewModel =
  | {
      readonly kind: "docx";
      readonly blocks: ReadonlyArray<MobileDocxBlock>;
      readonly truncated: boolean;
    }
  | {
      readonly kind: "xlsx";
      readonly sheets: ReadonlyArray<MobileXlsxSheet>;
      readonly truncated: boolean;
    }
  | {
      readonly kind: "pptx";
      readonly slides: ReadonlyArray<MobilePptxSlide>;
      readonly truncated: boolean;
    };

const MAX_DOCX_BLOCKS = 400;
const MAX_XLSX_SHEETS = 12;
const MAX_XLSX_ROWS = 200;
const MAX_XLSX_COLS = 24;
const MAX_PPTX_SLIDES = 80;
const MAX_XML_CHARS = 4 * 1024 * 1024;

export function mobileOfficeDocumentKind(path: string): MobileOfficeDocumentKind | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".pptx")) return "pptx";
  return null;
}

interface XmlToken {
  readonly kind: "open" | "close" | "self" | "text";
  readonly name: string;
  readonly localName: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly text: string;
}

function localTagName(tagName: string): string {
  const colon = tagName.indexOf(":");
  return colon === -1 ? tagName : tagName.slice(colon + 1);
}

function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          const codePoint = entity.startsWith("#x")
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10);
          if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
            return match;
          }
          try {
            return String.fromCodePoint(codePoint);
          } catch {
            return match;
          }
        }
      }
    },
  );
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let index = 0;
  const length = raw.length;
  while (index < length) {
    while (index < length && /\s/.test(raw[index]!)) index += 1;
    const nameStart = index;
    while (index < length && raw[index] !== "=" && !/\s/.test(raw[index]!)) index += 1;
    const name = raw.slice(nameStart, index);
    if (!name) break;
    while (index < length && /\s/.test(raw[index]!)) index += 1;
    if (raw[index] !== "=") continue;
    index += 1;
    while (index < length && /\s/.test(raw[index]!)) index += 1;
    const quote = raw[index];
    if (quote !== '"' && quote !== "'") continue;
    index += 1;
    const valueStart = index;
    while (index < length && raw[index] !== quote) index += 1;
    const value = decodeXmlEntities(raw.slice(valueStart, index));
    index += 1;
    attrs[name] = value;
    attrs[localTagName(name)] = value;
  }
  return attrs;
}

function tokenizeXml(xml: string): XmlToken[] {
  if (xml.length > MAX_XML_CHARS) {
    throw new Error("Office XML part exceeds preview limit.");
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error("Unsupported XML declaration in Office document.");
  }
  const tokens: XmlToken[] = [];
  let index = 0;
  const length = xml.length;
  while (index < length) {
    const lt = xml.indexOf("<", index);
    if (lt === -1) {
      const trailing = xml.slice(index);
      if (trailing.length > 0) {
        tokens.push({
          kind: "text",
          name: "",
          localName: "",
          attrs: {},
          text: decodeXmlEntities(trailing),
        });
      }
      break;
    }
    if (lt > index) {
      tokens.push({
        kind: "text",
        name: "",
        localName: "",
        attrs: {},
        text: decodeXmlEntities(xml.slice(index, lt)),
      });
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      index = end === -1 ? length : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const data = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      tokens.push({ kind: "text", name: "", localName: "", attrs: {}, text: data });
      index = end === -1 ? length : end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      index = end === -1 ? length : end + 2;
      continue;
    }
    // Scan to closing `>`, respecting quoted attribute values.
    let cursor = lt + 1;
    let quote: string | null = null;
    while (cursor < length) {
      const ch = xml[cursor]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      cursor += 1;
    }
    if (cursor >= length) break;
    const inside = xml.slice(lt + 1, cursor).trim();
    index = cursor + 1;
    if (inside.length === 0 || inside.startsWith("!")) continue;
    if (inside.startsWith("/")) {
      const name = inside.slice(1).trim();
      tokens.push({
        kind: "close",
        name,
        localName: localTagName(name),
        attrs: {},
        text: "",
      });
      continue;
    }
    const selfClosing = inside.endsWith("/");
    const body = selfClosing ? inside.slice(0, -1).trim() : inside;
    let nameEnd = 0;
    while (nameEnd < body.length && !/\s/.test(body[nameEnd]!)) nameEnd += 1;
    const name = body.slice(0, nameEnd);
    const attrs = nameEnd < body.length ? parseAttributes(body.slice(nameEnd)) : {};
    tokens.push({
      kind: selfClosing ? "self" : "open",
      name,
      localName: localTagName(name),
      attrs,
      text: "",
    });
  }
  return tokens;
}

function resolveZipTarget(basePartPath: string, target: string): string {
  const normalizedTarget = target.replaceAll("\\", "/");
  if (normalizedTarget.startsWith("/")) {
    return normalizedTarget.replace(/^\/+/, "");
  }
  const baseSegments = basePartPath.split("/").slice(0, -1);
  for (const segment of normalizedTarget.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") baseSegments.pop();
    else baseSegments.push(segment);
  }
  return baseSegments.join("/");
}

function parseRelationships(xml: string): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  for (const token of tokenizeXml(xml)) {
    if (
      (token.kind === "open" || token.kind === "self") &&
      token.localName === "Relationship" &&
      token.attrs.Id &&
      token.attrs.Target
    ) {
      map.set(token.attrs.Id, {
        target: token.attrs.Target,
        type: token.attrs.Type ?? "",
      });
    }
  }
  return map;
}

function parseHeadingLevel(styleValue: string): number | null {
  const match = /^(?:Heading|标题|見出し)\s*([1-6])$/i.exec(styleValue.trim());
  if (!match) {
    if (/^Title$/i.test(styleValue.trim())) return 1;
    if (/^Subtitle$/i.test(styleValue.trim())) return 2;
    return null;
  }
  return Number.parseInt(match[1]!, 10);
}

function parseDocxXml(xml: string): { blocks: MobileDocxBlock[]; truncated: boolean } {
  const tokens = tokenizeXml(xml);
  const blocks: MobileDocxBlock[] = [];
  let truncated = false;
  let tableDepth = 0;
  let currentTableRows: string[][] = [];
  let currentRowCells: string[] = [];
  let currentCellParts: string[] = [];
  const paragraphStack: Array<{ text: string; headingLevel: number | null }> = [];
  let inTextNode = false;

  for (const token of tokens) {
    if (blocks.length >= MAX_DOCX_BLOCKS) {
      truncated = true;
      break;
    }
    if (token.kind === "open") {
      if (token.localName === "tbl") {
        tableDepth += 1;
        if (tableDepth === 1) currentTableRows = [];
      } else if (token.localName === "tr" && tableDepth === 1) {
        currentRowCells = [];
      } else if (token.localName === "tc" && tableDepth === 1) {
        currentCellParts = [];
      } else if (token.localName === "p") {
        paragraphStack.push({ text: "", headingLevel: null });
      } else if (token.localName === "t") {
        inTextNode = true;
      } else if (token.localName === "pStyle" && paragraphStack.length > 0) {
        const level = parseHeadingLevel(token.attrs.val ?? "");
        if (level !== null) {
          paragraphStack[paragraphStack.length - 1]!.headingLevel = level;
        }
      }
    } else if (token.kind === "self") {
      if (token.localName === "pStyle" && paragraphStack.length > 0) {
        const level = parseHeadingLevel(token.attrs.val ?? "");
        if (level !== null) {
          paragraphStack[paragraphStack.length - 1]!.headingLevel = level;
        }
      } else if (
        (token.localName === "br" || token.localName === "cr") &&
        paragraphStack.length > 0
      ) {
        paragraphStack[paragraphStack.length - 1]!.text += "\n";
      } else if (token.localName === "tab" && paragraphStack.length > 0) {
        paragraphStack[paragraphStack.length - 1]!.text += "  ";
      }
    } else if (token.kind === "text") {
      if (inTextNode && paragraphStack.length > 0) {
        paragraphStack[paragraphStack.length - 1]!.text += token.text;
      }
    } else if (token.kind === "close") {
      if (token.localName === "t") {
        inTextNode = false;
      } else if (token.localName === "p") {
        const finished = paragraphStack.pop();
        const trimmed = finished?.text.trim() ?? "";
        if (trimmed.length > 0) {
          if (tableDepth === 1) {
            currentCellParts.push(trimmed);
          } else if (tableDepth === 0 && paragraphStack.length === 0) {
            if (finished?.headingLevel != null) {
              blocks.push({ type: "heading", level: finished.headingLevel, text: trimmed });
            } else {
              blocks.push({ type: "paragraph", text: trimmed });
            }
          }
        }
      } else if (token.localName === "tc" && tableDepth === 1) {
        currentRowCells.push(currentCellParts.join("\n"));
        currentCellParts = [];
      } else if (token.localName === "tr" && tableDepth === 1) {
        if (currentRowCells.some((cell) => cell.length > 0)) {
          currentTableRows.push(currentRowCells);
        }
        currentRowCells = [];
      } else if (token.localName === "tbl") {
        if (tableDepth === 1 && currentTableRows.length > 0) {
          blocks.push({ type: "table", rows: currentTableRows });
          currentTableRows = [];
        }
        tableDepth = Math.max(0, tableDepth - 1);
      }
    }
  }
  return { blocks, truncated };
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let inItem = false;
  let inText = false;
  let phoneticDepth = 0;
  let current = "";
  for (const token of tokenizeXml(xml)) {
    if (token.kind === "open") {
      if (token.localName === "si") {
        inItem = true;
        current = "";
      } else if (token.localName === "rPh") {
        phoneticDepth += 1;
      } else if (token.localName === "t" && inItem && phoneticDepth === 0) {
        inText = true;
      }
    } else if (token.kind === "text") {
      if (inItem && inText && phoneticDepth === 0) current += token.text;
    } else if (token.kind === "close") {
      if (token.localName === "t") {
        inText = false;
      } else if (token.localName === "rPh") {
        phoneticDepth = Math.max(0, phoneticDepth - 1);
      } else if (token.localName === "si") {
        strings.push(current);
        inItem = false;
      }
    }
  }
  return strings;
}

function cellRefToColumnIndex(ref: string): number | null {
  const letters = /^([A-Z]+)\d+$/i.exec(ref.trim())?.[1];
  if (!letters) return null;
  let result = 0;
  for (let i = 0; i < letters.length; i += 1) {
    result = result * 26 + (letters.toUpperCase().charCodeAt(i) - 64);
  }
  return result - 1;
}

function parseXlsxSheetXml(
  name: string,
  xml: string,
  sharedStrings: ReadonlyArray<string>,
): MobileXlsxSheet {
  const rows: string[][] = [];
  let truncated = false;
  let inRow = false;
  let currentRow: string[] = [];
  let inCell = false;
  let cellType = "";
  let cellCol: number | null = null;
  let inValue = false;
  let inInlineText = false;
  let phoneticDepth = 0;
  let valueBuffer = "";

  for (const token of tokenizeXml(xml)) {
    if (token.kind === "open") {
      if (token.localName === "row") {
        if (rows.length >= MAX_XLSX_ROWS) {
          truncated = true;
          break;
        }
        inRow = true;
        currentRow = [];
      } else if (token.localName === "c" && inRow) {
        inCell = true;
        cellType = token.attrs.t ?? "";
        cellCol = token.attrs.r ? cellRefToColumnIndex(token.attrs.r) : currentRow.length;
        valueBuffer = "";
      } else if (token.localName === "rPh") {
        phoneticDepth += 1;
      } else if (token.localName === "v" && inCell) {
        inValue = true;
      } else if (token.localName === "t" && inCell && phoneticDepth === 0) {
        inInlineText = true;
      }
    } else if (token.kind === "text") {
      if (inCell && (inValue || (inInlineText && phoneticDepth === 0))) {
        valueBuffer += token.text;
      }
    } else if (token.kind === "close") {
      if (token.localName === "v") {
        inValue = false;
      } else if (token.localName === "t") {
        inInlineText = false;
      } else if (token.localName === "rPh") {
        phoneticDepth = Math.max(0, phoneticDepth - 1);
      } else if (token.localName === "c" && inCell) {
        let display = valueBuffer.trim();
        if (cellType === "s") {
          const idx = Number.parseInt(display, 10);
          display = Number.isFinite(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "b") {
          display = display === "1" ? "TRUE" : "FALSE";
        }
        const targetCol = cellCol ?? currentRow.length;
        if (targetCol < MAX_XLSX_COLS) {
          while (currentRow.length <= targetCol) currentRow.push("");
          currentRow[targetCol] = display;
        } else if (display.length > 0) {
          truncated = true;
        }
        inCell = false;
      } else if (token.localName === "row" && inRow) {
        if (currentRow.some((cell) => cell.length > 0)) {
          rows.push(currentRow);
        }
        inRow = false;
      }
    }
  }
  // Normalize column count across rows for crisp table alignment.
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const normalizedRows = rows.map((row) =>
    row.length < maxCols ? [...row, ...Array<string>(maxCols - row.length).fill("")] : row,
  );
  return { name, rows: normalizedRows, truncated };
}

function parsePptxParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const stack: string[] = [];
  let inText = false;
  for (const token of tokenizeXml(xml)) {
    if (token.kind === "open") {
      if (token.localName === "p") stack.push("");
      else if (token.localName === "t") inText = true;
    } else if (token.kind === "self") {
      if (token.localName === "br" && stack.length > 0) {
        stack[stack.length - 1] += "\n";
      }
    } else if (token.kind === "text") {
      if (inText && stack.length > 0) {
        stack[stack.length - 1] += token.text;
      }
    } else if (token.kind === "close") {
      if (token.localName === "t") inText = false;
      else if (token.localName === "p") {
        const text = stack.pop()?.trim() ?? "";
        if (text.length > 0 && stack.length === 0) paragraphs.push(text);
      }
    }
  }
  return paragraphs;
}

export async function parseMobileOfficePreview(
  fileName: string,
  bytes: Uint8Array,
): Promise<MobileOfficePreviewModel> {
  const kind = mobileOfficeDocumentKind(fileName);
  if (kind === null) {
    throw new Error("Unsupported Office document format.");
  }
  const arrayBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const zip = await boundedZip(arrayBuffer);
  const decoder = new TextDecoder("utf-8");
  const readTextPart = (partPath: string): string | null => {
    const entry = zip.get(partPath);
    if (!entry || entry.directory) return null;
    const text = decoder.decode(entry.bytes);
    if (/<!(?:DOCTYPE|ENTITY)\b/i.test(text)) {
      throw new Error("Unsupported XML declarations in Office document.");
    }
    return text;
  };

  if (kind === "docx") {
    const documentXml = readTextPart("word/document.xml");
    if (!documentXml) {
      throw new Error("Word document is missing word/document.xml.");
    }
    const parsed = parseDocxXml(documentXml);
    return { kind: "docx", blocks: parsed.blocks, truncated: parsed.truncated };
  }

  if (kind === "xlsx") {
    const sharedStringsXml = readTextPart("xl/sharedStrings.xml");
    const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];
    const workbookXml = readTextPart("xl/workbook.xml");
    const relsXml = readTextPart("xl/_rels/workbook.xml.rels");
    const rels = relsXml ? parseRelationships(relsXml) : new Map();

    const sheetSpecs: Array<{ name: string; partPath: string }> = [];
    if (workbookXml) {
      for (const token of tokenizeXml(workbookXml)) {
        if ((token.kind === "open" || token.kind === "self") && token.localName === "sheet") {
          const sheetName = token.attrs.name ?? `Sheet ${sheetSpecs.length + 1}`;
          const relId = token.attrs["r:id"] ?? token.attrs.id ?? "";
          const relTarget = rels.get(relId)?.target;
          if (relTarget) {
            sheetSpecs.push({
              name: sheetName,
              partPath: resolveZipTarget("xl/workbook.xml", relTarget),
            });
          }
        }
      }
    }
    if (sheetSpecs.length === 0) {
      const fallbackParts = Array.from(zip.keys())
        .filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(path))
        .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
      fallbackParts.forEach((partPath, index) => {
        sheetSpecs.push({ name: `Sheet ${index + 1}`, partPath });
      });
    }

    const truncated = sheetSpecs.length > MAX_XLSX_SHEETS;
    const sheets: MobileXlsxSheet[] = [];
    for (const spec of sheetSpecs.slice(0, MAX_XLSX_SHEETS)) {
      const xml = readTextPart(spec.partPath);
      if (!xml) continue;
      sheets.push(parseXlsxSheetXml(spec.name, xml, sharedStrings));
    }
    return { kind: "xlsx", sheets, truncated };
  }

  // PowerPoint (.pptx)
  const presXml = readTextPart("ppt/presentation.xml");
  const presRelsXml = readTextPart("ppt/_rels/presentation.xml.rels");
  const presRels = presRelsXml ? parseRelationships(presRelsXml) : new Map();
  const slidePaths: string[] = [];
  if (presXml) {
    for (const token of tokenizeXml(presXml)) {
      if ((token.kind === "open" || token.kind === "self") && token.localName === "sldId") {
        const relId = token.attrs["r:id"] ?? token.attrs.id ?? "";
        const target = presRels.get(relId)?.target;
        if (target) {
          slidePaths.push(resolveZipTarget("ppt/presentation.xml", target));
        }
      }
    }
  }
  if (slidePaths.length === 0) {
    slidePaths.push(
      ...Array.from(zip.keys())
        .filter((path) => /^ppt\/slides\/slide\d+\.xml$/i.test(path))
        .sort((left, right) => left.localeCompare(right, undefined, { numeric: true })),
    );
  }

  const truncated = slidePaths.length > MAX_PPTX_SLIDES;
  const slides: MobilePptxSlide[] = [];
  for (const [index, slidePath] of slidePaths.slice(0, MAX_PPTX_SLIDES).entries()) {
    const slideXml = readTextPart(slidePath);
    if (!slideXml) continue;
    const lines = parsePptxParagraphs(slideXml);
    const slideFileName = slidePath.split("/").at(-1) ?? "";
    const slideRelsPath = slidePath.replace(slideFileName, `_rels/${slideFileName}.rels`);
    const slideRelsXml = readTextPart(slideRelsPath);
    let notes: string | null = null;
    if (slideRelsXml) {
      for (const rel of parseRelationships(slideRelsXml).values()) {
        if (rel.type.includes("notesSlide")) {
          const notesPath = resolveZipTarget(slidePath, rel.target);
          const notesXml = readTextPart(notesPath);
          if (notesXml) {
            const noteLines = parsePptxParagraphs(notesXml).filter((line) => !/^\d+$/.test(line));
            if (noteLines.length > 0) notes = noteLines.join("\n");
          }
          break;
        }
      }
    }
    slides.push({
      number: index + 1,
      title: lines[0] ?? null,
      bullets: lines.slice(1),
      notes,
    });
  }
  return { kind: "pptx", slides, truncated };
}
