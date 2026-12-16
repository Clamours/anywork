// @effect-diagnostics nodeBuiltinImport:off -- Streaming ZIP creation, cryptographic hashes, and guarded file I/O require Node streams and crypto.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as Yazl from "yazl";
import type * as Yauzl from "yauzl";

import {
  DATA_MIGRATION_SCHEMA_VERSION,
  MigrationError,
  MigrationManifest,
  type MigrationManifestFileEntry,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { openZipArchive } from "../zipArchive.ts";

const MANIFEST_ENTRY_PATH = "manifest.json";
export const DEFAULT_MAX_EXTRACT_BYTES = 32 * 1024 ** 3; // 32 GiB
const DEFAULT_MAX_ARCHIVE_ENTRIES = 200_000;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024; // 16 MiB

const PRECOMPRESSED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".mp4",
  ".mov",
  ".webm",
  ".mp3",
  ".m4a",
  ".ogg",
  ".zip",
  ".gz",
  ".bz2",
  ".xz",
  ".7z",
  ".pdf",
  ".woff2",
  ".enc",
]);

const decodeManifestJson = Schema.decodeUnknownOption(Schema.fromJsonString(MigrationManifest));
const encodeManifestJson = Schema.encodeSync(Schema.fromJsonString(MigrationManifest));

export type MigrationArchiveSourceEntry =
  | {
      readonly kind: "file";
      readonly archivePath: string;
      readonly sourcePath: string;
      readonly compress?: boolean;
    }
  | {
      readonly kind: "buffer";
      readonly archivePath: string;
      readonly bytes: Uint8Array;
      readonly compress?: boolean;
    };

export interface WriteMigrationArchiveResult {
  readonly outputPath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly manifest: MigrationManifest;
}

export interface MigrationArchiveValidationOptions {
  readonly maxTotalBytes?: number;
  readonly maxEntries?: number;
  readonly verifyHashes?: boolean;
}

export interface InspectedMigrationArchive {
  readonly manifest: MigrationManifest;
  readonly entryCount: number;
  readonly totalUncompressedBytes: number;
  readonly archiveBytes: number;
}

function invalidArchive(detail: string): MigrationError {
  return new MigrationError({ code: "invalid_archive", detail });
}

function internalError(detail: string): MigrationError {
  return new MigrationError({ code: "internal_error", detail });
}

/** Validates an archive-relative POSIX path, rejecting traversal, drive roots, backslashes, and NUL bytes. */
function validateArchiveEntryPath(rawPath: string): string | null {
  if (rawPath.length === 0 || rawPath.includes("\0") || rawPath.includes("\\")) {
    return null;
  }
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) {
    return null;
  }
  const withoutTrailingSlash = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  if (withoutTrailingSlash.length === 0) {
    return null;
  }
  const segments = withoutTrailingSlash.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      return null;
    }
  }
  return rawPath;
}

function isDisallowedUnixZipMode(entry: Yauzl.Entry): boolean {
  // Upper 16 bits hold Unix st_mode when created on POSIX hosts.
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
  if (unixMode === 0) {
    return false;
  }
  // Allow only regular files (0o100000) and directories (0o040000); reject symlinks (0o120000), FIFOs, devices.
  return unixMode !== 0o100000 && unixMode !== 0o040000;
}

function shouldCompressPath(archivePath: string): boolean {
  const ext = NodePath.posix.extname(archivePath).toLowerCase();
  return !PRECOMPRESSED_EXTENSIONS.has(ext);
}

async function hashFileStreaming(
  filePath: string,
): Promise<{ readonly bytes: number; readonly sha256: string }> {
  const info = await NodeFSP.lstat(filePath);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Archive source is not a regular file: ${filePath}`);
  }
  return await new Promise((resolve, reject) => {
    const hash = NodeCrypto.createHash("sha256");
    let bytes = 0;
    const stream = NodeFS.createReadStream(filePath);
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      bytes += buf.byteLength;
      hash.update(buf);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      resolve({ bytes, sha256: hash.digest("hex") });
    });
  });
}

function hashBuffer(bytes: Uint8Array): string {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Streams all source entries plus a freshly built `manifest.json` into a ZIP archive using `yazl`.
 * Writes to a sibling temporary file first and renames atomically on completion.
 */
export const writeMigrationArchive = Effect.fn("MigrationArchive.write")(function* (input: {
  readonly outputPath: string;
  readonly entries: ReadonlyArray<MigrationArchiveSourceEntry>;
  readonly buildManifest: (files: ReadonlyArray<MigrationManifestFileEntry>) => MigrationManifest;
}) {
  const seenPaths = new Set<string>();
  const sortedEntries = [...input.entries].toSorted((a, b) =>
    a.archivePath.localeCompare(b.archivePath),
  );

  for (const entry of sortedEntries) {
    const validated = validateArchiveEntryPath(entry.archivePath);
    if (validated === null || validated.endsWith("/") || validated === MANIFEST_ENTRY_PATH) {
      return yield* invalidArchive(`Invalid archive entry path: ${entry.archivePath}`);
    }
    if (seenPaths.has(validated)) {
      return yield* invalidArchive(`Duplicate archive entry path: ${validated}`);
    }
    seenPaths.add(validated);
  }

  const manifestFiles: MigrationManifestFileEntry[] = [];
  for (const entry of sortedEntries) {
    if (entry.kind === "buffer") {
      manifestFiles.push({
        path: entry.archivePath,
        bytes: entry.bytes.byteLength,
        sha256: hashBuffer(entry.bytes),
      });
    } else {
      const hashed = yield* Effect.tryPromise({
        try: () => hashFileStreaming(entry.sourcePath),
        catch: (cause) =>
          internalError(
            `Failed to read archive source ${entry.archivePath}: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
      });
      manifestFiles.push({
        path: entry.archivePath,
        bytes: hashed.bytes,
        sha256: hashed.sha256,
      });
    }
  }

  const manifest = input.buildManifest(manifestFiles);
  if (manifest.schemaVersion !== DATA_MIGRATION_SCHEMA_VERSION) {
    return yield* invalidArchive(`Unsupported manifest schema version: ${manifest.schemaVersion}`);
  }
  const manifestBuffer = Buffer.from(`${encodeManifestJson(manifest)}\n`, "utf8");

  const tempPath = `${input.outputPath}.${NodeCrypto.randomUUID().slice(0, 8)}.tmp`;
  const result = yield* Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(NodePath.dirname(input.outputPath), { recursive: true });
      const zip = new Yazl.ZipFile();
      for (const entry of sortedEntries) {
        const compress = entry.compress ?? shouldCompressPath(entry.archivePath);
        if (entry.kind === "buffer") {
          zip.addBuffer(Buffer.from(entry.bytes), entry.archivePath, { compress });
        } else {
          zip.addFile(entry.sourcePath, entry.archivePath, { compress });
        }
      }
      zip.addBuffer(manifestBuffer, MANIFEST_ENTRY_PATH, { compress: true });
      zip.end();

      const outerHash = NodeCrypto.createHash("sha256");
      let outerBytes = 0;
      const hashTap = new NodeStream.Transform({
        transform(chunk: Buffer, _encoding, callback) {
          outerBytes += chunk.byteLength;
          outerHash.update(chunk);
          callback(null, chunk);
        },
      });
      const fileOut = NodeFS.createWriteStream(tempPath, { mode: 0o600 });
      await NodeStream.promises.pipeline(zip.outputStream, hashTap, fileOut);
      await NodeFSP.rename(tempPath, input.outputPath);
      return {
        outputPath: input.outputPath,
        bytes: outerBytes,
        sha256: outerHash.digest("hex"),
        manifest,
      } satisfies WriteMigrationArchiveResult;
    },
    catch: (cause) =>
      internalError(
        `Failed to write migration archive: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  }).pipe(
    Effect.tapError(() =>
      Effect.promise(() => NodeFSP.rm(tempPath, { force: true }).catch(() => undefined)),
    ),
  );

  return result;
});

async function readStreamToBuffer(
  readable: NodeStream.Readable,
  maxBytes: number,
): Promise<{ readonly bytes: Buffer; readonly sha256: string }> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const hash = NodeCrypto.createHash("sha256");
    let total = 0;
    readable.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        readable.destroy(new Error(`Archive entry exceeded size limit (${maxBytes} bytes).`));
        return;
      }
      hash.update(buf);
      chunks.push(buf);
    });
    readable.on("error", reject);
    readable.on("end", () => {
      resolve({ bytes: Buffer.concat(chunks), sha256: hash.digest("hex") });
    });
  });
}

async function hashAndOptionallyWriteStream(input: {
  readonly readable: NodeStream.Readable;
  readonly maxRemainingBytes: number;
  readonly destinationPath?: string;
}): Promise<{ readonly bytes: number; readonly sha256: string }> {
  const hash = NodeCrypto.createHash("sha256");
  let total = 0;
  let writeStream: NodeFS.WriteStream | undefined;
  if (input.destinationPath !== undefined) {
    await NodeFSP.mkdir(NodePath.dirname(input.destinationPath), { recursive: true });
    writeStream = NodeFS.createWriteStream(input.destinationPath, { mode: 0o600 });
  }
  const limiter = new NodeStream.Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.byteLength;
      if (total > input.maxRemainingBytes) {
        callback(new Error("Archive exceeded maximum decompressed size limit."));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  if (writeStream !== undefined) {
    await NodeStream.promises.pipeline(input.readable, limiter, writeStream);
  } else {
    const devNull = new NodeStream.Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    await NodeStream.promises.pipeline(input.readable, limiter, devNull);
  }
  return { bytes: total, sha256: hash.digest("hex") };
}

/**
 * Inspects a `.anywork-backup` archive, validating container safety (no traversal, symlinks,
 * duplicate entries, or Zip Bombs), decoding `manifest.json`, and optionally verifying every
 * member's byte size and SHA-256 against the manifest.
 */
export const inspectMigrationArchive = Effect.fn("MigrationArchive.inspect")(function* (
  archivePath: string,
  options: MigrationArchiveValidationOptions = {},
) {
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_EXTRACT_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ARCHIVE_ENTRIES;
  const verifyHashes = options.verifyHashes ?? true;

  const stat = yield* Effect.tryPromise({
    try: () => NodeFSP.stat(archivePath),
    catch: () => invalidArchive("Migration archive file could not be read."),
  });
  if (!stat.isFile()) {
    return yield* invalidArchive("Migration archive path is not a regular file.");
  }

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const archive = yield* openZipArchive(archivePath, (detail) => invalidArchive(detail));
      if (archive.entryCount > maxEntries) {
        return yield* invalidArchive(
          `Archive contains too many entries (${archive.entryCount} > ${maxEntries}).`,
        );
      }

      const seenEntries = new Set<string>();
      const observedFiles = new Map<string, { readonly bytes: number; readonly sha256?: string }>();
      let manifest: MigrationManifest | null = null;
      let totalUncompressedBytes = 0;

      while (true) {
        const entry = yield* archive.next;
        if (entry === null) break;

        if (isDisallowedUnixZipMode(entry)) {
          return yield* invalidArchive(
            `Archive entry '${entry.fileName}' is a symlink or unsupported file type.`,
          );
        }
        const validatedPath = validateArchiveEntryPath(entry.fileName);
        if (validatedPath === null) {
          return yield* invalidArchive(`Archive entry '${entry.fileName}' has an unsafe path.`);
        }
        if (seenEntries.has(validatedPath)) {
          return yield* invalidArchive(`Archive contains duplicate entry '${validatedPath}'.`);
        }
        seenEntries.add(validatedPath);

        if (validatedPath.endsWith("/")) {
          continue;
        }

        if (entry.uncompressedSize > maxTotalBytes - totalUncompressedBytes) {
          return yield* invalidArchive("Archive exceeds the maximum allowed decompressed size.");
        }

        if (validatedPath === MANIFEST_ENTRY_PATH) {
          if (entry.uncompressedSize > MAX_MANIFEST_BYTES) {
            return yield* invalidArchive("Archive manifest exceeds maximum allowed size.");
          }
          const manifestBuf = yield* Effect.scoped(
            Effect.gen(function* () {
              const readable = yield* archive.streamEntry(entry);
              return yield* Effect.tryPromise({
                try: () => readStreamToBuffer(readable, MAX_MANIFEST_BYTES),
                catch: (cause) =>
                  invalidArchive(
                    `Failed to read manifest.json: ${cause instanceof Error ? cause.message : String(cause)}`,
                  ),
              });
            }),
          );
          totalUncompressedBytes += manifestBuf.bytes.byteLength;
          const decoded = decodeManifestJson(manifestBuf.bytes.toString("utf8"));
          if (Option.isNone(decoded)) {
            return yield* invalidArchive("Archive manifest.json is malformed or unsupported.");
          }
          manifest = decoded.value;
          continue;
        }

        if (verifyHashes) {
          const remaining = maxTotalBytes - totalUncompressedBytes;
          const hashed = yield* Effect.scoped(
            Effect.gen(function* () {
              const readable = yield* archive.streamEntry(entry);
              return yield* Effect.tryPromise({
                try: () => hashAndOptionallyWriteStream({ readable, maxRemainingBytes: remaining }),
                catch: (cause) =>
                  invalidArchive(
                    `Failed to verify archive entry '${validatedPath}': ${cause instanceof Error ? cause.message : String(cause)}`,
                  ),
              });
            }),
          );
          if (hashed.bytes !== entry.uncompressedSize) {
            return yield* invalidArchive(
              `Archive entry '${validatedPath}' size mismatch (declared ${entry.uncompressedSize}, actual ${hashed.bytes}).`,
            );
          }
          totalUncompressedBytes += hashed.bytes;
          observedFiles.set(validatedPath, hashed);
        } else {
          totalUncompressedBytes += entry.uncompressedSize;
          observedFiles.set(validatedPath, { bytes: entry.uncompressedSize });
        }
      }

      if (manifest === null) {
        return yield* invalidArchive("Archive is missing manifest.json.");
      }

      const manifestFileMap = new Map<string, MigrationManifestFileEntry>();
      for (const fileEntry of manifest.files) {
        if (
          validateArchiveEntryPath(fileEntry.path) === null ||
          fileEntry.path.endsWith("/") ||
          fileEntry.path === MANIFEST_ENTRY_PATH
        ) {
          return yield* invalidArchive(`Manifest contains invalid file path '${fileEntry.path}'.`);
        }
        if (manifestFileMap.has(fileEntry.path)) {
          return yield* invalidArchive(`Manifest contains duplicate file '${fileEntry.path}'.`);
        }
        manifestFileMap.set(fileEntry.path, fileEntry);
      }

      if (observedFiles.size !== manifestFileMap.size) {
        return yield* invalidArchive(
          `Archive file count (${observedFiles.size}) does not match manifest (${manifestFileMap.size}).`,
        );
      }

      for (const [entryPath, expected] of manifestFileMap) {
        const observed = observedFiles.get(entryPath);
        if (observed === undefined) {
          return yield* invalidArchive(`Archive is missing declared file '${entryPath}'.`);
        }
        if (observed.bytes !== expected.bytes) {
          return yield* invalidArchive(
            `Archive file '${entryPath}' byte count (${observed.bytes}) does not match manifest (${expected.bytes}).`,
          );
        }
        if (verifyHashes && observed.sha256 !== expected.sha256) {
          return yield* invalidArchive(`Checksum mismatch for archive file '${entryPath}'.`);
        }
      }

      return {
        manifest,
        entryCount: archive.entryCount,
        totalUncompressedBytes,
        archiveBytes: stat.size,
      } satisfies InspectedMigrationArchive;
    }),
  );
});

/**
 * Extracts all manifest-declared files from a `.anywork-backup` archive into `destinationDir`,
 * verifying path containment, symlink exclusion, size limits, and SHA-256 digests on the fly.
 */
export const extractVerifiedMigrationArchive = Effect.fn("MigrationArchive.extractVerified")(
  function* (input: {
    readonly archivePath: string;
    readonly destinationDir: string;
    readonly maxTotalBytes?: number;
    readonly maxEntries?: number;
    readonly onlyPaths?: ReadonlySet<string>;
  }) {
    const maxTotalBytes = input.maxTotalBytes ?? DEFAULT_MAX_EXTRACT_BYTES;
    const maxEntries = input.maxEntries ?? DEFAULT_MAX_ARCHIVE_ENTRIES;
    const inspected = yield* inspectMigrationArchive(input.archivePath, {
      maxTotalBytes,
      maxEntries,
      verifyHashes: false,
    });
    const manifestByPath = new Map(
      inspected.manifest.files.map((fileEntry) => [fileEntry.path, fileEntry] as const),
    );
    const resolvedRoot = NodePath.resolve(input.destinationDir);
    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(resolvedRoot, { recursive: true, mode: 0o700 }),
      catch: (cause) =>
        internalError(
          `Failed to create extraction directory: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    });

    const extractedPaths = new Set<string>();
    let totalExtractedBytes = 0;

    yield* Effect.scoped(
      Effect.gen(function* () {
        const archive = yield* openZipArchive(input.archivePath, (detail) =>
          invalidArchive(detail),
        );
        while (true) {
          const entry = yield* archive.next;
          if (entry === null) break;
          if (isDisallowedUnixZipMode(entry)) {
            return yield* invalidArchive(
              `Archive entry '${entry.fileName}' is a symlink or unsupported file type.`,
            );
          }
          const validatedPath = validateArchiveEntryPath(entry.fileName);
          if (validatedPath === null) {
            return yield* invalidArchive(`Archive entry '${entry.fileName}' has an unsafe path.`);
          }
          if (validatedPath.endsWith("/") || validatedPath === MANIFEST_ENTRY_PATH) {
            continue;
          }
          if (input.onlyPaths !== undefined && !input.onlyPaths.has(validatedPath)) {
            continue;
          }
          const expected = manifestByPath.get(validatedPath);
          if (expected === undefined) {
            return yield* invalidArchive(`Unexpected archive file '${validatedPath}'.`);
          }
          const targetPath = NodePath.resolve(resolvedRoot, ...validatedPath.split("/"));
          if (
            targetPath !== resolvedRoot &&
            !targetPath.startsWith(
              resolvedRoot.endsWith(NodePath.sep) ? resolvedRoot : `${resolvedRoot}${NodePath.sep}`,
            )
          ) {
            return yield* invalidArchive(
              `Archive entry '${validatedPath}' escapes extraction root.`,
            );
          }
          const remaining = maxTotalBytes - totalExtractedBytes;
          const written = yield* Effect.scoped(
            Effect.gen(function* () {
              const readable = yield* archive.streamEntry(entry);
              return yield* Effect.tryPromise({
                try: () =>
                  hashAndOptionallyWriteStream({
                    readable,
                    maxRemainingBytes: remaining,
                    destinationPath: targetPath,
                  }),
                catch: (cause) =>
                  invalidArchive(
                    `Failed to extract '${validatedPath}': ${cause instanceof Error ? cause.message : String(cause)}`,
                  ),
              });
            }),
          );
          if (written.bytes !== expected.bytes || written.sha256 !== expected.sha256) {
            return yield* invalidArchive(
              `Extracted file '${validatedPath}' failed integrity verification.`,
            );
          }
          totalExtractedBytes += written.bytes;
          extractedPaths.add(validatedPath);
        }
      }),
    );

    const expectedCount =
      input.onlyPaths === undefined
        ? manifestByPath.size
        : [...input.onlyPaths].filter((p) => manifestByPath.has(p)).length;
    if (extractedPaths.size !== expectedCount) {
      return yield* invalidArchive(
        `Archive extraction incomplete (${extractedPaths.size}/${expectedCount} expected files).`,
      );
    }

    return inspected.manifest;
  },
);

/** Reads a single entry's raw bytes from an archive with strict size cap and path validation. */
export const readArchiveEntryBytes = Effect.fn("MigrationArchive.readEntryBytes")(function* (
  archivePath: string,
  targetEntryPath: string,
  maxBytes = MAX_MANIFEST_BYTES,
) {
  const validatedTarget = validateArchiveEntryPath(targetEntryPath);
  if (validatedTarget === null || validatedTarget.endsWith("/")) {
    return yield* invalidArchive(`Invalid archive entry path '${targetEntryPath}'.`);
  }
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const archive = yield* openZipArchive(archivePath, (detail) => invalidArchive(detail));
      while (true) {
        const entry = yield* archive.next;
        if (entry === null) {
          return Option.none<Uint8Array>();
        }
        if (entry.fileName !== validatedTarget) {
          continue;
        }
        if (isDisallowedUnixZipMode(entry)) {
          return yield* invalidArchive(`Archive entry '${entry.fileName}' is not a regular file.`);
        }
        const read = yield* Effect.scoped(
          Effect.gen(function* () {
            const readable = yield* archive.streamEntry(entry);
            return yield* Effect.tryPromise({
              try: () => readStreamToBuffer(readable, maxBytes),
              catch: (cause) =>
                invalidArchive(
                  `Failed to read '${validatedTarget}': ${cause instanceof Error ? cause.message : String(cause)}`,
                ),
            });
          }),
        );
        return Option.some<Uint8Array>(read.bytes);
      }
    }),
  );
});
