import {
  OfficeSystemFontId,
  OfficeSystemFontsListError,
  type OfficeSystemFontFace,
  type OfficeSystemFontFormat,
  type OfficeSystemFontsListResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import {
  extractSfntFaceFromTtc,
  MAX_FONT_FACE_BYTES,
  MAX_FONT_FILE_BYTES,
  readSfntFacesMetadata,
} from "./sfnt.ts";

const SUPPORTED_FONT_EXTENSIONS = new Set([".ttf", ".otf", ".ttc"]);
const INDEX_CACHE_TTL_MS = 10 * 60_000;
const MAX_SCAN_DEPTH = 4;
const MAX_INDEXED_FILES = 2_500;
const UNPACKED_TTC_CACHE_MAX_ENTRIES = 6;
const UNPACKED_TTC_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const FONT_MIME_BY_FORMAT: Readonly<Record<OfficeSystemFontFormat, string>> = {
  ttf: "font/ttf",
  otf: "font/otf",
};

interface IndexedFontEntry {
  readonly face: OfficeSystemFontFace;
  readonly canonicalPath: string;
  readonly rootPath: string;
  readonly faceIndex: number;
  readonly isCollection: boolean;
}

interface FontCatalogCache {
  readonly indexedAtMs: number;
  readonly faces: ReadonlyArray<OfficeSystemFontFace>;
  readonly byId: ReadonlyMap<OfficeSystemFontId, IndexedFontEntry>;
}

export type ResolvedOfficeFontAsset =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly mimeType: string;
    }
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly mimeType: string;
    };

/** Optional override for OS font directories (used by tests to scan an isolated fixture root). */
export const OfficeFontRoots = Context.Reference<ReadonlyArray<string> | undefined>(
  "t3/office/OfficeFontRoots",
  {
    defaultValue: () => undefined,
  },
);

export class OfficeFontService extends Context.Service<
  OfficeFontService,
  {
    readonly listFaces: Effect.Effect<OfficeSystemFontsListResult, OfficeSystemFontsListError>;
    readonly getFaceFormat: (
      fontId: OfficeSystemFontId,
    ) => Effect.Effect<OfficeSystemFontFormat | null>;
    readonly resolveFontAsset: (
      fontId: OfficeSystemFontId,
    ) => Effect.Effect<ResolvedOfficeFontAsset | null>;
  }
>()("t3/office/OfficeFontService") {}

function defaultSystemFontRoots(input: {
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
  readonly env: NodeJS.ProcessEnv;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const { platform, homeDirectory, env, path } = input;
  if (platform === "darwin") {
    return [
      "/System/Library/Fonts",
      "/Library/Fonts",
      path.join(homeDirectory, "Library", "Fonts"),
      "/Applications/Microsoft Word.app/Contents/Resources/DFonts",
      "/Library/Application Support/Microsoft/Fonts",
    ];
  }
  if (platform === "win32") {
    const systemRoot = env.SystemRoot?.trim() || "C:\\Windows";
    const localAppData = env.LOCALAPPDATA?.trim();
    return [
      path.join(systemRoot, "Fonts"),
      ...(localAppData ? [path.join(localAppData, "Microsoft", "Windows", "Fonts")] : []),
    ];
  }
  return [
    "/usr/share/fonts",
    "/usr/local/share/fonts",
    path.join(homeDirectory, ".local", "share", "fonts"),
    path.join(homeDirectory, ".fonts"),
  ];
}

const decodeFontId = Schema.decodeUnknownSync(OfficeSystemFontId);

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const platform = yield* HostProcess.Platform;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const configuredRoots = yield* OfficeFontRoots;

  const indexSemaphore = yield* Semaphore.make(1);
  const catalogRef = yield* Ref.make<FontCatalogCache | null>(null);
  const unpackedTtcCacheRef = yield* Ref.make<ReadonlyMap<string, Uint8Array>>(new Map());

  const resolveAllowedRoots = Effect.fn("OfficeFontService.resolveAllowedRoots")(function* () {
    const candidates =
      configuredRoots ??
      defaultSystemFontRoots({
        platform,
        homeDirectory,
        env,
        path,
      });
    const resolved: string[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const canonical = yield* fileSystem
        .realPath(candidate)
        .pipe(Effect.orElseSucceed(() => null));
      if (!canonical || seen.has(canonical)) continue;
      const info = yield* fileSystem.stat(canonical).pipe(Effect.orElseSucceed(() => null));
      if (info?.type !== "Directory") continue;
      seen.add(canonical);
      resolved.push(canonical);
    }
    return resolved;
  });

  const collectFontFilesUnderRoot =
    /* Recursive traversal inside OfficeFontService.buildCatalog, which owns the outer span. */
    Effect.fnUntraced(function* (
      rootPath: string,
      maxRemaining: number,
    ): Effect.fn.Return<
      ReadonlyArray<{ readonly rootPath: string; readonly canonicalPath: string }>
    > {
      const collected: Array<{ readonly rootPath: string; readonly canonicalPath: string }> = [];
      const visitedDirs = new Set<string>([rootPath]);
      const seenFiles = new Set<string>();
      const queue: Array<{ readonly dir: string; readonly depth: number }> = [
        { dir: rootPath, depth: 0 },
      ];

      while (queue.length > 0 && collected.length < maxRemaining) {
        const next = queue.shift()!;
        const entries = yield* fileSystem
          .readDirectory(next.dir)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
        for (const entryName of entries) {
          if (collected.length >= maxRemaining) break;
          if (!entryName || entryName.startsWith(".")) continue;
          const entryPath = path.join(next.dir, entryName);
          const stat = yield* fileSystem.stat(entryPath).pipe(Effect.orElseSucceed(() => null));
          if (!stat) continue;

          if (stat.type === "Directory") {
            if (next.depth + 1 > MAX_SCAN_DEPTH) continue;
            const canonicalDir = yield* fileSystem
              .realPath(entryPath)
              .pipe(Effect.orElseSucceed(() => null));
            if (!canonicalDir || visitedDirs.has(canonicalDir)) continue;
            if (!isWithinRoot(path, canonicalDir, rootPath)) continue;
            visitedDirs.add(canonicalDir);
            queue.push({ dir: canonicalDir, depth: next.depth + 1 });
            continue;
          }

          if (stat.type !== "File") continue;
          const ext = path.extname(entryName).toLowerCase();
          if (!SUPPORTED_FONT_EXTENSIONS.has(ext)) continue;
          const canonicalFile = yield* fileSystem
            .realPath(entryPath)
            .pipe(Effect.orElseSucceed(() => null));
          if (!canonicalFile || seenFiles.has(canonicalFile)) continue;
          if (!isWithinRoot(path, canonicalFile, rootPath)) continue;
          seenFiles.add(canonicalFile);
          collected.push({ rootPath, canonicalPath: canonicalFile });
        }
      }

      return collected;
    });

  const indexSingleFontFile =
    /* Per-file bounded header inspection inside OfficeFontService.buildCatalog. */
    Effect.fnUntraced(function* (input: {
      readonly rootPath: string;
      readonly canonicalPath: string;
    }): Effect.fn.Return<ReadonlyArray<IndexedFontEntry>> {
      const info = yield* fileSystem
        .stat(input.canonicalPath)
        .pipe(Effect.orElseSucceed(() => null));
      if (!info || info.type !== "File") return [];

      const fileSize = Number(info.size);
      if (!Number.isSafeInteger(fileSize) || fileSize < 12 || fileSize > MAX_FONT_FILE_BYTES) {
        return [];
      }

      const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0;
      const faces = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* fileSystem.open(input.canonicalPath, { flag: "r" });
          const readRange =
            /* Bounded per-table range read inside OfficeFontService.buildCatalog. */
            Effect.fnUntraced(function* (offset: number, length: number) {
              const buffer = new Uint8Array(length);
              const bytesRead = yield* handle.read(buffer, { position: BigInt(offset) });
              return bytesRead === length ? buffer : buffer.subarray(0, Number(bytesRead));
            });
          return yield* readSfntFacesMetadata(readRange, fileSize);
        }),
      ).pipe(Effect.orElseSucceed(() => []));

      if (faces.length === 0) return [];

      const entries: IndexedFontEntry[] = [];
      for (const face of faces) {
        const identity = `${input.canonicalPath}#${face.faceIndex}#${fileSize}#${mtimeMs}`;
        const hashBytes = yield* digest
          .digest(Digest.sha256, new TextEncoder().encode(identity))
          .pipe(Effect.orDie);
        const fontId = decodeFontId(Hex.encode(hashBytes).slice(0, 24));
        entries.push({
          face: {
            fontId,
            family: face.family,
            names: face.names,
            weight: face.weight,
            italic: face.italic,
            format: face.format,
          },
          canonicalPath: input.canonicalPath,
          rootPath: input.rootPath,
          faceIndex: face.faceIndex,
          isCollection: face.isCollection,
        });
      }
      return entries;
    });

  const buildCatalog = Effect.fn("OfficeFontService.buildCatalog")(function* () {
    const roots = yield* resolveAllowedRoots();
    const candidates: Array<{ readonly rootPath: string; readonly canonicalPath: string }> = [];
    for (const rootPath of roots) {
      const remaining = MAX_INDEXED_FILES - candidates.length;
      if (remaining <= 0) break;
      const files = yield* collectFontFilesUnderRoot(rootPath, remaining);
      candidates.push(...files);
    }

    const indexedChunks = yield* Effect.forEach(candidates, indexSingleFontFile, {
      concurrency: 12,
    });
    const byId = new Map<OfficeSystemFontId, IndexedFontEntry>();
    const faces: OfficeSystemFontFace[] = [];
    for (const chunk of indexedChunks) {
      for (const entry of chunk) {
        if (byId.has(entry.face.fontId)) continue;
        byId.set(entry.face.fontId, entry);
        faces.push(entry.face);
      }
    }

    const indexedAtMs = yield* Clock.currentTimeMillis;
    return {
      indexedAtMs,
      faces,
      byId,
    } satisfies FontCatalogCache;
  });

  const ensureCatalog = Effect.fn("OfficeFontService.ensureCatalog")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(catalogRef);
    if (cached && now - cached.indexedAtMs < INDEX_CACHE_TTL_MS) {
      return cached;
    }
    return yield* indexSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const recheckedNow = yield* Clock.currentTimeMillis;
        const rechecked = yield* Ref.get(catalogRef);
        if (rechecked && recheckedNow - rechecked.indexedAtMs < INDEX_CACHE_TTL_MS) {
          return rechecked;
        }
        const rebuilt = yield* buildCatalog();
        yield* Ref.set(catalogRef, rebuilt);
        return rebuilt;
      }),
    );
  });

  const cacheUnpackedTtc =
    /* Bounded LRU cache mutation helper inside OfficeFontService.resolveFontAsset. */
    Effect.fnUntraced(function* (fontId: OfficeSystemFontId, bytes: Uint8Array) {
      yield* Ref.update(unpackedTtcCacheRef, (current) => {
        const next = new Map(current);
        next.delete(fontId);
        next.set(fontId, bytes);
        let totalBytes = 0;
        for (const item of next.values()) {
          totalBytes += item.byteLength;
        }
        while (
          next.size > UNPACKED_TTC_CACHE_MAX_ENTRIES ||
          (totalBytes > UNPACKED_TTC_CACHE_MAX_BYTES && next.size > 1)
        ) {
          const oldestKey = next.keys().next().value;
          if (oldestKey === undefined) break;
          const oldest = next.get(oldestKey);
          next.delete(oldestKey);
          totalBytes -= oldest?.byteLength ?? 0;
        }
        return next;
      });
    });

  const listFaces: OfficeFontService["Service"]["listFaces"] = ensureCatalog().pipe(
    Effect.map((catalog) => ({ faces: catalog.faces })),
    Effect.mapError((cause) => new OfficeSystemFontsListError({ cause })),
  );

  const getFaceFormat: OfficeFontService["Service"]["getFaceFormat"] = Effect.fn(
    "OfficeFontService.getFaceFormat",
  )(function* (fontId) {
    const catalog = yield* ensureCatalog().pipe(Effect.orElseSucceed(() => null));
    const entry = catalog?.byId.get(fontId);
    return entry?.face.format ?? null;
  });

  const resolveFontAsset: OfficeFontService["Service"]["resolveFontAsset"] = Effect.fn(
    "OfficeFontService.resolveFontAsset",
  )(function* (fontId) {
    const catalog = yield* ensureCatalog().pipe(Effect.orElseSucceed(() => null));
    const entry = catalog?.byId.get(fontId);
    if (!entry) return null;

    // Re-verify canonical containment before touching disk in case a symlink changed after indexing.
    const verifiedPath = yield* fileSystem
      .realPath(entry.canonicalPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (!verifiedPath || verifiedPath !== entry.canonicalPath) return null;
    if (!isWithinRoot(path, verifiedPath, entry.rootPath)) return null;

    const info = yield* fileSystem.stat(verifiedPath).pipe(Effect.orElseSucceed(() => null));
    if (!info || info.type !== "File") return null;
    const fileSize = Number(info.size);
    const mimeType = FONT_MIME_BY_FORMAT[entry.face.format];

    if (!entry.isCollection) {
      if (!Number.isSafeInteger(fileSize) || fileSize < 12 || fileSize > MAX_FONT_FACE_BYTES) {
        return null;
      }
      return {
        kind: "file",
        path: verifiedPath,
        mimeType,
      } satisfies ResolvedOfficeFontAsset;
    }

    const cachedBytes = (yield* Ref.get(unpackedTtcCacheRef)).get(fontId);
    if (cachedBytes) {
      return {
        kind: "bytes",
        bytes: cachedBytes,
        mimeType,
      } satisfies ResolvedOfficeFontAsset;
    }

    if (!Number.isSafeInteger(fileSize) || fileSize < 16 || fileSize > MAX_FONT_FILE_BYTES) {
      return null;
    }

    const rawTtc = yield* fileSystem.readFile(verifiedPath).pipe(Effect.orElseSucceed(() => null));
    if (!rawTtc) return null;
    const extracted = extractSfntFaceFromTtc(rawTtc, entry.faceIndex);
    if (!extracted) return null;

    yield* cacheUnpackedTtc(fontId, extracted);
    return {
      kind: "bytes",
      bytes: extracted,
      mimeType,
    } satisfies ResolvedOfficeFontAsset;
  });

  return OfficeFontService.of({
    listFaces,
    getFaceFormat,
    resolveFontAsset,
  });
});

export const layer = Layer.effect(OfficeFontService, make);
