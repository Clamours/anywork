import { PluginError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const MANAGED_PROJECTION_MARKER = ".t3-managed-projection";
export const ACTIVE_SKILL_FILENAME = "SKILL.md";
export const DISABLED_SKILL_FILENAME = "SKILL.disabled.md";

export const MAX_SKILL_BYTES = 512 * 1024;
const MAX_SKILL_ASSET_FILES = 500;
const MAX_SKILL_ASSET_FILE_BYTES = 15 * 1024 * 1024;
const MAX_SKILL_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_SKILL_DIR_DEPTH = 12;

const SKIPPED_ENTRY_NAMES = new Set([
  ".git",
  ".DS_Store",
  "Thumbs.db",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".venv",
  "venv",
  "node_modules",
  MANAGED_PROJECTION_MARKER,
  DISABLED_SKILL_FILENAME,
]);

/**
 * Top-level repository metadata files skipped only when a repository places
 * `SKILL.md` directly at its root rather than under `skills/<slug>/`.
 */
export const SKIPPED_ROOT_SKILL_ENTRY_NAMES = new Set([
  ".github",
  ".claude-plugin",
  ".mcp.json",
  "plugin.json",
  "codex-plugin.json",
]);

const SCRIPT_EXTENSIONS = new Set([
  ".py",
  ".sh",
  ".bash",
  ".zsh",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".rb",
  ".pl",
  ".ps1",
  ".bat",
  ".cmd",
]);

interface CollectedSkillFile {
  readonly relativeSegments: ReadonlyArray<string>;
  readonly relativePosixPath: string;
  readonly sourcePath: string;
  readonly size: number;
  readonly mode: number;
}

interface SkillAssetSummary {
  readonly assetPaths: ReadonlyArray<string>;
  readonly assetCount: number;
  readonly assetBytes: number;
  readonly hasScripts: boolean;
}

export function isInsideDirectory(path: Path.Path, root: string, candidate: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  if (normalizedCandidate === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedCandidate.startsWith(prefix);
}

function isScriptAssetPath(relativePosixPath: string): boolean {
  const lower = relativePosixPath.toLowerCase();
  if (lower.startsWith("scripts/") || lower.includes("/scripts/")) return true;
  const dot = lower.lastIndexOf(".");
  if (dot <= lower.lastIndexOf("/")) return false;
  return SCRIPT_EXTENSIONS.has(lower.slice(dot));
}

function isSafeEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    !name.includes("\0") &&
    !name.includes("/") &&
    !name.includes("\\")
  );
}

const collectSkillDirectoryTree = Effect.fn("SkillDirectoryAssets.collectTree")(function* (input: {
  readonly sourceDir: string;
  readonly boundaryRoot: string;
  readonly excludeTopLevelNames?: ReadonlySet<string>;
  readonly includePrimarySkillFile?: boolean;
  readonly enforceLimits?: boolean;
  readonly rejectEscapingSymlinks?: boolean;
  readonly maxFiles?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxDepth?: number;
}): Effect.fn.Return<
  { readonly files: ReadonlyArray<CollectedSkillFile>; readonly totalBytes: number },
  PluginError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const includePrimarySkillFile = input.includePrimarySkillFile ?? true;
  const enforceLimits = input.enforceLimits ?? true;
  const rejectEscapingSymlinks = input.rejectEscapingSymlinks ?? true;
  const maxFiles = input.maxFiles ?? MAX_SKILL_ASSET_FILES;
  const maxFileBytes = input.maxFileBytes ?? MAX_SKILL_ASSET_FILE_BYTES;
  const maxTotalBytes = input.maxTotalBytes ?? MAX_SKILL_TOTAL_BYTES;
  const maxDepth = input.maxDepth ?? MAX_SKILL_DIR_DEPTH;

  const canonicalBoundary = yield* fileSystem.realPath(input.boundaryRoot).pipe(
    Effect.mapError(
      (cause) =>
        new PluginError({
          code: "import_error",
          message: "Could not resolve skill directory boundary.",
          cause,
        }),
    ),
  );
  const canonicalSource = yield* fileSystem.realPath(input.sourceDir).pipe(
    Effect.mapError(
      (cause) =>
        new PluginError({
          code: "not_found",
          message: "Skill source directory does not exist.",
          cause,
        }),
    ),
  );
  if (!isInsideDirectory(path, canonicalBoundary, canonicalSource)) {
    return yield* new PluginError({
      code: "path_out_of_bounds",
      message: "Skill source directory escapes its allowed root.",
    });
  }

  const files: Array<CollectedSkillFile> = [];
  let totalBytes = 0;

  // Untraced: recursive directory walk shares the outer collectTree span.
  const walk = Effect.fnUntraced(function* (
    currentDir: string,
    relativeSegments: ReadonlyArray<string>,
    depth: number,
    ancestors: ReadonlySet<string>,
  ): Effect.fn.Return<void, PluginError> {
    if (!enforceLimits && files.length >= maxFiles) {
      return;
    }
    if (depth > maxDepth) {
      if (enforceLimits) {
        return yield* new PluginError({
          code: "import_error",
          message: `Skill directory exceeds maximum nesting depth of ${maxDepth}.`,
        });
      }
      return;
    }

    const entries = yield* fileSystem.readDirectoryEntries(currentDir).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "import_error",
            message: "Could not read skill directory contents.",
            cause,
          }),
      ),
    );
    const sortedEntries = [...entries].sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of sortedEntries) {
      if (!isSafeEntryName(entry.name)) {
        if (enforceLimits) {
          return yield* new PluginError({
            code: "path_out_of_bounds",
            message: `Skill directory contains an invalid entry name '${entry.name}'.`,
          });
        }
        continue;
      }
      if (SKIPPED_ENTRY_NAMES.has(entry.name)) continue;
      if (depth === 0 && input.excludeTopLevelNames?.has(entry.name)) continue;

      const nextSegments = [...relativeSegments, entry.name];
      const entryPath = path.join(currentDir, entry.name);
      let resolvedPath = entryPath;
      let resolvedType = entry.type;

      if (entry.type === "SymbolicLink" || entry.type === "Unknown") {
        const targetReal = yield* fileSystem
          .realPath(entryPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (targetReal === undefined || !isInsideDirectory(path, canonicalBoundary, targetReal)) {
          if (rejectEscapingSymlinks) {
            return yield* new PluginError({
              code: "path_out_of_bounds",
              message: `Skill asset '${nextSegments.join("/")}' links outside its allowed directory.`,
            });
          }
          continue;
        }
        const targetStat = yield* fileSystem
          .stat(targetReal)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!targetStat) continue;
        resolvedPath = targetReal;
        resolvedType = targetStat.type;
      }

      if (resolvedType === "Directory") {
        const dirReal = yield* fileSystem
          .realPath(resolvedPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (dirReal === undefined || !isInsideDirectory(path, canonicalBoundary, dirReal)) {
          if (rejectEscapingSymlinks) {
            return yield* new PluginError({
              code: "path_out_of_bounds",
              message: `Skill subdirectory '${nextSegments.join("/")}' resolves outside its allowed directory.`,
            });
          }
          continue;
        }
        if (ancestors.has(dirReal)) {
          if (enforceLimits) {
            return yield* new PluginError({
              code: "import_error",
              message: `Skill directory contains a symbolic link cycle at '${nextSegments.join("/")}'.`,
            });
          }
          continue;
        }
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(dirReal);
        yield* walk(dirReal, nextSegments, depth + 1, nextAncestors);
        continue;
      }

      if (resolvedType !== "File") {
        if (enforceLimits) {
          return yield* new PluginError({
            code: "import_error",
            message: `Skill directory contains unsupported special file '${nextSegments.join("/")}'.`,
          });
        }
        continue;
      }

      if (depth === 0 && entry.name === ACTIVE_SKILL_FILENAME && !includePrimarySkillFile) {
        continue;
      }

      const info = yield* fileSystem.stat(resolvedPath).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "import_error",
              message: `Could not inspect skill asset '${nextSegments.join("/")}'.`,
              cause,
            }),
        ),
      );
      const size = Number(info.size);

      if (files.length >= maxFiles) {
        if (enforceLimits) {
          return yield* new PluginError({
            code: "import_error",
            message: `Skill directory exceeds the maximum of ${maxFiles} files.`,
          });
        }
        return;
      }
      if (enforceLimits && size > maxFileBytes) {
        return yield* new PluginError({
          code: "import_error",
          message: `Skill asset '${nextSegments.join("/")}' exceeds the maximum file size limit.`,
        });
      }
      if (enforceLimits && totalBytes + size > maxTotalBytes) {
        return yield* new PluginError({
          code: "import_error",
          message: "Skill directory exceeds the maximum total size limit.",
        });
      }

      totalBytes += size;
      files.push({
        relativeSegments: nextSegments,
        relativePosixPath: nextSegments.join("/"),
        sourcePath: resolvedPath,
        size,
        mode: info.mode,
      });
    }
  });

  yield* walk(canonicalSource, [], 0, new Set([canonicalSource]));
  return { files, totalBytes };
});

export const inspectSkillDirectoryAssets = Effect.fn("SkillDirectoryAssets.inspect")(function* (
  dirPath: string,
): Effect.fn.Return<SkillAssetSummary, never, FileSystem.FileSystem | Path.Path> {
  const result = yield* collectSkillDirectoryTree({
    sourceDir: dirPath,
    boundaryRoot: dirPath,
    includePrimarySkillFile: false,
    enforceLimits: false,
    rejectEscapingSymlinks: false,
  }).pipe(
    Effect.orElseSucceed(() => ({
      files: [] as ReadonlyArray<CollectedSkillFile>,
      totalBytes: 0,
    })),
  );

  const assetPaths = result.files.map((file) => file.relativePosixPath);
  return {
    assetPaths,
    assetCount: assetPaths.length,
    assetBytes: result.totalBytes,
    hasScripts: assetPaths.some(isScriptAssetPath),
  };
});

/**
 * Atomically swaps a fully populated `stagingDir` into `destinationDir`,
 * restoring the previous directory if the replacement rename fails.
 */
export const swapDirectoryAtomically = Effect.fn("SkillDirectoryAssets.swapDirectoryAtomically")(
  function* (input: {
    readonly stagingDir: string;
    readonly destinationDir: string;
  }): Effect.fn.Return<void, PluginError, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;

    const resolvedDest = path.resolve(input.destinationDir);
    const parentDir = path.dirname(resolvedDest);

    if (platform !== "win32") {
      // makeTempDirectory uses 0o700; restore standard directory permissions before publishing.
      yield* fileSystem.chmod(input.stagingDir, 0o755).pipe(Effect.ignore);
    }

    const existingInfo = yield* fileSystem
      .lstat(resolvedDest)
      .pipe(Effect.orElseSucceed(() => undefined));

    if (existingInfo !== undefined) {
      const backupHolder = yield* fileSystem
        .makeTempDirectory({ directory: parentDir, prefix: ".t3-backup-" })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PluginError({
                code: "internal_error",
                message: "Could not prepare backup directory for skill update.",
                cause,
              }),
          ),
        );
      const prevBackupPath = path.join(backupHolder, "prev");
      yield* fileSystem.rename(resolvedDest, prevBackupPath).pipe(
        Effect.tapError(() =>
          fileSystem.remove(backupHolder, { recursive: true, force: true }).pipe(Effect.ignore),
        ),
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: "Could not replace existing skill directory.",
              cause,
            }),
        ),
      );

      yield* fileSystem.rename(input.stagingDir, resolvedDest).pipe(
        Effect.tapError(() =>
          fileSystem
            .rename(prevBackupPath, resolvedDest)
            .pipe(
              Effect.ignore,
              Effect.andThen(
                fileSystem
                  .remove(backupHolder, { recursive: true, force: true })
                  .pipe(Effect.ignore),
              ),
            ),
        ),
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: "Could not publish staged skill directory.",
              cause,
            }),
        ),
      );

      yield* fileSystem.remove(backupHolder, { recursive: true, force: true }).pipe(Effect.ignore);
      return;
    }

    yield* fileSystem.rename(input.stagingDir, resolvedDest).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "internal_error",
            message: "Could not publish staged skill directory.",
            cause,
          }),
      ),
    );
  },
);

export const copySkillDirectoryToDestination = Effect.fn("SkillDirectoryAssets.copyDirectory")(
  function* (input: {
    readonly sourceDir: string;
    readonly boundaryRoot: string;
    readonly destinationDir: string;
    readonly excludeTopLevelNames?: ReadonlySet<string>;
    readonly writeMarker?: boolean;
    readonly overrideSkillMarkdown?: string;
    readonly maxFiles?: number;
    readonly maxFileBytes?: number;
    readonly maxTotalBytes?: number;
    readonly maxDepth?: number;
  }): Effect.fn.Return<
    { readonly copiedFileCount: number; readonly copiedBytes: number },
    PluginError,
    FileSystem.FileSystem | Path.Path
  > {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;

    const collected = yield* collectSkillDirectoryTree({
      sourceDir: input.sourceDir,
      boundaryRoot: input.boundaryRoot,
      ...(input.excludeTopLevelNames !== undefined
        ? { excludeTopLevelNames: input.excludeTopLevelNames }
        : {}),
      includePrimarySkillFile: true,
      enforceLimits: true,
      rejectEscapingSymlinks: true,
      ...(input.maxFiles !== undefined ? { maxFiles: input.maxFiles } : {}),
      ...(input.maxFileBytes !== undefined ? { maxFileBytes: input.maxFileBytes } : {}),
      ...(input.maxTotalBytes !== undefined ? { maxTotalBytes: input.maxTotalBytes } : {}),
      ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
    });

    const resolvedDest = path.resolve(input.destinationDir);
    const parentDir = path.dirname(resolvedDest);
    yield* fileSystem.makeDirectory(parentDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "import_error",
            message: "Could not create destination parent directory for skill.",
            cause,
          }),
      ),
    );

    const stagingDir = yield* fileSystem
      .makeTempDirectory({ directory: parentDir, prefix: ".t3-stage-" })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "import_error",
              message: "Could not create temporary staging directory for skill.",
              cause,
            }),
        ),
      );

    let swapped = false;
    return yield* Effect.ensuring(
      Effect.gen(function* () {
        for (const file of collected.files) {
          if (
            input.overrideSkillMarkdown !== undefined &&
            file.relativeSegments.length === 1 &&
            file.relativeSegments[0] === ACTIVE_SKILL_FILENAME
          ) {
            continue;
          }
          const targetFile = path.resolve(stagingDir, ...file.relativeSegments);
          if (!isInsideDirectory(path, stagingDir, targetFile)) {
            return yield* new PluginError({
              code: "path_out_of_bounds",
              message: `Staged skill asset '${file.relativePosixPath}' escapes staging directory.`,
            });
          }
          yield* fileSystem.makeDirectory(path.dirname(targetFile), { recursive: true }).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "import_error",
                  message: `Could not create directory for skill asset '${file.relativePosixPath}'.`,
                  cause,
                }),
            ),
          );
          yield* fileSystem.copyFile(file.sourcePath, targetFile).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "import_error",
                  message: `Could not copy skill asset '${file.relativePosixPath}'.`,
                  cause,
                }),
            ),
          );
          if (platform !== "win32") {
            // Preserve execute bits on scripts while guaranteeing owner read/write for clean updates.
            const normalizedMode = (file.mode & 0o777) | 0o600;
            yield* fileSystem.chmod(targetFile, normalizedMode).pipe(Effect.ignore);
          }
        }

        if (input.overrideSkillMarkdown !== undefined) {
          yield* writeFileStringAtomically({
            filePath: path.join(stagingDir, ACTIVE_SKILL_FILENAME),
            contents: input.overrideSkillMarkdown,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "import_error",
                  message: "Could not write SKILL.md into staged directory.",
                  cause,
                }),
            ),
          );
        }

        if (input.writeMarker === true) {
          yield* writeFileStringAtomically({
            filePath: path.join(stagingDir, MANAGED_PROJECTION_MARKER),
            contents: "managed-by-t3-work\n",
          }).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "import_error",
                  message: "Could not write projection ownership marker.",
                  cause,
                }),
            ),
          );
        }

        yield* swapDirectoryAtomically({ stagingDir, destinationDir: resolvedDest });
        swapped = true;
        return { copiedFileCount: collected.files.length, copiedBytes: collected.totalBytes };
      }),
      Effect.suspend(() =>
        swapped
          ? Effect.void
          : fileSystem.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
    );
  },
);

export const isManagedProjectionDirectory = Effect.fn("SkillDirectoryAssets.isManagedProjection")(
  function* (slotDir: string): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const slotInfo = yield* fileSystem.lstat(slotDir).pipe(Effect.orElseSucceed(() => undefined));
    if (slotInfo?.type !== "Directory") return false;
    const markerInfo = yield* fileSystem
      .lstat(path.join(slotDir, MANAGED_PROJECTION_MARKER))
      .pipe(Effect.orElseSucceed(() => undefined));
    return markerInfo?.type === "File";
  },
);

export const removeManagedProjectionDirectory = Effect.fn(
  "SkillDirectoryAssets.removeManagedProjection",
)(function* (
  projectionRoot: string,
  slug: string,
): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const slotDir = path.resolve(projectionRoot, slug);
  if (!isInsideDirectory(path, projectionRoot, slotDir)) return;
  if (yield* isManagedProjectionDirectory(slotDir)) {
    yield* fileSystem.remove(slotDir, { recursive: true, force: true }).pipe(Effect.ignore);
  }
});

export const syncManagedProjectionDirectory = Effect.fn(
  "SkillDirectoryAssets.syncManagedProjection",
)(function* (input: {
  readonly projectionRoot: string;
  readonly slug: string;
  readonly enabled: boolean;
  readonly sourceDir: string;
}): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const slotDir = path.resolve(input.projectionRoot, input.slug);
  if (!isInsideDirectory(path, input.projectionRoot, slotDir)) return undefined;

  const slotInfo = yield* fileSystem.lstat(slotDir).pipe(Effect.orElseSucceed(() => undefined));
  const isManaged = slotInfo !== undefined && (yield* isManagedProjectionDirectory(slotDir));

  if (!input.enabled) {
    if (isManaged) {
      yield* fileSystem.remove(slotDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }
    return undefined;
  }

  // Never overwrite or remove a user-authored directory or symlink that lacks T3's ownership marker.
  if (slotInfo !== undefined && !isManaged) {
    return undefined;
  }

  return yield* copySkillDirectoryToDestination({
    sourceDir: input.sourceDir,
    boundaryRoot: input.sourceDir,
    destinationDir: slotDir,
    writeMarker: true,
  }).pipe(
    Effect.as<string | undefined>(path.join(slotDir, ACTIVE_SKILL_FILENAME)),
    Effect.catch((error) =>
      Effect.logWarning("Failed to project skill directory to assistant root", {
        slug: input.slug,
        projectionRoot: input.projectionRoot,
        code: error.code,
      }).pipe(Effect.as(undefined)),
    ),
  );
});
