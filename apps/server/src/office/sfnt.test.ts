import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { extractSfntFaceFromTtc, readSfntFacesMetadata } from "./sfnt.ts";

function pad4(length: number): number {
  return (length + 3) & ~3;
}

function encodeUtf16Be(value: string): Uint8Array {
  const out = new Uint8Array(value.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < value.length; i += 1) {
    view.setUint16(i * 2, value.charCodeAt(i), false);
  }
  return out;
}

function buildNameTable(
  records: ReadonlyArray<{
    readonly platformId: number;
    readonly encodingId: number;
    readonly languageId: number;
    readonly nameId: number;
    readonly bytes: Uint8Array;
  }>,
): Uint8Array {
  const stringStorageOffset = 6 + records.length * 12;
  const totalStrings = records.reduce((sum, item) => sum + item.bytes.byteLength, 0);
  const table = new Uint8Array(stringStorageOffset + totalStrings);
  const view = new DataView(table.buffer);
  view.setUint16(0, 0, false); // format 0
  view.setUint16(2, records.length, false);
  view.setUint16(4, stringStorageOffset, false);

  let strOffset = 0;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    const pos = 6 + i * 12;
    view.setUint16(pos, rec.platformId, false);
    view.setUint16(pos + 2, rec.encodingId, false);
    view.setUint16(pos + 4, rec.languageId, false);
    view.setUint16(pos + 6, rec.nameId, false);
    view.setUint16(pos + 8, rec.bytes.byteLength, false);
    view.setUint16(pos + 10, strOffset, false);
    table.set(rec.bytes, stringStorageOffset + strOffset);
    strOffset += rec.bytes.byteLength;
  }
  return table;
}

function buildOs2Table(weight: number, fsSelection: number): Uint8Array {
  const table = new Uint8Array(68);
  const view = new DataView(table.buffer);
  view.setUint16(4, weight, false);
  view.setUint16(62, fsSelection, false);
  return table;
}

function buildHeadTable(macStyle = 0): Uint8Array {
  const table = new Uint8Array(54);
  const view = new DataView(table.buffer);
  view.setUint32(0, 0x00010000, false);
  view.setUint32(12, 0x5f0f3cf5, false); // magicNumber
  view.setUint16(44, macStyle, false);
  return table;
}

function tagToUint32(tag: string): number {
  return (
    ((tag.charCodeAt(0) << 24) |
      (tag.charCodeAt(1) << 16) |
      (tag.charCodeAt(2) << 8) |
      tag.charCodeAt(3)) >>>
    0
  );
}

function buildSyntheticSfnt(input: {
  readonly sfntVersion?: number;
  readonly familyEn: string;
  readonly familyZh?: string;
  readonly subfamily?: string;
  readonly postScriptName?: string;
  readonly weight?: number;
  readonly fsSelection?: number;
  readonly omitOutline?: boolean;
}): Uint8Array {
  const nameRecords: Array<{
    readonly platformId: number;
    readonly encodingId: number;
    readonly languageId: number;
    readonly nameId: number;
    readonly bytes: Uint8Array;
  }> = [
    {
      platformId: 3,
      encodingId: 1,
      languageId: 0x0409,
      nameId: 1,
      bytes: encodeUtf16Be(input.familyEn),
    },
    {
      platformId: 3,
      encodingId: 1,
      languageId: 0x0409,
      nameId: 2,
      bytes: encodeUtf16Be(input.subfamily ?? "Regular"),
    },
  ];
  if (input.familyZh) {
    nameRecords.push({
      platformId: 3,
      encodingId: 1,
      languageId: 0x0804,
      nameId: 1,
      bytes: encodeUtf16Be(input.familyZh),
    });
  }
  if (input.postScriptName) {
    nameRecords.push({
      platformId: 3,
      encodingId: 1,
      languageId: 0x0409,
      nameId: 6,
      bytes: encodeUtf16Be(input.postScriptName),
    });
  }

  const version = input.sfntVersion ?? 0x00010000;
  const outlineTag = version === 0x4f54544f ? "CFF " : "glyf";
  const tables: Array<{ readonly tag: string; readonly bytes: Uint8Array }> = [
    { tag: "OS/2", bytes: buildOs2Table(input.weight ?? 400, input.fsSelection ?? 0x0040) },
    { tag: "cmap", bytes: new Uint8Array(16) },
    { tag: "head", bytes: buildHeadTable() },
    { tag: "name", bytes: buildNameTable(nameRecords) },
    ...(input.omitOutline ? [] : [{ tag: outlineTag, bytes: new Uint8Array([1, 2, 3, 4]) }]),
  ].toSorted((a, b) => tagToUint32(a.tag) - tagToUint32(b.tag));

  const headerSize = 12 + tables.length * 16;
  const totalSize = headerSize + tables.reduce((sum, item) => sum + pad4(item.bytes.byteLength), 0);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, version, false);
  view.setUint16(4, tables.length, false);

  let writeOffset = headerSize;
  for (let i = 0; i < tables.length; i += 1) {
    const table = tables[i]!;
    out.set(table.bytes, writeOffset);
    const recOffset = 12 + i * 16;
    view.setUint32(recOffset, tagToUint32(table.tag), false);
    view.setUint32(recOffset + 4, 0, false);
    view.setUint32(recOffset + 8, writeOffset, false);
    view.setUint32(recOffset + 12, table.bytes.byteLength, false);
    writeOffset += pad4(table.bytes.byteLength);
  }
  return out;
}

function buildSyntheticTtc(faces: ReadonlyArray<Uint8Array>): Uint8Array {
  const ttcHeaderSize = 12 + faces.length * 4;
  const totalSize = ttcHeaderSize + faces.reduce((sum, face) => sum + pad4(face.byteLength), 0);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x74746366, false); // 'ttcf'
  view.setUint16(4, 1, false);
  view.setUint16(6, 0, false);
  view.setUint32(8, faces.length, false);

  let faceOffset = ttcHeaderSize;
  for (let i = 0; i < faces.length; i += 1) {
    const face = faces[i]!;
    view.setUint32(12 + i * 4, faceOffset, false);
    const faceCopy = new Uint8Array(face);
    const faceView = new DataView(faceCopy.buffer);
    const numTables = faceView.getUint16(4, false);
    for (let t = 0; t < numTables; t += 1) {
      const recOff = 12 + t * 16;
      const oldOff = faceView.getUint32(recOff + 8, false);
      faceView.setUint32(recOff + 8, oldOff + faceOffset, false);
    }
    out.set(faceCopy, faceOffset);
    faceOffset += pad4(face.byteLength);
  }
  return out;
}

function readFromBuffer(bytes: Uint8Array) {
  return (offset: number, length: number) =>
    Effect.succeed(bytes.subarray(offset, Math.min(bytes.byteLength, offset + length)));
}

describe("sfnt metadata parser and TTC unpacker", () => {
  it.effect("parses English and localized Chinese names, weight, and italic flags", () =>
    Effect.gen(function* () {
      const font = buildSyntheticSfnt({
        familyEn: "STZhongsong",
        familyZh: "华文中宋",
        postScriptName: "STZhongsong",
        weight: 400,
      });
      const faces = yield* readSfntFacesMetadata(readFromBuffer(font), font.byteLength);
      expect(faces).toEqual([
        {
          faceIndex: 0,
          family: "STZhongsong",
          names: ["STZhongsong", "华文中宋"],
          weight: 400,
          italic: false,
          format: "ttf",
          isCollection: false,
        },
      ]);
    }),
  );

  it.effect("reads multiple faces from a TTC and unpacks individual standalone SFNT faces", () =>
    Effect.gen(function* () {
      const regular = buildSyntheticSfnt({
        sfntVersion: 0x74727565, // Apple 'true'
        familyEn: "Songti SC",
        familyZh: "宋体-简",
        subfamily: "Regular",
        weight: 400,
        fsSelection: 0x0040,
      });
      const bold = buildSyntheticSfnt({
        sfntVersion: 0x4f54544f, // CFF 'OTTO'
        familyEn: "Songti SC",
        familyZh: "宋体-简",
        subfamily: "Bold",
        weight: 700,
        fsSelection: 0x0020,
      });
      const ttc = buildSyntheticTtc([regular, bold]);

      const faces = yield* readSfntFacesMetadata(readFromBuffer(ttc), ttc.byteLength);
      expect(faces).toHaveLength(2);
      expect(faces[0]).toMatchObject({
        faceIndex: 0,
        family: "Songti SC",
        weight: 400,
        italic: false,
        format: "ttf",
        isCollection: true,
      });
      expect(faces[0]?.names).toContain("宋体-简");
      expect(faces[1]).toMatchObject({
        faceIndex: 1,
        family: "Songti SC",
        weight: 700,
        italic: false,
        format: "otf",
        isCollection: true,
      });

      const unpackedRegular = extractSfntFaceFromTtc(ttc, 0);
      const unpackedBold = extractSfntFaceFromTtc(ttc, 1);
      expect(unpackedRegular).not.toBeNull();
      expect(unpackedBold).not.toBeNull();

      // Apple 'true' normalizes to standard 0x00010000 for cross-engine OTS/skrifa compatibility.
      const regularView = new DataView(
        unpackedRegular!.buffer,
        unpackedRegular!.byteOffset,
        unpackedRegular!.byteLength,
      );
      expect(regularView.getUint32(0, false)).toBe(0x00010000);

      // Re-parsing unpacked standalone buffers preserves face metadata cleanly.
      const reparsedBold = yield* readSfntFacesMetadata(
        readFromBuffer(unpackedBold!),
        unpackedBold!.byteLength,
      );
      expect(reparsedBold).toEqual([
        {
          faceIndex: 0,
          family: "Songti SC",
          names: ["Songti SC", "宋体-简"],
          weight: 700,
          italic: false,
          format: "otf",
          isCollection: false,
        },
      ]);
    }),
  );

  it.effect("ignores bitmap-only or corrupted font buffers", () =>
    Effect.gen(function* () {
      const bitmapOnly = buildSyntheticSfnt({
        familyEn: "ColorEmoji",
        omitOutline: true,
      });
      expect(
        yield* readSfntFacesMetadata(readFromBuffer(bitmapOnly), bitmapOnly.byteLength),
      ).toEqual([]);

      const garbage = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99]);
      expect(yield* readSfntFacesMetadata(readFromBuffer(garbage), garbage.byteLength)).toEqual([]);
      expect(extractSfntFaceFromTtc(garbage, 0)).toBeNull();
    }),
  );
});
