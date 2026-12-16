// @effect-diagnostics nodeBuiltinImport:off -- Archive security tests write synthetic ZIP fixtures and verify disk extraction.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { DATA_MIGRATION_SCHEMA_VERSION, type MigrationManifest } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Yazl from "yazl";

import {
  extractVerifiedMigrationArchive,
  inspectMigrationArchive,
  readArchiveEntryBytes,
  writeMigrationArchive,
} from "./MigrationArchive.ts";

function makeManifest(
  files: MigrationManifest["files"],
  overrides?: Partial<MigrationManifest>,
): MigrationManifest {
  return {
    schemaVersion: DATA_MIGRATION_SCHEMA_VERSION,
    createdAt: "2026-12-15T00:00:00.000Z",
    appVersion: "1.0.0",
    databaseMigrationHead: 110,
    source: {
      platform: "darwin",
      arch: "arm64",
      baseDir: "/source/.t3",
      stateDir: "/source/.t3/userdata",
      environmentId: "env-source",
    },
    contents: {
      database: { included: true, bytes: 10, fileCount: 1 },
      attachments: { included: false, bytes: 0, fileCount: 0 },
      managedWorkspaces: { included: false, bytes: 0, fileCount: 0 },
      plugins: { included: false, bytes: 0, fileCount: 0 },
      bots: { included: false, bytes: 0, fileCount: 0 },
      credentials: { included: false, bytes: 0, fileCount: 0 },
    },
    repositories: [],
    files,
    ...overrides,
  };
}

/**
 * Builds a minimal uncompressed ZIP archive from raw entries so tests can craft
 * Zip Slip paths, duplicate entries, and Unix symlink external file attributes.
 */
function buildRawZip(
  entries: ReadonlyArray<{
    readonly name: string;
    readonly data: Buffer;
    readonly externalFileAttributes?: number;
  }>,
): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of buf) {
      crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(entry.data.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, entry.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    // Version made by: Unix (3 << 8) | 20 so externalFileAttributes Unix mode bits are honored.
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(entry.data.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((entry.externalFileAttributes ?? 0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + entry.data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

describe("MigrationArchive", () => {
  it.effect("round-trips files and buffers through yazl write and yauzl verified extraction", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "migration-archive-" });
        const sourceFile = NodePath.join(dir, "input.txt");
        yield* Effect.promise(() => NodeFSP.writeFile(sourceFile, "hello from disk", "utf8"));
        const archivePath = NodePath.join(dir, "backup.anywork-backup");

        const written = yield* writeMigrationArchive({
          outputPath: archivePath,
          entries: [
            { kind: "file", archivePath: "config/note.txt", sourcePath: sourceFile },
            {
              kind: "buffer",
              archivePath: "config/settings.json",
              bytes: Buffer.from('{"theme":"dark"}', "utf8"),
            },
          ],
          buildManifest: (files) => makeManifest(files),
        });

        expect(written.bytes).toBeGreaterThan(0);
        expect(written.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(written.manifest.files.map((f) => f.path)).toEqual([
          "config/note.txt",
          "config/settings.json",
        ]);

        const inspected = yield* inspectMigrationArchive(archivePath);
        expect(inspected.manifest).toEqual(written.manifest);
        expect(inspected.entryCount).toBe(3);

        const settingsBytes = yield* readArchiveEntryBytes(archivePath, "config/settings.json");
        expect(Option.isSome(settingsBytes)).toBe(true);
        if (Option.isSome(settingsBytes)) {
          expect(Buffer.from(settingsBytes.value).toString("utf8")).toBe('{"theme":"dark"}');
        }

        const extractDir = NodePath.join(dir, "extracted");
        yield* extractVerifiedMigrationArchive({
          archivePath,
          destinationDir: extractDir,
        });
        expect(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(extractDir, "config/note.txt"), "utf8"),
          ),
        ).toBe("hello from disk");
        expect(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(extractDir, "config/settings.json"), "utf8"),
          ),
        ).toBe('{"theme":"dark"}');
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects Zip Slip, absolute paths, backslash traversal, duplicates, and Unix symlinks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "migration-archive-bad-" });

          const cases: ReadonlyArray<{
            readonly name: string;
            readonly entries: ReadonlyArray<{
              readonly name: string;
              readonly data: Buffer;
              readonly externalFileAttributes?: number;
            }>;
          }> = [
            {
              name: "zip-slip.zip",
              entries: [
                { name: "../escape.txt", data: Buffer.from("pwn") },
                {
                  name: "manifest.json",
                  data: Buffer.from(JSON.stringify(makeManifest([])), "utf8"),
                },
              ],
            },
            {
              name: "abs-path.zip",
              entries: [
                { name: "/etc/passwd", data: Buffer.from("root") },
                {
                  name: "manifest.json",
                  data: Buffer.from(JSON.stringify(makeManifest([])), "utf8"),
                },
              ],
            },
            {
              name: "backslash.zip",
              entries: [
                { name: "config\\..\\escape.txt", data: Buffer.from("pwn") },
                {
                  name: "manifest.json",
                  data: Buffer.from(JSON.stringify(makeManifest([])), "utf8"),
                },
              ],
            },
            {
              name: "duplicate.zip",
              entries: [
                { name: "config/a.txt", data: Buffer.from("one") },
                { name: "config/a.txt", data: Buffer.from("two") },
                {
                  name: "manifest.json",
                  data: Buffer.from(JSON.stringify(makeManifest([])), "utf8"),
                },
              ],
            },
            {
              name: "symlink.zip",
              entries: [
                {
                  name: "config/link",
                  data: Buffer.from("/etc/passwd"),
                  externalFileAttributes: (0o120777 << 16) >>> 0,
                },
                {
                  name: "manifest.json",
                  data: Buffer.from(JSON.stringify(makeManifest([])), "utf8"),
                },
              ],
            },
          ];

          for (const testCase of cases) {
            const zipPath = NodePath.join(dir, testCase.name);
            yield* Effect.promise(() => NodeFSP.writeFile(zipPath, buildRawZip(testCase.entries)));
            const err = yield* inspectMigrationArchive(zipPath).pipe(Effect.flip);
            expect(err._tag).toBe("MigrationError");
            expect(err.code).toBe("invalid_archive");
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects SHA-256 tampering and archives exceeding the extraction byte cap", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "migration-archive-tamper-" });

        // 1. Tampered payload whose digest disagrees with manifest.json
        const realPayload = Buffer.from("authentic-bytes", "utf8");
        const tamperedPayload = Buffer.from("tampered!-bytes", "utf8");
        const expectedSha = NodeCrypto.createHash("sha256").update(realPayload).digest("hex");
        const manifest = makeManifest([
          { path: "config/settings.json", bytes: realPayload.length, sha256: expectedSha },
        ]);
        const tamperedZipPath = NodePath.join(dir, "tampered.anywork-backup");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            tamperedZipPath,
            buildRawZip([
              { name: "config/settings.json", data: tamperedPayload },
              { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest), "utf8") },
            ]),
          ),
        );
        const tamperErr = yield* extractVerifiedMigrationArchive({
          archivePath: tamperedZipPath,
          destinationDir: NodePath.join(dir, "out-tamper"),
        }).pipe(Effect.flip);
        expect(tamperErr.code).toBe("invalid_archive");
        expect(tamperErr.detail).toContain("integrity");

        // 2. Zip Bomb exceeding maxExtractBytes
        const bombZipPath = NodePath.join(dir, "bomb.anywork-backup");
        const bigPayload = Buffer.alloc(64 * 1024, 0x41);
        const bigSha = NodeCrypto.createHash("sha256").update(bigPayload).digest("hex");
        const bombManifest = makeManifest([
          { path: "config/big.bin", bytes: bigPayload.length, sha256: bigSha },
        ]);
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve, reject) => {
              const zip = new Yazl.ZipFile();
              const out = NodeFS.createWriteStream(bombZipPath);
              out.on("close", resolve);
              out.on("error", reject);
              zip.outputStream.pipe(out);
              zip.addBuffer(bigPayload, "config/big.bin", { compress: true });
              zip.addBuffer(Buffer.from(JSON.stringify(bombManifest), "utf8"), "manifest.json", {
                compress: true,
              });
              zip.end();
            }),
        );
        const bombErr = yield* inspectMigrationArchive(bombZipPath, {
          maxTotalBytes: 1024,
        }).pipe(Effect.flip);
        expect(bombErr.code).toBe("invalid_archive");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
