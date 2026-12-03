import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Adds `bots.auto_memory`, `scheduled_task_runs` history, and `bot_notification_channels`.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN auto_memory INTEGER NOT NULL DEFAULT 1`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS scheduled_task_runs (
      run_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      bot_id TEXT,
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

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_scheduled_task_runs_bot_started
    ON scheduled_task_runs (bot_id, started_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_notification_channels (
      channel_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      endpoint_url TEXT NOT NULL,
      chat_id TEXT,
      secret_token TEXT,
      events_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_delivered_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_notification_channels_bot
    ON bot_notification_channels (bot_id, created_at ASC)
  `;
});
