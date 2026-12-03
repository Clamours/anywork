import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  classifyDeliverableCategory,
  deliverableExtensionOf,
  deliverableFileNameOf,
  deliverableHostKindForPath,
  PRESENT_FILES_TOOL_NAME,
} from "@t3tools/shared/deliverables";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeIsServerInternalPath } from "../../../auth/serverInternalPaths.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { isWithinRoot } from "../../../workspace/KnownWorkspaces.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DeliverableToolkit } from "./tools.ts";

const PROTECTED_WORKSPACE_INTERNAL_SEGMENTS = new Set([".anywork", ".git", ".t3"]);

function hasProtectedWorkspaceSegment(posixRelativePath: string): boolean {
  return posixRelativePath
    .split("/")
    .some((segment) => PROTECTED_WORKSPACE_INTERNAL_SEGMENTS.has(segment.toLowerCase()));
}

function hasBlockedExternalSegment(filePath: string): boolean {
  const segments = filePath
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (segment === ".git") return true;
    if (segment === ".anywork" && segments[index + 1] === "tmp") return true;
  }
  return false;
}

function isOfficeLockFileName(fileName: string): boolean {
  return fileName.startsWith("~$");
}

const resolveWorkspaceRootForCaller = Effect.fn("DeliverableToolkit.resolveWorkspaceRootForCaller")(
  function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const { thread } = yield* McpInvocationContext.requireThreadScope(
      scope,
      PRESENT_FILES_TOOL_NAME,
    );
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const shell = yield* threads
      .getThreadShell(thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: "Calling thread could not be resolved.",
      });
    }
    const projectSnapshot = yield* projects.snapshot.pipe(Effect.orElseSucceed(() => null));
    const project =
      projectSnapshot?.projects.find(
        (candidate) => candidate.id === shell.projectId && candidate.deletedAt === null,
      ) ?? null;
    const rawRoot = shell.worktreePath ?? project?.workspaceRoot ?? null;
    if (rawRoot === null || rawRoot.trim().length === 0) {
      return null;
    }
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolvedRoot = path.resolve(rawRoot);
    return yield* fileSystem.realPath(resolvedRoot).pipe(Effect.orElseSucceed(() => null));
  },
);

const resolvePresentedFile = Effect.fn("DeliverableToolkit.resolvePresentedFile")(
  function* (input: {
    readonly realRoot: string | null;
    readonly isServerInternalPath: (filePath: string) => Effect.Effect<boolean>;
    readonly rawPath: string;
    readonly title?: string | undefined;
    readonly description?: string | undefined;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const trimmed = input.rawPath.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Invalid file path: '${input.rawPath}'.`,
      });
    }
    const expanded =
      trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? expandHomePath(trimmed, homeDirectory)
        : trimmed;
    const isAbsolute = path.isAbsolute(expanded);
    if (!isAbsolute && input.realRoot === null) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `This thread has no workspace directory to resolve relative path '${trimmed}'. Pass an absolute path instead.`,
      });
    }
    const candidate = isAbsolute ? path.resolve(expanded) : path.resolve(input.realRoot!, expanded);
    if (
      isNetworkPath(expanded) &&
      (input.realRoot === null || !isWithinRoot(path, candidate, input.realRoot))
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Network path '${trimmed}' cannot be presented as a deliverable.`,
      });
    }
    const realTarget = yield* fileSystem.realPath(candidate).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `File not found: '${trimmed}'.`,
          }),
      ),
    );
    if (yield* input.isServerInternalPath(realTarget)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Internal or scratch path '${trimmed}' cannot be presented as a deliverable.`,
      });
    }
    const rel = input.realRoot !== null ? path.relative(input.realRoot, realTarget) : "";
    const isWorkspaceFile =
      input.realRoot !== null && rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    const posixRel = isWorkspaceFile ? rel.replace(/\\/g, "/") : null;
    if (
      (posixRel !== null && hasProtectedWorkspaceSegment(posixRel)) ||
      (posixRel === null && hasBlockedExternalSegment(realTarget))
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Internal or scratch path '${posixRel ?? realTarget}' cannot be presented as a deliverable. Save final deliverables outside scratch or internal directories.`,
      });
    }
    const displayPath = posixRel ?? realTarget;
    const fileName = deliverableFileNameOf(displayPath);
    if (isOfficeLockFileName(fileName)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Temporary Office lock file '${displayPath}' cannot be presented as a deliverable.`,
      });
    }
    const stat = yield* fileSystem.stat(realTarget).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Could not inspect file '${displayPath}'.`,
          }),
      ),
    );
    if (stat.type !== "File") {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Path '${displayPath}' is not a regular file.`,
      });
    }
    const title = input.title?.trim() || fileName;
    const description = input.description?.trim() || undefined;
    const extension = deliverableExtensionOf(displayPath).toUpperCase();
    const category =
      classifyDeliverableCategory(displayPath, filePreviewKind({ name: displayPath })) ??
      "documents";
    const hostKind = deliverableHostKindForPath(displayPath);
    const sizeBytes = Math.max(0, Math.trunc(Number(stat.size)));
    return {
      path: realTarget,
      relativePath: displayPath,
      isWorkspaceFile,
      title,
      ...(description === undefined ? {} : { description }),
      extension,
      category,
      hostKind,
      sizeBytes,
    };
  },
);

const handlers = {
  present_files: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const realRoot = yield* resolveWorkspaceRootForCaller();
      const isServerInternalPath = yield* makeIsServerInternalPath;
      const seen = new Set<string>();
      const presented: Array<{
        readonly path: string;
        readonly relativePath: string;
        readonly isWorkspaceFile: boolean;
        readonly title: string;
        readonly description?: string;
        readonly extension: string;
        readonly category: "documents" | "slides" | "spreadsheets" | "pdfs" | "images";
        readonly hostKind: "word" | "excel" | "powerpoint" | "pdf" | "office" | "document";
        readonly sizeBytes: number;
      }> = [];
      for (const file of input.files) {
        const resolved = yield* resolvePresentedFile({
          realRoot,
          isServerInternalPath,
          rawPath: file.path,
          title: file.title,
          description: file.description,
        });
        const dedupeKey = resolved.path.normalize("NFC").toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        presented.push(resolved);
      }
      return { files: presented };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof DeliverableToolkit.tools>;

export const layer = McpToolAccess.toLayer(DeliverableToolkit, handlers);
