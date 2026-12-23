import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OFFICE_DOCUMENT_CHECK_TOOL_NAME,
  OFFICE_DOCUMENT_PREVIEW_TOOL_NAME,
  OFFICE_RUNTIME_PREPARE_TOOL_NAME,
  OfficeRuntimeError,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as OfficeRuntimeService from "../../../office/OfficeRuntimeService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OfficeDocumentHandlers from "./handlers.ts";
import { OfficeDocumentToolkit } from "./tools.ts";

const THREAD_ID = ThreadId.make("thread-office-doc-test");
const PROJECT_ID = ProjectId.make("project-office-doc-test");
const ENVIRONMENT_ID = EnvironmentId.make("env-office-doc-test");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "test",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "session-office-1",
    providerInstanceId: ProviderInstanceId.make("acpRegistry_devin"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const makeLayer = (
  workspaceRoot: string,
  runtimeMock: Partial<OfficeRuntimeService.OfficeRuntimeService["Service"]>,
) => {
  const now = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");
  const shell = {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    worktreePath: null,
    deletedAt: null,
    runtimeMode: "full-access",
    interactionMode: "default",
    lineage: { parentThreadId: null, relationshipToParent: null },
  } as unknown as OrchestrationV2ThreadShell;
  return Layer.mergeAll(
    NodeServices.layer,
    McpToolAccess.HandlersLayer.layer(OfficeDocumentHandlers.layer),
    Layer.succeed(McpInvocationContext.McpInvocationContext, makeScope()),
    Layer.mock(OfficeRuntimeService.OfficeRuntimeService)(runtimeMock),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(shell),
    }),
    Layer.mock(ProjectService.ProjectService)({
      snapshot: Effect.succeed({
        projects: [
          {
            id: PROJECT_ID,
            title: "Deck Folder",
            workspaceRoot,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      } as unknown as Effect.Success<ProjectService.ProjectService["Service"]["snapshot"]>),
    }),
  );
};

it.effect(
  "office_document_preview forwards workspace root and render options to OfficeRuntimeService",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-doc-mcp-" }),
      );
      const seen: Array<{ readonly workspaceRoot: string; readonly documentPath: string }> = [];

      const outcome = yield* Effect.gen(function* () {
        const toolkit = yield* OfficeDocumentToolkit;
        const result = yield* toolkit.handle(OFFICE_DOCUMENT_PREVIEW_TOOL_NAME, {
          path: "deck.pptx",
          pages: "1-2",
          montage: true,
        });
        return Stream.isStream(result)
          ? Option.getOrThrow(yield* Stream.run(result, Sink.last()))
          : result;
      }).pipe(
        Effect.provide(
          makeLayer(workspace, {
            renderDocumentPreview: (input) => {
              seen.push({ workspaceRoot: input.workspaceRoot, documentPath: input.documentPath });
              return Effect.succeed({
                documentPath: path.join(workspace, "deck.pptx"),
                documentRelativePath: "deck.pptx",
                pageCount: 2,
                renderedPages: [
                  {
                    pageNumber: 1,
                    path: path.join(workspace, ".anywork/tmp/office-preview/deck/page-001.png"),
                    relativePath: ".anywork/tmp/office-preview/deck/page-001.png",
                    width: 1280,
                    height: 720,
                  },
                ],
                montagePath: path.join(workspace, ".anywork/tmp/office-preview/deck/montage.png"),
                montageRelativePath: ".anywork/tmp/office-preview/deck/montage.png",
                libreOfficeUsed: true,
                sandboxBackend: "seatbelt",
                warnings: [],
              });
            },
          }),
        ),
      );

      expect(seen).toEqual([{ workspaceRoot: workspace, documentPath: "deck.pptx" }]);
      expect(outcome).toMatchObject({
        isFailure: false,
        result: {
          documentRelativePath: "deck.pptx",
          pageCount: 2,
          libreOfficeUsed: true,
        },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "office_document_check forwards originalPath and maps OfficeRuntimeError install hints to structured MCP failures",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspace = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-doc-err-" }),
      );
      const seen: Array<{
        readonly documentPath: string;
        readonly originalPath: string | undefined;
      }> = [];

      const outcome = yield* Effect.gen(function* () {
        const toolkit = yield* OfficeDocumentToolkit;
        const result = yield* toolkit.handle(OFFICE_DOCUMENT_CHECK_TOOL_NAME, {
          path: "model.xlsx",
          originalPath: "source.xlsx",
        });
        return Stream.isStream(result)
          ? Option.getOrThrow(yield* Stream.run(result, Sink.last()))
          : result;
      }).pipe(
        Effect.provide(
          makeLayer(workspace, {
            checkDocument: (input) => {
              seen.push({
                documentPath: input.documentPath,
                originalPath: input.originalPath,
              });
              return Effect.fail(
                new OfficeRuntimeError({
                  code: "uv_not_found",
                  message: "Could not find uv.",
                  installHint: "brew install uv",
                }),
              );
            },
          }),
        ),
      );

      expect(seen).toEqual([{ documentPath: "model.xlsx", originalPath: "source.xlsx" }]);
      expect(outcome).toMatchObject({
        isFailure: true,
        result: {
          code: "orchestration_error",
          message: "Could not find uv. Install hint: brew install uv",
        },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "office_runtime_prepare triggers on-demand Office runtime provisioning and returns pythonPath and scriptsDir",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspace = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-prep-mcp-" }),
      );
      const calls: Array<{ readonly installSkills: boolean | undefined }> = [];

      const outcome = yield* Effect.gen(function* () {
        const toolkit = yield* OfficeDocumentToolkit;
        const result = yield* toolkit.handle(OFFICE_RUNTIME_PREPARE_TOOL_NAME, {});
        return Stream.isStream(result)
          ? Option.getOrThrow(yield* Stream.run(result, Sink.last()))
          : result;
      }).pipe(
        Effect.provide(
          makeLayer(workspace, {
            prepare: (input) => {
              calls.push({ installSkills: input?.installSkills });
              return Effect.succeed({
                overallState: "partial",
                platform: "darwin",
                runtimeDir: "/home/user/.t3/runtimes/office",
                scriptsDir: "/home/user/.t3/runtimes/office/scripts",
                uv: {
                  available: false,
                  executablePath: null,
                  version: null,
                  installHint: "brew install uv",
                },
                python: {
                  ready: true,
                  source: "remote",
                  bundledAvailable: false,
                  remoteAvailable: true,
                  provisioning: false,
                  downloadProgress: null,
                  venvDir: "/home/user/.t3/runtimes/office/bundles/abc123",
                  pythonPath: "/home/user/.t3/runtimes/office/bundles/abc123/bin/python3",
                  version: "Python 3.12.14",
                  installedPackages: ["lxml"],
                  missingPackages: [],
                  error: null,
                },
                libreOffice: {
                  available: false,
                  executablePath: null,
                  version: null,
                  installHint: "brew install --cask libreoffice",
                },
                skills: {
                  installed: true,
                  slugs: ["office-pptx", "office-docx", "office-xlsx", "office-pdf"],
                  projectedPaths: [],
                  skippedUserOwned: [],
                },
                sandbox: {
                  available: true,
                  backend: "seatbelt",
                  policyMode: "auto",
                  enforcing: true,
                  executablePath: "/usr/bin/sandbox-exec",
                  windowsMode: null,
                  readOnlyRoots: [],
                  deniedReadPaths: [],
                  unavailableReason: null,
                  installHint: null,
                },
                updatedAt: "2026-12-23T00:00:00.000Z",
              });
            },
          }),
        ),
      );

      expect(calls).toEqual([{ installSkills: false }]);
      expect(outcome).toMatchObject({
        isFailure: false,
        result: {
          ready: true,
          source: "remote",
          pythonPath: "/home/user/.t3/runtimes/office/bundles/abc123/bin/python3",
          pythonVersion: "Python 3.12.14",
          scriptsDir: "/home/user/.t3/runtimes/office/scripts",
          sofficePath: null,
          skillsInstalled: true,
        },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);
