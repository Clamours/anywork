// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  NonNegativeInt,
  ProjectInstructionsError,
  ProjectManageFileError,
  type FilesystemEntryMetadata,
  type FilesystemGetMetadataInput,
  type FilesystemGetMetadataResult,
  type ProjectImportFilesInput,
  type ProjectImportFilesResult,
  type ProjectListTrashInput,
  type ProjectListTrashResult,
  type ProjectManageFileInput,
  type ProjectManageFileResult,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectReadInstructionsInput,
  type ProjectReadInstructionsResult,
  type ProjectWriteFileInput,
  type ProjectWriteFileResult,
  type ProjectWriteInstructionsInput,
  type ProjectWriteInstructionsResult,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import { readFileRevision } from "../assets/MediaFile.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { fileHeaderMimeType } from "./fileHeaderMimeType.ts";
import { toHostDrivePath } from "./hostDrivePath.ts";
import {
  readProjectInstructionsOnDisk,
  writeProjectInstructionsOnDisk,
} from "./ProjectInstructionsFile.ts";
import {
  createFolderOnDisk,
  emptyTrashOnDisk,
  listTrashOnDisk,
  moveEntryToTrashOnDisk,
  renameEntryOnDisk,
  restoreTrashEntryOnDisk,
} from "./SpaceTrash.ts";

const PROJECT_READ_FILE_MAX_BYTES = 1024 * 1024;
// Base64 payloads are capped on the wire; this rejects a decoded file past ~36 MiB.
const PROJECT_IMPORT_FILE_MAX_BYTES = 36 * 1024 * 1024;

// NTFS reaches .git through trailing dots/spaces, stream suffixes and GIT~1; compare uppercased names.
const isGitMetadataName = (segment: string) => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
};

export class WorkspaceFileSystemOperationError extends Schema.TaggedError<WorkspaceFileSystemOperationError>()(
  "WorkspaceFileSystemOperationError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    operationPath: Schema.String,
    operation: Schema.Literals([
      "realpath-workspace-root",
      "realpath-target",
      "open",
      "stat",
      "read",
      "close",
      "make-directory",
      "write-file",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Workspace file operation '${this.operation}' failed at '${this.operationPath}' for resolved path '${this.resolvedPath}' (requested as '${this.relativePath}' in '${this.workspaceRoot}').`;
  }
}

export class WorkspaceFilePathEscapeError extends Schema.TaggedError<WorkspaceFilePathEscapeError>()(
  "WorkspaceFilePathEscapeError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedWorkspaceRoot: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' resolves outside workspace root '${this.workspaceRoot}': ${this.resolvedPath}`;
  }
}

export class WorkspacePathNotFileError extends Schema.TaggedError<WorkspacePathNotFileError>()(
  "WorkspacePathNotFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace path '${this.relativePath}' in '${this.workspaceRoot}' is not a file: ${this.resolvedPath}`;
  }
}

export class WorkspaceBinaryFileError extends Schema.TaggedError<WorkspaceBinaryFileError>()(
  "WorkspaceBinaryFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' is binary and cannot be previewed as text.`;
  }
}

export const WorkspaceFileSystemError = Schema.Union([
  WorkspaceFileSystemOperationError,
  WorkspaceFilePathEscapeError,
  WorkspacePathNotFileError,
  WorkspaceBinaryFileError,
]);
export type WorkspaceFileSystemError = typeof WorkspaceFileSystemError.Type;

export class WorkspaceFileSystem extends Context.Service<
  WorkspaceFileSystem,
  {
    readonly getMetadata: (
      input: FilesystemGetMetadataInput,
    ) => Effect.Effect<FilesystemGetMetadataResult>;

    readonly readFile: (
      input: ProjectReadFileInput,
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    /** Writes inside a known workspace only. */
    readonly writeFile: (
      input: ProjectWriteFileInput,
    ) => Effect.Effect<
      ProjectWriteFileResult,
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    /** Copies dropped/picked files into a folder inside a known workspace. */
    readonly importFiles: (
      input: ProjectImportFilesInput,
    ) => Effect.Effect<
      ProjectImportFilesResult,
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    readonly readInstructions: (
      input: ProjectReadInstructionsInput,
    ) => Effect.Effect<
      ProjectReadInstructionsResult,
      ProjectInstructionsError | KnownWorkspaces.UnknownWorkspaceError
    >;
    readonly writeInstructions: (
      input: ProjectWriteInstructionsInput,
    ) => Effect.Effect<
      ProjectWriteInstructionsResult,
      ProjectInstructionsError | KnownWorkspaces.UnknownWorkspaceError
    >;
    readonly listTrash: (
      input: ProjectListTrashInput,
    ) => Effect.Effect<
      ProjectListTrashResult,
      ProjectManageFileError | KnownWorkspaces.UnknownWorkspaceError
    >;
    readonly manageFile: (
      input: ProjectManageFileInput,
    ) => Effect.Effect<
      ProjectManageFileResult,
      ProjectManageFileError | KnownWorkspaces.UnknownWorkspaceError
    >;
  }
>()("t3/workspace/WorkspaceFileSystem") {}

const UTF8_BOM = "\uFEFF";

async function startsWithUtf8Bom(filePath: string): Promise<boolean> {
  const handle = await NodeFSP.open(
    filePath,
    // O_NONBLOCK keeps a FIFO with no writer from hanging the save.
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) return false;
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(3), 0, 3, 0);
    return bytesRead === 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const toHostPath = (requestedPath: string) =>
    toHostDrivePath(requestedPath).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

  const metadataForPath = Effect.fnUntraced(function* (requestedPath: string) {
    const expandedPath = expandHomePath(
      yield* toHostPath(requestedPath),
      yield* HostProcess.HomeDirectory,
    );
    // Chips ask as soon as an agent's message renders, and touching a network
    // path makes Windows sign in to its host with the user's NTLM credentials.
    if (!path.isAbsolute(expandedPath) || isNetworkPath(expandedPath)) return null;
    const stat = yield* fileSystem.stat(expandedPath).pipe(Effect.option);
    // Server state files answer like missing paths, as readFile refuses them.
    if (stat._tag === "None" || (yield* isServerInternalPath(expandedPath))) return null;
    if (stat.value.type === "Directory") return { kind: "directory" } as const;
    if (stat.value.type !== "File") return { kind: "other" } as const;
    let mimeType: string | undefined;
    if (path.extname(expandedPath) === "" && stat.value.size > 0) {
      mimeType = yield* Effect.tryPromise({
        try: async () => {
          const handle = await NodeFSP.open(
            expandedPath,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
          );
          try {
            if (!(await handle.stat()).isFile()) return undefined;
            const buffer = Buffer.alloc(512);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            return fileHeaderMimeType(buffer.subarray(0, bytesRead));
          } finally {
            await handle.close();
          }
        },
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));
    }
    return {
      kind: "file",
      byteLength: Number(stat.value.size),
      ...(mimeType === undefined ? {} : { mimeType }),
    } satisfies FilesystemEntryMetadata;
  });

  const getMetadata: WorkspaceFileSystem["Service"]["getMetadata"] = Effect.fn(
    "WorkspaceFileSystem.getMetadata",
  )(function* (input) {
    const paths = [...new Set(input.paths)];
    const entries = yield* Effect.forEach(paths, metadataForPath, { concurrency: 8 });
    const byPath = new Map(paths.map((value, index) => [value, entries[index] ?? null]));
    return { entries: input.paths.map((value) => byPath.get(value) ?? null) };
  });

  /** Both paths must already be real paths. */
  const isInsideRealRoot = (realWorkspaceRoot: string, realPath: string) => {
    const relative = path.relative(realWorkspaceRoot, realPath);
    return !(
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    );
  };

  const isProtectedInternalWorkspaceName = (segment: string): boolean => {
    const upper = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
    return upper === ".ANYWORK" || upper === ".T3";
  };

  const isInProtectedInternalFolder = (absolutePath: string): boolean =>
    absolutePath.split(path.sep).some(isProtectedInternalWorkspaceName);

  const MAX_WRITE_FILE_BYTES = 50 * 1024 * 1024;
  const MAX_IMPORT_ATTEMPTS = 500;
  const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

  const decodeStrictBase64 = (raw: string): Buffer | null => {
    const compact = raw.replace(/\s+/g, "");
    if (compact.length % 4 !== 0 || !STRICT_BASE64_RE.test(compact)) {
      return null;
    }
    return Buffer.from(compact, "base64");
  };

  // Reject Git folders, including renamed bare repos whose config/hooks can execute; paths must be normalized.
  // Stop at linked worktrees' .git files since worktrees can sit inside bare repos.
  const isInGitFolder = async (absolutePath: string) => {
    if (absolutePath.split(path.sep).some(isGitMetadataName)) return true;
    for (let folder = path.dirname(absolutePath); ; folder = path.dirname(folder)) {
      const [head, commondir, objects, refs, dotGit] = await Promise.all(
        ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
          NodeFSP.lstat(path.join(folder, name)).catch((error: NodeJS.ErrnoException) => {
            // Any other failure leaves the folder unknown, so the write is refused.
            if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
            throw error;
          }),
        ),
      );
      // Git recognizes HEAD with commondir or objects/refs as a repository.
      if (head && (commondir || (objects && refs))) return true;
      if (dotGit?.isFile() || path.dirname(folder) === folder) return false;
    }
  };

  /**
   * Workspace-relative paths must stay inside the root, symlinks included. An
   * absolute or `~/` path reads a host file in place, such as a report an agent
   * wrote to a temp directory; it gets no root check. A network path does, since
   * Windows signs in to its host with the user's NTLM credentials.
   */
  const resolveReadTarget = Effect.fn("WorkspaceFileSystem.resolveReadTarget")(function* (
    input: ProjectReadFileInput,
  ) {
    const requestedPath = input.relativePath;
    const hostPath =
      requestedPath.startsWith("~/") || requestedPath.startsWith("~\\")
        ? expandHomePath(requestedPath, yield* HostProcess.HomeDirectory)
        : yield* toHostPath(requestedPath);
    if (
      isNetworkPath(hostPath) &&
      !KnownWorkspaces.isWithinRoot(path, path.resolve(hostPath), path.resolve(input.cwd))
    ) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    if (path.isAbsolute(hostPath)) {
      // Native realpath hands Windows a `\\?\` path as written, `..` included,
      // so a network path must be the resolved one the check above approved.
      // Others keep POSIX `link/..` semantics, which resolving first would change.
      const absolutePath = isNetworkPath(hostPath) ? path.resolve(hostPath) : hostPath;
      const realTargetPath = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(absolutePath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: absolutePath,
            operationPath: absolutePath,
            operation: "realpath-target",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      );
      return { relativePath: requestedPath, realTargetPath };
    }

    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });

    const realWorkspaceRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    }).pipe(
      // Storage cleanup removes idle worktrees but keeps their path, so nothing below them exists.
      Effect.catchIf(
        (error) =>
          input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
        () => Effect.succeed(null),
      ),
    );
    if (realWorkspaceRoot === null) {
      return { relativePath: target.relativePath, realTargetPath: null };
    }
    const resolved = yield* Effect.tryPromise({
      try: async () => {
        let candidate = target.absolutePath;
        for (;;) {
          try {
            return {
              realTargetPath: path.join(
                await NodeFSP.realpath(candidate),
                path.relative(candidate, target.absolutePath),
              ),
              exists: candidate === target.absolutePath,
            };
          } catch (error) {
            if (!input.allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") {
              throw error;
            }
            // Like writes, missing reads must check the nearest existing ancestor.
            // An existing entry that cannot resolve is a dangling link, not absence.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              (cause: NodeJS.ErrnoException) => {
                if (cause.code !== "ENOENT") throw cause;
                return false;
              },
            );
            if (exists || path.dirname(candidate) === candidate) throw error;
            candidate = path.dirname(candidate);
          }
        }
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    if (!isInsideRealRoot(realWorkspaceRoot, resolved.realTargetPath)) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: resolved.realTargetPath,
      });
    }
    return {
      relativePath: target.relativePath,
      realTargetPath: resolved.exists ? resolved.realTargetPath : null,
    };
  });

  const readFile: WorkspaceFileSystem["Service"]["readFile"] = Effect.fn(
    "WorkspaceFileSystem.readFile",
  )(function* (input) {
    const target = yield* resolveReadTarget(input);
    const absentResult = {
      relativePath: target.relativePath,
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    };
    const realTargetPath = target.realTargetPath;
    if (realTargetPath === null) return absentResult;
    if (yield* isServerInternalPath(realTargetPath)) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }

    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        // Non-blocking opens prevent FIFO hangs before stat rejects them; Windows lacks the flag.
        try: () =>
          NodeFSP.open(
            realTargetPath,
            NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NONBLOCK ?? 0),
          ),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: realTargetPath,
            operation: "open",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      ),
      (handle) =>
        Effect.gen(function* () {
          if (handle === null) return absentResult;
          const stat = yield* Effect.tryPromise({
            try: () => handle.stat(),
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "stat",
                cause,
              }),
          });
          if (!stat.isFile()) {
            return yield* new WorkspacePathNotFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          }

          const bytesToRead = Math.min(stat.size, PROJECT_READ_FILE_MAX_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          let offset = 0;
          while (offset < bytesToRead) {
            const { bytesRead } = yield* Effect.tryPromise({
              try: () => handle.read(buffer, offset, bytesToRead - offset, offset),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "read",
                  cause,
                }),
            });
            if (bytesRead <= 0) break;
            offset += bytesRead;
          }
          const fileBytes = buffer.subarray(0, offset);
          const truncated = stat.size > PROJECT_READ_FILE_MAX_BYTES;
          const binaryFileError = () =>
            new WorkspaceBinaryFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          if (fileBytes.includes(0)) return yield* binaryFileError();
          // Fatal decoding rejects invalid UTF-8, since U+FFFD contents would corrupt the file on save.
          // Streaming decode drops a character the byte limit split, instead of rejecting it.
          const contents = yield* Effect.try({
            try: () =>
              new TextDecoder("utf-8", { fatal: true }).decode(fileBytes, { stream: truncated }),
            catch: binaryFileError,
          });
          return { relativePath: target.relativePath, contents, byteLength: stat.size, truncated };
        }),
      (handle) =>
        handle === null
          ? Effect.void
          : Effect.tryPromise({
              try: () => handle.close(),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "close",
                  cause,
                }),
            }),
    );
  });

  // Resolve existing ancestors and reject dangling links so creation cannot follow symlinks outside root.
  // When `allowHostPath` is explicitly set on an absolute/`~/` target, allow updating an existing
  // non-internal, non-git regular host file in place (never creating new files outside workspaces).
  const resolveWriteTarget = Effect.fn("WorkspaceFileSystem.resolveWriteTarget")(function* (
    input: Pick<ProjectWriteFileInput, "cwd" | "relativePath" | "allowHostPath">,
  ) {
    const inGitFolder = Effect.fn("WorkspaceFileSystem.inGitFolder")(
      (checkedPath: string, resolvedForError: string) =>
        Effect.tryPromise({
          try: () => isInGitFolder(checkedPath),
          catch: (cause) =>
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: resolvedForError,
              operationPath: checkedPath,
              operation: "stat",
              cause,
            }),
        }),
    );

    if (input.allowHostPath === true) {
      const requestedPath = input.relativePath;
      const hostPath =
        requestedPath.startsWith("~/") || requestedPath.startsWith("~\\")
          ? expandHomePath(requestedPath, yield* HostProcess.HomeDirectory)
          : yield* toHostPath(requestedPath);
      if (isNetworkPath(hostPath)) {
        return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
        });
      }
      if (path.isAbsolute(hostPath)) {
        const namedPath = path.resolve(hostPath);
        if (isInProtectedInternalFolder(namedPath) || (yield* inGitFolder(namedPath, namedPath))) {
          return yield* new WorkspaceFilePathEscapeError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedWorkspaceRoot: input.cwd,
            resolvedPath: namedPath,
          });
        }
        const realTargetPath = yield* Effect.tryPromise({
          try: () => NodeFSP.realpath(hostPath),
          catch: (cause) =>
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: hostPath,
              operationPath: hostPath,
              operation: "realpath-target",
              cause,
            }),
        });
        const stat = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(realTargetPath),
          catch: (cause) =>
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
              operationPath: realTargetPath,
              operation: "stat",
              cause,
            }),
        });
        if (!stat.isFile() || stat.isSymbolicLink()) {
          return yield* new WorkspacePathNotFileError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
          });
        }
        if (yield* isServerInternalPath(realTargetPath)) {
          return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
          });
        }
        if (
          isInProtectedInternalFolder(realTargetPath) ||
          (yield* inGitFolder(realTargetPath, realTargetPath))
        ) {
          return yield* new WorkspaceFilePathEscapeError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedWorkspaceRoot: input.cwd,
            resolvedPath: realTargetPath,
          });
        }

        const realWorkspaceRoot = yield* Effect.tryPromise({
          try: () => NodeFSP.realpath(path.resolve(input.cwd)),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (realWorkspaceRoot !== null && isInsideRealRoot(realWorkspaceRoot, realTargetPath)) {
          const workspaceRel = path.relative(realWorkspaceRoot, realTargetPath);
          if (workspaceRel.length > 0) {
            return {
              relativePath: requestedPath,
              realTargetPath,
              isHostFile: false as const,
            };
          }
        }
        return {
          relativePath: requestedPath,
          realTargetPath,
          isHostFile: true as const,
        };
      }
    }

    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const realWorkspaceRoot = yield* Effect.tryPromise({
      // Resolve `..` in cwd the way the relative path was resolved, before following links.
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });

    // Split the host path, not the display relativePath: on POSIX `\` is a file name character.
    const segments = path.relative(input.cwd, target.absolutePath).split(path.sep);
    const realTargetPath = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await NodeFSP.realpath(candidate), ...segments.slice(depth));
          } catch (error) {
            // Only a missing entry is skipped; one that exists but cannot resolve is a dangling link.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    // The path as named is checked too: a `.git/config` symlink resolves away the `.git`.
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);
    const realRelativePath = path.relative(realWorkspaceRoot, realTargetPath);
    if (
      !isInsideRealRoot(realWorkspaceRoot, realTargetPath) ||
      (yield* inGitFolder(realTargetPath, realTargetPath)) ||
      (yield* inGitFolder(namedTargetPath, realTargetPath)) ||
      isInProtectedInternalFolder(realRelativePath) ||
      isInProtectedInternalFolder(target.relativePath)
    ) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }
    return {
      relativePath: target.relativePath,
      realTargetPath,
      isHostFile: false as const,
    };
  });

  const writeFile: WorkspaceFileSystem["Service"]["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const target = yield* resolveWriteTarget(input);
    const realTargetPath = target.realTargetPath;
    const replacesFile =
      target.isHostFile ||
      (yield* fileSystem.exists(realTargetPath).pipe(Effect.orElseSucceed(() => false)));
    const isBase64 = input.encoding === "base64";
    // readFile decodes the BOM away, so an editor save would otherwise drop it from the file.
    const keepsBom =
      !isBase64 &&
      replacesFile &&
      !input.contents.startsWith(UTF8_BOM) &&
      (yield* Effect.promise(() => startsWithUtf8Bom(realTargetPath)));
    let payload: string | Uint8Array;
    if (isBase64) {
      const decoded = decodeStrictBase64(input.contents);
      if (!decoded) {
        return yield* new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause: new Error("Invalid base64 payload."),
        });
      }
      if (decoded.byteLength > MAX_WRITE_FILE_BYTES) {
        return yield* new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause: new Error("Binary file write exceeds the 50 MiB limit."),
        });
      }
      payload = decoded;
    } else {
      const textPayload = keepsBom ? UTF8_BOM + input.contents : input.contents;
      if (Buffer.byteLength(textPayload, "utf8") > MAX_WRITE_FILE_BYTES) {
        return yield* new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause: new Error("Text file write exceeds the 50 MiB limit."),
        });
      }
      payload = textPayload;
    }

    if (!target.isHostFile) {
      yield* fileSystem.makeDirectory(path.dirname(realTargetPath), { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
              operationPath: path.dirname(realTargetPath),
              operation: "make-directory",
              cause,
            }),
        ),
      );
    }
    yield* Effect.tryPromise({
      // A symlink swapped in after the check is not followed. Windows lacks O_NOFOLLOW.
      // Host-file updates omit O_CREAT so they can never create a new file outside workspaces.
      try: () =>
        NodeFSP.writeFile(realTargetPath, payload, {
          flag:
            NodeFS.constants.O_WRONLY |
            (target.isHostFile ? 0 : NodeFS.constants.O_CREAT) |
            NodeFS.constants.O_TRUNC |
            (NodeFS.constants.O_NOFOLLOW ?? 0),
        }),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause,
        }),
    });
    // Editor autosave overwrites existing files, which leaves the indexed paths unchanged, and
    // fff's watcher applies the new contents on its own. A forced rescan re-walks the whole
    // workspace, and the save would wait for it.
    if (!replacesFile && !target.isHostFile) {
      yield* workspaceEntries.refresh(input.cwd);
    }
    const fileRevision = yield* Effect.promise(() => readFileRevision(realTargetPath));
    return {
      relativePath: target.relativePath,
      ...(fileRevision !== undefined ? { fileRevision } : {}),
    };
  });

  const buildAvailablePathCandidate = (basePath: string, attempt: number): string => {
    if (attempt === 1) return basePath;
    const lastSlash = basePath.lastIndexOf("/");
    const dot = basePath.lastIndexOf(".");
    const hasExtension = dot > lastSlash + 1;
    const stem = hasExtension ? basePath.slice(0, dot) : basePath;
    const extension = hasExtension ? basePath.slice(dot) : "";
    return `${stem} (${attempt})${extension}`;
  };

  const importFiles: WorkspaceFileSystem["Service"]["importFiles"] = Effect.fn(
    "WorkspaceFileSystem.importFiles",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const directoryPath =
      input.directoryPath === undefined || input.directoryPath === "" || input.directoryPath === "."
        ? ""
        : input.directoryPath;
    const operationError = (relativePath: string, resolvedPath: string, cause: unknown) =>
      new WorkspaceFileSystemOperationError({
        workspaceRoot: input.cwd,
        relativePath,
        resolvedPath,
        operationPath: resolvedPath,
        operation: "write-file",
        cause,
      });
    const written: string[] = [];
    for (const file of input.files) {
      const basePath = directoryPath === "" ? file.name : `${directoryPath}/${file.name}`;
      if (
        file.name === "." ||
        file.name === ".." ||
        file.name.includes("/") ||
        file.name.includes("\\") ||
        file.name.includes("\0")
      ) {
        return yield* operationError(
          basePath,
          basePath,
          new Error(`Invalid import file name '${file.name}'.`),
        );
      }
      const bytes = decodeStrictBase64(file.contentsBase64);
      if (!bytes) {
        return yield* operationError(
          basePath,
          basePath,
          new Error(`Invalid base64 payload for '${file.name}'.`),
        );
      }
      if (bytes.byteLength > PROJECT_IMPORT_FILE_MAX_BYTES) {
        return yield* operationError(
          basePath,
          basePath,
          new Error(`Import file '${file.name}' exceeds the size limit.`),
        );
      }
      // Atomic O_EXCL creation with retry guarantees concurrent imports never overwrite each other.
      let importedRelativePath: string | null = null;
      for (let attempt = 1; attempt <= MAX_IMPORT_ATTEMPTS; attempt++) {
        const candidatePath = buildAvailablePathCandidate(basePath, attempt);
        const target = yield* resolveWriteTarget({ cwd: input.cwd, relativePath: candidatePath });
        yield* fileSystem
          .makeDirectory(path.dirname(target.realTargetPath), { recursive: true })
          .pipe(
            Effect.mapError((cause) =>
              operationError(target.relativePath, path.dirname(target.realTargetPath), cause),
            ),
          );
        const writeResult = yield* Effect.tryPromise({
          try: async () => {
            try {
              await NodeFSP.writeFile(target.realTargetPath, bytes, {
                flag:
                  NodeFS.constants.O_WRONLY |
                  NodeFS.constants.O_CREAT |
                  NodeFS.constants.O_EXCL |
                  (NodeFS.constants.O_NOFOLLOW ?? 0),
              });
              return "written" as const;
            } catch (error) {
              if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
                return "exists" as const;
              }
              throw error;
            }
          },
          catch: (cause) => operationError(target.relativePath, target.realTargetPath, cause),
        });
        if (writeResult === "written") {
          importedRelativePath = target.relativePath;
          break;
        }
      }
      if (importedRelativePath === null) {
        return yield* operationError(
          basePath,
          basePath,
          new Error(`No available filename found for '${file.name}'.`),
        );
      }
      written.push(importedRelativePath);
    }
    if (written.length > 0) {
      yield* workspaceEntries.refresh(input.cwd);
    }
    return { relativePaths: written };
  });

  const isProjectInstructionsError = Schema.is(ProjectInstructionsError);
  const isProjectManageFileError = Schema.is(ProjectManageFileError);

  const readInstructions: WorkspaceFileSystem["Service"]["readInstructions"] = Effect.fn(
    "WorkspaceFileSystem.readInstructions",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    return yield* Effect.tryPromise({
      try: () => readProjectInstructionsOnDisk(input.cwd),
      catch: (cause) =>
        isProjectInstructionsError(cause)
          ? cause
          : new ProjectInstructionsError({
              cwd: input.cwd,
              message: "Failed to read project instructions.",
              cause,
            }),
    });
  });

  const writeInstructions: WorkspaceFileSystem["Service"]["writeInstructions"] = Effect.fn(
    "WorkspaceFileSystem.writeInstructions",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const preferCopyMirrors = yield* HostProcess.isWindows;
    const result = yield* Effect.tryPromise({
      try: () =>
        writeProjectInstructionsOnDisk({
          cwd: input.cwd,
          contents: input.contents,
          preferCopyMirrors,
        }),
      catch: (cause) =>
        isProjectInstructionsError(cause)
          ? cause
          : new ProjectInstructionsError({
              cwd: input.cwd,
              message: "Failed to save project instructions.",
              cause,
            }),
    });
    yield* workspaceEntries.refresh(input.cwd);
    return result;
  });

  const listTrash: WorkspaceFileSystem["Service"]["listTrash"] = Effect.fn(
    "WorkspaceFileSystem.listTrash",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const entries = yield* Effect.tryPromise({
      try: () => listTrashOnDisk(input.cwd),
      catch: (cause) =>
        isProjectManageFileError(cause)
          ? cause
          : new ProjectManageFileError({
              cwd: input.cwd,
              message: "Failed to list trash.",
              cause,
            }),
    });
    return { entries };
  });

  const manageFile: WorkspaceFileSystem["Service"]["manageFile"] = Effect.fn(
    "WorkspaceFileSystem.manageFile",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const mapManageError = (cause: unknown, relativePath?: string) =>
      isProjectManageFileError(cause)
        ? cause
        : new ProjectManageFileError({
            cwd: input.cwd,
            ...(relativePath ? { relativePath } : {}),
            message: "Workspace file operation failed.",
            cause,
          });

    switch (input.action) {
      case "create-folder": {
        const result = yield* Effect.tryPromise({
          try: () => createFolderOnDisk({ cwd: input.cwd, relativePath: input.relativePath }),
          catch: (cause) => mapManageError(cause, input.relativePath),
        });
        yield* workspaceEntries.refresh(input.cwd);
        return { relativePath: result.relativePath };
      }
      case "rename": {
        const result = yield* Effect.tryPromise({
          try: () =>
            renameEntryOnDisk({
              cwd: input.cwd,
              relativePath: input.relativePath,
              newRelativePath: input.newRelativePath,
            }),
          catch: (cause) => mapManageError(cause, input.relativePath),
        });
        yield* workspaceEntries.refresh(input.cwd);
        return { relativePath: result.relativePath };
      }
      case "trash": {
        const now = yield* DateTime.now;
        const trashEntry = yield* Effect.tryPromise({
          try: () =>
            moveEntryToTrashOnDisk({ cwd: input.cwd, relativePath: input.relativePath, now }),
          catch: (cause) => mapManageError(cause, input.relativePath),
        });
        yield* workspaceEntries.refresh(input.cwd);
        return { relativePath: trashEntry.originalPath, trashEntry };
      }
      case "restore-trash": {
        const result = yield* Effect.tryPromise({
          try: () => restoreTrashEntryOnDisk({ cwd: input.cwd, trashId: input.trashId }),
          catch: (cause) => mapManageError(cause),
        });
        yield* workspaceEntries.refresh(input.cwd);
        return { relativePath: result.relativePath };
      }
      case "empty-trash": {
        const result = yield* Effect.tryPromise({
          try: () =>
            emptyTrashOnDisk({
              cwd: input.cwd,
              ...(input.trashId !== undefined ? { trashId: input.trashId } : {}),
            }),
          catch: (cause) => mapManageError(cause),
        });
        return { removedCount: NonNegativeInt.make(result.removedCount) };
      }
    }
  });

  return WorkspaceFileSystem.of({
    getMetadata,
    readFile,
    writeFile,
    importFiles,
    readInstructions,
    writeInstructions,
    listTrash,
    manageFile,
  });
});

export const layer = Layer.effect(WorkspaceFileSystem, make);
