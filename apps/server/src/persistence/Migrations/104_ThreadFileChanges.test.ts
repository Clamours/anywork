import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("104_ThreadFileChanges", (it) => {
  it.effect(
    "backfills completed/interrupted file_change items and ready checkpoints with diff line counts",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 103 });

        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
          ) VALUES
            (
              'fc-diff', 'thread-1', 'run-1', 1, 'file_change', 'completed',
              '2026-11-29T05:37:00.000Z',
              ${JSON.stringify({
                fileName: "/Users/alice/external/README.zh.md",
                diffStr:
                  "--- /dev/null\n+++ /Users/alice/external/README.zh.md\n@@ -0,0 +1,2 @@\n+# 标题\n+正文\n",
              })}
            ),
            (
              'fc-failed', 'thread-1', 'run-1', 2, 'file_change', 'failed',
              '2026-11-29T05:38:00.000Z',
              ${JSON.stringify({ fileName: "/Users/alice/external/should-skip.md" })}
            ),
            (
              'fc-multi', 'thread-1', 'run-1', 3, 'file_change', 'interrupted',
              '2026-11-29T05:39:00.000Z',
              ${JSON.stringify({
                fileName: "docs/a.md",
                changes: [
                  { operation: "create", path: "docs/b.md" },
                  { operation: "delete", path: "docs/removed.md" },
                ],
                additions: 10,
                deletions: 2,
              })}
            )
        `;

        yield* sql`
          INSERT INTO orchestration_v2_projection_checkpoints (
            checkpoint_id, thread_id, scope_id, run_id, node_id, ordinal_within_scope,
            app_run_ordinal, status, captured_at, payload_json
          ) VALUES
            (
              'cp-ready', 'thread-2', 'scope-1', 'run-2', 'node-2', 1, 1, 'ready',
              '2026-11-29T06:00:00.000Z',
              ${JSON.stringify({
                files: [{ path: "src/app.ts", additions: 12, deletions: 3 }],
              })}
            ),
            (
              'cp-missing', 'thread-1', 'scope-2', 'run-1', 'node-1', 1, 1, 'missing',
              '2026-11-29T06:01:00.000Z',
              ${JSON.stringify({ files: [{ path: "ignored.md", additions: 1, deletions: 0 }] })}
            )
        `;

        yield* runMigrations();

        const rows = yield* sql<{
          readonly thread_id: string;
          readonly source_kind: string;
          readonly source_id: string;
          readonly run_id: string | null;
          readonly raw_path: string;
          readonly additions: number;
          readonly deletions: number;
        }>`
          SELECT thread_id, source_kind, source_id, run_id, raw_path, additions, deletions
          FROM orchestration_v2_projection_thread_file_changes
          ORDER BY thread_id, source_kind, source_id, raw_path
        `;

        assert.deepEqual(rows, [
          {
            thread_id: "thread-1",
            source_kind: "file_change",
            source_id: "fc-diff",
            run_id: "run-1",
            raw_path: "/Users/alice/external/README.zh.md",
            additions: 2,
            deletions: 0,
          },
          {
            thread_id: "thread-1",
            source_kind: "file_change",
            source_id: "fc-multi",
            run_id: "run-1",
            raw_path: "docs/a.md",
            additions: 0,
            deletions: 0,
          },
          {
            thread_id: "thread-1",
            source_kind: "file_change",
            source_id: "fc-multi",
            run_id: "run-1",
            raw_path: "docs/b.md",
            additions: 0,
            deletions: 0,
          },
          {
            thread_id: "thread-2",
            source_kind: "checkpoint",
            source_id: "cp-ready",
            run_id: "run-2",
            raw_path: "src/app.ts",
            additions: 12,
            deletions: 3,
          },
        ]);
      }),
  );
});
