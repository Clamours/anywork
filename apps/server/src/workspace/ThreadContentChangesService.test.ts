// @effect-diagnostics nodeBuiltinImport:off - Test fixture manages temporary directories and files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ProjectId, RunId, ThreadId, type Project } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadContentChangesService from "./ThreadContentChangesService.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";

function makeTempDir(prefix: string) {
  return Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
}

describe("ThreadContentChangesService", () => {
  it.effect(
    "lists workspace and external files across file_change items, child subagent threads, and private scratch disk files while ignoring historical checkpoint rows and unsafe paths",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTempDir("t3-thread-changes-base-");
        const externalDir = yield* makeTempDir("t3-thread-changes-ext-");
        const canonicalBase = yield* Effect.promise(() => NodeFSP.realpath(baseDir));
        const canonicalExternal = yield* Effect.promise(() => NodeFSP.realpath(externalDir));

        const scratchRoot = NodePath.join(canonicalBase, "scratch");
        const scratchThreadDir = NodePath.join(scratchRoot, "2026-11-29-task-5986c064");
        const scratchWorkspaceFile = NodePath.join(scratchThreadDir, "notes.md");
        const scratchBashFile = NodePath.join(scratchThreadDir, "generated.txt");
        const externalReadme = NodePath.join(canonicalExternal, "README.zh-CN.md");
        const externalSubagentFile = NodePath.join(
          canonicalExternal,
          "prompts",
          "01-core.zh-CN.md",
        );
        const externalForkFile = NodePath.join(canonicalExternal, "fork-only.md");
        const externalRolledBack = NodePath.join(canonicalExternal, "rolled-back.md");
        const externalDeleted = NodePath.join(canonicalExternal, "deleted.md");
        const internalSecret = NodePath.join(canonicalBase, "userdata", "secrets", "token.json");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(scratchThreadDir, { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(externalSubagentFile), { recursive: true });
          await NodeFSP.mkdir(NodePath.dirname(internalSecret), { recursive: true });
          await NodeFSP.writeFile(scratchWorkspaceFile, "# Scratch\n");
          await NodeFSP.writeFile(scratchBashFile, "from bash\n");
          await NodeFSP.writeFile(externalReadme, "# 中文\n");
          await NodeFSP.writeFile(externalSubagentFile, "# 子代理翻译\n");
          await NodeFSP.writeFile(externalForkFile, "# Fork only\n");
          await NodeFSP.writeFile(externalRolledBack, "# Rolled back\n");
          await NodeFSP.writeFile(internalSecret, '{"secret":true}');
        });

        const projectId = ProjectId.make("project-scratch");
        const parentThreadId = ThreadId.make("thread-parent");
        const childThreadId = ThreadId.make("thread-child");
        const forkThreadId = ThreadId.make("thread-fork");

        const testLayer = ThreadContentChangesService.layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(canonicalBase, canonicalBase)),
          Layer.provide(
            Layer.mock(WorkspaceEntries.WorkspaceEntries)({
              search: () =>
                Effect.succeed({
                  entries: [
                    { path: "notes.md", kind: "file" },
                    { path: "generated.txt", kind: "file" },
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
                    title: "No project",
                    workspaceRoot: scratchRoot,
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
          const service = yield* ThreadContentChangesService.ThreadContentChangesService;

          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES
              (
                ${parentThreadId}, ${projectId}, '翻译项目文档', 'acpRegistry', 'full-access', 'default',
                '2026-11-29T06:00:00.000Z', '2026-11-29T06:50:00.000Z', NULL, NULL,
                ${JSON.stringify({ worktreePath: scratchThreadDir })}
              ),
              (
                ${childThreadId}, ${projectId}, '翻译子任务', 'acpRegistry', 'full-access', 'default',
                '2026-11-29T06:10:00.000Z', '2026-11-29T06:45:00.000Z', NULL, NULL,
                ${JSON.stringify({
                  lineage: {
                    parentThreadId,
                    relationshipToParent: "subagent",
                    rootThreadId: parentThreadId,
                  },
                  worktreePath: null,
                })}
              ),
              (
                ${forkThreadId}, ${projectId}, '派生分支', 'acpRegistry', 'full-access', 'default',
                '2026-11-29T06:15:00.000Z', '2026-11-29T06:48:00.000Z', NULL, NULL,
                ${JSON.stringify({
                  lineage: {
                    parentThreadId,
                    relationshipToParent: "fork",
                    rootThreadId: parentThreadId,
                  },
                  worktreePath: null,
                })}
              )
          `;

          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, payload_json
            ) VALUES
              ('run-ok', ${parentThreadId}, 1, 'acpRegistry', 'completed', '2026-11-29T06:00:00.000Z', '{}'),
              ('run-rolled', ${parentThreadId}, 2, 'acpRegistry', 'rolled_back', '2026-11-29T06:05:00.000Z', '{}'),
              ('run-child', ${childThreadId}, 1, 'acpRegistry', 'completed', '2026-11-29T06:10:00.000Z', '{}'),
              ('run-fork', ${forkThreadId}, 1, 'acpRegistry', 'completed', '2026-11-29T06:15:00.000Z', '{}')
          `;

          yield* sql`
            INSERT INTO orchestration_v2_projection_subagents (
              subagent_id, thread_id, run_id, parent_node_id, provider, driver, provider_instance_id,
              provider_thread_id, child_thread_id, origin, status, started_at, completed_at, updated_at,
              completion_delivery_state, payload_json
            ) VALUES (
              'sub-1', ${parentThreadId}, 'run-ok', 'node-1', 'acpRegistry', 'acpRegistry', 'acpRegistry',
              NULL, ${childThreadId}, 'app_owned', 'completed', '2026-11-29T06:10:00.000Z',
              '2026-11-29T06:45:00.000Z', '2026-11-29T06:45:00.000Z', NULL, '{}'
            )
          `;

          yield* sql`
            INSERT INTO orchestration_v2_projection_thread_file_changes (
              thread_id, source_kind, source_id, run_id, raw_path, status, additions, deletions, updated_at
            ) VALUES
              (
                ${parentThreadId}, 'file_change', 'fc-ws', 'run-ok', ${scratchWorkspaceFile},
                'completed', 5, 1, '2026-11-29T06:40:00.000Z'
              ),
              (
                ${parentThreadId}, 'checkpoint', 'cp-ws', 'run-ok', 'notes.md',
                'ready', 7, 2, '2026-11-29T06:41:00.000Z'
              ),
              (
                ${parentThreadId}, 'file_change', 'fc-ext-readme', 'run-ok', ${externalReadme},
                'completed', 42, 0, '2026-11-29T06:50:00.000Z'
              ),
              (
                ${childThreadId}, 'file_change', 'fc-child', 'run-child', ${externalSubagentFile},
                'completed', 18, 0, '2026-11-29T06:45:00.000Z'
              ),
              (
                ${forkThreadId}, 'file_change', 'fc-fork', 'run-fork', ${externalForkFile},
                'completed', 9, 0, '2026-11-29T06:48:00.000Z'
              ),
              (
                ${parentThreadId}, 'file_change', 'fc-rolled', 'run-rolled', ${externalRolledBack},
                'completed', 10, 0, '2026-11-29T06:46:00.000Z'
              ),
              (
                ${parentThreadId}, 'file_change', 'fc-deleted', 'run-ok', ${externalDeleted},
                'completed', 3, 0, '2026-11-29T06:47:00.000Z'
              ),
              (
                ${parentThreadId}, 'file_change', 'fc-unc', 'run-ok', '\\\\evil-host\\share\\leak.md',
                'completed', 1, 0, '2026-11-29T06:48:00.000Z'
              ),
              (
                ${parentThreadId}, 'file_change', 'fc-secret', 'run-ok', ${internalSecret},
                'completed', 1, 0, '2026-11-29T06:49:00.000Z'
              )
          `;

          return yield* service.listForThread({ threadId: parentThreadId });
        }).pipe(Effect.provide(testLayer));

        assert.equal(result.truncated, false);
        assert.equal(result.files.length, 4);

        const readme = result.files.find((entry) => entry.localPath === externalReadme);
        assert.isDefined(readme);
        assert.equal(readme?.scope, "external");
        assert.equal(readme?.workspaceRelativePath, null);
        assert.equal(readme?.additions, 42);
        assert.deepEqual(readme?.runIds, [RunId.make("run-ok")]);

        const childFile = result.files.find((entry) => entry.localPath === externalSubagentFile);
        assert.isDefined(childFile);
        assert.equal(childFile?.scope, "external");
        assert.equal(childFile?.sourceThreadId, childThreadId);
        assert.equal(childFile?.additions, 18);
        assert.deepEqual(childFile?.runIds, [RunId.make("run-ok")]);

        // Forked threads must not bleed into their parent thread's content changes.
        assert.isFalse(result.files.some((entry) => entry.localPath === externalForkFile));

        // Historical checkpoint rows must be ignored in favor of tool-call file_change attribution.
        const wsNote = result.files.find((entry) => entry.workspaceRelativePath === "notes.md");
        assert.isDefined(wsNote);
        assert.equal(wsNote?.scope, "workspace");
        assert.equal(wsNote?.source, "file_change");
        assert.equal(wsNote?.additions, 5);
        assert.equal(wsNote?.deletions, 1);

        // Shell-created file inside the thread's exclusive scratch folder is also surfaced.
        const bashFile = result.files.find(
          (entry) => entry.workspaceRelativePath === "generated.txt",
        );
        assert.isDefined(bashFile);
        assert.equal(bashFile?.scope, "workspace");
        assert.equal(bashFile?.source, "workspace");

        // Rolled-back runs, missing files, UNC network paths, and internal server paths stay excluded.
        assert.isFalse(result.files.some((entry) => entry.localPath === externalRolledBack));
        assert.isFalse(result.files.some((entry) => entry.localPath === externalDeleted));
        assert.isFalse(result.files.some((entry) => entry.localPath?.includes("leak.md")));
        assert.isFalse(result.files.some((entry) => entry.localPath === internalSecret));
      }),
  );

  it.effect("works identically for regular non-Git projects editing code and external files", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTempDir("t3-thread-changes-proj-base-");
      const projectDir = yield* makeTempDir("t3-thread-changes-proj-ws-");
      const externalDir = yield* makeTempDir("t3-thread-changes-proj-ext-");
      const canonicalBase = yield* Effect.promise(() => NodeFSP.realpath(baseDir));
      const canonicalProject = yield* Effect.promise(() => NodeFSP.realpath(projectDir));
      const canonicalExternal = yield* Effect.promise(() => NodeFSP.realpath(externalDir));

      const projectCode = NodePath.join(canonicalProject, "src", "index.ts");
      const externalSummary = NodePath.join(canonicalExternal, "summary.md");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.dirname(projectCode), { recursive: true });
        await NodeFSP.writeFile(projectCode, "export const x = 1;\n");
        await NodeFSP.writeFile(externalSummary, "# Summary\n");
      });

      const projectId = ProjectId.make("project-plain");
      const threadId = ThreadId.make("thread-plain");

      const testLayer = ThreadContentChangesService.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(canonicalBase, canonicalBase)),
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({
            snapshot: Effect.succeed({
              projects: [
                {
                  id: projectId,
                  title: "plain",
                  workspaceRoot: canonicalProject,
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
        const service = yield* ThreadContentChangesService.ThreadContentChangesService;

        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${threadId}, ${projectId}, '编辑项目代码并导出摘要', 'codex', 'full-access', 'default',
            '2026-11-29T06:00:00.000Z', '2026-11-29T06:10:00.000Z', NULL, NULL, '{}'
          )
        `;

        yield* sql`
          INSERT INTO orchestration_v2_projection_thread_file_changes (
            thread_id, source_kind, source_id, run_id, raw_path, status, additions, deletions, updated_at
          ) VALUES
            (
              ${threadId}, 'file_change', 'fc-1', 'run-1', 'src/index.ts',
              'completed', 12, 3, '2026-11-29T06:09:00.000Z'
            ),
            (
              ${threadId}, 'file_change', 'fc-2', 'run-1', ${externalSummary},
              'completed', 20, 0, '2026-11-29T06:10:00.000Z'
            )
        `;

        return yield* service.listForThread({ threadId });
      }).pipe(Effect.provide(testLayer));

      assert.equal(result.files.length, 2);
      assert.equal(result.files[0]?.scope, "external");
      assert.equal(result.files[0]?.localPath, externalSummary);
      assert.equal(result.files[1]?.scope, "workspace");
      assert.equal(result.files[1]?.workspaceRelativePath, "src/index.ts");
    }),
  );

  it.effect(
    "includes present_files deliverables while excluding legacy workspace snapshot rows and .anywork/tmp scratch files",
    () =>
      Effect.gen(function* () {
        const tmpRoot = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-content-changes-present-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => NodeFSP.rm(tmpRoot, { recursive: true, force: true })),
        );

        const baseDir = NodePath.join(tmpRoot, "t3home");
        const projectDir = NodePath.join(tmpRoot, "deck-folder");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(baseDir, { recursive: true });
          await NodeFSP.mkdir(NodePath.join(projectDir, ".anywork", "tmp"), { recursive: true });
        });
        const canonicalBase = yield* Effect.promise(() => NodeFSP.realpath(baseDir));
        const canonicalProject = yield* Effect.promise(() => NodeFSP.realpath(projectDir));

        const deckPath = NodePath.join(canonicalProject, "Deck-English.pptx");
        const csvPath = NodePath.join(canonicalProject, "metrics.csv");
        const scratchPath = NodePath.join(canonicalProject, ".anywork", "tmp", "slide-1.png");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(deckPath, "pptx-bytes");
          await NodeFSP.writeFile(csvPath, "a,b\n1,2\n");
          await NodeFSP.writeFile(scratchPath, "png-bytes");
        });

        const projectId = ProjectId.make("project-nongit");
        const threadId = ThreadId.make("thread-nongit");

        const testLayer = ThreadContentChangesService.layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(canonicalBase, canonicalBase)),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              snapshot: Effect.succeed({
                projects: [
                  {
                    id: projectId,
                    title: "Deck Folder",
                    workspaceRoot: canonicalProject,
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
          const service = yield* ThreadContentChangesService.ThreadContentChangesService;

          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES (
              ${threadId}, ${projectId}, 'Deck task', 'acpRegistry', 'full-access', 'default',
              '2026-11-30T06:00:00.000Z', '2026-11-30T06:10:00.000Z', NULL, NULL, '{}'
            )
          `;

          yield* sql`
            INSERT INTO orchestration_v2_projection_thread_file_changes (
              thread_id, source_kind, source_id, run_id, raw_path, status, additions, deletions, updated_at
            ) VALUES
              (
                ${threadId}, 'workspace', 'ckpt-1', 'run-1', 'Deck-English.pptx',
                'missing', 0, 0, '2026-11-30T06:09:00.000Z'
              ),
              (
                ${threadId}, 'file_change', 'fc-scratch', 'run-1', '.anywork/tmp/slide-1.png',
                'completed', 0, 0, '2026-11-30T06:09:30.000Z'
              )
          `;

          const presentPayload = JSON.stringify({
            toolName: "present_files",
            output: {
              structuredContent: {
                files: [
                  {
                    path: csvPath,
                    relativePath: "metrics.csv",
                    title: "Metrics Summary",
                    extension: "CSV",
                    category: "spreadsheets",
                    hostKind: "excel",
                    sizeBytes: 8,
                  },
                ],
              },
            },
          });
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
              parent_item_id, ordinal, type, status, updated_at, payload_json
            ) VALUES (
              'item-present-1', ${threadId}, 'run-1', 'node-1', 'pt-1', 'turn-1',
              NULL, 1, 'dynamic_tool', 'completed', '2026-11-30T06:10:00.000Z', ${presentPayload}
            )
          `;

          return yield* service.listForThread({ threadId });
        }).pipe(Effect.provide(testLayer));

        assert.deepEqual(
          result.files.map((file) => ({
            path: file.workspaceRelativePath,
            source: file.source,
            latestRunId: file.latestRunId,
          })),
          [{ path: "metrics.csv", source: "file_change", latestRunId: RunId.make("run-1") }],
        );
      }),
  );
});
