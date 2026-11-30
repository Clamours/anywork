import type {
  OfficeSelectionContext,
  WordBlock,
  WordCheckboxItem,
  WordFootnoteItem,
  WordHeadingSummary,
  WordImagePlaceholder,
  WordIndexRange,
  WordInlineRevision,
  WordLinkItem,
  WordListInfo,
  WordParagraphBlock,
  WordSearchMatch,
  WordSearchSummary,
  WordSelectionLocation,
  WordTableBlock,
  WordTableRowBlock,
  WordTableSummary,
  WordTrackedChangeItem,
} from "@t3tools/contracts";

import { computeWordSectionChecksum, computeWordTableChecksum } from "../officeChecksum.logic.ts";

export const MAX_WORD_OOXML_XML_CHARS = 8 * 1024 * 1024;
const MAX_SEARCH_TEXT_CHARS = 500;
const MAX_TRACKED_CHANGE_TEXT_CHARS = 400;
const MAX_HEADING_TEXT_CHARS = 160;
const MAX_TABLE_HEADER_PREVIEW_CHARS = 120;
const MAX_FOOTNOTE_TEXT_CHARS = 500;

export type WordParagraphOwner =
  | { readonly kind: "paragraph"; readonly blockIndex: number }
  | {
      readonly kind: "table_cell";
      readonly blockIndex: number;
      readonly tableIndex: number;
      readonly rowIndex: number;
      readonly cellIndex: number;
      readonly colIndex: number;
    };

export interface WordDocumentIr {
  readonly irSource: "ooxml" | "office_js_fallback";
  readonly blocks: ReadonlyArray<WordBlock>;
  readonly totalParagraphs: number;
  readonly totalTables: number;
  readonly totalChars: number;
  readonly documentChecksum: string;
  readonly headings: ReadonlyArray<WordHeadingSummary>;
  readonly tables: ReadonlyArray<WordTableSummary>;
  readonly footnotes: ReadonlyArray<WordFootnoteItem>;
  readonly styles: ReadonlyArray<string>;
  readonly selectionLocation: WordSelectionLocation | null;
  readonly ooxmlTrackedChanges: ReadonlyArray<WordTrackedChangeItem>;
  readonly paragraphIndexMap: ReadonlyMap<number, WordParagraphOwner>;
}

export function parseWordHeadingLevel(style: string): number | null {
  const trimmed = style.trim();
  const match = /(?:heading|标题)\s*(\d)/i.exec(trimmed);
  if (match) {
    const level = Number.parseInt(match[1]!, 10);
    return level >= 1 && level <= 6 ? level : null;
  }
  if (/^(?:title|主标题|文档标题)$/i.test(trimmed)) return 1;
  if (/^(?:subtitle|副标题)$/i.test(trimmed)) return 2;
  return null;
}

export function formatOfficeDateIso(value: Date | string | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const trimmed = String(value).trim();
  if (trimmed.length === 0) return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
}

export function normalizeWordTableRows(
  values: ReadonlyArray<ReadonlyArray<string>>,
  targetColumnCount?: number,
):
  | { readonly rows: Array<Array<string>>; readonly columnCount: number }
  | { readonly error: string } {
  if (values.length === 0) {
    return { error: "`values` must contain at least one row." };
  }
  const maxWidth = values.reduce((max, row) => Math.max(max, row.length), 0);
  if (maxWidth === 0) {
    return { error: "`values` rows must contain at least one cell." };
  }
  const columnCount = targetColumnCount ?? maxWidth;
  if (targetColumnCount !== undefined && maxWidth > targetColumnCount) {
    return {
      error: `Row width (${maxWidth}) exceeds the target table's column count (${targetColumnCount}).`,
    };
  }
  const rows = values.map((row) => {
    const normalized = row.map((cell) => cell);
    while (normalized.length < columnCount) {
      normalized.push("");
    }
    return normalized;
  });
  return { rows, columnCount };
}

function truncateText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isLatinWordChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_\u00C0-\u024F\u0400-\u04FF]/.test(char);
}

function countQueryMatchesInText(
  text: string,
  query: string,
  options: { readonly matchCase: boolean; readonly matchWholeWord: boolean },
): number {
  if (query.length === 0 || text.length === 0) return 0;
  if (!options.matchWholeWord) {
    const haystack = options.matchCase ? text : text.toLowerCase();
    const needle = options.matchCase ? query : query.toLowerCase();
    let count = 0;
    let pos = 0;
    while (pos <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, pos);
      if (found === -1) break;
      count += 1;
      pos = found + needle.length;
    }
    return count;
  }

  const escaped = escapeRegExp(query);
  const leading = isLatinWordChar(query[0])
    ? "(?<![A-Za-z0-9_\\u00C0-\\u024F\\u0400-\\u04FF])"
    : "";
  const trailing = isLatinWordChar(query[query.length - 1])
    ? "(?![A-Za-z0-9_\\u00C0-\\u024F\\u0400-\\u04FF])"
    : "";
  const regex = new RegExp(`${leading}${escaped}${trailing}`, options.matchCase ? "g" : "gi");
  let count = 0;
  while (regex.exec(text) !== null) {
    count += 1;
  }
  return count;
}

function extractTableHeaderPreviewFromRows(rows: ReadonlyArray<WordTableRowBlock>): string {
  for (const row of rows.slice(0, 2)) {
    const joined = row.cells
      .filter((cell) => cell.mergedContinuation !== true)
      .map((cell) => cell.text.trim().replace(/\s+/g, " "))
      .filter((text) => text.length > 0)
      .join(" | ");
    if (joined.length > 0) {
      return joined.slice(0, MAX_TABLE_HEADER_PREVIEW_CHARS);
    }
  }
  return "";
}

export function computeWordTableEmptyRowIndicesFromBlocks(
  rows: ReadonlyArray<WordTableRowBlock>,
): Array<number> {
  const empty: Array<number> = [];
  for (const row of rows) {
    const nonContinuation = row.cells.filter((cell) => cell.mergedContinuation !== true);
    if (
      nonContinuation.length > 0 &&
      nonContinuation.every((cell) => cell.text.trim().length === 0)
    ) {
      empty.push(row.rowIndex);
    }
  }
  return empty;
}

interface XmlElementNode {
  readonly kind: "element";
  readonly name: string;
  readonly localName: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: Array<XmlNode>;
}

interface XmlTextNode {
  readonly kind: "text";
  readonly text: string;
}

type XmlNode = XmlElementNode | XmlTextNode;

function decodeXmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (_match, entity: string) => {
    switch (entity) {
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "amp":
        return "&";
      default: {
        const code = entity.startsWith("#x")
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
        try {
          return String.fromCodePoint(code);
        } catch {
          return "";
        }
      }
    }
  });
}

function parseXmlAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i]!)) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i]!)) i += 1;
    const name = rawAttrs.slice(nameStart, i);
    while (i < len && /\s/.test(rawAttrs[i]!)) i += 1;
    if (i >= len || rawAttrs[i] !== "=") {
      if (name.length > 0) attrs[name] = "";
      continue;
    }
    i += 1; // skip '='
    while (i < len && /\s/.test(rawAttrs[i]!)) i += 1;
    if (i >= len) break;
    const quote = rawAttrs[i]!;
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      const closeIdx = rawAttrs.indexOf(quote, valStart);
      if (closeIdx === -1) break;
      attrs[name] = decodeXmlEntities(rawAttrs.slice(valStart, closeIdx));
      i = closeIdx + 1;
    } else {
      const valStart = i;
      while (i < len && !/\s/.test(rawAttrs[i]!)) i += 1;
      attrs[name] = decodeXmlEntities(rawAttrs.slice(valStart, i));
    }
  }
  return attrs;
}

function localTagName(tagName: string): string {
  const colon = tagName.indexOf(":");
  return colon === -1 ? tagName : tagName.slice(colon + 1);
}

function parseXmlTree(xml: string): XmlElementNode | null {
  const root: XmlElementNode = {
    kind: "element",
    name: "#root",
    localName: "#root",
    attrs: {},
    children: [],
  };
  const stack: Array<XmlElementNode> = [root];
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      if (i < len) {
        const text = decodeXmlEntities(xml.slice(i));
        if (text.length > 0) {
          stack[stack.length - 1]!.children.push({ kind: "text", text });
        }
      }
      break;
    }
    if (lt > i) {
      const text = decodeXmlEntities(xml.slice(i, lt));
      if (text.length > 0) {
        stack[stack.length - 1]!.children.push({ kind: "text", text });
      }
    }

    // Comment
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // CDATA
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const cdata = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      if (cdata.length > 0) {
        stack[stack.length - 1]!.children.push({ kind: "text", text: cdata });
      }
      i = end === -1 ? len : end + 3;
      continue;
    }
    // Processing instruction or DOCTYPE
    if (xml[lt + 1] === "?" || xml[lt + 1] === "!") {
      const end = xml.indexOf(">", lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }
    // Closing tag
    if (xml[lt + 1] === "/") {
      const end = xml.indexOf(">", lt + 2);
      if (end === -1) break;
      const closeName = xml.slice(lt + 2, end).trim();
      for (let s = stack.length - 1; s >= 1; s -= 1) {
        if (stack[s]!.name === closeName) {
          stack.length = s;
          break;
        }
      }
      i = end + 1;
      continue;
    }

    // Opening or self-closing tag — scan respecting quotes in attributes.
    let pos = lt + 1;
    let inQuote: '"' | "'" | null = null;
    while (pos < len) {
      const ch = xml[pos]!;
      if (inQuote !== null) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      pos += 1;
    }
    if (pos >= len) break;

    const tagContent = xml.slice(lt + 1, pos);
    const selfClosing = tagContent.endsWith("/");
    const cleanTag = selfClosing ? tagContent.slice(0, -1).trimEnd() : tagContent.trimEnd();
    const spaceIdx = cleanTag.search(/\s/);
    const name = spaceIdx === -1 ? cleanTag : cleanTag.slice(0, spaceIdx);
    const attrStr = spaceIdx === -1 ? "" : cleanTag.slice(spaceIdx + 1);

    const node: XmlElementNode = {
      kind: "element",
      name,
      localName: localTagName(name),
      attrs: attrStr.length > 0 ? parseXmlAttributes(attrStr) : {},
      children: [],
    };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
    i = pos + 1;
  }

  const firstElement = root.children.find(
    (child): child is XmlElementNode => child.kind === "element",
  );
  return firstElement ?? null;
}

function getAttr(node: XmlElementNode, name: string): string | undefined {
  if (name in node.attrs) return node.attrs[name];
  const bare = localTagName(name);
  for (const [key, value] of Object.entries(node.attrs)) {
    if (localTagName(key) === bare) return value;
  }
  return undefined;
}

function childElements(node: XmlElementNode): Array<XmlElementNode> {
  const out: Array<XmlElementNode> = [];
  for (const child of node.children) {
    if (child.kind === "element") out.push(child);
  }
  return out;
}

function findDirectChild(node: XmlElementNode, localName: string): XmlElementNode | undefined {
  for (const child of node.children) {
    if (child.kind === "element" && child.localName === localName) {
      return child;
    }
  }
  return undefined;
}

function findFirstDescendant(node: XmlElementNode, localName: string): XmlElementNode | undefined {
  for (const child of node.children) {
    if (child.kind !== "element") continue;
    if (child.localName === localName) return child;
    const nested = findFirstDescendant(child, localName);
    if (nested) return nested;
  }
  return undefined;
}

interface FlatOpcParts {
  readonly documentXml: string;
  readonly stylesXml: string | null;
  readonly numberingXml: string | null;
  readonly commentsXml: string | null;
  readonly footnotesXml: string | null;
  readonly endnotesXml: string | null;
  readonly documentRelsXml: string | null;
}

const WANTED_OPC_PARTS = new Set([
  "/word/document.xml",
  "/word/styles.xml",
  "/word/numbering.xml",
  "/word/comments.xml",
  "/word/footnotes.xml",
  "/word/endnotes.xml",
  "/word/_rels/document.xml.rels",
]);

function normalizeOpcPartName(raw: string): string {
  const lower = raw.trim().toLowerCase().replace(/\\/g, "/");
  return lower.startsWith("/") ? lower : `/${lower}`;
}

export function extractFlatOpcXmlParts(ooxml: string): FlatOpcParts | null {
  if (!ooxml || ooxml.trim().length === 0) return null;

  // Support bare <w:document> / <w:body> XML directly (tests or partial fragments).
  if (!ooxml.includes("<pkg:part") && !ooxml.includes("<part ")) {
    if (ooxml.length > MAX_WORD_OOXML_XML_CHARS) return null;
    return {
      documentXml: ooxml,
      stylesXml: null,
      numberingXml: null,
      commentsXml: null,
      footnotesXml: null,
      endnotesXml: null,
      documentRelsXml: null,
    };
  }

  let documentXml: string | null = null;
  let stylesXml: string | null = null;
  let numberingXml: string | null = null;
  let commentsXml: string | null = null;
  let footnotesXml: string | null = null;
  let endnotesXml: string | null = null;
  let documentRelsXml: string | null = null;
  let totalKeptChars = 0;

  let cursor = 0;
  const partOpenToken = "<pkg:part";
  const partCloseToken = "</pkg:part>";

  while (cursor < ooxml.length) {
    const start = ooxml.indexOf(partOpenToken, cursor);
    if (start === -1) break;
    const tagEnd = ooxml.indexOf(">", start + partOpenToken.length);
    if (tagEnd === -1) break;
    const partEnd = ooxml.indexOf(partCloseToken, tagEnd + 1);
    if (partEnd === -1) break;

    const attrsStr = ooxml.slice(start + partOpenToken.length, tagEnd);
    const attrs = parseXmlAttributes(attrsStr);
    const rawName = attrs["pkg:name"] ?? attrs.name ?? "";
    const normalizedName = normalizeOpcPartName(rawName);
    cursor = partEnd + partCloseToken.length;

    if (!WANTED_OPC_PARTS.has(normalizedName)) {
      // Skip media, embeddings, themes, fonts, binaryData without copying!
      continue;
    }

    const inner = ooxml.slice(tagEnd + 1, partEnd);
    if (inner.includes("<pkg:binaryData")) {
      continue;
    }
    const xmlDataStart = inner.indexOf("<pkg:xmlData");
    let xmlBody = inner;
    if (xmlDataStart !== -1) {
      const xmlDataTagEnd = inner.indexOf(">", xmlDataStart);
      const xmlDataClose = inner.lastIndexOf("</pkg:xmlData>");
      if (xmlDataTagEnd !== -1 && xmlDataClose > xmlDataTagEnd) {
        xmlBody = inner.slice(xmlDataTagEnd + 1, xmlDataClose);
      }
    }

    totalKeptChars += xmlBody.length;
    if (totalKeptChars > MAX_WORD_OOXML_XML_CHARS) {
      return null;
    }

    if (normalizedName === "/word/document.xml") documentXml = xmlBody;
    else if (normalizedName === "/word/styles.xml") stylesXml = xmlBody;
    else if (normalizedName === "/word/numbering.xml") numberingXml = xmlBody;
    else if (normalizedName === "/word/comments.xml") commentsXml = xmlBody;
    else if (normalizedName === "/word/footnotes.xml") footnotesXml = xmlBody;
    else if (normalizedName === "/word/endnotes.xml") endnotesXml = xmlBody;
    else if (normalizedName === "/word/_rels/document.xml.rels") documentRelsXml = xmlBody;
  }

  if (documentXml === null) return null;
  return {
    documentXml,
    stylesXml,
    numberingXml,
    commentsXml,
    footnotesXml,
    endnotesXml,
    documentRelsXml,
  };
}

function parseDocumentRels(relsXml: string | null): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!relsXml) return map;
  const root = parseXmlTree(relsXml);
  if (!root) return map;
  for (const child of childElements(root)) {
    if (child.localName !== "Relationship") continue;
    const id = getAttr(child, "Id");
    const target = getAttr(child, "Target");
    if (id && target && target.trim().length > 0) {
      map.set(id, target.trim());
    }
  }
  return map;
}

function parseNotesMap(
  notesXml: string | null,
  kind: "footnote" | "endnote",
): ReadonlyMap<string, WordFootnoteItem> {
  const map = new Map<string, WordFootnoteItem>();
  if (!notesXml) return map;
  const root = parseXmlTree(notesXml);
  if (!root) return map;
  const tagName = kind === "footnote" ? "footnote" : "endnote";
  for (const child of childElements(root)) {
    if (child.localName !== tagName) continue;
    const id = getAttr(child, "id");
    const noteType = getAttr(child, "type");
    if (!id || noteType === "separator" || noteType === "continuationSeparator") continue;
    const numericId = Number.parseInt(id, 10);
    if (Number.isInteger(numericId) && numericId <= 0) continue;
    const text = collectTextFromSubtree(child, "t").trim();
    map.set(id, {
      id,
      kind,
      text: truncateText(text, MAX_FOOTNOTE_TEXT_CHARS),
    });
  }
  return map;
}

interface StyleInfo {
  readonly styleId: string;
  readonly name: string | null;
  readonly basedOn: string | null;
  readonly outlineLvl: number | null;
}

function parseStylesMap(stylesXml: string | null): ReadonlyMap<string, StyleInfo> {
  const map = new Map<string, StyleInfo>();
  if (!stylesXml) return map;
  const root = parseXmlTree(stylesXml);
  if (!root) return map;

  for (const child of childElements(root)) {
    if (child.localName !== "style") continue;
    const styleId = getAttr(child, "styleId");
    if (!styleId) continue;
    const nameEl = findDirectChild(child, "name");
    const basedOnEl = findDirectChild(child, "basedOn");
    const pPr = findDirectChild(child, "pPr");
    const outlineEl = pPr ? findDirectChild(pPr, "outlineLvl") : undefined;
    const rawOutline = outlineEl ? getAttr(outlineEl, "val") : undefined;
    const parsedOutline = rawOutline !== undefined ? Number.parseInt(rawOutline, 10) : Number.NaN;
    map.set(styleId, {
      styleId,
      name: nameEl ? (getAttr(nameEl, "val") ?? null) : null,
      basedOn: basedOnEl ? (getAttr(basedOnEl, "val") ?? null) : null,
      outlineLvl: Number.isInteger(parsedOutline) ? parsedOutline : null,
    });
  }
  return map;
}

function resolveStyleName(
  styleId: string | undefined,
  styles: ReadonlyMap<string, StyleInfo>,
): string {
  if (!styleId) return "Normal";
  const info = styles.get(styleId);
  if (info?.name && info.name.trim().length > 0) {
    // Normalize lowercase Word built-in names like "heading 1" -> "Heading 1".
    const name = info.name.trim();
    const headingMatch = /^heading\s+(\d)$/i.exec(name);
    if (headingMatch) return `Heading ${headingMatch[1]}`;
    return name;
  }
  return styleId;
}

function resolveHeadingLevel(
  styleId: string | undefined,
  styleName: string,
  directOutlineLvl: number | null,
  styles: ReadonlyMap<string, StyleInfo>,
): number | null {
  if (directOutlineLvl !== null && directOutlineLvl >= 0 && directOutlineLvl <= 5) {
    return directOutlineLvl + 1;
  }
  if (styleId) {
    let curId: string | null = styleId;
    for (let depth = 0; depth < 8 && curId !== null; depth += 1) {
      const info = styles.get(curId);
      if (!info) break;
      if (info.outlineLvl !== null && info.outlineLvl >= 0 && info.outlineLvl <= 5) {
        return info.outlineLvl + 1;
      }
      curId = info.basedOn;
    }
  }
  return parseWordHeadingLevel(styleName) ?? (styleId ? parseWordHeadingLevel(styleId) : null);
}

interface NumberingLevelDef {
  readonly numFmt: string;
  readonly lvlText: string;
  readonly start: number;
}

interface NumberingCatalog {
  readonly abstractLevels: ReadonlyMap<string, ReadonlyMap<number, NumberingLevelDef>>;
  readonly numToAbstract: ReadonlyMap<string, string>;
}

function parseNumberingCatalog(numberingXml: string | null): NumberingCatalog {
  const abstractLevels = new Map<string, Map<number, NumberingLevelDef>>();
  const numToAbstract = new Map<string, string>();
  if (!numberingXml) return { abstractLevels, numToAbstract };

  const root = parseXmlTree(numberingXml);
  if (!root) return { abstractLevels, numToAbstract };

  for (const child of childElements(root)) {
    if (child.localName === "abstractNum") {
      const id = getAttr(child, "abstractNumId");
      if (!id) continue;
      const levels = new Map<number, NumberingLevelDef>();
      for (const lvl of childElements(child)) {
        if (lvl.localName !== "lvl") continue;
        const ilvlRaw = getAttr(lvl, "ilvl");
        const ilvl = ilvlRaw !== undefined ? Number.parseInt(ilvlRaw, 10) : Number.NaN;
        if (!Number.isInteger(ilvl) || ilvl < 0) continue;
        const fmtEl = findDirectChild(lvl, "numFmt");
        const txtEl = findDirectChild(lvl, "lvlText");
        const startEl = findDirectChild(lvl, "start");
        const startVal = Number.parseInt(startEl ? (getAttr(startEl, "val") ?? "1") : "1", 10);
        levels.set(ilvl, {
          numFmt: fmtEl ? (getAttr(fmtEl, "val") ?? "decimal") : "decimal",
          lvlText: txtEl ? (getAttr(txtEl, "val") ?? "%1.") : "%1.",
          start: Number.isInteger(startVal) ? startVal : 1,
        });
      }
      abstractLevels.set(id, levels);
    } else if (child.localName === "num") {
      const numId = getAttr(child, "numId");
      const absEl = findDirectChild(child, "abstractNumId");
      const absId = absEl ? getAttr(absEl, "val") : undefined;
      if (numId && absId) {
        numToAbstract.set(numId, absId);
      }
    }
  }

  return { abstractLevels, numToAbstract };
}

function formatNumberingCounter(numFmt: string, value: number): string {
  if (value <= 0) return String(value);
  switch (numFmt) {
    case "lowerLetter": {
      const idx = ((value - 1) % 26) + 97;
      return String.fromCharCode(idx);
    }
    case "upperLetter": {
      const idx = ((value - 1) % 26) + 65;
      return String.fromCharCode(idx);
    }
    case "lowerRoman":
    case "upperRoman": {
      const pairs: ReadonlyArray<readonly [number, string]> = [
        [1000, "M"],
        [900, "CM"],
        [500, "D"],
        [400, "CD"],
        [100, "C"],
        [90, "XC"],
        [50, "L"],
        [40, "XL"],
        [10, "X"],
        [9, "IX"],
        [5, "V"],
        [4, "IV"],
        [1, "I"],
      ];
      let rem = Math.min(value, 3999);
      let out = "";
      for (const [n, sym] of pairs) {
        while (rem >= n) {
          out += sym;
          rem -= n;
        }
      }
      return numFmt === "lowerRoman" ? out.toLowerCase() : out;
    }
    case "chineseCounting":
    case "chineseCountingThousand":
    case "ideographTraditional": {
      const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
      if (value < 10) return digits[value]!;
      if (value === 10) return "十";
      if (value < 20) return `十${digits[value - 10]!}`;
      if (value < 100) {
        const tens = Math.floor(value / 10);
        const ones = value % 10;
        return `${digits[tens]!}十${ones > 0 ? digits[ones]! : ""}`;
      }
      return String(value);
    }
    default:
      return String(value);
  }
}

function normalizeBulletMarker(lvlText: string): string {
  const trimmed = lvlText.trim();
  if (trimmed.length === 0) return "•";
  const firstCode = trimmed.codePointAt(0) ?? 0;
  // Normalize Wingdings / Symbol Private Use Area glyphs to clean bullet.
  if (firstCode >= 0xe000 && firstCode <= 0xf8ff) return "•";
  return trimmed;
}

interface ParseWalkState {
  readonly styles: ReadonlyMap<string, StyleInfo>;
  readonly numbering: NumberingCatalog;
  readonly rels: ReadonlyMap<string, string>;
  readonly footnotes: ReadonlyMap<string, WordFootnoteItem>;
  readonly endnotes: ReadonlyMap<string, WordFootnoteItem>;
  readonly listCounters: Map<string, Map<number, number>>;
  readonly activeCommentIds: Set<string>;
  readonly ooxmlTrackedChanges: Array<WordTrackedChangeItem>;
  paragraphCounter: number;
  tableCounter: number;
}

interface ExtractedParagraphContent {
  readonly paragraphIndex: number;
  readonly style: string;
  readonly headingLevel: number | null;
  readonly list: WordListInfo | null;
  readonly text: string;
  readonly checkboxes: Array<WordCheckboxItem>;
  readonly revisions: Array<WordInlineRevision>;
  readonly commentIds: Array<string>;
  readonly textBoxes: Array<string>;
  readonly links: Array<WordLinkItem>;
  readonly bookmarks: Array<string>;
  readonly crossRefs: Array<string>;
  readonly footnoteRefs: Array<WordFootnoteItem>;
  readonly images: Array<WordImagePlaceholder>;
}

function resolveListInfo(
  pPr: XmlElementNode | undefined,
  state: ParseWalkState,
): WordListInfo | null {
  if (!pPr) return null;
  const numPr = findDirectChild(pPr, "numPr");
  if (!numPr) return null;
  const numIdEl = findDirectChild(numPr, "numId");
  const numId = numIdEl ? getAttr(numIdEl, "val") : undefined;
  if (!numId || numId === "0") return null;
  const ilvlEl = findDirectChild(numPr, "ilvl");
  const levelRaw = ilvlEl ? Number.parseInt(getAttr(ilvlEl, "val") ?? "0", 10) : 0;
  const level = Number.isInteger(levelRaw) && levelRaw >= 0 ? levelRaw : 0;

  const absId = state.numbering.numToAbstract.get(numId);
  const lvlDef = absId ? state.numbering.abstractLevels.get(absId)?.get(level) : undefined;
  const numFmt = lvlDef?.numFmt ?? "bullet";

  let counters = state.listCounters.get(numId);
  if (!counters) {
    counters = new Map<number, number>();
    state.listCounters.set(numId, counters);
  }
  // Reset any deeper list levels when an outer level advances.
  for (const existingLevel of counters.keys()) {
    if (existingLevel > level) counters.delete(existingLevel);
  }
  const start = lvlDef?.start ?? 1;
  const nextCount = counters.has(level) ? counters.get(level)! + 1 : start;
  counters.set(level, nextCount);

  if (numFmt === "bullet" || numFmt === "none") {
    return {
      level,
      marker: normalizeBulletMarker(lvlDef?.lvlText ?? "•"),
      ordered: false,
    };
  }

  const lvlText = lvlDef?.lvlText ?? "%1.";
  const marker = lvlText.replace(/%(\d+)/g, (_match, rawIdx: string) => {
    const refLevel = Math.max(0, Number.parseInt(rawIdx, 10) - 1);
    const refDef = absId ? state.numbering.abstractLevels.get(absId)?.get(refLevel) : undefined;
    const refVal = counters!.get(refLevel) ?? refDef?.start ?? 1;
    return formatNumberingCounter(refDef?.numFmt ?? numFmt, refVal);
  });

  return {
    level,
    marker,
    ordered: true,
  };
}

function collectTextFromSubtree(node: XmlElementNode, textTag: "t" | "delText"): string {
  const parts: Array<string> = [];
  const walk = (cur: XmlElementNode) => {
    for (const child of cur.children) {
      if (child.kind !== "element") continue;
      if (child.localName === "AlternateContent") {
        const choice = findDirectChild(child, "Choice") ?? findDirectChild(child, "Fallback");
        if (choice) walk(choice);
        continue;
      }
      if (child.localName === "txbxContent") continue;
      if (child.localName === textTag) {
        for (const textChild of child.children) {
          if (textChild.kind === "text") parts.push(textChild.text);
        }
        continue;
      }
      if (textTag === "t") {
        if (child.localName === "tab") {
          parts.push("\t");
          continue;
        }
        if (child.localName === "br" || child.localName === "cr") {
          parts.push("\n");
          continue;
        }
        if (child.localName === "noBreakHyphen") {
          parts.push("-");
          continue;
        }
      }
      walk(child);
    }
  };
  walk(node);
  return parts.join("");
}

function extractTextBoxText(txbxContent: XmlElementNode): string {
  const lines: Array<string> = [];
  for (const child of childElements(txbxContent)) {
    if (child.localName === "p") {
      const line = collectTextFromSubtree(child, "t").trim();
      if (line.length > 0) lines.push(line);
    } else if (child.localName === "tbl") {
      const tblLines = collectTextFromSubtree(child, "t").trim();
      if (tblLines.length > 0) lines.push(tblLines);
    }
  }
  return lines.join("\n").trim();
}

function parseCheckboxFromSdtPr(sdtPr: XmlElementNode): boolean | null {
  const w14Checkbox = findFirstDescendant(sdtPr, "checkbox");
  if (!w14Checkbox) return null;
  const checkedEl = findFirstDescendant(w14Checkbox, "checked");
  const val = checkedEl ? getAttr(checkedEl, "val") : undefined;
  return val === "1" || val === "true";
}

function extractParagraphNode(
  pNode: XmlElementNode,
  state: ParseWalkState,
): ExtractedParagraphContent {
  const paragraphIndex = state.paragraphCounter;
  state.paragraphCounter += 1;

  const pPr = findDirectChild(pNode, "pPr");
  const pStyleEl = pPr ? findDirectChild(pPr, "pStyle") : undefined;
  const styleId = pStyleEl ? getAttr(pStyleEl, "val") : undefined;
  const outlineEl = pPr ? findDirectChild(pPr, "outlineLvl") : undefined;
  const rawOutline = outlineEl ? getAttr(outlineEl, "val") : undefined;
  const parsedOutline = rawOutline !== undefined ? Number.parseInt(rawOutline, 10) : Number.NaN;
  const directOutlineLvl = Number.isInteger(parsedOutline) ? parsedOutline : null;

  const style = resolveStyleName(styleId, state.styles);
  const headingLevel = resolveHeadingLevel(styleId, style, directOutlineLvl, state.styles);
  const list = resolveListInfo(pPr, state);

  const textParts: Array<string> = [];
  const checkboxes: Array<WordCheckboxItem> = [];
  const revisions: Array<WordInlineRevision> = [];
  const commentIdSet = new Set<string>(state.activeCommentIds);
  const textBoxes: Array<string> = [];
  const links: Array<WordLinkItem> = [];
  const bookmarkSet = new Set<string>();
  const crossRefs: Array<string> = [];
  const footnoteRefs: Array<WordFootnoteItem> = [];
  const images: Array<WordImagePlaceholder> = [];
  let structuredCheckboxCount = 0;
  let fieldDepth = 0;
  let fieldInstrBuffer = "";
  let inFieldInstr = false;

  const recordCrossRefInstr = (rawInstr: string) => {
    const cleaned = rawInstr.trim().replace(/\s+/g, " ");
    if (cleaned.length > 0 && /^(?:REF|PAGEREF|NOTEREF|STYLEREF)\b/i.test(cleaned)) {
      crossRefs.push(cleaned.slice(0, 160));
    }
  };

  const walkInline = (container: XmlElementNode) => {
    for (const child of container.children) {
      if (child.kind !== "element") continue;
      const tag = child.localName;

      if (tag === "pPr") continue;

      if (tag === "AlternateContent") {
        const branch = findDirectChild(child, "Choice") ?? findDirectChild(child, "Fallback");
        if (branch) walkInline(branch);
        continue;
      }

      if (tag === "drawing") {
        const txbx = findFirstDescendant(child, "txbxContent");
        if (txbx) {
          const boxText = extractTextBoxText(txbx);
          if (boxText.length > 0) textBoxes.push(boxText);
          continue;
        }
        const docPr = findFirstDescendant(child, "docPr");
        if (docPr) {
          const descr = (getAttr(docPr, "descr") ?? getAttr(docPr, "title") ?? "").trim();
          const name = (getAttr(docPr, "name") ?? "").trim();
          if (descr.length > 0 || name.length > 0) {
            images.push({
              ...(descr.length > 0 ? { alt: descr.slice(0, 200) } : {}),
              ...(name.length > 0 ? { name: name.slice(0, 100) } : {}),
            });
          }
        }
        continue;
      }

      if (tag === "txbxContent") {
        const boxText = extractTextBoxText(child);
        if (boxText.length > 0) textBoxes.push(boxText);
        continue;
      }

      if (tag === "bookmarkStart") {
        const name = (getAttr(child, "name") ?? "").trim();
        if (name.length > 0 && name !== "_GoBack" && !name.startsWith("_Hlk")) {
          bookmarkSet.add(name);
        }
        continue;
      }

      if (tag === "hyperlink") {
        const rId = getAttr(child, "id");
        const anchor = (getAttr(child, "anchor") ?? "").trim();
        const url = rId ? state.rels.get(rId) : undefined;
        const linkText = collectTextFromSubtree(child, "t").trim();
        if (linkText.length > 0 || url || anchor.length > 0) {
          links.push({
            text: linkText.slice(0, 200),
            ...(url ? { url } : {}),
            ...(anchor.length > 0 ? { anchor } : {}),
          });
        }
        walkInline(child);
        continue;
      }

      if (tag === "fldSimple") {
        const instr = getAttr(child, "instr") ?? "";
        recordCrossRefInstr(instr);
        walkInline(child);
        continue;
      }

      if (tag === "fldChar") {
        const charType = getAttr(child, "fldCharType");
        if (charType === "begin") {
          fieldDepth += 1;
          if (fieldDepth === 1) {
            fieldInstrBuffer = "";
            inFieldInstr = true;
          }
        } else if (charType === "separate") {
          if (fieldDepth === 1) {
            recordCrossRefInstr(fieldInstrBuffer);
            inFieldInstr = false;
          }
        } else if (charType === "end") {
          if (fieldDepth === 1 && inFieldInstr) {
            recordCrossRefInstr(fieldInstrBuffer);
            inFieldInstr = false;
          }
          fieldDepth = Math.max(0, fieldDepth - 1);
        }
        continue;
      }

      if (tag === "instrText" || tag === "delInstrText") {
        if (tag === "instrText" && inFieldInstr) {
          for (const textChild of child.children) {
            if (textChild.kind === "text") fieldInstrBuffer += textChild.text;
          }
        }
        continue;
      }

      if (tag === "footnoteReference") {
        const id = getAttr(child, "id");
        if (id) {
          const note = state.footnotes.get(id);
          footnoteRefs.push(note ?? { id, kind: "footnote", text: "" });
        }
        continue;
      }

      if (tag === "endnoteReference") {
        const id = getAttr(child, "id");
        if (id) {
          const note = state.endnotes.get(id);
          footnoteRefs.push(note ?? { id, kind: "endnote", text: "" });
        }
        continue;
      }

      if (tag === "commentRangeStart") {
        const id = getAttr(child, "id");
        if (id) {
          state.activeCommentIds.add(id);
          commentIdSet.add(id);
        }
        continue;
      }
      if (tag === "commentRangeEnd") {
        const id = getAttr(child, "id");
        if (id) {
          state.activeCommentIds.delete(id);
        }
        continue;
      }
      if (tag === "commentReference") {
        const id = getAttr(child, "id");
        if (id) commentIdSet.add(id);
        continue;
      }

      if (tag === "ins") {
        const insText = collectTextFromSubtree(child, "t");
        if (insText.length > 0) {
          textParts.push(insText);
          const author = getAttr(child, "author") ?? "Unknown";
          const date = formatOfficeDateIso(getAttr(child, "date"));
          revisions.push({
            type: "ins",
            author,
            date,
            text: truncateText(insText, MAX_TRACKED_CHANGE_TEXT_CHARS),
          });
          state.ooxmlTrackedChanges.push({
            index: state.ooxmlTrackedChanges.length,
            type: "Added",
            author,
            date,
            text: truncateText(insText, MAX_TRACKED_CHANGE_TEXT_CHARS),
          });
        }
        continue;
      }

      if (tag === "del") {
        const delText = collectTextFromSubtree(child, "delText");
        if (delText.length > 0) {
          const author = getAttr(child, "author") ?? "Unknown";
          const date = formatOfficeDateIso(getAttr(child, "date"));
          revisions.push({
            type: "del",
            author,
            date,
            text: truncateText(delText, MAX_TRACKED_CHANGE_TEXT_CHARS),
          });
          state.ooxmlTrackedChanges.push({
            index: state.ooxmlTrackedChanges.length,
            type: "Deleted",
            author,
            date,
            text: truncateText(delText, MAX_TRACKED_CHANGE_TEXT_CHARS),
          });
        }
        continue;
      }

      if (tag === "sdt") {
        const sdtPr = findDirectChild(child, "sdtPr");
        const checkboxState = sdtPr ? parseCheckboxFromSdtPr(sdtPr) : null;
        const sdtContent = findDirectChild(child, "sdtContent");
        if (checkboxState !== null) {
          structuredCheckboxCount += 1;
          const label = sdtContent ? collectTextFromSubtree(sdtContent, "t").trim() : "";
          const cleanedLabel = label.replace(/^[☐☑☒\u2610\u2611\u2612]\s*/, "").trim();
          checkboxes.push({
            checked: checkboxState,
            ...(cleanedLabel.length > 0 ? { label: cleanedLabel } : {}),
          });
          // Ensure checkbox glyph is visible in plain text even if SDT uses a PUA symbol.
          if (
            label.length === 0 ||
            (!label.includes("☐") && !label.includes("☑") && !label.includes("☒"))
          ) {
            textParts.push(checkboxState ? "☑" : "☐");
            if (cleanedLabel.length > 0) textParts.push(cleanedLabel);
          } else if (sdtContent) {
            walkInline(sdtContent);
          }
          continue;
        }
        if (sdtContent) walkInline(sdtContent);
        continue;
      }

      if (tag === "ffData") {
        const checkBoxEl = findDirectChild(child, "checkBox");
        if (checkBoxEl) {
          const checkedEl = findDirectChild(checkBoxEl, "checked");
          const defaultEl = findDirectChild(checkBoxEl, "default");
          const val =
            (checkedEl ? getAttr(checkedEl, "val") : undefined) ??
            (defaultEl ? getAttr(defaultEl, "val") : undefined);
          const checked =
            val === "1" || val === "true" || (checkedEl !== undefined && val === undefined);
          structuredCheckboxCount += 1;
          checkboxes.push({ checked });
          textParts.push(checked ? "☑" : "☐");
        }
        continue;
      }

      if (tag === "sym") {
        const charHex = (getAttr(child, "char") ?? "").toUpperCase();
        if (charHex === "F0FE" || charHex === "2611" || charHex === "2612") {
          structuredCheckboxCount += 1;
          checkboxes.push({ checked: true });
          textParts.push("☑");
          continue;
        }
        if (charHex === "F0A8" || charHex === "2610") {
          structuredCheckboxCount += 1;
          checkboxes.push({ checked: false });
          textParts.push("☐");
          continue;
        }
        continue;
      }

      if (tag === "t") {
        for (const textChild of child.children) {
          if (textChild.kind === "text") textParts.push(textChild.text);
        }
        continue;
      }
      if (tag === "tab") {
        textParts.push("\t");
        continue;
      }
      if (tag === "br" || tag === "cr") {
        textParts.push("\n");
        continue;
      }
      if (tag === "noBreakHyphen") {
        textParts.push("-");
        continue;
      }

      walkInline(child);
    }
  };

  walkInline(pNode);
  const text = textParts.join("");

  // Detect literal Unicode checkbox characters (☐ / ☑ / ☒) when not already emitted by SDT/form controls.
  if (structuredCheckboxCount === 0 && /[☐☑☒]/.test(text)) {
    const regex = /([☐☑☒])\s*([^☐☑☒\n]*)/g;
    for (const match of text.matchAll(regex)) {
      const symbol = match[1]!;
      const label = (match[2] ?? "").trim();
      checkboxes.push({
        checked: symbol !== "☐",
        ...(label.length > 0 ? { label: label.slice(0, 80) } : {}),
      });
    }
  }

  return {
    paragraphIndex,
    style,
    headingLevel,
    list,
    text,
    checkboxes,
    revisions,
    commentIds: [...commentIdSet],
    textBoxes,
    links,
    bookmarks: [...bookmarkSet],
    crossRefs,
    footnoteRefs,
    images,
  };
}

function collectDirectBlockChildren(
  container: XmlElementNode,
  targetTagNames: ReadonlySet<string>,
): Array<XmlElementNode> {
  const out: Array<XmlElementNode> = [];
  for (const child of childElements(container)) {
    if (targetTagNames.has(child.localName)) {
      out.push(child);
    } else if (child.localName === "sdt") {
      const sdtContent = findDirectChild(child, "sdtContent");
      if (sdtContent) {
        out.push(...collectDirectBlockChildren(sdtContent, targetTagNames));
      }
    } else if (child.localName === "customXml") {
      out.push(...collectDirectBlockChildren(child, targetTagNames));
    }
  }
  return out;
}

interface MutableTableCell {
  readonly cellIndex: number;
  readonly colIndex: number;
  readonly colSpan: number;
  rowSpan: number;
  readonly mergedContinuation: boolean;
  readonly paragraphIndices: Array<number>;
  readonly text: string;
  readonly checkboxes: Array<WordCheckboxItem>;
  readonly revisions: Array<WordInlineRevision>;
  readonly commentIds: Array<string>;
  readonly links: Array<WordLinkItem>;
  readonly bookmarks: Array<string>;
  readonly crossRefs: Array<string>;
  readonly footnoteRefs: Array<WordFootnoteItem>;
  readonly images: Array<WordImagePlaceholder>;
}

interface CellRichAccumulators {
  readonly paragraphIndices: Array<number>;
  readonly checkboxes: Array<WordCheckboxItem>;
  readonly revisions: Array<WordInlineRevision>;
  readonly commentIdSet: Set<string>;
  readonly links: Array<WordLinkItem>;
  readonly bookmarkSet: Set<string>;
  readonly crossRefs: Array<string>;
  readonly footnoteRefs: Array<WordFootnoteItem>;
  readonly images: Array<WordImagePlaceholder>;
}

function appendParagraphRichToCell(p: ExtractedParagraphContent, acc: CellRichAccumulators): void {
  acc.paragraphIndices.push(p.paragraphIndex);
  acc.checkboxes.push(...p.checkboxes);
  acc.revisions.push(...p.revisions);
  for (const cid of p.commentIds) acc.commentIdSet.add(cid);
  acc.links.push(...p.links);
  for (const bm of p.bookmarks) acc.bookmarkSet.add(bm);
  acc.crossRefs.push(...p.crossRefs);
  acc.footnoteRefs.push(...p.footnoteRefs);
  acc.images.push(...p.images);
}

function extractNestedTableTextAndIndices(
  tblNode: XmlElementNode,
  state: ParseWalkState,
  acc: CellRichAccumulators,
): string {
  const rowTexts: Array<string> = [];
  const trNodes = collectDirectBlockChildren(tblNode, new Set(["tr"]));
  for (const tr of trNodes) {
    const tcNodes = collectDirectBlockChildren(tr, new Set(["tc"]));
    const cellTexts: Array<string> = [];
    for (const tc of tcNodes) {
      const parts: Array<string> = [];
      for (const child of collectDirectBlockChildren(tc, new Set(["p", "tbl"]))) {
        if (child.localName === "p") {
          const p = extractParagraphNode(child, state);
          appendParagraphRichToCell(p, acc);
          parts.push(p.text);
        } else {
          parts.push(extractNestedTableTextAndIndices(child, state, acc));
        }
      }
      cellTexts.push(parts.join("\n").trim());
    }
    rowTexts.push(cellTexts.join(" | "));
  }
  return rowTexts.join("\n");
}

function extractTableNode(
  tblNode: XmlElementNode,
  blockIndex: number,
  state: ParseWalkState,
): WordTableBlock {
  const tableIndex = state.tableCounter;
  state.tableCounter += 1;

  const startParagraphIndex = state.paragraphCounter;
  const trNodes = collectDirectBlockChildren(tblNode, new Set(["tr"]));
  const activeVerticalMerges = new Map<number, MutableTableCell>();
  const mutableRows: Array<{
    readonly rowIndex: number;
    readonly isHeader: boolean;
    readonly cells: Array<MutableTableCell>;
  }> = [];

  let maxLogicalCols = 0;

  for (let rowIndex = 0; rowIndex < trNodes.length; rowIndex += 1) {
    const tr = trNodes[rowIndex]!;
    const trPr = findDirectChild(tr, "trPr");
    const isHeader = trPr !== undefined && findDirectChild(trPr, "tblHeader") !== undefined;
    const tcNodes = collectDirectBlockChildren(tr, new Set(["tc"]));
    const rowCells: Array<MutableTableCell> = [];
    let logicalCol = 0;

    for (let cellIndex = 0; cellIndex < tcNodes.length; cellIndex += 1) {
      const tc = tcNodes[cellIndex]!;
      const tcPr = findDirectChild(tc, "tcPr");
      const gridSpanEl = tcPr ? findDirectChild(tcPr, "gridSpan") : undefined;
      const rawSpan = gridSpanEl ? Number.parseInt(getAttr(gridSpanEl, "val") ?? "1", 10) : 1;
      const colSpan = Number.isInteger(rawSpan) && rawSpan > 1 ? rawSpan : 1;

      const vMergeEl = tcPr ? findDirectChild(tcPr, "vMerge") : undefined;
      const vMergeVal = vMergeEl ? getAttr(vMergeEl, "val") : undefined;
      const vMergeRestart = vMergeEl !== undefined && vMergeVal === "restart";
      const mergedContinuation =
        vMergeEl !== undefined && (vMergeVal === undefined || vMergeVal === "continue");

      const acc: CellRichAccumulators = {
        paragraphIndices: [],
        checkboxes: [],
        revisions: [],
        commentIdSet: new Set<string>(),
        links: [],
        bookmarkSet: new Set<string>(),
        crossRefs: [],
        footnoteRefs: [],
        images: [],
      };
      const textParts: Array<string> = [];

      for (const child of collectDirectBlockChildren(tc, new Set(["p", "tbl"]))) {
        if (child.localName === "p") {
          const p = extractParagraphNode(child, state);
          appendParagraphRichToCell(p, acc);
          textParts.push(p.text);
        } else {
          const nestedText = extractNestedTableTextAndIndices(child, state, acc);
          if (nestedText.length > 0) textParts.push(nestedText);
        }
      }

      const cell: MutableTableCell = {
        cellIndex,
        colIndex: logicalCol,
        colSpan,
        rowSpan: 1,
        mergedContinuation,
        paragraphIndices: acc.paragraphIndices,
        text: textParts.join("\n"),
        checkboxes: acc.checkboxes,
        revisions: acc.revisions,
        commentIds: [...acc.commentIdSet],
        links: acc.links,
        bookmarks: [...acc.bookmarkSet],
        crossRefs: acc.crossRefs,
        footnoteRefs: acc.footnoteRefs,
        images: acc.images,
      };

      if (mergedContinuation) {
        const anchor = activeVerticalMerges.get(logicalCol);
        if (anchor) {
          anchor.rowSpan += 1;
        }
      } else if (vMergeRestart) {
        for (let c = logicalCol; c < logicalCol + colSpan; c += 1) {
          activeVerticalMerges.set(c, cell);
        }
      } else {
        for (let c = logicalCol; c < logicalCol + colSpan; c += 1) {
          activeVerticalMerges.delete(c);
        }
      }

      rowCells.push(cell);
      logicalCol += colSpan;
    }

    if (logicalCol > maxLogicalCols) maxLogicalCols = logicalCol;
    mutableRows.push({ rowIndex, isHeader, cells: rowCells });
  }

  const endParagraphIndex = Math.max(startParagraphIndex, state.paragraphCounter - 1);

  let hasMergedCells = false;
  const rows: Array<WordTableRowBlock> = mutableRows.map((row) => ({
    rowIndex: row.rowIndex,
    ...(row.isHeader ? { isHeader: true } : {}),
    cells: row.cells.map((cell) => {
      if (cell.colSpan > 1 || cell.rowSpan > 1 || cell.mergedContinuation) {
        hasMergedCells = true;
      }
      return {
        cellIndex: cell.cellIndex,
        colIndex: cell.colIndex,
        ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
        ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
        ...(cell.mergedContinuation ? { mergedContinuation: true } : {}),
        paragraphIndices: cell.paragraphIndices,
        text: cell.text,
        ...(cell.checkboxes.length > 0 ? { checkboxes: cell.checkboxes } : {}),
        ...(cell.revisions.length > 0 ? { revisions: cell.revisions } : {}),
        ...(cell.commentIds.length > 0 ? { commentIds: cell.commentIds } : {}),
        ...(cell.links.length > 0 ? { links: cell.links } : {}),
        ...(cell.bookmarks.length > 0 ? { bookmarks: cell.bookmarks } : {}),
        ...(cell.crossRefs.length > 0 ? { crossRefs: cell.crossRefs } : {}),
        ...(cell.footnoteRefs.length > 0 ? { footnoteRefs: cell.footnoteRefs } : {}),
        ...(cell.images.length > 0 ? { images: cell.images } : {}),
      };
    }),
  }));

  const emptyRowIndices = computeWordTableEmptyRowIndicesFromBlocks(rows);
  const checksumRows = rows.map((row) => row.cells.map((cell) => cell.text));
  const tableChecksum = computeWordTableChecksum({ tableIndex, rows: checksumRows });

  return {
    kind: "table",
    blockIndex,
    tableIndex,
    startParagraphIndex,
    endParagraphIndex,
    rowCount: rows.length,
    columnCount: maxLogicalCols,
    hasMergedCells,
    ...(emptyRowIndices.length > 0 ? { emptyRowIndices } : {}),
    tableChecksum,
    rows,
  };
}

export function finalizeWordDocumentIr(input: {
  readonly irSource: "ooxml" | "office_js_fallback";
  readonly blocks: ReadonlyArray<WordBlock>;
  readonly totalParagraphs: number;
  readonly ooxmlTrackedChanges: ReadonlyArray<WordTrackedChangeItem>;
  readonly footnotes?: ReadonlyArray<WordFootnoteItem>;
}): WordDocumentIr {
  const headings: Array<WordHeadingSummary> = [];
  const tables: Array<WordTableSummary> = [];
  const styleSet = new Set<string>();
  const paragraphIndexMap = new Map<number, WordParagraphOwner>();
  const checksumEntries: Array<{
    readonly index: number;
    readonly style: string;
    readonly text: string;
  }> = [];
  let totalChars = 0;
  let totalTables = 0;

  for (const block of input.blocks) {
    if (block.kind === "paragraph") {
      totalChars += block.text.length;
      if (block.style.trim().length > 0 && block.style !== "Normal") {
        styleSet.add(block.style);
      }
      paragraphIndexMap.set(block.paragraphIndex, {
        kind: "paragraph",
        blockIndex: block.blockIndex,
      });
      checksumEntries.push({
        index: block.paragraphIndex,
        style: block.style,
        text: block.text,
      });
      if (block.headingLevel !== undefined && block.text.trim().length > 0) {
        headings.push({
          blockIndex: block.blockIndex,
          paragraphIndex: block.paragraphIndex,
          level: block.headingLevel,
          style: block.style,
          text: block.text.trim().slice(0, MAX_HEADING_TEXT_CHARS),
        });
      }
    } else {
      totalTables += 1;
      tables.push({
        blockIndex: block.blockIndex,
        tableIndex: block.tableIndex,
        rowCount: block.rowCount,
        columnCount: block.columnCount,
        hasMergedCells: block.hasMergedCells,
        headerPreview: extractTableHeaderPreviewFromRows(block.rows),
        ...(block.emptyRowIndices && block.emptyRowIndices.length > 0
          ? { emptyRowCount: block.emptyRowIndices.length }
          : {}),
      });
      for (const row of block.rows) {
        for (const cell of row.cells) {
          totalChars += cell.text.length;
          for (const pIdx of cell.paragraphIndices) {
            paragraphIndexMap.set(pIdx, {
              kind: "table_cell",
              blockIndex: block.blockIndex,
              tableIndex: block.tableIndex,
              rowIndex: row.rowIndex,
              cellIndex: cell.cellIndex,
              colIndex: cell.colIndex,
            });
          }
          checksumEntries.push({
            index: cell.paragraphIndices[0] ?? block.startParagraphIndex,
            style: `table:${block.tableIndex}:${row.rowIndex}:${cell.cellIndex}`,
            text: cell.text,
          });
        }
      }
    }
  }

  const documentChecksum = computeWordSectionChecksum(checksumEntries);

  return {
    irSource: input.irSource,
    blocks: input.blocks,
    totalParagraphs: input.totalParagraphs,
    totalTables,
    totalChars,
    documentChecksum,
    headings,
    tables,
    footnotes: input.footnotes ?? [],
    styles: [...styleSet],
    selectionLocation: null,
    ooxmlTrackedChanges: input.ooxmlTrackedChanges,
    paragraphIndexMap,
  };
}

export function parseWordOoxmlToIr(ooxml: string): WordDocumentIr | null {
  const parts = extractFlatOpcXmlParts(ooxml);
  if (!parts) return null;

  const docRoot = parseXmlTree(parts.documentXml);
  if (!docRoot) return null;

  const bodyNode = docRoot.localName === "body" ? docRoot : findFirstDescendant(docRoot, "body");
  if (!bodyNode) return null;

  const styles = parseStylesMap(parts.stylesXml);
  const numbering = parseNumberingCatalog(parts.numberingXml);
  const rels = parseDocumentRels(parts.documentRelsXml);
  const footnotes = parseNotesMap(parts.footnotesXml, "footnote");
  const endnotes = parseNotesMap(parts.endnotesXml, "endnote");

  const state: ParseWalkState = {
    styles,
    numbering,
    rels,
    footnotes,
    endnotes,
    listCounters: new Map(),
    activeCommentIds: new Set(),
    ooxmlTrackedChanges: [],
    paragraphCounter: 0,
    tableCounter: 0,
  };

  const blocks: Array<WordBlock> = [];
  const topLevelNodes = collectDirectBlockChildren(bodyNode, new Set(["p", "tbl"]));

  for (const node of topLevelNodes) {
    const blockIndex = blocks.length;
    if (node.localName === "p") {
      const p = extractParagraphNode(node, state);
      const paragraphBlock: WordParagraphBlock = {
        kind: "paragraph",
        blockIndex,
        paragraphIndex: p.paragraphIndex,
        style: p.style,
        ...(p.headingLevel !== null ? { headingLevel: p.headingLevel } : {}),
        ...(p.list !== null ? { list: p.list } : {}),
        text: p.text,
        ...(p.checkboxes.length > 0 ? { checkboxes: p.checkboxes } : {}),
        ...(p.revisions.length > 0 ? { revisions: p.revisions } : {}),
        ...(p.commentIds.length > 0 ? { commentIds: p.commentIds } : {}),
        ...(p.textBoxes.length > 0 ? { textBoxes: p.textBoxes } : {}),
        ...(p.links.length > 0 ? { links: p.links } : {}),
        ...(p.bookmarks.length > 0 ? { bookmarks: p.bookmarks } : {}),
        ...(p.crossRefs.length > 0 ? { crossRefs: p.crossRefs } : {}),
        ...(p.footnoteRefs.length > 0 ? { footnoteRefs: p.footnoteRefs } : {}),
        ...(p.images.length > 0 ? { images: p.images } : {}),
      };
      blocks.push(paragraphBlock);
    } else if (node.localName === "tbl") {
      blocks.push(extractTableNode(node, blockIndex, state));
    }
  }

  return finalizeWordDocumentIr({
    irSource: "ooxml",
    blocks,
    totalParagraphs: state.paragraphCounter,
    ooxmlTrackedChanges: state.ooxmlTrackedChanges,
    footnotes: [...footnotes.values(), ...endnotes.values()],
  });
}

export function computeWordHeadingPathFromIr(
  ir: Pick<WordDocumentIr, "blocks">,
  targetBlockIndex: number,
): Array<string> {
  if (ir.blocks.length === 0 || targetBlockIndex < 0) return [];
  const upper = Math.min(targetBlockIndex, ir.blocks.length - 1);
  const stack: Array<{ readonly level: number; readonly text: string }> = [];
  for (let idx = 0; idx <= upper; idx += 1) {
    const block = ir.blocks[idx]!;
    if (block.kind !== "paragraph") continue;
    const level = block.headingLevel;
    const text = block.text.trim();
    if (level === undefined || text.length === 0) continue;
    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
      stack.pop();
    }
    stack.push({ level, text: text.slice(0, 120) });
  }
  return stack.map((entry) => entry.text);
}

export function projectSelectionOntoIr(
  ir: WordDocumentIr,
  selectedParagraphIndices: ReadonlySet<number>,
): WordDocumentIr {
  if (selectedParagraphIndices.size === 0) {
    return ir;
  }

  let firstSelectedBlockIndex = -1;
  let firstTableIndex: number | undefined;
  let minPara = Number.POSITIVE_INFINITY;
  let maxPara = Number.NEGATIVE_INFINITY;
  let inTable = false;

  for (const idx of selectedParagraphIndices) {
    if (idx < minPara) minPara = idx;
    if (idx > maxPara) maxPara = idx;
  }

  const nextBlocks: Array<WordBlock> = ir.blocks.map((block) => {
    if (block.kind === "paragraph") {
      const isSelected = selectedParagraphIndices.has(block.paragraphIndex);
      if (isSelected && firstSelectedBlockIndex === -1) {
        firstSelectedBlockIndex = block.blockIndex;
      }
      if (!isSelected) return block;
      return { ...block, selected: true };
    }

    let tableSelected = false;
    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;
    let minCol = Number.POSITIVE_INFINITY;
    let maxCol = Number.NEGATIVE_INFINITY;

    const nextRows: Array<WordTableRowBlock> = block.rows.map((row) => {
      let rowChanged = false;
      const nextCells = row.cells.map((cell) => {
        const cellSelected = cell.paragraphIndices.some((pIdx) =>
          selectedParagraphIndices.has(pIdx),
        );
        if (!cellSelected) return cell;
        rowChanged = true;
        tableSelected = true;
        if (row.rowIndex < minRow) minRow = row.rowIndex;
        if (row.rowIndex > maxRow) maxRow = row.rowIndex;
        if (cell.colIndex < minCol) minCol = cell.colIndex;
        const cellEndCol = cell.colIndex + (cell.colSpan ?? 1) - 1;
        if (cellEndCol > maxCol) maxCol = cellEndCol;
        return { ...cell, selected: true };
      });
      return rowChanged ? { ...row, cells: nextCells } : row;
    });

    if (!tableSelected) return block;
    if (firstSelectedBlockIndex === -1) {
      firstSelectedBlockIndex = block.blockIndex;
    }
    inTable = true;
    if (firstTableIndex === undefined) {
      firstTableIndex = block.tableIndex;
    }

    const selectedRowRange: WordIndexRange | undefined =
      minRow <= maxRow ? { start: minRow, end: maxRow } : undefined;
    const selectedColRange: WordIndexRange | undefined =
      minCol <= maxCol ? { start: minCol, end: maxCol } : undefined;

    return {
      ...block,
      selected: true,
      ...(selectedRowRange !== undefined ? { selectedRowRange } : {}),
      ...(selectedColRange !== undefined ? { selectedColRange } : {}),
      rows: nextRows,
    };
  });

  const selectionLocation: WordSelectionLocation | null =
    firstSelectedBlockIndex !== -1 && minPara <= maxPara
      ? {
          blockIndex: firstSelectedBlockIndex,
          bodyStartParagraph: minPara,
          bodyEndParagraph: maxPara,
          headingPath: computeWordHeadingPathFromIr(
            { blocks: nextBlocks },
            firstSelectedBlockIndex,
          ),
          inTable,
          ...(firstTableIndex !== undefined ? { tableIndex: firstTableIndex } : {}),
        }
      : null;

  return {
    ...ir,
    blocks: nextBlocks,
    selectionLocation,
  };
}

export function deriveSelectionContextFromIr(
  ir: WordDocumentIr,
  selectionText: string,
  selectedParagraphCount: number,
): OfficeSelectionContext {
  const preview = selectionText.trim().slice(0, 140);
  const selectedTable = ir.blocks.find(
    (block): block is WordTableBlock => block.kind === "table" && block.selected === true,
  );

  if (!selectedTable) {
    return {
      hostApp: "word",
      textPreview: preview,
      paragraphCount: Math.max(selectedParagraphCount, preview.length > 0 ? 1 : 0),
      hasTable: false,
    };
  }

  // Derive physical cellIndex span for the sidebar & OfficeAutomationBroker.
  let minCell = Number.POSITIVE_INFINITY;
  let maxCell = Number.NEGATIVE_INFINITY;
  for (const row of selectedTable.rows) {
    for (const cell of row.cells) {
      if (cell.selected === true) {
        if (cell.cellIndex < minCell) minCell = cell.cellIndex;
        if (cell.cellIndex > maxCell) maxCell = cell.cellIndex;
      }
    }
  }

  const rowStart = selectedTable.selectedRowRange?.start;
  const rowEnd =
    selectedTable.selectedRowRange &&
    selectedTable.selectedRowRange.end > selectedTable.selectedRowRange.start
      ? selectedTable.selectedRowRange.end
      : undefined;
  const cellStart = minCell <= maxCell ? minCell : undefined;
  const cellEnd = minCell < maxCell ? maxCell : undefined;
  const emptyCount = selectedTable.emptyRowIndices?.length ?? 0;
  const headerPreview = extractTableHeaderPreviewFromRows(selectedTable.rows);

  return {
    hostApp: "word",
    textPreview: preview,
    paragraphCount: Math.max(selectedParagraphCount, preview.length > 0 ? 1 : 0),
    hasTable: true,
    tableRowCount: selectedTable.rowCount,
    ...(selectedTable.columnCount > 0 ? { tableColumnCount: selectedTable.columnCount } : {}),
    ...(rowStart !== undefined ? { tableRowIndex: rowStart } : {}),
    ...(rowEnd !== undefined ? { tableRowEndIndex: rowEnd } : {}),
    ...(cellStart !== undefined ? { tableCellIndex: cellStart } : {}),
    ...(cellEnd !== undefined ? { tableCellEndIndex: cellEnd } : {}),
    ...(emptyCount > 0 ? { tableEmptyRowCount: emptyCount } : {}),
    ...(headerPreview.length > 0 ? { tableHeaderPreview: headerPreview } : {}),
  };
}

export function sliceTableBlockRows(
  table: WordTableBlock,
  options: { readonly startRow?: number; readonly maxRows?: number },
): WordTableBlock {
  const startRow = Math.max(0, options.startRow ?? 0);
  const maxRows = Math.max(1, options.maxRows ?? 50);
  const slicedRows = table.rows.slice(startRow, startRow + maxRows);
  const truncatedRows = startRow + slicedRows.length < table.rows.length;
  return {
    ...table,
    ...(startRow > 0 ? { startRow } : {}),
    ...(truncatedRows ? { truncatedRows: true } : {}),
    rows: slicedRows,
  };
}

export function sliceBlocksForSelection(
  ir: WordDocumentIr,
  options: {
    readonly contextBefore: number;
    readonly contextAfter: number;
    readonly maxBlocks: number;
    readonly maxTableRows?: number;
  },
): {
  readonly startBlock: number;
  readonly blocks: Array<WordBlock>;
  readonly truncated: boolean;
} {
  if (ir.blocks.length === 0) {
    return { startBlock: 0, blocks: [], truncated: false };
  }
  const maxTableRows = options.maxTableRows ?? 50;

  // Find first and last selected block indices.
  let firstSel = -1;
  let lastSel = -1;
  for (const block of ir.blocks) {
    if (block.selected === true) {
      if (firstSel === -1) firstSel = block.blockIndex;
      lastSel = block.blockIndex;
    }
  }

  let startBlock = 0;
  let endExclusive = Math.min(ir.blocks.length, options.maxBlocks);
  if (firstSel !== -1) {
    startBlock = Math.max(0, firstSel - options.contextBefore);
    const desiredEnd = Math.min(ir.blocks.length, lastSel + 1 + options.contextAfter);
    endExclusive = Math.min(desiredEnd, startBlock + options.maxBlocks);
  }

  const sliced = ir.blocks.slice(startBlock, endExclusive).map((block) => {
    if (block.kind === "table" && block.rows.length > maxTableRows) {
      const startRow =
        block.selectedRowRange !== undefined ? Math.max(0, block.selectedRowRange.start - 5) : 0;
      return sliceTableBlockRows(block, { startRow, maxRows: maxTableRows });
    }
    return block;
  });

  const truncated = startBlock > 0 || endExclusive < ir.blocks.length;
  return { startBlock, blocks: sliced, truncated };
}

export function sliceBlocksWindow(
  ir: WordDocumentIr,
  options: {
    readonly startBlock: number;
    readonly maxBlocks: number;
    readonly maxTableRows?: number;
  },
): {
  readonly startBlock: number;
  readonly blocks: Array<WordBlock>;
  readonly truncated: boolean;
} {
  const startBlock = Math.max(0, options.startBlock);
  const maxTableRows = options.maxTableRows ?? 50;
  const endExclusive = Math.min(ir.blocks.length, startBlock + options.maxBlocks);
  const sliced = ir.blocks
    .slice(startBlock, endExclusive)
    .map((block) =>
      block.kind === "table" && block.rows.length > maxTableRows
        ? sliceTableBlockRows(block, { startRow: 0, maxRows: maxTableRows })
        : block,
    );
  return {
    startBlock,
    blocks: sliced,
    truncated: endExclusive < ir.blocks.length,
  };
}

export function searchWordIr(
  ir: WordDocumentIr,
  options: {
    readonly query: string;
    readonly matchCase?: boolean;
    readonly matchWholeWord?: boolean;
    readonly maxResults?: number;
  },
): WordSearchSummary {
  const matchCase = options.matchCase === true;
  const matchWholeWord = options.matchWholeWord === true;
  const maxResults = Math.max(1, Math.min(options.maxResults ?? 25, 100));

  let totalMatches = 0;
  let matchingBlockCount = 0;
  const matches: Array<WordSearchMatch> = [];
  const headingStack: Array<{ readonly level: number; readonly text: string }> = [];

  for (const block of ir.blocks) {
    if (block.kind === "paragraph") {
      const trimmed = block.text.trim();
      if (block.headingLevel !== undefined && trimmed.length > 0) {
        while (
          headingStack.length > 0 &&
          headingStack[headingStack.length - 1]!.level >= block.headingLevel
        ) {
          headingStack.pop();
        }
        headingStack.push({ level: block.headingLevel, text: trimmed.slice(0, 120) });
      }

      const occurrences = countQueryMatchesInText(block.text, options.query, {
        matchCase,
        matchWholeWord,
      });
      if (occurrences === 0) continue;

      totalMatches += occurrences;
      matchingBlockCount += 1;
      if (matches.length < maxResults) {
        matches.push({
          blockIndex: block.blockIndex,
          blockKind: "paragraph",
          paragraphIndex: block.paragraphIndex,
          style: block.style,
          text: truncateText(block.text, MAX_SEARCH_TEXT_CHARS),
          occurrences,
          headingPath: headingStack.map((entry) => entry.text),
        });
      }
      continue;
    }

    let tableMatched = false;
    for (const row of block.rows) {
      for (const cell of row.cells) {
        if (cell.mergedContinuation === true) continue;
        const occurrences = countQueryMatchesInText(cell.text, options.query, {
          matchCase,
          matchWholeWord,
        });
        if (occurrences === 0) continue;
        totalMatches += occurrences;
        tableMatched = true;
        if (matches.length < maxResults) {
          matches.push({
            blockIndex: block.blockIndex,
            blockKind: "table",
            paragraphIndex: cell.paragraphIndices[0] ?? block.startParagraphIndex,
            tableCell: {
              tableIndex: block.tableIndex,
              rowIndex: row.rowIndex,
              cellIndex: cell.cellIndex,
              colIndex: cell.colIndex,
            },
            style: "TableCell",
            text: truncateText(cell.text, MAX_SEARCH_TEXT_CHARS),
            occurrences,
            headingPath: headingStack.map((entry) => entry.text),
          });
        }
      }
    }
    if (tableMatched) {
      matchingBlockCount += 1;
    }
  }

  return {
    query: options.query,
    totalMatches,
    matchingBlockCount,
    truncated: totalMatches > matches.reduce((sum, item) => sum + item.occurrences, 0),
    matches,
  };
}

/**
 * Find the owning anchor cell (rowIndex, cellIndex) for a vertical `mergedContinuation` cell.
 */
export function findMergedCellAnchor(
  table: WordTableBlock,
  rowIndex: number,
  colIndex: number,
): { readonly rowIndex: number; readonly cellIndex: number } | null {
  for (let r = rowIndex - 1; r >= 0; r -= 1) {
    const row = table.rows[r];
    if (!row) continue;
    for (const cell of row.cells) {
      const colStart = cell.colIndex;
      const colEnd = cell.colIndex + (cell.colSpan ?? 1) - 1;
      if (colIndex >= colStart && colIndex <= colEnd && cell.mergedContinuation !== true) {
        return { rowIndex: r, cellIndex: cell.cellIndex };
      }
    }
  }
  return null;
}
