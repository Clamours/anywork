// @effect-diagnostics nodeBuiltinImport:off - Test fixture manages temporary directories and files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ProjectId, type Project } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as ProjectOutputsService from "./ProjectOutputsService.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";

function makeTempDir(prefix: string) {
  return Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
}

describe("ProjectOutputsService", () => {
  it.effect(
    "merges Git checkpoints, workspace disk deliverables, persisted thread officeDocuments, and historical Office edits while excluding deleted threads and code files",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = yield* makeTempDir("t3-project-outputs-ws-");
        const externalDir = yield* makeTempDir("t3-project-outputs-ext-");
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspaceRoot));
        const canonicalExternal = yield* Effect.promise(() => NodeFSP.realpath(externalDir));

        const studioFile = NodePath.join(canonicalWorkspace, "未命名文档.docx");
        const pptFile = NodePath.join(canonicalWorkspace, "decks", "Quarter-Review.pptx");
        const codeFile = NodePath.join(canonicalWorkspace, "src", "index.ts");
        const externalWordFile = NodePath.join(canonicalExternal, "法槌与时代.docx");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(pptFile), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(codeFile), { recursive: true });
          await NodeFSP.writeFile(studioFile, "studio-docx");
          await NodeFSP.writeFile(pptFile, "pptx-binary-bytes");
          await NodeFSP.writeFile(codeFile, "export const x = 1;\n");
          await NodeFSP.writeFile(externalWordFile, "external-word-bytes");
        });

        const projectId = ProjectId.make("project-server-1");

        const testLayer = ProjectOutputsService.layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(canonicalWorkspace, { prefix: "t3-outputs-cfg-" })),
          Layer.provide(
            Layer.mock(KnownWorkspaces.KnownWorkspaces)({
              assertContains: () => Effect.void,
            }),
          ),
          Layer.provide(
            Layer.mock(WorkspaceEntries.WorkspaceEntries)({
              search: () =>
                Effect.succeed({
                  entries: [
                    { path: "未命名文档.docx", kind: "file" },
                    { path: "decks/Quarter-Review.pptx", kind: "file" },
                    { path: "src/index.ts", kind: "file" },
                  ],
                  truncated: false,
                }),
            }),
          ),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              snapshot: Effect.succeed({
                projects: [
                  {
                    id: projectId,
                    title: "server",
                    workspaceRoot: canonicalWorkspace,
                    deletedAt: null,
                  } as unknown as Project,
                ],
              } as never),
            }),
          ),
          Layer.provide(NodeServices.layer),
        );

        const result = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const outputs = yield* ProjectOutputsService.ProjectOutputsService;

          // Thread 1: Git AI turn modified both `decks/Quarter-Review.pptx` and `src/index.ts`.
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES (
              'thread-ppt', ${projectId}, '将当前PPT翻译为中文', 'codex', 'full-access', 'default',
              '2026-11-28T01:00:00.000Z', '2026-11-28T06:00:00.000Z', NULL, NULL,
              ${JSON.stringify({
                officeDocuments: [
                  {
                    hostApp: "powerpoint",
                    documentTitle: "Quarter-Review.pptx",
                    documentUrl: `file://${pptFile}`,
                    workspaceRelativePath: "decks/Quarter-Review.pptx",
                    lastActiveAt: "2026-11-28T06:00:00.000Z",
                  },
                ],
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_checkpoints (
              checkpoint_id, thread_id, scope_id, run_id, node_id, ordinal_within_scope,
              app_run_ordinal, status, captured_at, payload_json
            ) VALUES (
              'cp-1', 'thread-ppt', 'scope-1', 'run-1', 'node-1', 1, 1, 'ready',
              '2026-11-28T06:05:00.000Z',
              ${JSON.stringify({
                files: [
                  { path: "decks/Quarter-Review.pptx", additions: 0, deletions: 0 },
                  { path: "src/index.ts", additions: 10, deletions: 2 },
                ],
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json
            ) VALUES (
              'item-ppt-answer', 'thread-ppt', 'run-1', 'node-1', 2, 'assistant_message', 'completed',
              '2026-11-28T06:05:01.000Z',
              ${JSON.stringify({ messageId: "msg-ppt-answer", text: "Translated deck." })}
            )
          `;

          // Thread 2: Historical Office edit on an external Word file outside workspaceRoot.
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES (
              'thread-word', ${projectId}, '填写文档内容', 'codex', 'full-access', 'default',
              '2026-11-27T01:00:00.000Z', '2026-11-27T17:20:00.000Z', NULL, NULL,
              ${JSON.stringify({})}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json
            ) VALUES (
              'item-word-1', 'thread-word', 'run-word-1', 'node-word-1', 1, 'dynamic_tool', 'completed',
              '2026-11-27T17:20:00.000Z',
              ${JSON.stringify({
                toolName: "t3-work.word_edit",
                origin: "broker",
                input: {
                  operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Ans" }],
                },
                output: {
                  documentTitle: "法槌与时代.docx",
                  documentUrl: `file://${externalWordFile}`,
                  appliedOperations: 51,
                },
              })}
            )
          `;

          // Thread 3: Deleted thread should be ignored completely.
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES (
              'thread-deleted', ${projectId}, 'Deleted', 'codex', 'full-access', 'default',
              '2026-11-28T07:00:00.000Z', '2026-11-28T07:00:00.000Z', NULL, '2026-11-28T07:05:00.000Z',
              ${JSON.stringify({
                officeDocuments: [
                  {
                    hostApp: "word",
                    documentTitle: "SecretDeleted.docx",
                    documentUrl: null,
                    workspaceRelativePath: null,
                    lastActiveAt: "2026-11-28T07:00:00.000Z",
                  },
                ],
              })}
            )
          `;

          return yield* outputs.listTrackedOutputs({ cwd: canonicalWorkspace });
        }).pipe(Effect.provide(testLayer));

        const paths = result.outputs.map((entry) => entry.relativePath);
        // Code file `src/index.ts` and deleted thread doc must not appear.
        assert.isFalse(paths.includes("src/index.ts"));
        assert.isFalse(result.outputs.some((entry) => entry.title === "SecretDeleted.docx"));

        // Workspace PPTX from checkpoint + thread officeDocument merged into ONE entry.
        const pptEntry = result.outputs.find(
          (entry) => entry.relativePath === "decks/Quarter-Review.pptx",
        );
        assert.isDefined(pptEntry);
        assert.equal(pptEntry?.isWorkspaceFile, true);
        assert.equal(pptEntry?.hasAiEdit, true);
        assert.equal(pptEntry?.latestThreadId, "thread-ppt");
        assert.equal(pptEntry?.latestThreadTitle, "将当前PPT翻译为中文");
        assert.equal(pptEntry?.latestRunId, "run-1");
        assert.equal(pptEntry?.latestEntryId, "msg-ppt-answer");
        assert.deepEqual(pptEntry?.threadIds, ["thread-ppt"]);
        assert.equal(pptEntry?.hostApp, "powerpoint");

        // Plain workspace deliverable gets real disk size and mtime without thread attribution.
        const studioEntry = result.outputs.find(
          (entry) => entry.relativePath === "未命名文档.docx",
        );
        assert.isDefined(studioEntry);
        assert.equal(studioEntry?.isWorkspaceFile, true);
        assert.equal(studioEntry?.source, "workspace");
        assert.equal(studioEntry?.sizeBytes, 11);
        assert.equal(studioEntry?.latestThreadId, null);
        assert.equal(studioEntry?.latestThreadTitle, undefined);
        assert.equal(studioEntry?.latestRunId, undefined);
        assert.equal(studioEntry?.latestEntryId, undefined);

        // External Office Word document surfaced with `isWorkspaceFile: false`, edit count, and thread title.
        const externalEntry = result.outputs.find((entry) => entry.title === "法槌与时代.docx");
        assert.isDefined(externalEntry);
        assert.equal(externalEntry?.isWorkspaceFile, false);
        assert.equal(externalEntry?.source, "office");
        assert.equal(externalEntry?.hostApp, "word");
        assert.equal(externalEntry?.editCount, 51);
        assert.equal(externalEntry?.latestThreadId, "thread-word");
        assert.equal(externalEntry?.latestThreadTitle, "填写文档内容");
        assert.equal(externalEntry?.latestRunId, "run-word-1");
        assert.equal(externalEntry?.latestEntryId, "item-word-1");
        assert.equal(externalEntry?.documentUrl, `file://${externalWordFile}`);
        assert.isAbove(externalEntry?.sizeBytes ?? 0, 0);
      }),
  );

  it.effect(
    "attributes file_change deliverables inside workspace bounds in non-Git projects and matches root Office files",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = yield* makeTempDir("t3-project-outputs-v2-ws-");
        const outsideDir = yield* makeTempDir("t3-project-outputs-v2-out-");
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspaceRoot));
        const canonicalOutside = yield* Effect.promise(() => NodeFSP.realpath(outsideDir));

        const designDoc = NodePath.join(canonicalWorkspace, "docs", "design_v2.md");
        const diagramPng = NodePath.join(canonicalWorkspace, "architecture.png");
        const rootSlide = NodePath.join(canonicalWorkspace, "Weekly-Update.pptx");
        const codeFile = NodePath.join(canonicalWorkspace, "src", "app.ts");
        const outsideDoc = NodePath.join(canonicalOutside, "secret.md");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(designDoc), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(codeFile), { recursive: true });
          await NodeFSP.writeFile(designDoc, "# Architecture Design\n");
          await NodeFSP.writeFile(diagramPng, "png-bytes");
          await NodeFSP.writeFile(rootSlide, "root-pptx-bytes");
          await NodeFSP.writeFile(codeFile, "export const v = 1;\n");
          await NodeFSP.writeFile(outsideDoc, "# Outside workspace\n");
        });

        const projectId = ProjectId.make("project-v2-attribution");
        const threadDesignId = "thread-design-file-change";
        const threadOfficeRootId = "thread-root-office";

        const testLayer = ProjectOutputsService.layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(canonicalWorkspace, { prefix: "t3-outputs-v2-" })),
          Layer.provide(
            Layer.mock(KnownWorkspaces.KnownWorkspaces)({
              assertContains: () => Effect.void,
            }),
          ),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              snapshot: Effect.succeed({
                projects: [
                  {
                    id: projectId,
                    title: "test2",
                    workspaceRoot: canonicalWorkspace,
                    deletedAt: null,
                  } as unknown as Project,
                ],
              } as never),
            }),
          ),
          Layer.provide(NodeServices.layer),
        );

        const result = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const outputs = yield* ProjectOutputsService.ProjectOutputsService;

          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES
              (
                ${threadDesignId}, ${projectId}, '编写微服务架构设计', 'codex', 'full-access', 'default',
                '2026-11-28T07:00:00.000Z', '2026-11-28T07:30:00.000Z', NULL, NULL, '{}'
              ),
              (
                ${threadOfficeRootId}, ${projectId}, '翻译周报演示文稿', 'codex', 'full-access', 'default',
                '2026-11-28T06:00:00.000Z', '2026-11-28T06:30:00.000Z', NULL, NULL,
                ${JSON.stringify({
                  officeDocuments: [
                    {
                      hostApp: "powerpoint",
                      documentTitle: "Weekly-Update.pptx",
                      documentUrl: null,
                      workspaceRelativePath: null,
                      lastActiveAt: "2026-11-28T06:30:00.000Z",
                    },
                  ],
                })}
              )
          `;

          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json
            ) VALUES
              (
                'fc-design-md', ${threadDesignId}, 'run-d1', 'node-d1', 1, 'file_change', 'completed',
                '2026-11-28T07:25:00.000Z',
                ${JSON.stringify({
                  fileName: designDoc,
                  changes: [{ operation: "create", path: "architecture.png" }],
                })}
              ),
              (
                'fc-code-ts', ${threadDesignId}, 'run-d1', 'node-d1', 2, 'file_change', 'completed',
                '2026-11-28T07:26:00.000Z',
                ${JSON.stringify({ fileName: codeFile })}
              ),
              (
                'fc-outside-md', ${threadDesignId}, 'run-d1', 'node-d1', 3, 'file_change', 'completed',
                '2026-11-28T07:27:00.000Z',
                ${JSON.stringify({ fileName: outsideDoc })}
              )
          `;

          return yield* outputs.listTrackedOutputs({ cwd: canonicalWorkspace });
        }).pipe(Effect.provide(testLayer));

        // 1. `file_change` deliverables attributed in non-Git projects without checkpoints.
        const designEntry = result.outputs.find(
          (entry) => entry.relativePath === "docs/design_v2.md",
        );
        assert.isDefined(designEntry);
        assert.equal(designEntry?.latestThreadId, threadDesignId);
        assert.equal(designEntry?.latestThreadTitle, "编写微服务架构设计");
        assert.equal(designEntry?.latestRunId, "run-d1");
        assert.equal(designEntry?.latestEntryId, "fc-design-md");
        assert.equal(designEntry?.hasAiEdit, true);
        assert.equal(designEntry?.source, "file_change");

        const diagramEntry = result.outputs.find(
          (entry) => entry.relativePath === "architecture.png",
        );
        assert.isDefined(diagramEntry);
        assert.equal(diagramEntry?.latestThreadId, threadDesignId);
        assert.equal(diagramEntry?.latestRunId, "run-d1");
        assert.equal(diagramEntry?.latestEntryId, "fc-design-md");

        // Code files and out-of-workspace files from `file_change` must never leak.
        assert.isFalse(result.outputs.some((entry) => entry.relativePath === "src/app.ts"));
        assert.isFalse(result.outputs.some((entry) => entry.relativePath.includes("secret.md")));

        // 2. Root workspace Office file with null documentUrl resolves as a single workspace entry.
        const rootSlideEntries = result.outputs.filter(
          (entry) =>
            entry.relativePath === "Weekly-Update.pptx" || entry.title === "Weekly-Update.pptx",
        );
        assert.equal(rootSlideEntries.length, 1);
        assert.equal(rootSlideEntries[0]?.isWorkspaceFile, true);
        assert.equal(rootSlideEntries[0]?.latestThreadId, threadOfficeRootId);
        assert.equal(rootSlideEntries[0]?.latestThreadTitle, "翻译周报演示文稿");
      }),
  );
});
