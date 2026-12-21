import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Adds quiet-mode support (`silent_unless_sent`) on scheduled tasks and the
 * `scheduled_task_runs` execution history table.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN silent_unless_sent INTEGER NOT NULL DEFAULT 0`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS scheduled_task_runs (
      run_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      thread_id TEXT,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL,
      delivered INTEGER NOT NULL DEFAULT 0,
      delivered_summary TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_scheduled_task_runs_task_started
    ON scheduled_task_runs (task_id, started_at DESC)
  `;
});
