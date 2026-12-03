import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { OfficeSystemFontId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";

import * as OfficeFontService from "./OfficeFontService.ts";
import { readSfntFacesMetadata } from "./sfnt.ts";

const decodeFontId = Schema.decodeUnknownSync(OfficeSystemFontId);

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

function tagToUint32(tag: string): number {
  return (
    ((tag.charCodeAt(0) << 24) |
      (tag.charCodeAt(1) << 16) |
      (tag.charCodeAt(2) << 8) |
      tag.charCodeAt(3)) >>>
    0
  );
}

function makeFontBytes(input: {
  readonly familyEn: string;
  readonly familyZh: string;
  readonly weight: number;
  readonly italic?: boolean;
}): Uint8Array {
  const nameEntries = [
    { lang: 0x0409, nameId: 1, bytes: encodeUtf16Be(input.familyEn) },
    { lang: 0x0804, nameId: 1, bytes: encodeUtf16Be(input.familyZh) },
    {
      lang: 0x0409,
      nameId: 2,
      bytes: encodeUtf16Be(input.weight >= 700 ? "Bold" : input.italic ? "Italic" : "Regular"),
    },
  ];
  const stringStart = 6 + nameEntries.length * 12;
  const nameTable = new Uint8Array(
    stringStart + nameEntries.reduce((sum, entry) => sum + entry.bytes.byteLength, 0),
  );
  const nameView = new DataView(nameTable.buffer);
  nameView.setUint16(2, nameEntries.length, false);
  nameView.setUint16(4, stringStart, false);
  let strOff = 0;
  for (let i = 0; i < nameEntries.length; i += 1) {
    const entry = nameEntries[i]!;
    const pos = 6 + i * 12;
    nameView.setUint16(pos, 3, false);
    nameView.setUint16(pos + 2, 1, false);
    nameView.setUint16(pos + 4, entry.lang, false);
    nameView.setUint16(pos + 6, entry.nameId, false);
    nameView.setUint16(pos + 8, entry.bytes.byteLength, false);
    nameView.setUint16(pos + 10, strOff, false);
    nameTable.set(entry.bytes, stringStart + strOff);
    strOff += entry.bytes.byteLength;
  }

  const os2 = new Uint8Array(68);
  const os2View = new DataView(os2.buffer);
  os2View.setUint16(4, input.weight, false);
  os2View.setUint16(
    62,
    (input.weight >= 700 ? 0x0020 : 0x0040) | (input.italic ? 0x0001 : 0),
    false,
  );

  const head = new Uint8Array(54);
  new DataView(head.buffer).setUint32(12, 0x5f0f3cf5, false);

  const tables = [
    { tag: "OS/2", bytes: os2 },
    { tag: "cmap", bytes: new Uint8Array(16) },
    { tag: "glyf", bytes: new Uint8Array([1, 2, 3, 4]) },
    { tag: "head", bytes: head },
    { tag: "name", bytes: nameTable },
  ].toSorted((a, b) => tagToUint32(a.tag) - tagToUint32(b.tag));

  const headerSize = 12 + tables.length * 16;
  const totalSize = headerSize + tables.reduce((sum, t) => sum + pad4(t.bytes.byteLength), 0);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x00010000, false);
  view.setUint16(4, tables.length, false);
  let off = headerSize;
  for (let i = 0; i < tables.length; i += 1) {
    const t = tables[i]!;
    out.set(t.bytes, off);
    const rec = 12 + i * 16;
    view.setUint32(rec, tagToUint32(t.tag), false);
    view.setUint32(rec + 8, off, false);
    view.setUint32(rec + 12, t.bytes.byteLength, false);
    off += pad4(t.bytes.byteLength);
  }
  return out;
}

function makeTtcBytes(faces: ReadonlyArray<Uint8Array>): Uint8Array {
  const headerSize = 12 + faces.length * 4;
  const total = headerSize + faces.reduce((sum, face) => sum + pad4(face.byteLength), 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x74746366, false);
  view.setUint16(4, 1, false);
  view.setUint32(8, faces.length, false);
  let offset = headerSize;
  for (let i = 0; i < faces.length; i += 1) {
    const copy = new Uint8Array(faces[i]!);
    view.setUint32(12 + i * 4, offset, false);
    const faceView = new DataView(copy.buffer);
    const numTables = faceView.getUint16(4, false);
    for (let t = 0; t < numTables; t += 1) {
      const rec = 12 + t * 16;
      faceView.setUint32(rec + 8, faceView.getUint32(rec + 8, false) + offset, false);
    }
    out.set(copy, offset);
    offset += pad4(copy.byteLength);
  }
  return out;
}

describe("OfficeFontService", () => {
  it.effect(
    "indexes TTF and TTC fonts under allowed roots, unpacks TTC faces, and blocks symlink escapes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "office-fonts-" });
          const allowedRoot = path.join(tempRoot, "fonts");
          const outsideRoot = path.join(tempRoot, "outside");
          yield* fs.makeDirectory(path.join(allowedRoot, "Supplemental"), { recursive: true });
          yield* fs.makeDirectory(outsideRoot, { recursive: true });

          const zhongsongPath = path.join(allowedRoot, "Supplemental", "STZhongsong.ttf");
          const songtiTtcPath = path.join(allowedRoot, "Songti.ttc");
          const outsideFontPath = path.join(outsideRoot, "Secret.ttf");
          const escapedSymlinkPath = path.join(allowedRoot, "Escaped.ttf");

          yield* fs.writeFile(
            zhongsongPath,
            makeFontBytes({ familyEn: "STZhongsong", familyZh: "华文中宋", weight: 400 }),
          );
          yield* fs.writeFile(
            songtiTtcPath,
            makeTtcBytes([
              makeFontBytes({ familyEn: "Songti SC", familyZh: "宋体-简", weight: 400 }),
              makeFontBytes({ familyEn: "Songti SC", familyZh: "宋体-简", weight: 700 }),
            ]),
          );
          yield* fs.writeFile(
            outsideFontPath,
            makeFontBytes({ familyEn: "OutsideSecret", familyZh: "秘密字体", weight: 400 }),
          );
          yield* fs.symlink(outsideFontPath, escapedSymlinkPath);
          yield* fs.writeFileString(path.join(allowedRoot, "README.txt"), "not a font");

          const serviceLayer = OfficeFontService.layer.pipe(
            Layer.provide(Layer.succeed(OfficeFontService.OfficeFontRoots, [allowedRoot])),
          );

          const result = yield* Effect.gen(function* () {
            const service = yield* OfficeFontService.OfficeFontService;
            const listed = yield* service.listFaces;
            const zhongsong = listed.faces.find((face) => face.family === "STZhongsong");
            const songtiBold = listed.faces.find(
              (face) => face.family === "Songti SC" && face.weight === 700,
            );
            const zhongsongAsset = zhongsong
              ? yield* service.resolveFontAsset(zhongsong.fontId)
              : null;
            const songtiBoldAsset = songtiBold
              ? yield* service.resolveFontAsset(songtiBold.fontId)
              : null;
            const missingAsset = yield* service.resolveFontAsset(decodeFontId("0".repeat(24)));
            return { listed, zhongsong, songtiBold, zhongsongAsset, songtiBoldAsset, missingAsset };
          }).pipe(Effect.provide(serviceLayer));

          // Escaped symlink outside root and non-font files must never appear.
          expect(result.listed.faces.map((face) => face.family)).not.toContain("OutsideSecret");
          expect(result.listed.faces).toHaveLength(3);

          expect(result.zhongsong?.names).toContain("华文中宋");
          expect(result.zhongsongAsset).toEqual({
            kind: "file",
            path: yield* fs.realPath(zhongsongPath),
            mimeType: "font/ttf",
          });

          expect(result.songtiBoldAsset?.kind).toBe("bytes");
          if (result.songtiBoldAsset?.kind === "bytes") {
            const bytes = result.songtiBoldAsset.bytes;
            const unpackedFaces = yield* readSfntFacesMetadata(
              (offset, length) =>
                Effect.succeed(bytes.subarray(offset, Math.min(bytes.byteLength, offset + length))),
              bytes.byteLength,
            );
            expect(unpackedFaces).toEqual([
              {
                faceIndex: 0,
                family: "Songti SC",
                names: ["Songti SC", "宋体-简"],
                weight: 700,
                italic: false,
                format: "ttf",
                isCollection: false,
              },
            ]);
          }

          expect(result.missingAsset).toBeNull();
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
