import { assert, it } from "@effect/vitest";
import { OrchestrationV2AppThreadJson } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));
const createdAt = "2026-09-01T00:00:00.000Z";
const decodeThreadPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);

layer("107_ClearThreadSettlementAndSnooze", (it) => {
  it.effect("strips retired settlement/snooze fields while keeping autoResume and scripts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 106 });

      const threadPayload = {
        id: "thread-settled",
        projectId: "project-1",
        title: "Historical thread",
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: "thread-settled",
        },
        forkedFrom: null,
        createdAt,
        updatedAt: createdAt,
        archivedAt: null,
        deletedAt: null,
        settledOverride: "settled",
        settledAt: createdAt,
        unsettledAt: createdAt,
        snoozedUntil: "2026-09-02T00:00:00.000Z",
        snoozedAt: createdAt,
        lastSnoozeWakeAt: createdAt,
        autoSettleDisabledAt: createdAt,
        limitRecovery: {
          runId: "run-1",
          resetAt: "2026-09-02T00:00:00.000Z",
          autoResume: true,
          snooze: true,
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (
          'thread-settled', 'project-1', 'Historical thread', 'codex', 'full-access', 'default',
          ${createdAt}, ${createdAt}, ${JSON.stringify(threadPayload)}
        )
      `;
      const scripts = [
        {
          id: "dev",
          name: "Dev",
          command: "vp run dev",
          icon: "play",
          runOnWorktreeCreate: false,
          runOnSettle: true,
          stopOnSettle: true,
        },
      ];
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (
          'project-1', 'Project', '/tmp/project', ${JSON.stringify(scripts)}, ${createdAt}, ${createdAt}
        )
      `;

      yield* runMigrations({ toMigrationInclusive: 107 });

      const [threadRow] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_threads
        WHERE thread_id = 'thread-settled'
      `;
      const rawThread = JSON.parse(threadRow!.payload_json) as Record<string, unknown>;
      for (const retiredKey of [
        "settledOverride",
        "settledAt",
        "unsettledAt",
        "snoozedUntil",
        "snoozedAt",
        "lastSnoozeWakeAt",
        "autoSettleDisabledAt",
      ]) {
        assert.isFalse(retiredKey in rawThread, `expected ${retiredKey} to be removed`);
      }
      assert.deepStrictEqual(rawThread.limitRecovery, {
        runId: "run-1",
        resetAt: "2026-09-02T00:00:00.000Z",
        autoResume: true,
      });
      const decoded = yield* decodeThreadPayload(threadRow!.payload_json);
      assert.strictEqual(decoded.id, "thread-settled");
      assert.strictEqual(decoded.limitRecovery?.autoResume, true);

      const [projectRow] = yield* sql<{ readonly scripts_json: string }>`
        SELECT scripts_json FROM projection_projects WHERE project_id = 'project-1'
      `;
      assert.deepStrictEqual(JSON.parse(projectRow!.scripts_json), [
        {
          id: "dev",
          name: "Dev",
          command: "vp run dev",
          icon: "play",
          runOnWorktreeCreate: false,
        },
      ]);
    }),
  );
});
