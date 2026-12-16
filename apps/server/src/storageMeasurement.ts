// @effect-diagnostics nodeBuiltinImport:off -- Effect FileSystem has no statfs volume space query.
import * as NodeFSP from "node:fs/promises";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseYaml } from "yaml";

class StorageMeasurementError extends Schema.TaggedError<StorageMeasurementError>()(
  "StorageMeasurementError",
  { cause: Schema.Defect() },
) {}

const decodePnpmModulesManifest = Schema.decodeUnknownEffect(
  Schema.Struct({
    storeDir: Schema.String,
    virtualStoreDir: Schema.optional(Schema.String),
  }),
);

export interface DirectoryMeasurement {
  readonly bytes: number;
  readonly fileCount: number;
  readonly partial: boolean;
  readonly latestMtimeMs: number | null;
}

export interface FileMeasurement {
  readonly bytes: number;
  readonly mtimeMs: number | null;
}

export interface VolumeSpace {
  readonly volumeTotalBytes: number;
  readonly volumeAvailableBytes: number;
}

export interface MeasureDirectoryOptions {
  readonly excludeRealPaths?: ReadonlySet<string>;
  readonly skipSharedHardlinks?: boolean;
  readonly skipPnpmVirtualStore?: boolean;
  readonly maxEntries?: number;
  readonly timeout?: Duration.Input;
}

const DEFAULT_MAX_ENTRIES = 500_000;
const DEFAULT_TIMEOUT = "20 seconds";
const BATCH_SIZE = 16;

export function isPathInsideRoot(path: Path.Path, root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function fileDiskBytes(stat: FileSystem.File.Info): number {
  return Option.match(stat.blocks, {
    onNone: () => Number(stat.size),
    onSome: (blocks) => Number(blocks * 512n),
  });
}

function statMtimeMs(stat: FileSystem.File.Info): number | null {
  return Option.match(stat.mtime, {
    onNone: () => null,
    onSome: (date) => date.getTime(),
  });
}

const detectSharedPnpmVirtualStore = Effect.fn("storageMeasurement.detectSharedPnpmVirtualStore")(
  function* (rootRealPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const modulesDir = path.join(rootRealPath, "node_modules");
    const manifestPath = path.join(modulesDir, ".modules.yaml");
    const raw = yield* fs.readFileString(manifestPath).pipe(Effect.option);
    if (Option.isNone(raw)) return null;
    const parsed = yield* Effect.try({
      try: () => parseYaml(raw.value),
      catch: (cause) => new StorageMeasurementError({ cause }),
    }).pipe(Effect.flatMap(decodePnpmModulesManifest), Effect.option);
    if (Option.isNone(parsed)) return null;
    const virtualStore = parsed.value.virtualStoreDir
      ? path.resolve(modulesDir, parsed.value.virtualStoreDir)
      : path.join(modulesDir, ".pnpm");
    const realVirtualStore = yield* fs.realPath(virtualStore).pipe(Effect.option);
    if (Option.isNone(realVirtualStore)) return null;
    return isPathInsideRoot(path, rootRealPath, realVirtualStore.value)
      ? realVirtualStore.value
      : null;
  },
);

export const measureFile = Effect.fn("storageMeasurement.measureFile")(function* (
  filePath: string,
): Effect.fn.Return<FileMeasurement | null, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const stat = yield* fs.lstat(filePath).pipe(Effect.option);
  if (Option.isNone(stat) || stat.value.type !== "File") return null;
  return {
    bytes: fileDiskBytes(stat.value),
    mtimeMs: statMtimeMs(stat.value),
  };
});

export const measureDirectory = Effect.fn("storageMeasurement.measureDirectory")(function* (
  directoryPath: string,
  options?: MeasureDirectoryOptions,
): Effect.fn.Return<DirectoryMeasurement, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const timeout = options?.timeout ?? DEFAULT_TIMEOUT;
  const excludeRealPaths = options?.excludeRealPaths;

  const empty: DirectoryMeasurement = {
    bytes: 0,
    fileCount: 0,
    partial: false,
    latestMtimeMs: null,
  };

  const rootStat = yield* fs.lstat(directoryPath).pipe(Effect.option);
  if (Option.isNone(rootStat) || rootStat.value.type !== "Directory") {
    if (Option.isSome(rootStat) && rootStat.value.type === "File") {
      return {
        bytes: fileDiskBytes(rootStat.value),
        fileCount: 1,
        partial: false,
        latestMtimeMs: statMtimeMs(rootStat.value),
      };
    }
    return empty;
  }

  const rootRealOption = yield* fs.realPath(directoryPath).pipe(Effect.option);
  if (Option.isNone(rootRealOption)) return empty;
  const rootReal = rootRealOption.value;

  const skippedStore = options?.skipPnpmVirtualStore
    ? yield* detectSharedPnpmVirtualStore(rootReal)
    : null;

  const state = {
    bytes: 0,
    fileCount: 0,
    entries: 1,
    partial: false,
    latestMtimeMs: statMtimeMs(rootStat.value) as number | null,
  };

  const walk = Effect.gen(function* () {
    const pending: Array<string> = [rootReal];
    const seenInodes = new Set<string>();
    let batchesSinceYield = 0;

    while (pending.length > 0) {
      const batch = pending.splice(-BATCH_SIZE);
      const results = yield* Effect.forEach(
        batch,
        Effect.fnUntraced(function* (target) {
          if (excludeRealPaths?.has(target)) return null;
          if (
            skippedStore !== null &&
            (target === skippedStore || isPathInsideRoot(path, skippedStore, target))
          ) {
            return null;
          }
          const stat = yield* fs.lstat(target).pipe(Effect.option);
          if (Option.isNone(stat)) {
            state.partial = true;
            return null;
          }
          const info = stat.value;
          if (info.type === "SymbolicLink") return null;
          const mtimeMs = statMtimeMs(info);
          if (mtimeMs !== null && (state.latestMtimeMs === null || mtimeMs > state.latestMtimeMs)) {
            state.latestMtimeMs = mtimeMs;
          }
          if (info.type === "Directory") {
            const names = yield* fs.readDirectory(target).pipe(Effect.option);
            if (Option.isNone(names)) {
              state.partial = true;
              return null;
            }
            return { target, children: names.value };
          }
          if (info.type !== "File") return null;
          const nlink = Option.getOrElse(info.nlink, () => 1n);
          if (nlink > 1n) {
            if (options?.skipSharedHardlinks) return null;
            const ino = Option.getOrUndefined(info.ino);
            if (ino !== undefined) {
              const key = `${info.dev}:${ino}`;
              if (seenInodes.has(key)) return null;
              seenInodes.add(key);
            }
          }
          state.bytes += fileDiskBytes(info);
          state.fileCount += 1;
          return null;
        }),
        { concurrency: "unbounded" },
      );

      for (const result of results) {
        if (result === null) continue;
        state.entries += result.children.length;
        if (state.entries > maxEntries) {
          state.partial = true;
          return;
        }
        for (const name of result.children) {
          const child = path.join(result.target, name);
          if (!isPathInsideRoot(path, rootReal, child)) {
            state.partial = true;
            continue;
          }
          if (excludeRealPaths?.has(child)) continue;
          pending.push(child);
        }
      }

      batchesSinceYield += 1;
      if (batchesSinceYield >= 4) {
        batchesSinceYield = 0;
        yield* Effect.yieldNow;
      }
    }
  });

  const timedOut = yield* walk.pipe(
    Effect.as(false),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.succeed(true),
    }),
  );
  if (timedOut) state.partial = true;

  return {
    bytes: state.bytes,
    fileCount: state.fileCount,
    partial: state.partial,
    latestMtimeMs: state.latestMtimeMs,
  };
});

export const readVolumeSpace = Effect.fn("storageMeasurement.readVolumeSpace")(function* (
  targetPath: string,
): Effect.fn.Return<VolumeSpace | null> {
  return yield* Effect.tryPromise({
    try: () => NodeFSP.statfs(targetPath),
    catch: (cause) => new StorageMeasurementError({ cause }),
  }).pipe(
    Effect.map((stats) => {
      const bsize = Number(stats.bsize);
      const total = Number(stats.blocks) * bsize;
      const available = Number(stats.bavail) * bsize;
      if (!Number.isFinite(total) || !Number.isFinite(available) || total < 0 || available < 0) {
        return null;
      }
      return {
        volumeTotalBytes: total,
        volumeAvailableBytes: available,
      } satisfies VolumeSpace;
    }),
    Effect.orElseSucceed(() => null),
  );
});

export const resolveContainedChild = Effect.fn("storageMeasurement.resolveContainedChild")(
  function* (
    parentRealPath: string,
    childPath: string,
  ): Effect.fn.Return<Option.Option<string>, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stat = yield* fs.lstat(childPath).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type === "SymbolicLink") {
      return Option.none();
    }
    const childReal = yield* fs.realPath(childPath).pipe(Effect.option);
    if (Option.isNone(childReal)) return Option.none();
    const expected = path.join(parentRealPath, path.basename(childPath));
    if (childReal.value !== expected || !isPathInsideRoot(path, parentRealPath, childReal.value)) {
      return Option.none();
    }
    return childReal;
  },
);
