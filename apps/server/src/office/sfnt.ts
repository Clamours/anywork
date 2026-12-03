import type { OfficeSystemFontFormat } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

const SFNT_TRUETYPE_VERSION = 0x00010000;
const SFNT_APPLE_TRUETYPE_VERSION = 0x74727565; // 'true'
const SFNT_CFF_VERSION = 0x4f54544f; // 'OTTO'
const TTC_MAGIC = 0x74746366; // 'ttcf'

const TAG_CMAP = 0x636d6170; // 'cmap'
const TAG_GLYF = 0x676c7966; // 'glyf'
const TAG_CFF = 0x43464620; // 'CFF '
const TAG_CFF2 = 0x43464632; // 'CFF2'
const TAG_HEAD = 0x68656164; // 'head'
const TAG_NAME = 0x6e616d65; // 'name'
const TAG_OS2 = 0x4f532f32; // 'OS/2'

const MAX_TTC_FACES = 128;
const MAX_TABLE_COUNT = 256;
const MAX_NAME_TABLE_BYTES = 512 * 1024;
const MAX_NAME_ENTRIES_PER_FACE = 32;
const MAX_NAME_LENGTH = 256;

export const MAX_FONT_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_FONT_FACE_BYTES = 32 * 1024 * 1024;

export interface SfntFaceMetadata {
  readonly faceIndex: number;
  readonly family: string;
  readonly names: ReadonlyArray<string>;
  readonly weight: number;
  readonly italic: boolean;
  readonly format: OfficeSystemFontFormat;
  readonly isCollection: boolean;
}

interface TableRecord {
  readonly tag: number;
  readonly checkSum: number;
  readonly offset: number;
  readonly length: number;
}

interface DecodedNameRecord {
  readonly platformId: number;
  readonly encodingId: number;
  readonly languageId: number;
  readonly nameId: number;
  readonly value: string;
}

const utf16BeDecoder = new TextDecoder("utf-16be");
const macRomanDecoder = createOptionalDecoder("macintosh");
const gb18030Decoder = createOptionalDecoder("gb18030");
const big5Decoder = createOptionalDecoder("big5");
const shiftJisDecoder = createOptionalDecoder("shift_jis");
const latin1Decoder = new TextDecoder("latin1");

function createOptionalDecoder(encoding: string) {
  try {
    return new TextDecoder(encoding);
  } catch {
    return null;
  }
}

function asDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function pad4(length: number): number {
  return (length + 3) & ~3;
}

function formatFromSfntVersion(version: number): OfficeSystemFontFormat | null {
  if (version === SFNT_TRUETYPE_VERSION || version === SFNT_APPLE_TRUETYPE_VERSION) {
    return "ttf";
  }
  if (version === SFNT_CFF_VERSION) {
    return "otf";
  }
  return null;
}

function sanitizeFontName(raw: string): string | null {
  const cleaned = raw
    .replaceAll("\0", "")
    .replace(/[\u0001-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0 || cleaned.length > MAX_NAME_LENGTH) {
    return null;
  }
  return cleaned;
}

function decodeNameBytes(platformId: number, encodingId: number, bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return null;
  try {
    if (
      platformId === 0 ||
      (platformId === 3 && (encodingId === 0 || encodingId === 1 || encodingId === 10))
    ) {
      // UTF-16BE requires an even byte length.
      if (bytes.byteLength < 2 || bytes.byteLength % 2 !== 0) return null;
      return sanitizeFontName(utf16BeDecoder.decode(bytes));
    }
    if (platformId === 1) {
      if (encodingId === 0) {
        return sanitizeFontName((macRomanDecoder ?? latin1Decoder).decode(bytes));
      }
      if (encodingId === 25 && gb18030Decoder) {
        return sanitizeFontName(gb18030Decoder.decode(bytes));
      }
      if (encodingId === 2 && big5Decoder) {
        return sanitizeFontName(big5Decoder.decode(bytes));
      }
      if (encodingId === 1 && shiftJisDecoder) {
        return sanitizeFontName(shiftJisDecoder.decode(bytes));
      }
    }
  } catch {
    return null;
  }
  return null;
}

function parseNameTable(bytes: Uint8Array): ReadonlyArray<DecodedNameRecord> {
  if (bytes.byteLength < 6) return [];
  const view = asDataView(bytes);
  const count = view.getUint16(2, false);
  const stringOffset = view.getUint16(4, false);
  if (stringOffset > bytes.byteLength) return [];

  const maxRecords = Math.min(count, Math.floor((bytes.byteLength - 6) / 12));
  const records: DecodedNameRecord[] = [];
  for (let i = 0; i < maxRecords; i += 1) {
    const recOffset = 6 + i * 12;
    const platformId = view.getUint16(recOffset, false);
    const encodingId = view.getUint16(recOffset + 2, false);
    const languageId = view.getUint16(recOffset + 4, false);
    const nameId = view.getUint16(recOffset + 6, false);
    if (
      nameId !== 1 &&
      nameId !== 2 &&
      nameId !== 4 &&
      nameId !== 6 &&
      nameId !== 16 &&
      nameId !== 17
    ) {
      continue;
    }
    const length = view.getUint16(recOffset + 8, false);
    const offset = view.getUint16(recOffset + 10, false);
    const start = stringOffset + offset;
    const end = start + length;
    if (length === 0 || end > bytes.byteLength) continue;
    const value = decodeNameBytes(platformId, encodingId, bytes.subarray(start, end));
    if (value !== null) {
      records.push({ platformId, encodingId, languageId, nameId, value });
    }
  }
  return records;
}

function isEnglishNameRecord(record: DecodedNameRecord): boolean {
  return (
    (record.platformId === 3 && record.languageId === 0x0409) ||
    (record.platformId === 1 && record.languageId === 0) ||
    (record.platformId === 0 && /^[\u0020-\u007e]+$/.test(record.value))
  );
}

function pickPrimaryFamily(records: ReadonlyArray<DecodedNameRecord>): string | null {
  const preferredOrder: ReadonlyArray<(record: DecodedNameRecord) => boolean> = [
    (record) => record.nameId === 16 && isEnglishNameRecord(record),
    (record) => record.nameId === 1 && isEnglishNameRecord(record),
    (record) => record.nameId === 16,
    (record) => record.nameId === 1,
    (record) => record.nameId === 4 && isEnglishNameRecord(record),
    (record) => record.nameId === 4,
    (record) => record.nameId === 6,
  ];
  for (const predicate of preferredOrder) {
    const match = records.find(predicate);
    if (match) return match.value;
  }
  return null;
}

function collectFaceNames(
  family: string,
  records: ReadonlyArray<DecodedNameRecord>,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const names: string[] = [];
  const push = (value: string) => {
    const key = value.toLowerCase();
    if (seen.has(key) || names.length >= MAX_NAME_ENTRIES_PER_FACE) return;
    seen.add(key);
    names.push(value);
  };
  push(family);
  for (const targetNameId of [16, 1, 4, 6]) {
    for (const record of records) {
      if (record.nameId === targetNameId) {
        push(record.value);
      }
    }
  }
  return names;
}

function inferStyleFromSubfamily(records: ReadonlyArray<DecodedNameRecord>): {
  readonly weight: number | undefined;
  readonly italic: boolean;
} {
  const subfamilies = records
    .filter((record) => record.nameId === 17 || record.nameId === 2)
    .map((record) => record.value.toLowerCase());
  const combined = subfamilies.join(" ");
  const italic = /\b(?:italic|oblique|slanted)\b/.test(combined);
  if (/\b(?:black|heavy)\b/.test(combined)) return { weight: 900, italic };
  if (/\b(?:extrabold|ultrabold)\b/.test(combined)) return { weight: 800, italic };
  if (/\bbold\b/.test(combined)) return { weight: 700, italic };
  if (/\b(?:semibold|demibold|demi)\b/.test(combined)) return { weight: 600, italic };
  if (/\bmedium\b/.test(combined)) return { weight: 500, italic };
  if (/\b(?:extralight|ultralight)\b/.test(combined)) return { weight: 200, italic };
  if (/\blight\b/.test(combined)) return { weight: 300, italic };
  if (/\bthin\b/.test(combined)) return { weight: 100, italic };
  return { weight: undefined, italic };
}

function parseWeightAndItalic(input: {
  readonly os2Bytes: Uint8Array | null;
  readonly headBytes: Uint8Array | null;
  readonly nameRecords: ReadonlyArray<DecodedNameRecord>;
}): { readonly weight: number; readonly italic: boolean } {
  const subfamilyHint = inferStyleFromSubfamily(input.nameRecords);
  let weight: number | undefined;
  let italic = false;

  if (input.os2Bytes && input.os2Bytes.byteLength >= 64) {
    const view = asDataView(input.os2Bytes);
    const rawWeight = view.getUint16(4, false);
    const fsSelection = view.getUint16(62, false);
    if (rawWeight >= 100 && rawWeight <= 1000) {
      weight = rawWeight;
    } else if (rawWeight >= 1 && rawWeight <= 10) {
      // Some legacy fonts store 1..9 instead of 100..900.
      weight = rawWeight * 100;
    }
    if ((fsSelection & 0x0020) !== 0 && (weight === undefined || weight === 400)) {
      weight = 700;
    }
    italic = (fsSelection & 0x0001) !== 0 || (fsSelection & 0x0200) !== 0;
  } else if (input.headBytes && input.headBytes.byteLength >= 46) {
    const view = asDataView(input.headBytes);
    const macStyle = view.getUint16(44, false);
    if ((macStyle & 0x0001) !== 0) {
      weight = 700;
    }
    italic = (macStyle & 0x0002) !== 0;
  }

  if (weight === undefined) {
    weight = subfamilyHint.weight ?? 400;
  } else if (weight === 400 && subfamilyHint.weight !== undefined && subfamilyHint.weight !== 400) {
    // Some CJK faces keep OS/2 usWeightClass=400 while advertising Bold/Semibold/Light in subfamily.
    weight = subfamilyHint.weight;
  }
  if (!italic && subfamilyHint.italic) {
    italic = true;
  }

  return {
    weight: Math.min(1000, Math.max(100, Math.round(weight))),
    italic,
  };
}

function parseFaceTableDirectory(
  directoryBytes: Uint8Array,
  fileSize: number,
): {
  readonly sfntVersion: number;
  readonly format: OfficeSystemFontFormat;
  readonly tables: ReadonlyArray<TableRecord>;
  readonly unpackedByteLength: number;
} | null {
  if (directoryBytes.byteLength < 12) return null;
  const view = asDataView(directoryBytes);
  const sfntVersion = view.getUint32(0, false);
  const format = formatFromSfntVersion(sfntVersion);
  if (!format) return null;

  const numTables = view.getUint16(4, false);
  if (numTables === 0 || numTables > MAX_TABLE_COUNT) return null;
  const requiredBytes = 12 + numTables * 16;
  if (directoryBytes.byteLength < requiredBytes) return null;

  const tables: TableRecord[] = [];
  let hasCmap = false;
  let hasVectorOutline = false;
  let unpackedByteLength = requiredBytes;

  for (let i = 0; i < numTables; i += 1) {
    const recOffset = 12 + i * 16;
    const tag = view.getUint32(recOffset, false);
    const checkSum = view.getUint32(recOffset + 4, false);
    const offset = view.getUint32(recOffset + 8, false);
    const length = view.getUint32(recOffset + 12, false);
    if (offset + length > fileSize) return null;
    if (tag === TAG_CMAP) hasCmap = true;
    if (tag === TAG_GLYF || tag === TAG_CFF || tag === TAG_CFF2) hasVectorOutline = true;
    unpackedByteLength += pad4(length);
    tables.push({ tag, checkSum, offset, length });
  }

  if (!hasCmap || !hasVectorOutline) return null;
  if (unpackedByteLength > MAX_FONT_FACE_BYTES) return null;

  return { sfntVersion, format, tables, unpackedByteLength };
}

/**
 * Inspects SFNT/TTC font metadata using bounded header/table reads so large CJK collections
 * never need to be buffered in full during directory indexing.
 */
export const readSfntFacesMetadata =
  /* Called per font file inside OfficeFontService.listFaces, which owns the outer span. */
  Effect.fnUntraced(function* <E, R>(
    readRange: (offset: number, length: number) => Effect.Effect<Uint8Array, E, R>,
    fileSize: number,
  ): Effect.fn.Return<ReadonlyArray<SfntFaceMetadata>, E, R> {
    if (fileSize < 12 || fileSize > MAX_FONT_FILE_BYTES) {
      return [];
    }

    const headProbe = yield* readRange(0, Math.min(12, fileSize));
    if (headProbe.byteLength < 12) return [];
    const headView = asDataView(headProbe);
    const magic = headView.getUint32(0, false);

    let isCollection = false;
    let faceOffsets: number[];
    if (magic === TTC_MAGIC) {
      isCollection = true;
      const numFonts = headView.getUint32(8, false);
      if (numFonts === 0 || numFonts > MAX_TTC_FACES) return [];
      const offsetsTableLen = numFonts * 4;
      if (12 + offsetsTableLen > fileSize) return [];
      const offsetsBytes = yield* readRange(12, offsetsTableLen);
      if (offsetsBytes.byteLength < offsetsTableLen) return [];
      const offsetsView = asDataView(offsetsBytes);
      faceOffsets = [];
      for (let i = 0; i < numFonts; i += 1) {
        const offset = offsetsView.getUint32(i * 4, false);
        if (offset + 12 <= fileSize) {
          faceOffsets.push(offset);
        }
      }
    } else if (formatFromSfntVersion(magic) !== null) {
      faceOffsets = [0];
    } else {
      return [];
    }

    const faces: SfntFaceMetadata[] = [];
    for (let faceIndex = 0; faceIndex < faceOffsets.length; faceIndex += 1) {
      const faceOffset = faceOffsets[faceIndex];
      if (faceOffset === undefined || faceOffset + 12 > fileSize) continue;

      const sfntHeader = yield* readRange(faceOffset, 12);
      if (sfntHeader.byteLength < 12) continue;
      const sfntHeaderView = asDataView(sfntHeader);
      const numTables = sfntHeaderView.getUint16(4, false);
      if (numTables === 0 || numTables > MAX_TABLE_COUNT) continue;
      const directoryLen = 12 + numTables * 16;
      if (faceOffset + directoryLen > fileSize) continue;

      const directoryBytes = yield* readRange(faceOffset, directoryLen);
      const directory = parseFaceTableDirectory(directoryBytes, fileSize);
      if (!directory) continue;

      const nameTable = directory.tables.find((table) => table.tag === TAG_NAME);
      if (!nameTable || nameTable.length === 0 || nameTable.length > MAX_NAME_TABLE_BYTES) {
        continue;
      }
      const nameBytes = yield* readRange(nameTable.offset, nameTable.length);
      const nameRecords = parseNameTable(nameBytes);
      const family = pickPrimaryFamily(nameRecords);
      if (!family) continue;

      const os2Table = directory.tables.find((table) => table.tag === TAG_OS2);
      const os2Bytes =
        os2Table && os2Table.length >= 64
          ? yield* readRange(os2Table.offset, Math.min(os2Table.length, 68))
          : null;

      const headTable = directory.tables.find((table) => table.tag === TAG_HEAD);
      const headBytes =
        headTable && headTable.length >= 46
          ? yield* readRange(headTable.offset, Math.min(headTable.length, 54))
          : null;

      const { weight, italic } = parseWeightAndItalic({ os2Bytes, headBytes, nameRecords });
      faces.push({
        faceIndex,
        family,
        names: collectFaceNames(family, nameRecords),
        weight,
        italic,
        format: directory.format,
        isCollection,
      });
    }

    return faces;
  });

function computeSfntChecksum(bytes: Uint8Array): number {
  const view = asDataView(bytes);
  let sum = 0;
  const fullWords = Math.floor(bytes.byteLength / 4) * 4;
  for (let offset = 0; offset < fullWords; offset += 4) {
    sum = (sum + view.getUint32(offset, false)) >>> 0;
  }
  const remainder = bytes.byteLength - fullWords;
  if (remainder > 0) {
    let tail = 0;
    for (let i = 0; i < remainder; i += 1) {
      tail |= (bytes[fullWords + i] ?? 0) << (24 - i * 8);
    }
    sum = (sum + (tail >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

/**
 * Unpacks one face from a TrueType/OpenType Collection (`.ttc`) into a standalone SFNT `.ttf`/`.otf`
 * buffer with valid table directory ordering, 4-byte alignment, and `head.checkSumAdjustment`.
 */
export function extractSfntFaceFromTtc(ttcBytes: Uint8Array, faceIndex: number): Uint8Array | null {
  if (!Number.isInteger(faceIndex) || faceIndex < 0 || ttcBytes.byteLength < 16) {
    return null;
  }
  const ttcView = asDataView(ttcBytes);
  if (ttcView.getUint32(0, false) !== TTC_MAGIC) return null;
  const numFonts = ttcView.getUint32(8, false);
  if (faceIndex >= numFonts || numFonts > MAX_TTC_FACES) return null;
  const offsetEntryPos = 12 + faceIndex * 4;
  if (offsetEntryPos + 4 > ttcBytes.byteLength) return null;

  const faceOffset = ttcView.getUint32(offsetEntryPos, false);
  if (faceOffset + 12 > ttcBytes.byteLength) return null;
  const numTables = ttcView.getUint16(faceOffset + 4, false);
  if (numTables === 0 || numTables > MAX_TABLE_COUNT) return null;
  const directoryLen = 12 + numTables * 16;
  if (faceOffset + directoryLen > ttcBytes.byteLength) return null;

  const directory = parseFaceTableDirectory(
    ttcBytes.subarray(faceOffset, faceOffset + directoryLen),
    ttcBytes.byteLength,
  );
  if (!directory) return null;

  // OpenType requires table records sorted by ascending 4-byte unsigned tag.
  const sortedTables = [...directory.tables].toSorted((left, right) => left.tag - right.tag);
  const output = new Uint8Array(directory.unpackedByteLength);
  const outView = asDataView(output);

  // Normalize Apple 'true' header to standard 0x00010000 so OTS / DirectWrite / skrifa all accept it.
  const normalizedVersion =
    directory.sfntVersion === SFNT_APPLE_TRUETYPE_VERSION
      ? SFNT_TRUETYPE_VERSION
      : directory.sfntVersion;
  const entrySelector = Math.floor(Math.log2(sortedTables.length));
  const searchRange = (1 << entrySelector) * 16;
  const rangeShift = sortedTables.length * 16 - searchRange;

  outView.setUint32(0, normalizedVersion, false);
  outView.setUint16(4, sortedTables.length, false);
  outView.setUint16(6, searchRange, false);
  outView.setUint16(8, entrySelector, false);
  outView.setUint16(10, rangeShift, false);

  let writeOffset = 12 + sortedTables.length * 16;
  let headTableWriteOffset: number | null = null;
  let headTableLength = 0;

  for (let i = 0; i < sortedTables.length; i += 1) {
    const table = sortedTables[i]!;
    const tableSlice = ttcBytes.subarray(table.offset, table.offset + table.length);
    output.set(tableSlice, writeOffset);

    let tableChecksum = table.checkSum;
    if (table.tag === TAG_HEAD && table.length >= 12) {
      headTableWriteOffset = writeOffset;
      headTableLength = table.length;
      // Zero checkSumAdjustment before hashing `head` and the whole font.
      outView.setUint32(writeOffset + 8, 0, false);
      tableChecksum = computeSfntChecksum(output.subarray(writeOffset, writeOffset + table.length));
    }

    const recOffset = 12 + i * 16;
    outView.setUint32(recOffset, table.tag, false);
    outView.setUint32(recOffset + 4, tableChecksum, false);
    outView.setUint32(recOffset + 8, writeOffset, false);
    outView.setUint32(recOffset + 12, table.length, false);

    writeOffset += pad4(table.length);
  }

  if (headTableWriteOffset !== null && headTableLength >= 12) {
    const wholeChecksum = computeSfntChecksum(output);
    const checkSumAdjustment = (0xb1b0afba - wholeChecksum) >>> 0;
    outView.setUint32(headTableWriteOffset + 8, checkSumAdjustment, false);
  }

  return output;
}
