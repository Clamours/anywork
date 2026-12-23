import {
  OFFICE_DOCUMENT_CHECK_TOOL_NAME,
  OFFICE_DOCUMENT_PREVIEW_TOOL_NAME,
  OFFICE_RUNTIME_PREPARE_TOOL_NAME,
  type OfficeRuntimeError,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as OfficeRuntimeService from "../../../office/OfficeRuntimeService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { OfficeDocumentToolkit } from "./tools.ts";

const resolveWorkspaceRootForCaller = Effect.fn(
  "OfficeDocumentToolkit.resolveWorkspaceRootForCaller",
)(function* (toolName: string) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, toolName);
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
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread has no workspace directory to inspect Office documents from.",
    });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.realPath(path.resolve(rawRoot)).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Workspace directory does not exist on disk.",
        }),
    ),
  );
});

function mapOfficeRuntimeFailure(error: OfficeRuntimeError): OrchestratorMcpFailure {
  const hint = error.installHint ? ` Install hint: ${error.installHint}` : "";
  const code =
    error.code === "invalid_input" || error.code === "path_out_of_bounds"
      ? "invalid_request"
      : "orchestration_error";
  return new OrchestratorMcpFailure({
    code,
    message: `${error.message}${hint}`,
  });
}

const handlers = {
  [OFFICE_DOCUMENT_PREVIEW_TOOL_NAME]: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const workspaceRoot = yield* resolveWorkspaceRootForCaller(OFFICE_DOCUMENT_PREVIEW_TOOL_NAME);
      const officeRuntime = yield* OfficeRuntimeService.OfficeRuntimeService;
      return yield* officeRuntime
        .renderDocumentPreview({
          workspaceRoot,
          documentPath: input.path,
          ...(input.pages !== undefined ? { pages: input.pages } : {}),
          ...(input.dpi !== undefined ? { dpi: input.dpi } : {}),
          ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
          ...(input.montage !== undefined ? { montage: input.montage } : {}),
        })
        .pipe(Effect.mapError(mapOfficeRuntimeFailure));
    }),
  ),
  [OFFICE_DOCUMENT_CHECK_TOOL_NAME]: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const workspaceRoot = yield* resolveWorkspaceRootForCaller(OFFICE_DOCUMENT_CHECK_TOOL_NAME);
      const officeRuntime = yield* OfficeRuntimeService.OfficeRuntimeService;
      return yield* officeRuntime
        .checkDocument({
          workspaceRoot,
          documentPath: input.path,
          ...(input.originalPath !== undefined ? { originalPath: input.originalPath } : {}),
          ...(input.recalculateFormulas !== undefined
            ? { recalculateFormulas: input.recalculateFormulas }
            : {}),
        })
        .pipe(Effect.mapError(mapOfficeRuntimeFailure));
    }),
  ),
  [OFFICE_RUNTIME_PREPARE_TOOL_NAME]: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const officeRuntime = yield* OfficeRuntimeService.OfficeRuntimeService;
      const status = yield* officeRuntime
        .prepare({
          installSkills: false,
          ...(input.force !== undefined ? { force: input.force } : {}),
        })
        .pipe(Effect.mapError(mapOfficeRuntimeFailure));
      return {
        ready: status.python.ready,
        source: status.python.source,
        pythonPath: status.python.pythonPath,
        pythonVersion: status.python.version,
        scriptsDir: status.scriptsDir,
        sofficePath: status.libreOffice.executablePath,
        skillsInstalled: status.skills.installed,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof OfficeDocumentToolkit.tools>;

export const layer = McpToolAccess.toLayer(OfficeDocumentToolkit, handlers);
