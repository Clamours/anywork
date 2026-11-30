// @effect-diagnostics nodeBuiltinImport:off - pure-Node zlib inflate for PDF streams
import * as NodeZlib from "node:zlib";

export interface PdfExtractedPage {
  readonly pageNumber: number;
  readonly lines: ReadonlyArray<string>;
}

interface PdfObjectEntry {
  readonly header: string;
  readonly body: string;
  readonly streamData?: Buffer | undefined;
}

interface PdfToUnicodeMap {
  readonly entries: ReadonlyMap<string, string>;
  readonly codeByteLengths: ReadonlyArray<number>;
}

interface PdfFontInfo {
  readonly toUnicode?: PdfToUnicodeMap | undefined;
}

const MAX_PDF_PAGES = 2_000;
const MAX_STREAM_INFLATE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_INFLATE_BYTES = 32 * 1024 * 1024;
const MAX_XOBJECT_DEPTH = 3;

const WIN_ANSI_EXTENDED: Readonly<Record<number, number>> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

function isPdfDelimiter(code: number): boolean {
  return (
    code <= 32 ||
    code === 40 ||
    code === 41 ||
    code === 60 ||
    code === 62 ||
    code === 91 ||
    code === 93 ||
    code === 123 ||
    code === 125 ||
    code === 47 ||
    code === 37
  );
}

function skipWhitespaceAndComments(source: string, start: number): number {
  let i = start;
  const len = source.length;
  while (i < len) {
    const ch = source.charCodeAt(i);
    if (ch <= 32) {
      i += 1;
    } else if (ch === 37) {
      // % comment until end of line
      i += 1;
      while (i < len && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) {
        i += 1;
      }
    } else {
      break;
    }
  }
  return i;
}

function matchBalancedDict(source: string, openPos: number): number {
  let depth = 0;
  let i = openPos;
  const len = source.length;
  while (i < len) {
    const ch = source.charCodeAt(i);
    if (ch === 40) {
      // Skip literal string (...)
      i = skipLiteralString(source, i);
      continue;
    }
    if (ch === 37) {
      while (i < len && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) i += 1;
      continue;
    }
    if (ch === 60 && i + 1 < len && source.charCodeAt(i + 1) === 60) {
      depth += 1;
      i += 2;
      continue;
    }
    if (ch === 62 && i + 1 < len && source.charCodeAt(i + 1) === 62) {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
      continue;
    }
    i += 1;
  }
  return len;
}

function matchBalancedArray(source: string, openPos: number): number {
  let depth = 0;
  let i = openPos;
  const len = source.length;
  while (i < len) {
    const ch = source.charCodeAt(i);
    if (ch === 40) {
      i = skipLiteralString(source, i);
      continue;
    }
    if (ch === 37) {
      while (i < len && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) i += 1;
      continue;
    }
    if (ch === 91) {
      depth += 1;
    } else if (ch === 93) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return len;
}

function skipLiteralString(source: string, openPos: number): number {
  let depth = 0;
  let i = openPos;
  const len = source.length;
  while (i < len) {
    const ch = source.charCodeAt(i);
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === 40) {
      depth += 1;
    } else if (ch === 41) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return len;
}

/** Extract top-level key -> raw value slice from a PDF `<< ... >>` dictionary. */
function parseDictEntries(dictText: string): Map<string, string> {
  const entries = new Map<string, string>();
  const openIdx = dictText.indexOf("<<");
  if (openIdx === -1) return entries;
  const closeIdx = matchBalancedDict(dictText, openIdx);
  const inner = dictText.slice(openIdx + 2, Math.max(openIdx + 2, closeIdx - 2));
  let i = 0;
  const len = inner.length;

  while (i < len) {
    i = skipWhitespaceAndComments(inner, i);
    if (i >= len) break;
    if (inner.charCodeAt(i) !== 47) {
      i += 1;
      continue;
    }
    const nameStart = i + 1;
    i = nameStart;
    while (i < len && !isPdfDelimiter(inner.charCodeAt(i))) i += 1;
    const key = decodePdfName(inner.slice(nameStart, i));
    i = skipWhitespaceAndComments(inner, i);
    if (i >= len) break;

    const valStart = i;
    const ch = inner.charCodeAt(i);
    if (ch === 60 && i + 1 < len && inner.charCodeAt(i + 1) === 60) {
      i = matchBalancedDict(inner, i);
    } else if (ch === 60) {
      const endHex = inner.indexOf(">", i + 1);
      i = endHex === -1 ? len : endHex + 1;
    } else if (ch === 91) {
      i = matchBalancedArray(inner, i);
    } else if (ch === 40) {
      i = skipLiteralString(inner, i);
    } else if (ch === 47) {
      i += 1;
      while (i < len && !isPdfDelimiter(inner.charCodeAt(i))) i += 1;
    } else {
      // Token, or indirect reference `num gen R`
      const firstEnd = readTokenEnd(inner, i);
      const afterFirst = skipWhitespaceAndComments(inner, firstEnd);
      const secondEnd = readTokenEnd(inner, afterFirst);
      const afterSecond = skipWhitespaceAndComments(inner, secondEnd);
      if (
        afterSecond < len &&
        inner.charCodeAt(afterSecond) === 82 && // 'R'
        (afterSecond + 1 >= len || isPdfDelimiter(inner.charCodeAt(afterSecond + 1))) &&
        /^\d+$/.test(inner.slice(i, firstEnd)) &&
        /^\d+$/.test(inner.slice(afterFirst, secondEnd))
      ) {
        i = afterSecond + 1;
      } else {
        i = firstEnd;
      }
    }
    entries.set(key, inner.slice(valStart, i).trim());
  }
  return entries;
}

function readTokenEnd(source: string, start: number): number {
  let i = start;
  while (i < source.length && !isPdfDelimiter(source.charCodeAt(i))) i += 1;
  return i;
}

function decodePdfName(raw: string): string {
  if (!raw.includes("#")) return raw;
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function parseIndirectRef(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^(\d+)\s+\d+\s+R$/.exec(value.trim());
  return match ? Number(match[1]) : undefined;
}

function parseIndirectRefList(value: string | undefined): number[] {
  if (!value) return [];
  const refs: number[] = [];
  for (const match of value.matchAll(/(\d+)\s+\d+\s+R/g)) {
    refs.push(Number(match[1]));
  }
  return refs;
}

function findStreamKeyword(raw: string, start: number, limit: number): number {
  let pos = start;
  while (pos < limit) {
    const idx = raw.indexOf("stream", pos);
    if (idx === -1 || idx >= limit) return -1;
    const prev = idx > 0 ? raw.charCodeAt(idx - 1) : 10;
    const after = idx + 6;
    const next = after < raw.length ? raw.charCodeAt(after) : 0;
    if (isPdfDelimiter(prev) && (next === 10 || next === 13)) {
      return idx;
    }
    pos = idx + 6;
  }
  return -1;
}

function parseIndirectObjects(buffer: Buffer): Map<number, PdfObjectEntry> {
  const objects = new Map<number, PdfObjectEntry>();
  const raw = buffer.toString("latin1");
  const len = raw.length;
  const objHeaderRegex = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj(?=[\s\r\n<[/()%])/g;

  let cursor = 0;
  while (cursor < len) {
    objHeaderRegex.lastIndex = cursor;
    const match = objHeaderRegex.exec(raw);
    if (!match) break;

    const objNum = Number(match[1]);
    const bodyStart = objHeaderRegex.lastIndex;
    const trimmedStart = skipWhitespaceAndComments(raw, bodyStart);

    let dictEnd = trimmedStart;
    if (
      trimmedStart + 1 < len &&
      raw.charCodeAt(trimmedStart) === 60 &&
      raw.charCodeAt(trimmedStart + 1) === 60
    ) {
      dictEnd = matchBalancedDict(raw, trimmedStart);
    }

    const endObjCandidate = raw.indexOf("endobj", dictEnd);
    const searchLimit = endObjCandidate === -1 ? len : endObjCandidate;
    const streamKw = findStreamKeyword(raw, dictEnd, searchLimit);

    if (streamKw !== -1) {
      const header = raw.slice(trimmedStart, streamKw).trim();
      let dataStart = streamKw + 6;
      if (raw.charCodeAt(dataStart) === 13 && raw.charCodeAt(dataStart + 1) === 10) {
        dataStart += 2;
      } else if (raw.charCodeAt(dataStart) === 10 || raw.charCodeAt(dataStart) === 13) {
        dataStart += 1;
      }

      const dict = parseDictEntries(header);
      const lengthVal = dict.get("Length");
      let dataEnd = -1;
      if (lengthVal && /^\d+$/.test(lengthVal)) {
        const declaredLen = Number(lengthVal);
        const expectedEnd = dataStart + declaredLen;
        if (expectedEnd <= len) {
          const afterDeclared = skipWhitespaceAndComments(raw, expectedEnd);
          if (raw.startsWith("endstream", afterDeclared)) {
            dataEnd = expectedEnd;
          }
        }
      }
      if (dataEnd === -1) {
        const endStreamPos = raw.indexOf("endstream", dataStart);
        dataEnd = endStreamPos === -1 ? len : endStreamPos;
        while (
          dataEnd > dataStart &&
          (raw.charCodeAt(dataEnd - 1) === 10 || raw.charCodeAt(dataEnd - 1) === 13)
        ) {
          dataEnd -= 1;
        }
      }

      const streamData = buffer.subarray(dataStart, Math.max(dataStart, dataEnd));
      objects.set(objNum, { header, body: header, streamData });

      const afterEndStream = raw.indexOf("endstream", Math.max(dataStart, dataEnd));
      const afterEndObj = afterEndStream === -1 ? len : raw.indexOf("endobj", afterEndStream + 9);
      cursor = afterEndObj === -1 ? len : afterEndObj + 6;
    } else {
      const bodyEnd = endObjCandidate === -1 ? len : endObjCandidate;
      const body = raw.slice(trimmedStart, bodyEnd).trim();
      objects.set(objNum, { header: body, body });
      cursor = endObjCandidate === -1 ? len : endObjCandidate + 6;
    }
  }

  return objects;
}

function unfilterPngPredictor(data: Buffer, columns: number, colors: number, bpc: number): Buffer {
  const bytesPerPixel = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((columns * colors * bpc) / 8);
  const stride = rowBytes + 1;
  if (rowBytes <= 0 || data.length < stride) return data;

  const rowCount = Math.floor(data.length / stride);
  const out = Buffer.allocUnsafe(rowCount * rowBytes);

  for (let row = 0; row < rowCount; row += 1) {
    const srcOffset = row * stride;
    const dstOffset = row * rowBytes;
    const filter = data[srcOffset] ?? 0;

    for (let col = 0; col < rowBytes; col += 1) {
      const rawByte = data[srcOffset + 1 + col] ?? 0;
      const left = col >= bytesPerPixel ? (out[dstOffset + col - bytesPerPixel] ?? 0) : 0;
      const up = row > 0 ? (out[dstOffset - rowBytes + col] ?? 0) : 0;
      const upLeft =
        row > 0 && col >= bytesPerPixel
          ? (out[dstOffset - rowBytes + col - bytesPerPixel] ?? 0)
          : 0;

      let value: number;
      if (filter === 0) {
        value = rawByte;
      } else if (filter === 1) {
        value = (rawByte + left) & 0xff;
      } else if (filter === 2) {
        value = (rawByte + up) & 0xff;
      } else if (filter === 3) {
        value = (rawByte + ((left + up) >> 1)) & 0xff;
      } else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        value = (rawByte + paeth) & 0xff;
      } else {
        value = rawByte;
      }
      out[dstOffset + col] = value;
    }
  }

  return out;
}

function decodeAsciiHex(data: Buffer): Buffer {
  const hex = data.toString("latin1").replace(/[^0-9A-Fa-f]/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  return Buffer.from(padded, "hex");
}

function decodeAscii85(data: Buffer): Buffer {
  const input = data.toString("latin1");
  const out: number[] = [];
  const tuple: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    if (ch <= 32) continue;
    if (ch === 126 && input.charCodeAt(i + 1) === 62) break; // ~>
    if (ch === 122 && tuple.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    if (ch < 33 || ch > 117) continue;
    tuple.push(ch - 33);
    if (tuple.length === 5) {
      let val = 0;
      for (const digit of tuple) val = val * 85 + digit;
      out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
      tuple.length = 0;
    }
  }
  if (tuple.length > 1) {
    const count = tuple.length;
    while (tuple.length < 5) tuple.push(84);
    let val = 0;
    for (const digit of tuple) val = val * 85 + digit;
    const bytes = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
    for (let i = 0; i < count - 1; i += 1) {
      out.push(bytes[i]!);
    }
  }
  return Buffer.from(out);
}

function decodeStream(
  entry: PdfObjectEntry,
  objects: ReadonlyMap<number, PdfObjectEntry>,
  budget: { remainingBytes: number },
): Buffer | undefined {
  if (!entry.streamData) return undefined;
  const dict = parseDictEntries(entry.header);
  const filterRaw = dict.get("Filter");
  const filters: string[] = [];
  if (filterRaw) {
    for (const match of filterRaw.matchAll(/\/([A-Za-z0-9]+)/g)) {
      filters.push(match[1]!);
    }
  }

  let data = entry.streamData;
  if (filters.length === 0) return data;

  const decodeParmsRaw = dict.get("DecodeParms");
  let decodeParmsDict: Map<string, string> | undefined;
  if (decodeParmsRaw) {
    const resolvedRef = parseIndirectRef(decodeParmsRaw);
    const resolvedText = resolvedRef ? objects.get(resolvedRef)?.body : decodeParmsRaw;
    if (resolvedText?.includes("<<")) {
      decodeParmsDict = parseDictEntries(resolvedText);
    }
  }

  for (const filter of filters) {
    if (budget.remainingBytes <= 0) return undefined;
    if (filter === "FlateDecode" || filter === "Fl") {
      try {
        const limit = Math.min(MAX_STREAM_INFLATE_BYTES, budget.remainingBytes);
        const inflated = NodeZlib.inflateSync(data, { maxOutputLength: limit });
        budget.remainingBytes -= inflated.length;
        data = inflated;
      } catch {
        try {
          const limit = Math.min(MAX_STREAM_INFLATE_BYTES, budget.remainingBytes);
          const inflated = NodeZlib.inflateRawSync(data, { maxOutputLength: limit });
          budget.remainingBytes -= inflated.length;
          data = inflated;
        } catch {
          return undefined;
        }
      }
      const predictor = Number(decodeParmsDict?.get("Predictor") ?? "1");
      if (predictor >= 10 && predictor <= 15) {
        const columns = Number(decodeParmsDict?.get("Columns") ?? "1");
        const colors = Number(decodeParmsDict?.get("Colors") ?? "1");
        const bpc = Number(decodeParmsDict?.get("BitsPerComponent") ?? "8");
        data = unfilterPngPredictor(data, columns, colors, bpc);
      }
    } else if (filter === "ASCIIHexDecode" || filter === "AHx") {
      data = decodeAsciiHex(data);
    } else if (filter === "ASCII85Decode" || filter === "A85") {
      data = decodeAscii85(data);
    } else {
      return undefined;
    }
  }
  return data;
}

/** Expand PDF 1.5+ `/ObjStm` compressed object streams into the indirect object table. */
function expandObjectStreams(
  objects: Map<number, PdfObjectEntry>,
  budget: { remainingBytes: number },
): void {
  const snapshot = [...objects.values()];
  for (const entry of snapshot) {
    if (!entry.streamData) continue;
    const dict = parseDictEntries(entry.header);
    if (dict.get("Type") !== "/ObjStm") continue;

    const count = Number(dict.get("N") ?? "0");
    const firstOffset = Number(dict.get("First") ?? "0");
    if (
      !Number.isFinite(count) ||
      count <= 0 ||
      !Number.isFinite(firstOffset) ||
      firstOffset <= 0
    ) {
      continue;
    }
    const decoded = decodeStream(entry, objects, budget);
    if (!decoded || firstOffset > decoded.length) continue;

    const headerTokens = decoded
      .subarray(0, firstOffset)
      .toString("latin1")
      .trim()
      .split(/\s+/)
      .map(Number);
    const pairs: Array<{ readonly objNum: number; readonly offset: number }> = [];
    for (let i = 0; i + 1 < headerTokens.length && pairs.length < count; i += 2) {
      const objNum = headerTokens[i]!;
      const offset = headerTokens[i + 1]!;
      if (Number.isFinite(objNum) && Number.isFinite(offset)) {
        pairs.push({ objNum, offset });
      }
    }

    const bodyText = decoded.subarray(firstOffset).toString("latin1");
    for (let i = 0; i < pairs.length; i += 1) {
      const current = pairs[i]!;
      const nextOffset = i + 1 < pairs.length ? pairs[i + 1]!.offset : bodyText.length;
      if (current.offset < 0 || current.offset >= bodyText.length) continue;
      const slice = bodyText.slice(current.offset, Math.max(current.offset, nextOffset)).trim();
      if (!objects.has(current.objNum)) {
        objects.set(current.objNum, { header: slice, body: slice });
      }
    }
  }
}

function fromCodeUnitsChunked(codeUnits: ReadonlyArray<number>): string {
  const CHUNK_SIZE = 4096;
  let result = "";
  for (let i = 0; i < codeUnits.length; i += CHUNK_SIZE) {
    result += String.fromCharCode(...codeUnits.slice(i, i + CHUNK_SIZE));
  }
  return result;
}

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (clean.length === 0) return "";
  const padded = clean.length % 2 === 1 ? `0${clean}` : clean;
  if (padded.length === 2) {
    return String.fromCharCode(Number.parseInt(padded, 16));
  }
  const codeUnits: number[] = [];
  for (let i = 0; i + 3 < padded.length; i += 4) {
    codeUnits.push(Number.parseInt(padded.slice(i, i + 4), 16));
  }
  return fromCodeUnitsChunked(codeUnits);
}

function parseToUnicodeCMap(cmapText: string): PdfToUnicodeMap {
  const entries = new Map<string, string>();
  const lengths = new Set<number>();

  const bfCharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  for (const section of cmapText.matchAll(bfCharRegex)) {
    const body = section[1] ?? "";
    for (const pair of body.matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      const src = pair[1]!.replace(/\s+/g, "").toUpperCase();
      const dst = decodeUtf16BeHex(pair[2]!);
      if (src.length >= 2 && src.length % 2 === 0 && dst.length > 0) {
        entries.set(src, dst);
        lengths.add(src.length / 2);
      }
    }
  }

  const bfRangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  for (const section of cmapText.matchAll(bfRangeRegex)) {
    const body = section[1] ?? "";
    const lineRegex =
      /<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*(?:<([0-9A-Fa-f\s]+)>|\[([^\]]*)\])/g;
    for (const rangeMatch of body.matchAll(lineRegex)) {
      const startHex = rangeMatch[1]!.replace(/\s+/g, "").toUpperCase();
      const endHex = rangeMatch[2]!.replace(/\s+/g, "").toUpperCase();
      if (startHex.length !== endHex.length || startHex.length % 2 !== 0) continue;
      const startNum = Number.parseInt(startHex, 16);
      const endNum = Number.parseInt(endHex, 16);
      if (!Number.isFinite(startNum) || !Number.isFinite(endNum) || endNum < startNum) continue;
      const span = Math.min(endNum - startNum + 1, 65_536);
      const byteLen = startHex.length / 2;
      lengths.add(byteLen);

      if (rangeMatch[3] !== undefined) {
        const dstHex = rangeMatch[3].replace(/\s+/g, "");
        const dstCode = Number.parseInt(dstHex, 16);
        if (!Number.isFinite(dstCode)) continue;
        const padLen = Math.max(4, dstHex.length);
        for (let offset = 0; offset < span; offset += 1) {
          const srcKey = (startNum + offset)
            .toString(16)
            .toUpperCase()
            .padStart(startHex.length, "0");
          const nextDstHex = (dstCode + offset).toString(16).padStart(padLen, "0");
          entries.set(srcKey, decodeUtf16BeHex(nextDstHex));
        }
      } else if (rangeMatch[4] !== undefined) {
        const arrayItems = [...rangeMatch[4].matchAll(/<([0-9A-Fa-f\s]+)>/g)];
        for (let offset = 0; offset < span && offset < arrayItems.length; offset += 1) {
          const srcKey = (startNum + offset)
            .toString(16)
            .toUpperCase()
            .padStart(startHex.length, "0");
          const dst = decodeUtf16BeHex(arrayItems[offset]![1]!);
          if (dst.length > 0) entries.set(srcKey, dst);
        }
      }
    }
  }

  return {
    entries,
    codeByteLengths: [...lengths].toSorted((a, b) => b - a),
  };
}

function decodeRawPdfBytes(bytes: Uint8Array, font: PdfFontInfo | undefined): string {
  if (bytes.length === 0) return "";

  if (font?.toUnicode && font.toUnicode.entries.size > 0) {
    const { entries, codeByteLengths } = font.toUnicode;
    const out: string[] = [];
    let i = 0;
    while (i < bytes.length) {
      let matched = false;
      for (const byteLen of codeByteLengths) {
        if (i + byteLen > bytes.length) continue;
        let hex = "";
        for (let k = 0; k < byteLen; k += 1) {
          hex += bytes[i + k]!.toString(16).toUpperCase().padStart(2, "0");
        }
        const mapped = entries.get(hex);
        if (mapped !== undefined) {
          out.push(mapped);
          i += byteLen;
          matched = true;
          break;
        }
      }
      if (!matched) {
        const b = bytes[i]!;
        if (b >= 32 && b <= 126) {
          out.push(String.fromCharCode(b));
        } else if (b === 9 || b === 10 || b === 13) {
          out.push(" ");
        }
        i += 1;
      }
    }
    return out.join("");
  }

  // UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const codeUnits: number[] = [];
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      codeUnits.push((bytes[i]! << 8) | bytes[i + 1]!);
    }
    return fromCodeUnitsChunked(codeUnits);
  }

  const chars: string[] = [];
  for (const byte of bytes) {
    if (byte === 9 || byte === 10 || byte === 13) {
      chars.push(" ");
    } else if (byte >= 32 && byte <= 126) {
      chars.push(String.fromCharCode(byte));
    } else if (byte >= 0x80 && byte <= 0x9f) {
      const mapped = WIN_ANSI_EXTENDED[byte];
      if (mapped !== undefined) chars.push(String.fromCharCode(mapped));
    } else if (byte >= 0xa0) {
      chars.push(String.fromCharCode(byte));
    }
  }
  return chars.join("");
}

function parsePdfLiteralStringBytes(
  source: string,
  openPos: number,
): {
  readonly bytes: Uint8Array;
  readonly nextPos: number;
} {
  const bytes: number[] = [];
  let depth = 0;
  let i = openPos;
  const len = source.length;
  while (i < len) {
    const ch = source.charCodeAt(i);
    if (ch === 40) {
      if (depth > 0) bytes.push(40);
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === 41) {
      depth -= 1;
      i += 1;
      if (depth === 0) break;
      bytes.push(41);
      continue;
    }
    if (ch === 92 && i + 1 < len) {
      const next = source.charCodeAt(i + 1);
      if (next === 110) {
        bytes.push(10);
        i += 2;
      } else if (next === 114) {
        bytes.push(13);
        i += 2;
      } else if (next === 116) {
        bytes.push(9);
        i += 2;
      } else if (next === 98) {
        bytes.push(8);
        i += 2;
      } else if (next === 102) {
        bytes.push(12);
        i += 2;
      } else if (next === 13) {
        i += source.charCodeAt(i + 2) === 10 ? 3 : 2;
      } else if (next === 10) {
        i += 2;
      } else if (next >= 48 && next <= 55) {
        let oct = String.fromCharCode(next);
        i += 2;
        for (let k = 0; k < 2 && i < len; k += 1) {
          const digit = source.charCodeAt(i);
          if (digit >= 48 && digit <= 55) {
            oct += String.fromCharCode(digit);
            i += 1;
          } else {
            break;
          }
        }
        bytes.push(Number.parseInt(oct, 8) & 0xff);
      } else {
        bytes.push(next & 0xff);
        i += 2;
      }
      continue;
    }
    bytes.push(ch & 0xff);
    i += 1;
  }
  return { bytes: Uint8Array.from(bytes), nextPos: i };
}

function parsePdfHexStringBytes(
  source: string,
  openPos: number,
): {
  readonly bytes: Uint8Array;
  readonly nextPos: number;
} {
  const endPos = source.indexOf(">", openPos + 1);
  const slice = source.slice(openPos + 1, endPos === -1 ? source.length : endPos);
  const clean = slice.replace(/[^0-9A-Fa-f]/g, "");
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < padded.length; i += 2) {
    bytes[i / 2] = Number.parseInt(padded.slice(i, i + 2), 16);
  }
  return { bytes, nextPos: endPos === -1 ? source.length : endPos + 1 };
}

type ContentToken =
  | { readonly kind: "string"; readonly bytes: Uint8Array }
  | { readonly kind: "name"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "array"; readonly items: ReadonlyArray<ContentToken> }
  | { readonly kind: "op"; readonly value: string };

function tokenizeContentStream(stream: string): ContentToken[] {
  const tokens: ContentToken[] = [];
  const len = stream.length;

  const readTokenAt = (
    startPos: number,
  ): { readonly token?: ContentToken; readonly nextPos: number } => {
    let i = skipWhitespaceAndComments(stream, startPos);
    if (i >= len) return { nextPos: len };
    const ch = stream.charCodeAt(i);
    if (ch === 40) {
      const { bytes, nextPos } = parsePdfLiteralStringBytes(stream, i);
      return { token: { kind: "string", bytes }, nextPos };
    }
    if (ch === 60) {
      if (i + 1 < len && stream.charCodeAt(i + 1) === 60) {
        return { nextPos: matchBalancedDict(stream, i) };
      }
      const { bytes, nextPos } = parsePdfHexStringBytes(stream, i);
      return { token: { kind: "string", bytes }, nextPos };
    }
    if (ch === 91) {
      i += 1;
      const items: ContentToken[] = [];
      while (i < len) {
        i = skipWhitespaceAndComments(stream, i);
        if (i >= len) break;
        if (stream.charCodeAt(i) === 93) {
          i += 1;
          break;
        }
        const nested = readTokenAt(i);
        i = nested.nextPos;
        if (nested.token) items.push(nested.token);
      }
      return { token: { kind: "array", items }, nextPos: i };
    }
    if (ch === 93) {
      return { nextPos: i + 1 };
    }
    if (ch === 47) {
      const start = i + 1;
      i = start;
      while (i < len && !isPdfDelimiter(stream.charCodeAt(i))) i += 1;
      return { token: { kind: "name", value: decodePdfName(stream.slice(start, i)) }, nextPos: i };
    }
    const start = i;
    while (i < len && !isPdfDelimiter(stream.charCodeAt(i))) i += 1;
    if (i === start) {
      return { nextPos: i + 1 };
    }
    const raw = stream.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
      return { token: { kind: "number", value: Number(raw) }, nextPos: i };
    }
    return { token: { kind: "op", value: raw }, nextPos: i };
  };

  let cursor = 0;
  while (cursor < len) {
    const { token, nextPos } = readTokenAt(cursor);
    cursor = nextPos > cursor ? nextPos : cursor + 1;
    if (token) tokens.push(token);
  }
  return tokens;
}

function resolveDictText(
  raw: string | undefined,
  objects: ReadonlyMap<number, PdfObjectEntry>,
): string | undefined {
  if (!raw) return undefined;
  const ref = parseIndirectRef(raw);
  if (ref !== undefined) return objects.get(ref)?.body;
  return raw;
}

function loadResourcesFontsAndXObjects(
  resourcesRaw: string | undefined,
  objects: ReadonlyMap<number, PdfObjectEntry>,
  fontCache: Map<number, PdfFontInfo>,
  budget: { remainingBytes: number },
): {
  readonly fonts: Map<string, PdfFontInfo>;
  readonly xObjects: Map<string, number>;
} {
  const fonts = new Map<string, PdfFontInfo>();
  const xObjects = new Map<string, number>();
  const resText = resolveDictText(resourcesRaw, objects);
  if (!resText?.includes("<<")) return { fonts, xObjects };

  const resDict = parseDictEntries(resText);
  const fontDictText = resolveDictText(resDict.get("Font"), objects);
  if (fontDictText?.includes("<<")) {
    for (const [fontName, fontRefRaw] of parseDictEntries(fontDictText)) {
      const fontObjNum = parseIndirectRef(fontRefRaw);
      if (fontObjNum !== undefined && fontCache.has(fontObjNum)) {
        fonts.set(fontName, fontCache.get(fontObjNum)!);
        continue;
      }
      const fontBody = fontObjNum !== undefined ? objects.get(fontObjNum)?.body : fontRefRaw;
      let toUnicode: PdfToUnicodeMap | undefined;
      if (fontBody?.includes("<<")) {
        const fontDict = parseDictEntries(fontBody);
        const toUnicodeRef = parseIndirectRef(fontDict.get("ToUnicode"));
        const toUnicodeObj = toUnicodeRef !== undefined ? objects.get(toUnicodeRef) : undefined;
        if (toUnicodeObj) {
          const decoded = decodeStream(toUnicodeObj, objects, budget);
          if (decoded) {
            toUnicode = parseToUnicodeCMap(decoded.toString("latin1"));
          }
        }
      }
      const info: PdfFontInfo = { toUnicode };
      if (fontObjNum !== undefined) fontCache.set(fontObjNum, info);
      fonts.set(fontName, info);
    }
  }

  const xObjDictText = resolveDictText(resDict.get("XObject"), objects);
  if (xObjDictText?.includes("<<")) {
    for (const [xName, xRefRaw] of parseDictEntries(xObjDictText)) {
      const xRef = parseIndirectRef(xRefRaw);
      if (xRef !== undefined) xObjects.set(xName, xRef);
    }
  }

  return { fonts, xObjects };
}

function extractLinesFromContentStream(
  contentText: string,
  fonts: ReadonlyMap<string, PdfFontInfo>,
  xObjects: ReadonlyMap<string, number>,
  objects: ReadonlyMap<number, PdfObjectEntry>,
  fontCache: Map<number, PdfFontInfo>,
  budget: { remainingBytes: number },
  visitedXObjects: Set<number>,
  depth: number,
): string[] {
  const tokens = tokenizeContentStream(contentText);
  const lines: string[] = [];
  let currentLine = "";
  let activeFont: PdfFontInfo | undefined;
  let lastTmY: number | undefined;
  const operands: ContentToken[] = [];

  const flushLine = () => {
    const normalized = currentLine.replace(/\s+/g, " ").trim();
    if (normalized.length > 0) lines.push(normalized);
    currentLine = "";
  };

  const appendText = (text: string) => {
    if (!text) return;
    currentLine += text;
  };

  for (const token of tokens) {
    if (token.kind !== "op") {
      operands.push(token);
      continue;
    }

    const op = token.value;
    if (op === "BT") {
      lastTmY = undefined;
    } else if (op === "ET") {
      flushLine();
      lastTmY = undefined;
    } else if (op === "Tf") {
      const fontNameToken = operands.at(-2);
      if (fontNameToken?.kind === "name") {
        activeFont = fonts.get(fontNameToken.value);
      }
    } else if (op === "Tj") {
      const strToken = operands.at(-1);
      if (strToken?.kind === "string") {
        appendText(decodeRawPdfBytes(strToken.bytes, activeFont));
      }
    } else if (op === "'") {
      flushLine();
      const strToken = operands.at(-1);
      if (strToken?.kind === "string") {
        appendText(decodeRawPdfBytes(strToken.bytes, activeFont));
      }
    } else if (op === '"') {
      flushLine();
      const strToken = operands.at(-1);
      if (strToken?.kind === "string") {
        appendText(decodeRawPdfBytes(strToken.bytes, activeFont));
      }
    } else if (op === "TJ") {
      const arrToken = operands.at(-1);
      if (arrToken?.kind === "array") {
        for (const item of arrToken.items) {
          if (item.kind === "string") {
            appendText(decodeRawPdfBytes(item.bytes, activeFont));
          } else if (
            item.kind === "number" &&
            item.value < -180 &&
            currentLine.length > 0 &&
            !currentLine.endsWith(" ")
          ) {
            currentLine += " ";
          }
        }
      }
    } else if (op === "T*") {
      flushLine();
    } else if (op === "Td" || op === "TD") {
      const ty = operands.at(-1);
      const tx = operands.at(-2);
      if (ty?.kind === "number" && Math.abs(ty.value) > 0.5) {
        flushLine();
      } else if (
        tx?.kind === "number" &&
        tx.value > 2 &&
        currentLine.length > 0 &&
        !currentLine.endsWith(" ")
      ) {
        currentLine += " ";
      }
    } else if (op === "Tm") {
      const f = operands.at(-1);
      if (f?.kind === "number") {
        if (lastTmY !== undefined && Math.abs(f.value - lastTmY) > 1.5) {
          flushLine();
        }
        lastTmY = f.value;
      }
    } else if (op === "Do" && depth < MAX_XOBJECT_DEPTH) {
      const nameToken = operands.at(-1);
      if (nameToken?.kind === "name") {
        const xRef = xObjects.get(nameToken.value);
        if (xRef !== undefined && !visitedXObjects.has(xRef)) {
          const xObj = objects.get(xRef);
          if (xObj?.streamData) {
            const xDict = parseDictEntries(xObj.header);
            if (xDict.get("Subtype") === "/Form") {
              visitedXObjects.add(xRef);
              const decoded = decodeStream(xObj, objects, budget);
              if (decoded) {
                const nested = loadResourcesFontsAndXObjects(
                  xDict.get("Resources"),
                  objects,
                  fontCache,
                  budget,
                );
                const mergedFonts = new Map([...fonts, ...nested.fonts]);
                const mergedXObjs = new Map([...xObjects, ...nested.xObjects]);
                flushLine();
                lines.push(
                  ...extractLinesFromContentStream(
                    decoded.toString("latin1"),
                    mergedFonts,
                    mergedXObjs,
                    objects,
                    fontCache,
                    budget,
                    visitedXObjects,
                    depth + 1,
                  ),
                );
              }
            }
          }
        }
      }
    }

    operands.length = 0;
  }

  flushLine();
  return lines;
}

interface ResolvedPage {
  readonly objNum: number;
  readonly dict: Map<string, string>;
  readonly inheritedResources: string | undefined;
}

function collectPagesInOrder(objects: ReadonlyMap<number, PdfObjectEntry>): ResolvedPage[] {
  let rootPagesRef: number | undefined;
  for (const [, entry] of objects) {
    if (!entry.body.includes("/Catalog")) continue;
    const dict = parseDictEntries(entry.body);
    if (dict.get("Type") === "/Catalog") {
      rootPagesRef = parseIndirectRef(dict.get("Pages"));
      if (rootPagesRef !== undefined) break;
    }
  }

  const pages: ResolvedPage[] = [];
  const visited = new Set<number>();

  const walk = (objNum: number, inheritedResources: string | undefined) => {
    if (visited.has(objNum) || pages.length >= MAX_PDF_PAGES) return;
    visited.add(objNum);
    const entry = objects.get(objNum);
    if (!entry) return;
    const dict = parseDictEntries(entry.body);
    const resources = dict.get("Resources") ?? inheritedResources;
    const type = dict.get("Type");
    if (type === "/Pages" || (type !== "/Page" && dict.has("Kids"))) {
      for (const kidRef of parseIndirectRefList(dict.get("Kids"))) {
        walk(kidRef, resources);
      }
    } else if (type === "/Page") {
      pages.push({ objNum, dict, inheritedResources: resources });
    }
  };

  if (rootPagesRef !== undefined) {
    walk(rootPagesRef, undefined);
  }

  if (pages.length === 0) {
    for (const [objNum, entry] of objects) {
      if (pages.length >= MAX_PDF_PAGES) break;
      if (!entry.body.includes("/Page")) continue;
      const dict = parseDictEntries(entry.body);
      if (dict.get("Type") === "/Page") {
        pages.push({ objNum, dict, inheritedResources: dict.get("Resources") });
      }
    }
  }

  return pages;
}

export function extractPdfPages(buffer: Buffer): ReadonlyArray<PdfExtractedPage> {
  if (buffer.length < 8) return [];
  const headerSlice = buffer.subarray(0, Math.min(1024, buffer.length)).toString("latin1");
  if (!headerSlice.includes("%PDF-")) return [];

  const objects = parseIndirectObjects(buffer);
  if (objects.size === 0) return [];

  const budget = { remainingBytes: MAX_TOTAL_INFLATE_BYTES };
  expandObjectStreams(objects, budget);

  const resolvedPages = collectPagesInOrder(objects);
  if (resolvedPages.length === 0) return [];

  const fontCache = new Map<number, PdfFontInfo>();
  const results: PdfExtractedPage[] = [];

  for (let idx = 0; idx < resolvedPages.length; idx += 1) {
    const page = resolvedPages[idx]!;
    const contentsRaw = page.dict.get("Contents");
    if (!contentsRaw) continue;

    const singleRef = parseIndirectRef(contentsRaw);
    const contentRefs = singleRef !== undefined ? [singleRef] : parseIndirectRefList(contentsRaw);
    const streamChunks: string[] = [];
    for (const ref of contentRefs) {
      const contentObj = objects.get(ref);
      if (!contentObj) continue;
      if (contentObj.streamData) {
        const decoded = decodeStream(contentObj, objects, budget);
        if (decoded) streamChunks.push(decoded.toString("latin1"));
      } else if (contentObj.body.startsWith("[")) {
        for (const nestedRef of parseIndirectRefList(contentObj.body)) {
          const nestedObj = objects.get(nestedRef);
          if (!nestedObj?.streamData) continue;
          const decoded = decodeStream(nestedObj, objects, budget);
          if (decoded) streamChunks.push(decoded.toString("latin1"));
        }
      }
    }

    if (streamChunks.length === 0) continue;

    const { fonts, xObjects } = loadResourcesFontsAndXObjects(
      page.dict.get("Resources") ?? page.inheritedResources,
      objects,
      fontCache,
      budget,
    );
    const lines = extractLinesFromContentStream(
      streamChunks.join("\n"),
      fonts,
      xObjects,
      objects,
      fontCache,
      budget,
      new Set(),
      0,
    );
    if (lines.length > 0) {
      results.push({ pageNumber: idx + 1, lines });
    }
  }

  return results;
}
