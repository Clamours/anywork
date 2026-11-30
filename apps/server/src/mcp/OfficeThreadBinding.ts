import {
  CommandId,
  type OfficeHostApp,
  type ThreadId,
  type ThreadOfficeDocument,
  type ThreadOfficeDocumentInput,
} from "@t3tools/contracts";
import {
  normalizeLocalDocumentPath,
  upsertThreadOfficeDocument,
} from "@t3tools/shared/officeToolSummary";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";

import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/**
 * Resolve a local Office document path into a canonical POSIX path relative to
 * `workspaceRoot`, enforcing strict filesystem containment (no traversal or
 * symlink escape). Returns `null` for cloud URLs, non-existent files, or paths
 * outside `workspaceRoot`.
 */
export const resolveWorkspaceRelativeOfficeDocumentPath = Effect.fn(
  "OfficeThreadBinding.resolveWorkspaceRelativeOfficeDocumentPath",
)(function* (input: {
  readonly documentUrl: string | null | undefined;
  readonly workspaceRoot: string | null | undefined;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): Effect.fn.Return<string | null> {
  const localPath = normalizeLocalDocumentPath(input.documentUrl);
  const workspaceRoot = input.workspaceRoot?.trim();
  if (localPath === null || !workspaceRoot) return null;

  const realRoot = yield* input.fileSystem
    .realPath(workspaceRoot)
    .pipe(Effect.orElseSucceed(() => null));
  if (realRoot === null) return null;

  const resolvedTarget = input.path.resolve(localPath);
  const realTarget = yield* input.fileSystem
    .realPath(resolvedTarget)
    .pipe(Effect.orElseSucceed(() => null));
  if (realTarget === null) return null;

  const rel = input.path.relative(realRoot, realTarget);
  if (rel === "" || rel.startsWith("..") || input.path.isAbsolute(rel)) {
    return null;
  }

  // Normalize Windows separators to POSIX workspace-relative paths.
  return rel.replace(/\\/g, "/");
});

/**
 * Normalize an incoming Office document record on the server: never trust a
 * caller-supplied `workspaceRelativePath`; recompute it via canonical containment
 * against the owning project/worktree root.
 */
export const normalizeOfficeDocumentForWorkspace = Effect.fn(
  "OfficeThreadBinding.normalizeOfficeDocumentForWorkspace",
)(function* (input: {
  readonly officeDocument: ThreadOfficeDocumentInput;
  readonly workspaceRoot: string | null | undefined;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): Effect.fn.Return<ThreadOfficeDocument> {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const documentUrl = input.officeDocument.documentUrl?.trim() || null;
  const workspaceRelativePath = yield* resolveWorkspaceRelativeOfficeDocumentPath({
    documentUrl,
    workspaceRoot: input.workspaceRoot,
    fileSystem: input.fileSystem,
    path: input.path,
  });

  return {
    hostApp: input.officeDocument.hostApp,
    documentTitle: input.officeDocument.documentTitle.trim(),
    documentUrl,
    workspaceRelativePath,
    lastActiveAt: input.officeDocument.lastActiveAt ?? nowIso,
  };
});

export interface PersistOfficeDocumentDeps {
  readonly threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "getThreadShell" | "dispatch"
  >;
  readonly projects: Pick<ProjectService.ProjectService["Service"], "getById"> | undefined;
  readonly fileSystem: FileSystem.FileSystem | undefined;
  readonly path: Path.Path | undefined;
  readonly random: SecureRandom.SecureRandom["Service"] | undefined;
}

/**
 * Idempotently persist an associated Office document onto a thread's durable
 * metadata. Skips dispatching if the thread already records the exact same
 * top document binding, and swallows errors so metadata persistence never
 * interrupts live Office tool execution or WebSocket state updates.
 */
export const persistOfficeDocumentForThread = Effect.fn(
  "OfficeThreadBinding.persistOfficeDocumentForThread",
)(function* (
  input: {
    readonly threadId: ThreadId;
    readonly hostApp: OfficeHostApp;
    readonly documentTitle: string | null | undefined;
    readonly documentUrl?: string | null | undefined;
  },
  deps: PersistOfficeDocumentDeps,
): Effect.fn.Return<boolean> {
  const trimmedTitle = input.documentTitle?.trim();
  if (!trimmedTitle) return false;

  const shell = yield* deps.threads
    .getThreadShell(input.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (shell === null || shell.deletedAt !== null) return false;

  let workspaceRoot: string | null = shell.worktreePath ?? null;
  if (workspaceRoot === null && deps.projects !== undefined) {
    const project = yield* deps.projects
      .getById(shell.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(project)) {
      workspaceRoot = project.value.workspaceRoot;
    }
  }

  const documentUrl = input.documentUrl?.trim() || null;
  const workspaceRelativePath =
    deps.fileSystem !== undefined && deps.path !== undefined
      ? yield* resolveWorkspaceRelativeOfficeDocumentPath({
          documentUrl,
          workspaceRoot,
          fileSystem: deps.fileSystem,
          path: deps.path,
        })
      : null;

  const now = yield* DateTime.now;
  const nowIso = DateTime.formatIso(now);
  const candidate: ThreadOfficeDocument = {
    hostApp: input.hostApp,
    documentTitle: trimmedTitle,
    documentUrl,
    workspaceRelativePath,
    lastActiveAt: nowIso,
  };

  const { changed } = upsertThreadOfficeDocument(shell.officeDocuments ?? [], candidate);
  if (!changed) return false;

  const suffix =
    deps.random !== undefined
      ? yield* deps.random.uuidV4()
      : `${DateTime.toEpochMillis(now)}-${yield* Random.nextInt}`;

  yield* deps.threads
    .dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`office-doc:${suffix}`),
      threadId: input.threadId,
      officeDocument: candidate,
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to persist Office document binding on thread", {
          threadId: input.threadId,
          hostApp: input.hostApp,
          cause,
        }),
      ),
    );
  return true;
});

/** Convenience wrapper that resolves optional Effect services from context (for MCP handlers). */
export const persistOfficeDocumentForThreadFromContext = Effect.fn(
  "OfficeThreadBinding.persistOfficeDocumentForThreadFromContext",
)(function* (input: {
  readonly threadId: ThreadId;
  readonly hostApp: OfficeHostApp;
  readonly documentTitle: string | null | undefined;
  readonly documentUrl?: string | null | undefined;
}): Effect.fn.Return<boolean> {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  if (Option.isNone(threadsOpt)) return false;
  const projectsOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);

  return yield* persistOfficeDocumentForThread(input, {
    threads: threadsOpt.value,
    projects: Option.getOrUndefined(projectsOpt),
    fileSystem: Option.getOrUndefined(fsOpt),
    path: Option.getOrUndefined(pathOpt),
    random: Option.getOrUndefined(randomOpt),
  });
});
