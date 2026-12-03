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
    "returns only present_files deliverables and Office documents while excluding unpresented workspace files, checkpoints, file_change items, rolled-back runs, and deleted threads",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = yield* makeTempDir("t3-project-outputs-ws-");
        const externalDir = yield* makeTempDir("t3-project-outputs-ext-");
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspaceRoot));
        const canonicalExternal = yield* Effect.promise(() => NodeFSP.realpath(externalDir));

        const unpresentedDoc = NodePath.join(canonicalWorkspace, "未命名文档.docx");
        const unpresentedStorePng = NodePath.join(canonicalWorkspace, "store", "logo.png");
        const pptFile = NodePath.join(canonicalWorkspace, "decks", "Quarter-Review.pptx");
        const htmlReport = NodePath.join(canonicalWorkspace, "reports", "summary.html");
        const rolledBackFile = NodePath.join(canonicalWorkspace, "rolled-back.pdf");
        const codeFile = NodePath.join(canonicalWorkspace, "src", "index.ts");
        const externalWordFile = NodePath.join(canonicalExternal, "法槌与时代.docx");
        const externalPdfFile = NodePath.join(canonicalExternal, "Desktop-Brief.pdf");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(unpresentedStorePng), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(pptFile), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(htmlReport), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(codeFile), { recursive: true });
          await NodeFSP.writeFile(unpresentedDoc, "studio-docx");
          await NodeFSP.writeFile(unpresentedStorePng, "png-bytes");
          await NodeFSP.writeFile(pptFile, "pptx-binary-bytes");
          await NodeFSP.writeFile(htmlReport, "<h1>Summary</h1>");
          await NodeFSP.writeFile(rolledBackFile, "pdf-bytes");
          await NodeFSP.writeFile(codeFile, "export const x = 1;\n");
          await NodeFSP.writeFile(externalWordFile, "external-word-bytes");
          await NodeFSP.writeFile(externalPdfFile, "external-pdf-bytes");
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
                    { path: "store/logo.png", kind: "file" },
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

          // Thread 1: Bound Office PPTX + present_files (workspace HTML + external PDF) +
          // unpresented checkpoint & file_change items that must NOT appear.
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
                  { path: "未命名文档.docx", additions: 0, deletions: 0 },
                  { path: "src/index.ts", additions: 10, deletions: 2 },
                ],
              })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES
              ('run-1', 'thread-ppt', 1, 'codex', 'completed', '2026-11-28T06:00:00.000Z', '2026-11-28T06:06:00.000Z', '{}'),
              ('run-rolled-back', 'thread-ppt', 2, 'codex', 'rolled_back', '2026-11-28T06:07:00.000Z', '2026-11-28T06:08:00.000Z', '{}')
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json
            ) VALUES
              (
                'item-fc-ignored', 'thread-ppt', 'run-1', 'node-1', 1, 'file_change', 'completed',
                '2026-11-28T06:04:00.000Z',
                ${JSON.stringify({ fileName: unpresentedStorePng })}
              ),
              (
                'item-present-1', 'thread-ppt', 'run-1', 'node-1', 2, 'dynamic_tool', 'completed',
                '2026-11-28T06:05:30.000Z',
                ${JSON.stringify({
                  toolName: "t3-code__present_files",
                  output: {
                    structuredContent: {
                      files: [
                        {
                          path: htmlReport,
                          relativePath: "reports/summary.html",
                          isWorkspaceFile: true,
                          title: "Executive Summary",
                          description: "HTML digest",
                          extension: "HTML",
                          category: "documents",
                          hostKind: "document",
                          sizeBytes: 16,
                        },
                        {
                          path: externalPdfFile,
                          relativePath: externalPdfFile,
                          isWorkspaceFile: false,
                          title: "Desktop Brief",
                          description: "Saved to Desktop",
                          extension: "PDF",
                          category: "pdfs",
                          hostKind: "pdf",
                          sizeBytes: 18,
                        },
                      ],
                    },
                  },
                })}
              ),
              (
                'item-present-rolled-back', 'thread-ppt', 'run-rolled-back', 'node-2', 3, 'dynamic_tool', 'completed',
                '2026-11-28T06:08:00.000Z',
                ${JSON.stringify({
                  toolName: "present_files",
                  output: {
                    structuredContent: {
                      files: [
                        {
                          path: rolledBackFile,
                          relativePath: "rolled-back.pdf",
                          isWorkspaceFile: true,
                          title: "rolled-back.pdf",
                          extension: "PDF",
                          category: "pdfs",
                          hostKind: "pdf",
                          sizeBytes: 9,
                        },
                      ],
                    },
                  },
                })}
              )
          `;

          // Thread 2: Historical Office edit + present_files on the SAME external Word file
          // outside workspaceRoot should merge into one entry.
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
            ) VALUES
              (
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
              ),
              (
                'item-word-present', 'thread-word', 'run-word-1', 'node-word-1', 2, 'dynamic_tool', 'completed',
                '2026-11-27T17:21:00.000Z',
                ${JSON.stringify({
                  toolName: "present_files",
                  output: {
                    structuredContent: {
                      files: [
                        {
                          path: externalWordFile,
                          relativePath: externalWordFile,
                          isWorkspaceFile: false,
                          title: "法槌与时代.docx",
                          extension: "DOCX",
                          category: "documents",
                          hostKind: "word",
                          sizeBytes: 19,
                        },
                      ],
                    },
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
        // Unpresented workspace files, checkpoints, file_change items, rolled-back runs, and deleted threads must not appear.
        assert.isFalse(paths.includes("src/index.ts"));
        assert.isFalse(paths.includes("未命名文档.docx"));
        assert.isFalse(paths.includes("store/logo.png"));
        assert.isFalse(paths.includes("rolled-back.pdf"));
        assert.isFalse(result.outputs.some((entry) => entry.title === "SecretDeleted.docx"));

        // Workspace PPTX from thread officeDocument resolves cleanly.
        const pptEntry = result.outputs.find(
          (entry) => entry.relativePath === "decks/Quarter-Review.pptx",
        );
        assert.isDefined(pptEntry);
        assert.equal(pptEntry?.isWorkspaceFile, true);
        assert.equal(pptEntry?.source, "office");
        assert.equal(pptEntry?.latestThreadId, "thread-ppt");
        assert.equal(pptEntry?.latestThreadTitle, "将当前PPT翻译为中文");
        assert.equal(pptEntry?.hostApp, "powerpoint");

        // Workspace presented HTML preserves category, title, description, and source.
        const htmlEntry = result.outputs.find(
          (entry) => entry.relativePath === "reports/summary.html",
        );
        assert.isDefined(htmlEntry);
        assert.equal(htmlEntry?.isWorkspaceFile, true);
        assert.equal(htmlEntry?.source, "presented");
        assert.equal(htmlEntry?.category, "documents");
        assert.equal(htmlEntry?.title, "Executive Summary");
        assert.equal(htmlEntry?.description, "HTML digest");
        assert.equal(htmlEntry?.latestThreadId, "thread-ppt");
        assert.equal(htmlEntry?.latestRunId, "run-1");
        assert.equal(htmlEntry?.latestEntryId, "item-present-1");

        // External non-workspace presented PDF resolves with real disk size.
        const externalPdfEntry = result.outputs.find(
          (entry) => entry.relativePath === externalPdfFile,
        );
        assert.isDefined(externalPdfEntry);
        assert.equal(externalPdfEntry?.isWorkspaceFile, false);
        assert.equal(externalPdfEntry?.source, "presented");
        assert.equal(externalPdfEntry?.category, "pdfs");
        assert.equal(externalPdfEntry?.title, "Desktop Brief");
        assert.equal(externalPdfEntry?.description, "Saved to Desktop");
        assert.equal(externalPdfEntry?.sizeBytes, 18);

        // External Office Word document edited via word_edit + presented via present_files merges into ONE entry.
        const externalWordEntries = result.outputs.filter(
          (entry) => entry.title === "法槌与时代.docx",
        );
        assert.equal(externalWordEntries.length, 1);
        const externalEntry = externalWordEntries[0];
        assert.equal(externalEntry?.isWorkspaceFile, false);
        assert.equal(externalEntry?.source, "presented");
        assert.equal(externalEntry?.hostApp, "word");
        assert.equal(externalEntry?.editCount, 51);
        assert.equal(externalEntry?.latestThreadId, "thread-word");
        assert.equal(externalEntry?.latestThreadTitle, "填写文档内容");
        assert.equal(externalEntry?.latestRunId, "run-word-1");
        assert.equal(externalEntry?.documentUrl, `file://${externalWordFile}`);
        assert.isAbove(externalEntry?.sizeBytes ?? 0, 0);
      }),
  );

  it.effect(
    "matches root and nested workspace Office files via targeted lookup without listing unpresented workspace files",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = yield* makeTempDir("t3-project-outputs-v2-ws-");
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspaceRoot));

        const rootSlide = NodePath.join(canonicalWorkspace, "Weekly-Update.pptx");
        const nestedDeck = NodePath.join(canonicalWorkspace, "decks", "Board-Review.pptx");
        const unpresentedDoc = NodePath.join(canonicalWorkspace, "docs", "design_v2.md");
        const scratchPng = NodePath.join(canonicalWorkspace, ".anywork", "tmp", "slide-1.png");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(nestedDeck), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(unpresentedDoc), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(scratchPng), { recursive: true });
          await NodeFSP.writeFile(rootSlide, "root-pptx-bytes");
          await NodeFSP.writeFile(nestedDeck, "nested-pptx-bytes");
          await NodeFSP.writeFile(unpresentedDoc, "# Architecture Design\n");
          await NodeFSP.writeFile(scratchPng, "png-bytes");
        });

        const projectId = ProjectId.make("project-v2-attribution");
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
            Layer.mock(WorkspaceEntries.WorkspaceEntries)({
              search: (searchInput) =>
                Effect.succeed({
                  entries: searchInput.query.toLowerCase().includes("board")
                    ? [{ path: "decks/Board-Review.pptx", kind: "file" }]
                    : [
                        { path: "Weekly-Update.pptx", kind: "file" },
                        { path: "docs/design_v2.md", kind: "file" },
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
            ) VALUES (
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
                  {
                    hostApp: "powerpoint",
                    documentTitle: "Board-Review.pptx",
                    documentUrl: null,
                    workspaceRelativePath: null,
                    lastActiveAt: "2026-11-28T06:25:00.000Z",
                  },
                ],
              })}
            )
          `;

          return yield* outputs.listTrackedOutputs({ cwd: canonicalWorkspace });
        }).pipe(Effect.provide(testLayer));

        assert.deepEqual(
          result.outputs.map((entry) => entry.relativePath),
          ["Weekly-Update.pptx", "decks/Board-Review.pptx"],
        );
        assert.equal(result.outputs[0]?.isWorkspaceFile, true);
        assert.equal(result.outputs[0]?.latestThreadId, threadOfficeRootId);
        assert.equal(result.outputs[1]?.isWorkspaceFile, true);
        assert.equal(result.outputs[1]?.latestThreadId, threadOfficeRootId);
        assert.isFalse(result.outputs.some((entry) => entry.relativePath.includes(".anywork")));
      }),
  );
});
