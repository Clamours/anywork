import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as DeliverableHandlers from "./handlers.ts";
import { DeliverableToolkit } from "./tools.ts";

const THREAD_ID = ThreadId.make("thread-deliverable-test");
const PROJECT_ID = ProjectId.make("project-deliverable-test");
const ENVIRONMENT_ID = EnvironmentId.make("env-deliverable-test");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "test",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "session-1",
    providerInstanceId: ProviderInstanceId.make("acpRegistry_devin"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const makeLayer = (workspaceRoot: string, serverBaseDir?: string) => {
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
    serverBaseDir
      ? ServerConfig.layerTest(workspaceRoot, serverBaseDir)
      : ServerConfig.layerTest(workspaceRoot, { prefix: "t3-present-files-cfg-" }),
    McpToolAccess.HandlersLayer.layer(DeliverableHandlers.layer),
    Layer.succeed(McpInvocationContext.McpInvocationContext, makeScope()),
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
  ).pipe(Layer.provideMerge(NodeServices.layer));
};

const invokePresentFiles = (
  workspaceRoot: string,
  files: ReadonlyArray<{
    readonly path: string;
    readonly title?: string;
    readonly description?: string;
  }>,
  options?: { readonly serverBaseDir?: string; readonly homeDir?: string },
) =>
  Effect.gen(function* () {
    const built = yield* DeliverableToolkit;
    return yield* built
      .handle("present_files", { files })
      .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
  }).pipe(
    options?.homeDir
      ? Effect.provideService(HostProcess.HomeDirectory, options.homeDir)
      : (effect) => effect,
    Effect.provide(makeLayer(workspaceRoot, options?.serverBaseDir)),
  );

it.effect(
  "presents valid workspace and external deliverables with metadata and deduplicates paths",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-present-files-" });
        const workspace = path.join(root, "workspace");
        const homeDir = path.join(root, "home");
        const externalDir = path.join(root, "outside");
        yield* fs.makeDirectory(path.join(workspace, "reports"), { recursive: true });
        yield* fs.makeDirectory(path.join(homeDir, "Desktop"), { recursive: true });
        yield* fs.makeDirectory(externalDir, { recursive: true });

        const deckPath = path.join(workspace, "Q4-Update.pptx");
        const csvPath = path.join(workspace, "reports", "summary.csv");
        const outsidePdf = path.join(externalDir, "Brief.pdf");
        const homeReport = path.join(homeDir, "Desktop", "notes.html");
        yield* fs.writeFileString(deckPath, "fake-pptx-bytes");
        yield* fs.writeFileString(csvPath, "a,b\n1,2\n");
        yield* fs.writeFileString(outsidePdf, "fake-pdf");
        yield* fs.writeFileString(homeReport, "<h1>Report</h1>");

        const realDeck = yield* fs.realPath(deckPath);
        const realCsv = yield* fs.realPath(csvPath);
        const realOutsidePdf = yield* fs.realPath(outsidePdf);
        const realHomeReport = yield* fs.realPath(homeReport);

        const { result } = yield* invokePresentFiles(
          workspace,
          [
            { path: "Q4-Update.pptx", description: "Updated slides in English" },
            { path: deckPath },
            { path: "reports/summary.csv", title: "Summary Table" },
            { path: outsidePdf, description: "Saved outside workspace" },
            { path: "../outside/Brief.pdf" },
            { path: "~/Desktop/notes.html", title: "HTML Summary" },
          ],
          { homeDir },
        );

        expect(result).toEqual({
          files: [
            {
              path: realDeck,
              relativePath: "Q4-Update.pptx",
              isWorkspaceFile: true,
              title: "Q4-Update.pptx",
              description: "Updated slides in English",
              extension: "PPTX",
              category: "slides",
              hostKind: "powerpoint",
              sizeBytes: Buffer.byteLength("fake-pptx-bytes"),
            },
            {
              path: realCsv,
              relativePath: "reports/summary.csv",
              isWorkspaceFile: true,
              title: "Summary Table",
              extension: "CSV",
              category: "spreadsheets",
              hostKind: "excel",
              sizeBytes: Buffer.byteLength("a,b\n1,2\n"),
            },
            {
              path: realOutsidePdf,
              relativePath: realOutsidePdf,
              isWorkspaceFile: false,
              title: "Brief.pdf",
              description: "Saved outside workspace",
              extension: "PDF",
              category: "pdfs",
              hostKind: "pdf",
              sizeBytes: Buffer.byteLength("fake-pdf"),
            },
            {
              path: realHomeReport,
              relativePath: realHomeReport,
              isWorkspaceFile: false,
              title: "HTML Summary",
              extension: "HTML",
              category: "documents",
              hostKind: "document",
              sizeBytes: Buffer.byteLength("<h1>Report</h1>"),
            },
          ],
        });
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects server internal paths, scratchpad files, git metadata, locks, and directories",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-present-files-sec-" });
        const workspace = path.join(root, "workspace");
        const serverBaseDir = path.join(root, "server-home");
        const secretsFile = path.join(serverBaseDir, "userdata", "secrets", "token.json");
        const stateDb = path.join(serverBaseDir, "userdata", "statev2.sqlite");
        const gitConfig = path.join(root, "other-repo", ".git", "config");
        yield* fs.makeDirectory(path.join(workspace, ".anywork", "tmp"), { recursive: true });
        yield* fs.makeDirectory(path.join(workspace, "subdir"), { recursive: true });
        yield* fs.makeDirectory(path.dirname(secretsFile), { recursive: true });
        yield* fs.makeDirectory(path.dirname(gitConfig), { recursive: true });
        yield* fs.writeFileString(secretsFile, '{"secret":"nope"}');
        yield* fs.writeFileString(stateDb, "sqlite");
        yield* fs.writeFileString(gitConfig, "[core]\n");
        yield* fs.writeFileString(path.join(workspace, ".anywork", "tmp", "slide-1.png"), "png");
        yield* fs.writeFileString(path.join(workspace, "~$Deck.pptx"), "lock");

        const expectFailure = (candidate: string, expectedFragment: string) =>
          Effect.gen(function* () {
            const outcome = yield* invokePresentFiles(workspace, [{ path: candidate }], {
              serverBaseDir,
            });
            expect(outcome.isFailure).toBe(true);
            expect(
              String((outcome.result as { readonly message?: string }).message ?? ""),
            ).toContain(expectedFragment);
          });

        yield* expectFailure(secretsFile, "Internal or scratch path");
        yield* expectFailure(stateDb, "Internal or scratch path");
        yield* expectFailure(gitConfig, "Internal or scratch path");
        yield* expectFailure(".anywork/tmp/slide-1.png", "Internal or scratch path");
        yield* expectFailure("~$Deck.pptx", "Temporary Office lock file");
        yield* expectFailure("subdir", "not a regular file");
        yield* expectFailure("does-not-exist.pptx", "File not found");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
