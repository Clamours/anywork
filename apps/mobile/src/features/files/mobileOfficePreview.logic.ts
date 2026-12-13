import { boundedZip } from "@t3tools/client-runtime/zip/bounded-zip";

type BoundedZipArchive = Awaited<ReturnType<typeof boundedZip>>;

export type MobileOfficeDocumentKind = "docx" | "xlsx" | "pptx";

export type MobileOfficeTextAlign = "left" | "center" | "right" | "justify";

export interface MobileOfficeTextRun {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  readonly code?: boolean;
  readonly color?: string;
  readonly highlight?: string;
  readonly fontSizePt?: number;
  readonly href?: string;
}

export interface MobileDocxListInfo {
  readonly kind: "bullet" | "ordered";
  readonly level: number;
  readonly numId: string;
}

export interface MobileDocxTableParagraph {
  readonly text: string;
  readonly runs: ReadonlyArray<MobileOfficeTextRun>;
  readonly align?: MobileOfficeTextAlign;
}

export interface MobileDocxTableCell {
  readonly text: string;
  readonly paragraphs: ReadonlyArray<MobileDocxTableParagraph>;
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly fill?: string;
  readonly header?: boolean;
}

export type MobileDocxBlock =
  | {
      readonly type: "heading";
      readonly level: number;
      readonly text: string;
      readonly runs: ReadonlyArray<MobileOfficeTextRun>;
      readonly align?: MobileOfficeTextAlign;
    }
  | {
      readonly type: "paragraph";
      readonly text: string;
      readonly runs: ReadonlyArray<MobileOfficeTextRun>;
      readonly align?: MobileOfficeTextAlign;
      readonly list?: MobileDocxListInfo;
      readonly quote?: boolean;
      readonly codeBlock?: boolean;
      readonly shading?: string;
    }
  | {
      readonly type: "image";
      readonly dataUri: string;
      readonly alt: string;
      readonly widthPx?: number;
    }
  | {
      readonly type: "table";
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
      readonly richRows: ReadonlyArray<ReadonlyArray<MobileDocxTableCell>>;
    }
  | {
      readonly type: "divider";
    };

export interface MobileXlsxCell {
  readonly text: string;
  readonly numeric?: boolean;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly fill?: string;
  readonly color?: string;
  readonly align?: MobileOfficeTextAlign;
  readonly colSpan?: number;
  readonly rowSpan?: number;
  readonly mergedHidden?: boolean;
}

export interface MobileXlsxSheet {
  readonly name: string;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly richRows: ReadonlyArray<ReadonlyArray<MobileXlsxCell>>;
  readonly colWidths?: ReadonlyArray<number>;
  readonly frozenRows?: number;
  readonly truncated: boolean;
}

export interface MobilePptxParagraph {
  readonly text: string;
  readonly runs: ReadonlyArray<MobileOfficeTextRun>;
  readonly level: number;
  readonly isTitle?: boolean;
  readonly isSubtitle?: boolean;
  readonly bullet?: boolean;
  readonly align?: MobileOfficeTextAlign;
}

export interface MobilePptxImage {
  readonly dataUri: string;
  readonly alt: string;
}

export interface MobilePptxSlide {
  readonly number: number;
  readonly title: string | null;
  readonly subtitle: string | null;
  readonly bullets: ReadonlyArray<string>;
  readonly paragraphs: ReadonlyArray<MobilePptxParagraph>;
  readonly tables: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>>;
  readonly images: ReadonlyArray<MobilePptxImage>;
  readonly backgroundColor: string | null;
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
      readonly aspectRatio: number;
      readonly slides: ReadonlyArray<MobilePptxSlide>;
      readonly truncated: boolean;
    };

const MAX_DOCX_BLOCKS = 500;
const MAX_XLSX_SHEETS = 16;
const MAX_XLSX_ROWS = 300;
const MAX_XLSX_COLS = 32;
const MAX_PPTX_SLIDES = 100;
const MAX_XML_CHARS = 4 * 1024 * 1024;
const MAX_EMBEDDED_IMAGES = 24;
const MAX_SINGLE_IMAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 6 * 1024 * 1024;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const length = bytes.length;
  for (let offset = 0; offset < length; offset += 3 * 2048) {
    const end = Math.min(length, offset + 3 * 2048);
    let part = "";
    for (let index = offset; index < end; index += 3) {
      const a = bytes[index]!;
      const hasB = index + 1 < end;
      const hasC = index + 2 < end;
      const b = hasB ? bytes[index + 1]! : 0;
      const c = hasC ? bytes[index + 2]! : 0;
      const triplet = (a << 16) | (b << 8) | c;
      part +=
        BASE64_ALPHABET[(triplet >> 18) & 63]! +
        BASE64_ALPHABET[(triplet >> 12) & 63]! +
        (hasB ? BASE64_ALPHABET[(triplet >> 6) & 63]! : "=") +
        (hasC ? BASE64_ALPHABET[triplet & 63]! : "=");
    }
    chunks.push(part);
  }
  return chunks.join("");
}

function rasterImageMimeType(partPath: string): string | null {
  const lower = partPath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".bmp")) return "image/bmp";
  return null;
}

class EmbeddedImageBudget {
  private count = 0;
  private totalBytes = 0;
  private readonly cache = new Map<string, string | null>();

  constructor(private readonly zip: BoundedZipArchive) {}

  readDataUri(partPath: string): string | null {
    const normalized = partPath.replace(/^\/+/, "");
    if (this.cache.has(normalized)) {
      return this.cache.get(normalized) ?? null;
    }
    if (this.count >= MAX_EMBEDDED_IMAGES) {
      this.cache.set(normalized, null);
      return null;
    }
    const mimeType = rasterImageMimeType(normalized);
    if (!mimeType) {
      this.cache.set(normalized, null);
      return null;
    }
    const entry = this.zip.get(normalized);
    if (!entry || entry.directory) {
      this.cache.set(normalized, null);
      return null;
    }
    const byteLength = entry.bytes.byteLength;
    if (
      byteLength === 0 ||
      byteLength > MAX_SINGLE_IMAGE_BYTES ||
      this.totalBytes + byteLength > MAX_TOTAL_IMAGE_BYTES
    ) {
      this.cache.set(normalized, null);
      return null;
    }
    this.count += 1;
    this.totalBytes += byteLength;
    const dataUri = `data:${mimeType};base64,${bytesToBase64(entry.bytes)}`;
    this.cache.set(normalized, dataUri);
    return dataUri;
  }
}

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

interface OfficeRelationship {
  readonly target: string;
  readonly type: string;
  readonly targetMode?: string;
}

function parseRelationships(xml: string): Map<string, OfficeRelationship> {
  const map = new Map<string, OfficeRelationship>();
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
        ...(token.attrs.TargetMode ? { targetMode: token.attrs.TargetMode } : {}),
      });
    }
  }
  return map;
}

function normalizeHexColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  // OOXML ARGB (8 hex digits) -> strip alpha prefix
  if (/^[0-9a-fA-F]{8}$/.test(cleaned)) {
    const alpha = cleaned.slice(0, 2).toUpperCase();
    if (alpha === "00") return undefined;
    return `#${cleaned.slice(2).toUpperCase()}`;
  }
  return undefined;
}

function normalizeHighlightColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  switch (value.trim().toLowerCase()) {
    case "yellow":
      return "#FEF08A";
    case "green":
      return "#BBF7D0";
    case "cyan":
      return "#A5F3FC";
    case "magenta":
      return "#F5D0FE";
    case "blue":
      return "#BFDBFE";
    case "red":
      return "#FECACA";
    case "lightgray":
    case "light_gray":
      return "#E5E7EB";
    case "darkgray":
    case "dark_gray":
      return "#D1D5DB";
    case "darkyellow":
      return "#FDE047";
    default:
      return undefined;
  }
}

function isMonospaceFont(fontName: string | undefined): boolean {
  if (!fontName) return false;
  return /(?:mono|consolas|courier|menlo|monaco|fira\s*code|jetbrains|source\s*code|inconsolata|lucida\s*console)/i.test(
    fontName,
  );
}

function parseBoolToggle(val: string | undefined): boolean {
  if (val === undefined || val === "") return true;
  const lower = val.trim().toLowerCase();
  return lower !== "0" && lower !== "false" && lower !== "none" && lower !== "off";
}

function normalizeAlignment(val: string | undefined): MobileOfficeTextAlign | undefined {
  if (!val) return undefined;
  switch (val.trim().toLowerCase()) {
    case "center":
    case "ctr":
      return "center";
    case "right":
    case "r":
    case "end":
      return "right";
    case "both":
    case "justify":
    case "just":
      return "justify";
    case "left":
    case "l":
    case "start":
      return "left";
    default:
      return undefined;
  }
}

function sanitizeExternalHref(target: string | undefined): string | undefined {
  if (!target) return undefined;
  const trimmed = target.trim();
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return trimmed;
  return undefined;
}

function parseHeadingLevel(styleValue: string): number | null {
  const trimmed = styleValue.trim();
  const match = /^(?:Heading|标题|見出し|Titre|Überschrift|Encabezado)\s*([1-6])$/i.exec(trimmed);
  if (match) {
    return Number.parseInt(match[1]!, 10);
  }
  const compactMatch = /^h([1-6])$/i.exec(trimmed);
  if (compactMatch) {
    return Number.parseInt(compactMatch[1]!, 10);
  }
  if (/^Title$/i.test(trimmed) || /^标题$/i.test(trimmed)) return 1;
  if (/^Subtitle$/i.test(trimmed) || /^副标题$/i.test(trimmed)) return 2;
  return null;
}

interface DocxStyleDef {
  readonly id: string;
  readonly name?: string;
  readonly basedOn?: string;
  readonly headingLevel?: number | null;
  readonly quote?: boolean;
  readonly codeBlock?: boolean;
  readonly align?: MobileOfficeTextAlign;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly color?: string;
  readonly fontSizePt?: number;
  readonly numId?: string;
  readonly ilvl?: number;
}

function parseDocxStyles(xml: string | null): ReadonlyMap<string, DocxStyleDef> {
  const rawMap = new Map<string, DocxStyleDef>();
  if (!xml) return rawMap;

  let current: {
    id: string;
    name?: string;
    basedOn?: string;
    headingLevel?: number | null;
    quote?: boolean;
    codeBlock?: boolean;
    align?: MobileOfficeTextAlign;
    bold?: boolean;
    italic?: boolean;
    color?: string;
    fontSizePt?: number;
    numId?: string;
    ilvl?: number;
  } | null = null;
  let inRPr = false;
  let inPPr = false;

  for (const token of tokenizeXml(xml)) {
    if (token.kind === "open" || token.kind === "self") {
      if (token.localName === "style" && token.attrs.styleId) {
        current = { id: token.attrs.styleId };
        const idHeading = parseHeadingLevel(token.attrs.styleId);
        if (idHeading !== null) current.headingLevel = idHeading;
        if (/quote/i.test(token.attrs.styleId)) current.quote = true;
        if (/code/i.test(token.attrs.styleId)) current.codeBlock = true;
        if (token.kind === "self") {
          rawMap.set(current.id, current);
          current = null;
        }
      } else if (current) {
        if (token.localName === "rPr" && token.kind === "open") {
          inRPr = true;
        } else if (token.localName === "pPr" && token.kind === "open") {
          inPPr = true;
        } else if (token.localName === "name" && token.attrs.val) {
          current.name = token.attrs.val;
          const level = parseHeadingLevel(token.attrs.val);
          if (level !== null) current.headingLevel = level;
          if (/quote/i.test(token.attrs.val)) current.quote = true;
          if (/code/i.test(token.attrs.val)) current.codeBlock = true;
        } else if (token.localName === "basedOn" && token.attrs.val) {
          current.basedOn = token.attrs.val;
        } else if (token.localName === "outlineLvl" && inPPr && token.attrs.val !== undefined) {
          const lvl = Number.parseInt(token.attrs.val, 10);
          if (Number.isFinite(lvl) && lvl >= 0 && lvl <= 5 && current.headingLevel == null) {
            current.headingLevel = lvl + 1;
          }
        } else if (token.localName === "jc" && inPPr) {
          current.align = normalizeAlignment(token.attrs.val);
        } else if (token.localName === "numId" && inPPr && token.attrs.val) {
          current.numId = token.attrs.val;
        } else if (token.localName === "ilvl" && inPPr && token.attrs.val !== undefined) {
          const parsed = Number.parseInt(token.attrs.val, 10);
          if (Number.isFinite(parsed) && parsed >= 0) current.ilvl = parsed;
        } else if (inRPr) {
          if (token.localName === "b") current.bold = parseBoolToggle(token.attrs.val);
          else if (token.localName === "i") current.italic = parseBoolToggle(token.attrs.val);
          else if (token.localName === "color") {
            const hex = normalizeHexColor(token.attrs.val);
            if (hex) current.color = hex;
          } else if (token.localName === "sz" && token.attrs.val) {
            const halfPts = Number.parseInt(token.attrs.val, 10);
            if (Number.isFinite(halfPts) && halfPts > 0) current.fontSizePt = halfPts / 2;
          } else if (token.localName === "rFonts") {
            if (
              isMonospaceFont(token.attrs.ascii) ||
              isMonospaceFont(token.attrs.hAnsi) ||
              isMonospaceFont(token.attrs.cs)
            ) {
              current.codeBlock = true;
            }
          }
        }
      }
    } else if (token.kind === "close") {
      if (token.localName === "rPr") inRPr = false;
      else if (token.localName === "pPr") inPPr = false;
      else if (token.localName === "style" && current) {
        rawMap.set(current.id, current);
        current = null;
        inRPr = false;
        inPPr = false;
      }
    }
  }

  // Resolve basedOn inheritance with cycle detection.
  const resolved = new Map<string, DocxStyleDef>();
  const resolveStyle = (styleId: string, seen: Set<string>): DocxStyleDef | undefined => {
    const cached = resolved.get(styleId);
    if (cached) return cached;
    const raw = rawMap.get(styleId);
    if (!raw) return undefined;
    if (seen.has(styleId) || !raw.basedOn) {
      resolved.set(styleId, raw);
      return raw;
    }
    seen.add(styleId);
    const parent = resolveStyle(raw.basedOn, seen);
    if (!parent) {
      resolved.set(styleId, raw);
      return raw;
    }
    const merged: DocxStyleDef = {
      id: raw.id,
      name: raw.name ?? parent.name,
      basedOn: raw.basedOn,
      headingLevel: raw.headingLevel ?? parent.headingLevel,
      quote: raw.quote ?? parent.quote,
      codeBlock: raw.codeBlock ?? parent.codeBlock,
      align: raw.align ?? parent.align,
      bold: raw.bold ?? parent.bold,
      italic: raw.italic ?? parent.italic,
      color: raw.color ?? parent.color,
      fontSizePt: raw.fontSizePt ?? parent.fontSizePt,
      numId: raw.numId ?? parent.numId,
      ilvl: raw.ilvl ?? parent.ilvl,
    };
    resolved.set(styleId, merged);
    return merged;
  };
  for (const id of rawMap.keys()) {
    resolveStyle(id, new Set());
  }
  return resolved;
}

interface DocxNumberingLookup {
  readonly getListKind: (numId: string, level: number) => "bullet" | "ordered";
}

function parseDocxNumbering(xml: string | null): DocxNumberingLookup {
  const abstractLevelFmt = new Map<string, Map<number, string>>();
  const numToAbstract = new Map<string, string>();
  if (xml) {
    let currentAbstractId: string | null = null;
    let currentLevel: number | null = null;
    let currentNumId: string | null = null;
    for (const token of tokenizeXml(xml)) {
      if (token.kind === "open" || token.kind === "self") {
        if (token.localName === "abstractNum" && token.attrs.abstractNumId) {
          currentAbstractId = token.attrs.abstractNumId;
          if (!abstractLevelFmt.has(currentAbstractId)) {
            abstractLevelFmt.set(currentAbstractId, new Map());
          }
        } else if (
          token.localName === "lvl" &&
          currentAbstractId &&
          token.attrs.ilvl !== undefined
        ) {
          const parsed = Number.parseInt(token.attrs.ilvl, 10);
          currentLevel = Number.isFinite(parsed) ? parsed : 0;
        } else if (
          token.localName === "numFmt" &&
          currentAbstractId &&
          currentLevel !== null &&
          token.attrs.val
        ) {
          abstractLevelFmt.get(currentAbstractId)!.set(currentLevel, token.attrs.val.toLowerCase());
        } else if (token.localName === "num" && token.attrs.numId) {
          currentNumId = token.attrs.numId;
        } else if (token.localName === "abstractNumId" && currentNumId && token.attrs.val) {
          numToAbstract.set(currentNumId, token.attrs.val);
        }
      } else if (token.kind === "close") {
        if (token.localName === "abstractNum") {
          currentAbstractId = null;
          currentLevel = null;
        } else if (token.localName === "lvl") {
          currentLevel = null;
        } else if (token.localName === "num") {
          currentNumId = null;
        }
      }
    }
  }
  return {
    getListKind(numId: string, level: number): "bullet" | "ordered" {
      const abstractId = numToAbstract.get(numId);
      const fmt = abstractId
        ? (abstractLevelFmt.get(abstractId)?.get(level) ?? abstractLevelFmt.get(abstractId)?.get(0))
        : undefined;
      if (!fmt || fmt === "bullet" || fmt === "none") return "bullet";
      return "ordered";
    },
  };
}

function mergeAdjacentRuns(runs: ReadonlyArray<MobileOfficeTextRun>): MobileOfficeTextRun[] {
  const merged: MobileOfficeTextRun[] = [];
  for (const run of runs) {
    if (run.text.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      prev.underline === run.underline &&
      prev.strike === run.strike &&
      prev.code === run.code &&
      prev.color === run.color &&
      prev.highlight === run.highlight &&
      prev.fontSizePt === run.fontSizePt &&
      prev.href === run.href
    ) {
      merged[merged.length - 1] = { ...prev, text: prev.text + run.text };
    } else {
      merged.push(run);
    }
  }
  return merged;
}

function runsPlainText(runs: ReadonlyArray<MobileOfficeTextRun>): string {
  return runs.map((run) => run.text).join("");
}

interface RawDocxTableCell {
  readonly paragraphs: MobileDocxTableParagraph[];
  readonly colSpan: number;
  readonly vMerge: "restart" | "continue" | null;
  readonly fill?: string;
}

function finalizeDocxTable(
  rawRows: ReadonlyArray<{
    readonly cells: ReadonlyArray<RawDocxTableCell>;
    readonly header: boolean;
  }>,
): { rows: string[][]; richRows: MobileDocxTableCell[][] } {
  // Expand grid to compute vertical merges (`vMerge`) cleanly.
  const rowCount = rawRows.length;
  const richRows: MobileDocxTableCell[][] = [];
  const plainRows: string[][] = [];

  // Map (rowIndex, gridCol) -> index in richRows[rowIndex] for vMerge tracking.
  const activeVerticalAnchor = new Map<number, { rowIdx: number; cellIdx: number }>();

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const rawRow = rawRows[rowIndex]!;
    const outCells: MobileDocxTableCell[] = [];
    const plainCells: string[] = [];
    let gridCol = 0;

    for (const rawCell of rawRow.cells) {
      const colSpan = Math.max(1, rawCell.colSpan);
      const cellText = rawCell.paragraphs
        .map((p) => p.text)
        .filter((t) => t.length > 0)
        .join("\n");

      if (rawCell.vMerge === "continue") {
        const anchor = activeVerticalAnchor.get(gridCol);
        if (anchor) {
          const anchorRow = richRows[anchor.rowIdx];
          const anchorCell = anchorRow?.[anchor.cellIdx];
          if (anchorCell) {
            anchorRow[anchor.cellIdx] = { ...anchorCell, rowSpan: anchorCell.rowSpan + 1 };
          }
          gridCol += colSpan;
          continue;
        }
      }

      const cellIdx = outCells.length;
      const cell: MobileDocxTableCell = {
        text: cellText,
        paragraphs: rawCell.paragraphs,
        colSpan,
        rowSpan: 1,
        ...(rawCell.fill ? { fill: rawCell.fill } : {}),
        ...(rawRow.header || rowIndex === 0 ? { header: true } : {}),
      };
      outCells.push(cell);
      plainCells.push(cellText);

      if (rawCell.vMerge === "restart") {
        activeVerticalAnchor.set(gridCol, { rowIdx: richRows.length, cellIdx });
      } else {
        activeVerticalAnchor.delete(gridCol);
      }
      gridCol += colSpan;
    }

    if (outCells.length > 0) {
      richRows.push(outCells);
      plainRows.push(plainCells);
    }
  }

  return { rows: plainRows, richRows };
}

function parseDocxXml(input: {
  readonly xml: string;
  readonly styles: ReadonlyMap<string, DocxStyleDef>;
  readonly numbering: DocxNumberingLookup;
  readonly rels: ReadonlyMap<string, OfficeRelationship>;
  readonly imageBudget: EmbeddedImageBudget;
}): { blocks: MobileDocxBlock[]; truncated: boolean } {
  const tokens = tokenizeXml(input.xml);
  const blocks: MobileDocxBlock[] = [];
  let truncated = false;

  let tableDepth = 0;
  let currentTableRows: Array<{ cells: RawDocxTableCell[]; header: boolean }> = [];
  let currentRowCells: RawDocxTableCell[] = [];
  let currentRowHeader = false;
  let currentCellParagraphs: MobileDocxTableParagraph[] = [];
  let currentCellColSpan = 1;
  let currentCellVMerge: "restart" | "continue" | null = null;
  let currentCellFill: string | undefined;
  let inTcPr = false;
  let inTrPr = false;

  interface ParagraphState {
    runs: MobileOfficeTextRun[];
    images: Array<{ dataUri: string; alt: string; widthPx?: number }>;
    headingLevel: number | null;
    align?: MobileOfficeTextAlign;
    numId?: string;
    ilvl?: number;
    quote?: boolean;
    codeBlock?: boolean;
    shading?: string;
    hasBottomBorder?: boolean;
    styleDef?: DocxStyleDef;
  }

  const paragraphStack: ParagraphState[] = [];
  let inPPr = false;
  let inNumPr = false;
  let inPBdr = false;
  let inRun = false;
  let inRPr = false;
  let inTextNode = false;
  let activeHref: string | undefined;
  let lastImageAlt = "";
  let lastImageWidthPx: number | undefined;
  let currentRunStyle: Omit<MobileOfficeTextRun, "text"> = {};

  const pushTextToParagraph = (text: string) => {
    const para = paragraphStack[paragraphStack.length - 1];
    if (!para || text.length === 0) return;
    const styleDef = para.styleDef;
    const run: MobileOfficeTextRun = {
      text,
      ...((currentRunStyle.bold ?? styleDef?.bold) ? { bold: true } : {}),
      ...((currentRunStyle.italic ?? styleDef?.italic) ? { italic: true } : {}),
      ...(currentRunStyle.underline ? { underline: true } : {}),
      ...(currentRunStyle.strike ? { strike: true } : {}),
      ...(currentRunStyle.code ? { code: true } : {}),
      ...((currentRunStyle.color ?? styleDef?.color)
        ? { color: currentRunStyle.color ?? styleDef?.color }
        : {}),
      ...(currentRunStyle.highlight ? { highlight: currentRunStyle.highlight } : {}),
      ...((currentRunStyle.fontSizePt ?? styleDef?.fontSizePt)
        ? { fontSizePt: currentRunStyle.fontSizePt ?? styleDef?.fontSizePt }
        : {}),
      ...(activeHref ? { href: activeHref } : {}),
    };
    para.runs.push(run);
  };

  for (const token of tokens) {
    if (blocks.length >= MAX_DOCX_BLOCKS) {
      truncated = true;
      break;
    }

    if (token.kind === "open" || token.kind === "self") {
      const isOpen = token.kind === "open";
      const tag = token.localName;

      if (tag === "tbl" && isOpen) {
        tableDepth += 1;
        if (tableDepth === 1) currentTableRows = [];
      } else if (tag === "tr" && tableDepth === 1 && isOpen) {
        currentRowCells = [];
        currentRowHeader = false;
      } else if (tag === "trPr" && tableDepth === 1 && isOpen) {
        inTrPr = true;
      } else if (tag === "tblHeader" && inTrPr) {
        currentRowHeader = true;
      } else if (tag === "tc" && tableDepth === 1 && isOpen) {
        currentCellParagraphs = [];
        currentCellColSpan = 1;
        currentCellVMerge = null;
        currentCellFill = undefined;
      } else if (tag === "tcPr" && tableDepth === 1 && isOpen) {
        inTcPr = true;
      } else if (inTcPr && tableDepth === 1) {
        if (tag === "gridSpan" && token.attrs.val) {
          const span = Number.parseInt(token.attrs.val, 10);
          if (Number.isFinite(span) && span > 1) currentCellColSpan = span;
        } else if (tag === "vMerge") {
          currentCellVMerge = token.attrs.val === "restart" ? "restart" : "continue";
        } else if (tag === "shd") {
          const fill = normalizeHexColor(token.attrs.fill);
          if (fill && fill !== "#FFFFFF") currentCellFill = fill;
        }
      } else if (tag === "p" && isOpen) {
        paragraphStack.push({ runs: [], images: [], headingLevel: null });
      } else if (tag === "pPr" && isOpen && paragraphStack.length > 0) {
        inPPr = true;
      } else if (tag === "numPr" && isOpen && inPPr) {
        inNumPr = true;
      } else if (tag === "pBdr" && isOpen && inPPr) {
        inPBdr = true;
      } else if (inPPr && paragraphStack.length > 0) {
        const para = paragraphStack[paragraphStack.length - 1]!;
        if (tag === "pStyle" && token.attrs.val) {
          const styleDef = input.styles.get(token.attrs.val);
          para.styleDef = styleDef;
          const level = styleDef?.headingLevel ?? parseHeadingLevel(token.attrs.val);
          if (level !== null && level !== undefined) para.headingLevel = level;
          if (styleDef?.align && !para.align) para.align = styleDef.align;
          if (styleDef?.quote) para.quote = true;
          if (styleDef?.codeBlock) para.codeBlock = true;
          if (styleDef?.numId && !para.numId) para.numId = styleDef.numId;
          if (styleDef?.ilvl !== undefined && para.ilvl === undefined) para.ilvl = styleDef.ilvl;
        } else if (tag === "jc") {
          para.align = normalizeAlignment(token.attrs.val);
        } else if (tag === "numId" && inNumPr && token.attrs.val) {
          para.numId = token.attrs.val;
        } else if (tag === "ilvl" && inNumPr && token.attrs.val !== undefined) {
          const lvl = Number.parseInt(token.attrs.val, 10);
          if (Number.isFinite(lvl) && lvl >= 0) para.ilvl = lvl;
        } else if (tag === "shd") {
          const fill = normalizeHexColor(token.attrs.fill);
          if (fill && fill !== "#FFFFFF") para.shading = fill;
        } else if (tag === "bottom" && inPBdr && token.attrs.val && token.attrs.val !== "none") {
          para.hasBottomBorder = true;
        }
      } else if (tag === "hyperlink" && isOpen) {
        const relId = token.attrs["r:id"] ?? token.attrs.id;
        if (relId) {
          const rel = input.rels.get(relId);
          activeHref = sanitizeExternalHref(rel?.target);
        }
      } else if (tag === "r" && isOpen && paragraphStack.length > 0) {
        inRun = true;
        currentRunStyle = {};
      } else if (tag === "rPr" && isOpen && inRun) {
        inRPr = true;
      } else if (inRPr) {
        if (tag === "b") {
          currentRunStyle = { ...currentRunStyle, bold: parseBoolToggle(token.attrs.val) };
        } else if (tag === "i") {
          currentRunStyle = { ...currentRunStyle, italic: parseBoolToggle(token.attrs.val) };
        } else if (tag === "u") {
          currentRunStyle = { ...currentRunStyle, underline: parseBoolToggle(token.attrs.val) };
        } else if (tag === "strike" || tag === "dstrike") {
          currentRunStyle = { ...currentRunStyle, strike: parseBoolToggle(token.attrs.val) };
        } else if (tag === "color") {
          const hex = normalizeHexColor(token.attrs.val);
          if (hex) currentRunStyle = { ...currentRunStyle, color: hex };
        } else if (tag === "highlight") {
          const color = normalizeHighlightColor(token.attrs.val);
          if (color) currentRunStyle = { ...currentRunStyle, highlight: color };
        } else if (tag === "shd") {
          const fill = normalizeHexColor(token.attrs.fill);
          if (fill && fill !== "#FFFFFF") currentRunStyle = { ...currentRunStyle, highlight: fill };
        } else if (tag === "sz" && token.attrs.val) {
          const halfPts = Number.parseInt(token.attrs.val, 10);
          if (Number.isFinite(halfPts) && halfPts > 0) {
            currentRunStyle = { ...currentRunStyle, fontSizePt: halfPts / 2 };
          }
        } else if (tag === "rFonts") {
          if (
            isMonospaceFont(token.attrs.ascii) ||
            isMonospaceFont(token.attrs.hAnsi) ||
            isMonospaceFont(token.attrs.cs)
          ) {
            currentRunStyle = { ...currentRunStyle, code: true };
          }
        }
      } else if (tag === "t" && isOpen) {
        inTextNode = true;
      } else if ((tag === "br" || tag === "cr") && paragraphStack.length > 0) {
        if (token.attrs.type === "page" && tableDepth === 0 && paragraphStack.length === 1) {
          blocks.push({ type: "divider" });
        } else {
          pushTextToParagraph("\n");
        }
      } else if (tag === "tab" && paragraphStack.length > 0) {
        pushTextToParagraph("  ");
      } else if (tag === "extent" && token.attrs.cx) {
        // EMU to CSS px (1 inch = 914400 EMU = 96 px -> 9525 EMU/px)
        const cx = Number.parseInt(token.attrs.cx, 10);
        if (Number.isFinite(cx) && cx > 0) {
          lastImageWidthPx = Math.max(32, Math.min(720, Math.round(cx / 9525)));
        }
      } else if (tag === "docPr") {
        lastImageAlt = token.attrs.descr?.trim() || token.attrs.name?.trim() || "";
      } else if ((tag === "blip" || tag === "imagedata") && paragraphStack.length > 0) {
        const relId =
          token.attrs["r:embed"] ??
          token.attrs.embed ??
          token.attrs["r:id"] ??
          token.attrs.id ??
          "";
        if (relId) {
          const rel = input.rels.get(relId);
          if (rel && rel.targetMode !== "External") {
            const mediaPath = resolveZipTarget("word/document.xml", rel.target);
            const dataUri = input.imageBudget.readDataUri(mediaPath);
            if (dataUri) {
              paragraphStack[paragraphStack.length - 1]!.images.push({
                dataUri,
                alt: lastImageAlt,
                ...(lastImageWidthPx ? { widthPx: lastImageWidthPx } : {}),
              });
            }
          }
        }
        lastImageAlt = "";
        lastImageWidthPx = undefined;
      }
    } else if (token.kind === "text") {
      if (inTextNode && paragraphStack.length > 0) {
        pushTextToParagraph(token.text);
      }
    } else if (token.kind === "close") {
      const tag = token.localName;
      if (tag === "t") {
        inTextNode = false;
      } else if (tag === "rPr") {
        inRPr = false;
      } else if (tag === "r") {
        inRun = false;
        inRPr = false;
        currentRunStyle = {};
      } else if (tag === "hyperlink") {
        activeHref = undefined;
      } else if (tag === "numPr") {
        inNumPr = false;
      } else if (tag === "pBdr") {
        inPBdr = false;
      } else if (tag === "pPr") {
        inPPr = false;
        inNumPr = false;
        inPBdr = false;
      } else if (tag === "p") {
        const finished = paragraphStack.pop();
        if (!finished) continue;
        const mergedRuns = mergeAdjacentRuns(finished.runs);
        const rawText = runsPlainText(mergedRuns);
        const trimmed = rawText.trim();

        if (tableDepth === 1) {
          if (trimmed.length > 0) {
            currentCellParagraphs.push({
              text: trimmed,
              runs: mergedRuns,
              ...(finished.align ? { align: finished.align } : {}),
            });
          }
        } else if (tableDepth === 0 && paragraphStack.length === 0) {
          if (trimmed.length > 0) {
            if (finished.headingLevel != null) {
              blocks.push({
                type: "heading",
                level: finished.headingLevel,
                text: trimmed,
                runs: mergedRuns,
                ...(finished.align ? { align: finished.align } : {}),
              });
            } else {
              const list: MobileDocxListInfo | undefined =
                finished.numId && finished.numId !== "0"
                  ? {
                      kind: input.numbering.getListKind(finished.numId, finished.ilvl ?? 0),
                      level: Math.min(5, finished.ilvl ?? 0),
                      numId: finished.numId,
                    }
                  : undefined;
              blocks.push({
                type: "paragraph",
                text: trimmed,
                runs: mergedRuns,
                ...(finished.align ? { align: finished.align } : {}),
                ...(list ? { list } : {}),
                ...(finished.quote ? { quote: true } : {}),
                ...(finished.codeBlock ? { codeBlock: true } : {}),
                ...(finished.shading ? { shading: finished.shading } : {}),
              });
            }
          } else if (finished.hasBottomBorder && finished.images.length === 0) {
            blocks.push({ type: "divider" });
          }

          for (const image of finished.images) {
            if (blocks.length >= MAX_DOCX_BLOCKS) {
              truncated = true;
              break;
            }
            blocks.push({
              type: "image",
              dataUri: image.dataUri,
              alt: image.alt,
              ...(image.widthPx ? { widthPx: image.widthPx } : {}),
            });
          }
        }
      } else if (tag === "tcPr") {
        inTcPr = false;
      } else if (tag === "tc" && tableDepth === 1) {
        currentRowCells.push({
          paragraphs: currentCellParagraphs,
          colSpan: currentCellColSpan,
          vMerge: currentCellVMerge,
          ...(currentCellFill ? { fill: currentCellFill } : {}),
        });
        currentCellParagraphs = [];
        currentCellColSpan = 1;
        currentCellVMerge = null;
        currentCellFill = undefined;
      } else if (tag === "trPr") {
        inTrPr = false;
      } else if (tag === "tr" && tableDepth === 1) {
        if (
          currentRowCells.some((cell) => cell.paragraphs.length > 0 || cell.vMerge === "continue")
        ) {
          currentTableRows.push({ cells: currentRowCells, header: currentRowHeader });
        }
        currentRowCells = [];
        currentRowHeader = false;
      } else if (tag === "tbl") {
        if (tableDepth === 1 && currentTableRows.length > 0) {
          const finalized = finalizeDocxTable(currentTableRows);
          if (finalized.richRows.length > 0) {
            blocks.push({
              type: "table",
              rows: finalized.rows,
              richRows: finalized.richRows,
            });
          }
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

interface XlsxStyleInfo {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly color?: string;
  readonly fill?: string;
  readonly align?: MobileOfficeTextAlign;
  readonly numFmtId?: number;
  readonly numFmtCode?: string;
}

function parseXlsxStyles(xml: string | null): ReadonlyArray<XlsxStyleInfo> {
  if (!xml) return [];
  const numFmts = new Map<number, string>();
  const fonts: Array<{ bold?: boolean; italic?: boolean; color?: string }> = [];
  const fills: Array<{ fill?: string }> = [];
  const cellXfs: XlsxStyleInfo[] = [];

  let section: "fonts" | "fills" | "cellXfs" | null = null;
  let currentFont: { bold?: boolean; italic?: boolean; color?: string } | null = null;
  let currentFill: { fill?: string; patternType?: string } | null = null;
  let currentXf: {
    fontId?: number;
    fillId?: number;
    numFmtId?: number;
    align?: MobileOfficeTextAlign;
  } | null = null;

  for (const token of tokenizeXml(xml)) {
    if (token.kind === "open" || token.kind === "self") {
      const tag = token.localName;
      if (tag === "numFmt" && token.attrs.numFmtId && token.attrs.formatCode) {
        const id = Number.parseInt(token.attrs.numFmtId, 10);
        if (Number.isFinite(id)) numFmts.set(id, token.attrs.formatCode);
      } else if (tag === "fonts" && token.kind === "open") {
        section = "fonts";
      } else if (tag === "fills" && token.kind === "open") {
        section = "fills";
      } else if (tag === "cellXfs" && token.kind === "open") {
        section = "cellXfs";
      } else if (section === "fonts") {
        if (tag === "font") {
          currentFont = {};
          if (token.kind === "self") {
            fonts.push(currentFont);
            currentFont = null;
          }
        } else if (currentFont) {
          if (tag === "b") currentFont.bold = parseBoolToggle(token.attrs.val);
          else if (tag === "i") currentFont.italic = parseBoolToggle(token.attrs.val);
          else if (tag === "color") {
            const rgb = normalizeHexColor(token.attrs.rgb);
            if (rgb) currentFont.color = rgb;
          }
        }
      } else if (section === "fills") {
        if (tag === "fill") {
          currentFill = {};
          if (token.kind === "self") {
            fills.push({});
            currentFill = null;
          }
        } else if (currentFill) {
          if (tag === "patternFill") {
            currentFill.patternType = token.attrs.patternType;
          } else if (tag === "fgColor" && currentFill.patternType === "solid") {
            const rgb = normalizeHexColor(token.attrs.rgb);
            if (rgb && rgb !== "#FFFFFF") currentFill.fill = rgb;
          }
        }
      } else if (section === "cellXfs") {
        if (tag === "xf") {
          currentXf = {
            fontId: token.attrs.fontId ? Number.parseInt(token.attrs.fontId, 10) : undefined,
            fillId: token.attrs.fillId ? Number.parseInt(token.attrs.fillId, 10) : undefined,
            numFmtId: token.attrs.numFmtId ? Number.parseInt(token.attrs.numFmtId, 10) : undefined,
          };
          if (token.kind === "self") {
            const font = currentXf.fontId !== undefined ? fonts[currentXf.fontId] : undefined;
            const fill = currentXf.fillId !== undefined ? fills[currentXf.fillId] : undefined;
            cellXfs.push({
              ...(font?.bold ? { bold: true } : {}),
              ...(font?.italic ? { italic: true } : {}),
              ...(font?.color ? { color: font.color } : {}),
              ...(fill?.fill ? { fill: fill.fill } : {}),
              ...(currentXf.numFmtId !== undefined ? { numFmtId: currentXf.numFmtId } : {}),
              ...(currentXf.numFmtId !== undefined && numFmts.has(currentXf.numFmtId)
                ? { numFmtCode: numFmts.get(currentXf.numFmtId) }
                : {}),
            });
            currentXf = null;
          }
        } else if (currentXf && tag === "alignment") {
          currentXf.align = normalizeAlignment(token.attrs.horizontal);
        }
      }
    } else if (token.kind === "close") {
      const tag = token.localName;
      if (tag === "fonts" || tag === "fills" || tag === "cellXfs") {
        section = null;
      } else if (tag === "font" && currentFont) {
        fonts.push(currentFont);
        currentFont = null;
      } else if (tag === "fill" && currentFill) {
        fills.push(currentFill.fill ? { fill: currentFill.fill } : {});
        currentFill = null;
      } else if (tag === "xf" && currentXf) {
        const font = currentXf.fontId !== undefined ? fonts[currentXf.fontId] : undefined;
        const fill = currentXf.fillId !== undefined ? fills[currentXf.fillId] : undefined;
        cellXfs.push({
          ...(font?.bold ? { bold: true } : {}),
          ...(font?.italic ? { italic: true } : {}),
          ...(font?.color ? { color: font.color } : {}),
          ...(fill?.fill ? { fill: fill.fill } : {}),
          ...(currentXf.align ? { align: currentXf.align } : {}),
          ...(currentXf.numFmtId !== undefined ? { numFmtId: currentXf.numFmtId } : {}),
          ...(currentXf.numFmtId !== undefined && numFmts.has(currentXf.numFmtId)
            ? { numFmtCode: numFmts.get(currentXf.numFmtId) }
            : {}),
        });
        currentXf = null;
      }
    }
  }
  return cellXfs;
}

function formatExcelSerialDate(serial: number): string {
  // Excel 1900 date system (with Lotus 1-2-3 leap-year offset: serial 25569 = 1970-01-01)
  const utcMs = Math.round((serial - 25569) * 86_400_000);
  const date = new Date(utcMs);
  if (Number.isNaN(date.getTime())) return String(serial);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatXlsxNumber(raw: string, style: XlsxStyleInfo | undefined): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  const fmtId = style?.numFmtId;
  const fmtCode = style?.numFmtCode ?? "";

  // Built-in percent formats (9 = 0%, 10 = 0.00%)
  if (fmtId === 9 || (fmtCode.includes("%") && !fmtCode.includes("."))) {
    return `${Math.round(num * 100)}%`;
  }
  if (fmtId === 10 || fmtCode.includes("%")) {
    return `${(num * 100).toFixed(2)}%`;
  }
  // Built-in date formats (14-22) or custom date pattern
  if (
    (fmtId !== undefined && fmtId >= 14 && fmtId <= 22) ||
    (/(?:yy|mm|dd)/i.test(fmtCode) && !/[#$¥€£%]/.test(fmtCode))
  ) {
    if (num >= 1 && num < 2958466) {
      return formatExcelSerialDate(num);
    }
  }
  // Currency symbols in custom format
  const currencyMatch = /([$¥€£])/.exec(fmtCode);
  if (currencyMatch) {
    const decimals = fmtCode.includes(".00") ? 2 : fmtCode.includes(".0") ? 1 : 0;
    const formatted = num.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    return `${currencyMatch[1]}${formatted}`;
  }
  // Built-in thousands (3 = #,##0, 4 = #,##0.00)
  if (fmtId === 3) {
    return Math.round(num).toLocaleString("en-US");
  }
  if (fmtId === 4) {
    return num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  // Clean floating-point noise on general numbers
  if (raw.includes(".") && raw.length > 10) {
    return Number(num.toPrecision(10)).toString();
  }
  return raw;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!match) return null;
  const letters = match[1]!.toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  const row = Number.parseInt(match[2]!, 10) - 1;
  if (!Number.isFinite(row) || row < 0) return null;
  return { row, col: col - 1 };
}

function parseXlsxSheetXml(
  name: string,
  xml: string,
  sharedStrings: ReadonlyArray<string>,
  styles: ReadonlyArray<XlsxStyleInfo>,
): MobileXlsxSheet {
  const rows: string[][] = [];
  const richRows: MobileXlsxCell[][] = [];
  const rowNumberByIndex: number[] = [];
  const colWidthMap = new Map<number, number>();
  const merges: Array<{ startRow: number; endRow: number; startCol: number; endCol: number }> = [];
  let frozenRows: number | undefined;
  let truncated = false;
  let inRow = false;
  let currentRowNumber = 0;
  let currentRow: string[] = [];
  let currentRichRow: MobileXlsxCell[] = [];
  let inCell = false;
  let cellType = "";
  let cellStyleIdx: number | null = null;
  let cellCol: number | null = null;
  let inValue = false;
  let inInlineText = false;
  let phoneticDepth = 0;
  let valueBuffer = "";

  for (const token of tokenizeXml(xml)) {
    if (token.kind === "open" || token.kind === "self") {
      const tag = token.localName;
      if (tag === "pane" && token.attrs.ySplit) {
        const split = Number.parseInt(token.attrs.ySplit, 10);
        if (Number.isFinite(split) && split > 0 && split <= 5) {
          frozenRows = split;
        }
      } else if (tag === "col" && token.attrs.min && token.attrs.max && token.attrs.width) {
        const min = Number.parseInt(token.attrs.min, 10) - 1;
        const max = Math.min(MAX_XLSX_COLS - 1, Number.parseInt(token.attrs.max, 10) - 1);
        const width = Number.parseFloat(token.attrs.width);
        if (Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(width) && width > 0) {
          const px = Math.max(56, Math.min(320, Math.round(width * 8 + 16)));
          for (let col = Math.max(0, min); col <= max; col += 1) {
            colWidthMap.set(col, px);
          }
        }
      } else if (tag === "mergeCell" && token.attrs.ref) {
        const parts = token.attrs.ref.split(":");
        if (parts.length === 2) {
          const start = parseCellRef(parts[0]!);
          const end = parseCellRef(parts[1]!);
          if (start && end && start.row <= end.row && start.col <= end.col) {
            merges.push({
              startRow: start.row,
              endRow: end.row,
              startCol: start.col,
              endCol: end.col,
            });
          }
        }
      } else if (tag === "row" && token.kind === "open") {
        if (rows.length >= MAX_XLSX_ROWS) {
          truncated = true;
          continue;
        }
        inRow = true;
        currentRowNumber = token.attrs.r
          ? Math.max(0, Number.parseInt(token.attrs.r, 10) - 1)
          : rows.length;
        currentRow = [];
        currentRichRow = [];
      } else if (tag === "c" && inRow) {
        inCell = token.kind === "open";
        cellType = token.attrs.t ?? "";
        cellStyleIdx = token.attrs.s ? Number.parseInt(token.attrs.s, 10) : null;
        cellCol = token.attrs.r ? (parseCellRef(token.attrs.r)?.col ?? null) : currentRow.length;
        valueBuffer = "";
        if (
          token.kind === "self" &&
          cellStyleIdx !== null &&
          cellCol !== null &&
          cellCol < MAX_XLSX_COLS
        ) {
          const style = styles[cellStyleIdx];
          if (style?.fill) {
            while (currentRow.length <= cellCol) {
              currentRow.push("");
              currentRichRow.push({ text: "" });
            }
            currentRichRow[cellCol] = { text: "", fill: style.fill };
          }
        }
      } else if (tag === "rPh" && token.kind === "open") {
        phoneticDepth += 1;
      } else if (tag === "v" && inCell && token.kind === "open") {
        inValue = true;
      } else if (tag === "t" && inCell && phoneticDepth === 0 && token.kind === "open") {
        inInlineText = true;
      }
    } else if (token.kind === "text") {
      if (inCell && (inValue || (inInlineText && phoneticDepth === 0))) {
        valueBuffer += token.text;
      }
    } else if (token.kind === "close") {
      const tag = token.localName;
      if (tag === "v") {
        inValue = false;
      } else if (tag === "t") {
        inInlineText = false;
      } else if (tag === "rPh") {
        phoneticDepth = Math.max(0, phoneticDepth - 1);
      } else if (tag === "c" && inCell) {
        const style = cellStyleIdx !== null ? styles[cellStyleIdx] : undefined;
        let display = valueBuffer.trim();
        let numeric = false;
        if (cellType === "s") {
          const idx = Number.parseInt(display, 10);
          display = Number.isFinite(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "b") {
          display = display === "1" ? "TRUE" : "FALSE";
        } else if (cellType === "" || cellType === "n") {
          if (display.length > 0 && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(display)) {
            numeric = true;
            display = formatXlsxNumber(display, style);
          }
        }
        const targetCol = cellCol ?? currentRow.length;
        if (targetCol < MAX_XLSX_COLS) {
          while (currentRow.length <= targetCol) {
            currentRow.push("");
            currentRichRow.push({ text: "" });
          }
          currentRow[targetCol] = display;
          currentRichRow[targetCol] = {
            text: display,
            ...(numeric ? { numeric: true } : {}),
            ...(style?.bold ? { bold: true } : {}),
            ...(style?.italic ? { italic: true } : {}),
            ...(style?.fill ? { fill: style.fill } : {}),
            ...(style?.color ? { color: style.color } : {}),
            ...(style?.align ? { align: style.align } : {}),
          };
        } else if (display.length > 0) {
          truncated = true;
        }
        inCell = false;
      } else if (tag === "row" && inRow) {
        if (
          currentRow.some((cell) => cell.length > 0) ||
          currentRichRow.some((cell) => cell.fill !== undefined)
        ) {
          rows.push(currentRow);
          richRows.push(currentRichRow);
          rowNumberByIndex.push(currentRowNumber);
        }
        inRow = false;
      }
    }
  }

  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const normalizedRows = rows.map((row) =>
    row.length < maxCols ? [...row, ...Array<string>(maxCols - row.length).fill("")] : row,
  );
  const normalizedRichRows: MobileXlsxCell[][] = richRows.map((row) =>
    row.length < maxCols
      ? [...row, ...Array.from({ length: maxCols - row.length }, () => ({ text: "" }))]
      : [...row],
  );

  // Apply mergeCells onto our kept rows.
  if (merges.length > 0 && normalizedRichRows.length > 0) {
    const indexByRowNumber = new Map<number, number>();
    rowNumberByIndex.forEach((rowNumber, idx) => indexByRowNumber.set(rowNumber, idx));
    for (const merge of merges) {
      const startRowIdx = indexByRowNumber.get(merge.startRow);
      if (startRowIdx === undefined || merge.startCol >= maxCols) continue;
      const clampedEndCol = Math.min(maxCols - 1, merge.endCol);
      let rowSpan = 1;
      for (let r = merge.startRow + 1; r <= merge.endRow; r += 1) {
        if (indexByRowNumber.has(r)) rowSpan += 1;
      }
      const colSpan = clampedEndCol - merge.startCol + 1;
      if (rowSpan === 1 && colSpan === 1) continue;

      const anchor = normalizedRichRows[startRowIdx]?.[merge.startCol];
      if (!anchor) continue;
      normalizedRichRows[startRowIdx]![merge.startCol] = {
        ...anchor,
        ...(colSpan > 1 ? { colSpan } : {}),
        ...(rowSpan > 1 ? { rowSpan } : {}),
      };
      for (let r = merge.startRow; r <= merge.endRow; r += 1) {
        const rIdx = indexByRowNumber.get(r);
        if (rIdx === undefined) continue;
        for (let c = merge.startCol; c <= clampedEndCol; c += 1) {
          if (r === merge.startRow && c === merge.startCol) continue;
          const cell = normalizedRichRows[rIdx]?.[c];
          if (cell) {
            normalizedRichRows[rIdx]![c] = { ...cell, mergedHidden: true };
          }
        }
      }
    }
  }

  const colWidths =
    colWidthMap.size > 0 && maxCols > 0
      ? Array.from({ length: maxCols }, (_, col) => colWidthMap.get(col) ?? 112)
      : undefined;

  return {
    name,
    rows: normalizedRows,
    richRows: normalizedRichRows,
    ...(colWidths ? { colWidths } : {}),
    ...(frozenRows ? { frozenRows } : {}),
    truncated,
  };
}

function parsePptxPlainParagraphs(xml: string): string[] {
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

function parsePptxSlideXml(input: {
  readonly slidePath: string;
  readonly xml: string;
  readonly rels: ReadonlyMap<string, OfficeRelationship>;
  readonly imageBudget: EmbeddedImageBudget;
}): {
  readonly title: string | null;
  readonly subtitle: string | null;
  readonly bullets: string[];
  readonly paragraphs: MobilePptxParagraph[];
  readonly tables: string[][][];
  readonly images: MobilePptxImage[];
  readonly backgroundColor: string | null;
} {
  const tokens = tokenizeXml(input.xml);
  const paragraphs: MobilePptxParagraph[] = [];
  const tables: string[][][] = [];
  const images: MobilePptxImage[] = [];
  let backgroundColor: string | null = null;

  let inBg = false;
  let inShape = false;
  let shapePlaceholderType: string | null = null;
  let inTable = false;
  let currentTable: string[][] = [];
  let currentRow: string[] = [];
  let currentCellLines: string[] = [];
  let inCell = false;

  let inParagraph = false;
  let currentParaRuns: MobileOfficeTextRun[] = [];
  let currentParaLevel = 0;
  let currentParaAlign: MobileOfficeTextAlign | undefined;
  let currentParaHasBullet: boolean | undefined;

  let inRun = false;
  let inRPr = false;
  let inSolidFill = false;
  let inText = false;
  let currentRunStyle: Omit<MobileOfficeTextRun, "text"> = {};
  let lastPicDescr = "";

  for (const token of tokens) {
    if (token.kind === "open" || token.kind === "self") {
      const isOpen = token.kind === "open";
      const tag = token.localName;

      if (tag === "bg" && isOpen) {
        inBg = true;
      } else if (inBg && tag === "srgbClr" && token.attrs.val && backgroundColor === null) {
        const hex = normalizeHexColor(token.attrs.val);
        if (hex) backgroundColor = hex;
      } else if (tag === "sp" && isOpen) {
        inShape = true;
        shapePlaceholderType = null;
      } else if (inShape && tag === "ph") {
        shapePlaceholderType = (token.attrs.type ?? "body").toLowerCase();
      } else if (tag === "tbl" && isOpen) {
        inTable = true;
        currentTable = [];
      } else if (inTable && tag === "tr" && isOpen) {
        currentRow = [];
      } else if (inTable && tag === "tc" && isOpen) {
        inCell = true;
        currentCellLines = [];
      } else if (tag === "cNvPr") {
        lastPicDescr = token.attrs.descr?.trim() || token.attrs.name?.trim() || "";
      } else if (tag === "blip") {
        const relId = token.attrs["r:embed"] ?? token.attrs.embed ?? "";
        if (relId) {
          const rel = input.rels.get(relId);
          if (rel && rel.targetMode !== "External") {
            const mediaPath = resolveZipTarget(input.slidePath, rel.target);
            const dataUri = input.imageBudget.readDataUri(mediaPath);
            if (dataUri && !images.some((img) => img.dataUri === dataUri)) {
              images.push({ dataUri, alt: lastPicDescr });
            }
          }
        }
        lastPicDescr = "";
      } else if (tag === "p" && isOpen) {
        inParagraph = true;
        currentParaRuns = [];
        currentParaLevel = 0;
        currentParaAlign = undefined;
        currentParaHasBullet = undefined;
      } else if (tag === "pPr" && inParagraph) {
        if (token.attrs.lvl) {
          const lvl = Number.parseInt(token.attrs.lvl, 10);
          if (Number.isFinite(lvl) && lvl >= 0) currentParaLevel = Math.min(4, lvl);
        }
        currentParaAlign = normalizeAlignment(token.attrs.algn);
      } else if (tag === "buNone" && inParagraph) {
        currentParaHasBullet = false;
      } else if ((tag === "buChar" || tag === "buAutoNum") && inParagraph) {
        currentParaHasBullet = true;
      } else if (tag === "r" && isOpen && inParagraph) {
        inRun = true;
        currentRunStyle = {};
      } else if (tag === "rPr" && inRun) {
        if (isOpen) inRPr = true;
        if (token.attrs.b !== undefined) {
          currentRunStyle = { ...currentRunStyle, bold: parseBoolToggle(token.attrs.b) };
        }
        if (token.attrs.i !== undefined) {
          currentRunStyle = { ...currentRunStyle, italic: parseBoolToggle(token.attrs.i) };
        }
        if (token.attrs.u !== undefined && token.attrs.u !== "none") {
          currentRunStyle = { ...currentRunStyle, underline: true };
        }
        if (token.attrs.strike !== undefined && token.attrs.strike !== "noStrike") {
          currentRunStyle = { ...currentRunStyle, strike: true };
        }
        if (token.attrs.sz) {
          const hundredthsPt = Number.parseInt(token.attrs.sz, 10);
          if (Number.isFinite(hundredthsPt) && hundredthsPt > 0) {
            currentRunStyle = { ...currentRunStyle, fontSizePt: hundredthsPt / 100 };
          }
        }
      } else if (inRPr && tag === "solidFill" && isOpen) {
        inSolidFill = true;
      } else if (inRPr && inSolidFill && tag === "srgbClr" && token.attrs.val) {
        const hex = normalizeHexColor(token.attrs.val);
        if (hex) currentRunStyle = { ...currentRunStyle, color: hex };
      } else if (tag === "t" && isOpen && inParagraph) {
        inText = true;
      } else if (tag === "br" && inParagraph) {
        currentParaRuns.push({ text: "\n", ...currentRunStyle });
      }
    } else if (token.kind === "text") {
      if (inText && inParagraph && token.text.length > 0) {
        currentParaRuns.push({ text: token.text, ...currentRunStyle });
      }
    } else if (token.kind === "close") {
      const tag = token.localName;
      if (tag === "bg") {
        inBg = false;
      } else if (tag === "t") {
        inText = false;
      } else if (tag === "solidFill") {
        inSolidFill = false;
      } else if (tag === "rPr") {
        inRPr = false;
        inSolidFill = false;
      } else if (tag === "r") {
        inRun = false;
        inRPr = false;
        inSolidFill = false;
        currentRunStyle = {};
      } else if (tag === "p" && inParagraph) {
        inParagraph = false;
        const merged = mergeAdjacentRuns(currentParaRuns);
        const text = runsPlainText(merged).trim();
        if (text.length > 0) {
          if (inCell) {
            currentCellLines.push(text);
          } else {
            const isTitle = shapePlaceholderType === "title" || shapePlaceholderType === "ctrtitle";
            const isSubtitle = shapePlaceholderType === "subtitle";
            paragraphs.push({
              text,
              runs: merged,
              level: currentParaLevel,
              ...(isTitle ? { isTitle: true } : {}),
              ...(isSubtitle ? { isSubtitle: true } : {}),
              ...(currentParaHasBullet !== undefined ? { bullet: currentParaHasBullet } : {}),
              ...(currentParaAlign ? { align: currentParaAlign } : {}),
            });
          }
        }
      } else if (tag === "tc" && inCell) {
        currentRow.push(currentCellLines.join("\n"));
        inCell = false;
      } else if (tag === "tr" && inTable) {
        if (currentRow.some((cell) => cell.length > 0)) {
          currentTable.push(currentRow);
        }
        currentRow = [];
      } else if (tag === "tbl" && inTable) {
        if (currentTable.length > 0) tables.push(currentTable);
        inTable = false;
      } else if (tag === "sp") {
        inShape = false;
        shapePlaceholderType = null;
      }
    }
  }

  const explicitTitle = paragraphs.find((p) => p.isTitle);
  const explicitSubtitle = paragraphs.find((p) => p.isSubtitle);
  const titleParagraph = explicitTitle ?? paragraphs[0] ?? null;
  const title = titleParagraph?.text ?? null;
  const subtitle = explicitSubtitle?.text ?? null;
  const bullets = paragraphs
    .filter((p) => p !== titleParagraph && p !== explicitSubtitle)
    .map((p) => p.text);

  return {
    title,
    subtitle,
    bullets,
    paragraphs,
    tables,
    images,
    backgroundColor,
  };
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
  const imageBudget = new EmbeddedImageBudget(zip);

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
    const styles = parseDocxStyles(readTextPart("word/styles.xml"));
    const numbering = parseDocxNumbering(readTextPart("word/numbering.xml"));
    const relsXml = readTextPart("word/_rels/document.xml.rels");
    const rels = relsXml ? parseRelationships(relsXml) : new Map<string, OfficeRelationship>();
    const parsed = parseDocxXml({
      xml: documentXml,
      styles,
      numbering,
      rels,
      imageBudget,
    });
    return { kind: "docx", blocks: parsed.blocks, truncated: parsed.truncated };
  }

  if (kind === "xlsx") {
    const sharedStringsXml = readTextPart("xl/sharedStrings.xml");
    const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];
    const styles = parseXlsxStyles(readTextPart("xl/styles.xml"));
    const workbookXml = readTextPart("xl/workbook.xml");
    const relsXml = readTextPart("xl/_rels/workbook.xml.rels");
    const rels = relsXml ? parseRelationships(relsXml) : new Map<string, OfficeRelationship>();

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
      sheets.push(parseXlsxSheetXml(spec.name, xml, sharedStrings, styles));
    }
    return { kind: "xlsx", sheets, truncated };
  }

  // PowerPoint (.pptx)
  const presXml = readTextPart("ppt/presentation.xml");
  const presRelsXml = readTextPart("ppt/_rels/presentation.xml.rels");
  const presRels = presRelsXml
    ? parseRelationships(presRelsXml)
    : new Map<string, OfficeRelationship>();
  const slidePaths: string[] = [];
  let aspectRatio = 16 / 9;

  if (presXml) {
    for (const token of tokenizeXml(presXml)) {
      if ((token.kind === "open" || token.kind === "self") && token.localName === "sldSz") {
        const cx = Number.parseInt(token.attrs.cx ?? "", 10);
        const cy = Number.parseInt(token.attrs.cy ?? "", 10);
        if (Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0) {
          aspectRatio = Math.max(1.1, Math.min(2.4, cx / cy));
        }
      } else if ((token.kind === "open" || token.kind === "self") && token.localName === "sldId") {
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
    const slideFileName = slidePath.split("/").at(-1) ?? "";
    const slideRelsPath = slidePath.replace(slideFileName, `_rels/${slideFileName}.rels`);
    const slideRelsXml = readTextPart(slideRelsPath);
    const slideRels = slideRelsXml
      ? parseRelationships(slideRelsXml)
      : new Map<string, OfficeRelationship>();

    const parsedSlide = parsePptxSlideXml({
      slidePath,
      xml: slideXml,
      rels: slideRels,
      imageBudget,
    });

    let notes: string | null = null;
    for (const rel of slideRels.values()) {
      if (rel.type.includes("notesSlide")) {
        const notesPath = resolveZipTarget(slidePath, rel.target);
        const notesXml = readTextPart(notesPath);
        if (notesXml) {
          const noteLines = parsePptxPlainParagraphs(notesXml).filter(
            (line) => !/^\d+$/.test(line),
          );
          if (noteLines.length > 0) notes = noteLines.join("\n");
        }
        break;
      }
    }
    slides.push({
      number: index + 1,
      title: parsedSlide.title,
      subtitle: parsedSlide.subtitle,
      bullets: parsedSlide.bullets,
      paragraphs: parsedSlide.paragraphs,
      tables: parsedSlide.tables,
      images: parsedSlide.images,
      backgroundColor: parsedSlide.backgroundColor,
      notes,
    });
  }
  return { kind: "pptx", aspectRatio, slides, truncated };
}
