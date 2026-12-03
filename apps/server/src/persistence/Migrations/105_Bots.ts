import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Adds first-class persistent Bot entities, thread-to-bot bindings, sharded memory index + FTS5,
 * async cross-thread watches, and optional Bot binding / silent mode on scheduled tasks.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE bots (
      bot_id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      home_project_id TEXT,
      primary_thread_id TEXT,
      model_selection_json TEXT,
      runtime_mode TEXT NOT NULL DEFAULT 'approval-required',
      interaction_mode TEXT NOT NULL DEFAULT 'default',
      connector_policy_json TEXT NOT NULL,
      toolkit_policy_json TEXT NOT NULL,
      isolate_native_mcp INTEGER NOT NULL DEFAULT 1,
      browser_profile_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX bots_status_updated_idx
    ON bots(status, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE bot_threads (
      thread_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX bot_threads_bot_role_idx
    ON bot_threads(bot_id, role, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE bot_memory_entries (
      fact_id TEXT NOT NULL,
      owner_bot_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      tier TEXT NOT NULL,
      date TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL,
      thread_id TEXT,
      file_path TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_bot_id, scope, tier, fact_id)
    )
  `;

  yield* sql`
    CREATE INDEX bot_memory_entries_owner_idx
    ON bot_memory_entries(owner_bot_id, scope, tier, date DESC)
  `;

  yield* sql`
    CREATE INDEX bot_memory_entries_scope_idx
    ON bot_memory_entries(scope, updated_at DESC)
  `;

  // Older system SQLite builds may lack FTS5; recall falls back to scanning bot_memory_entries.
  yield* sql`
    CREATE VIRTUAL TABLE bot_memory_fts USING fts5(
      fact_id UNINDEXED,
      owner_bot_id UNINDEXED,
      scope UNINDEXED,
      tier UNINDEXED,
      content,
      tokenize = 'unicode61 remove_diacritics 1'
    )
  `.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      (cause) =>
        Effect.logWarning(
          "Bot memory FTS5 index unavailable; memory recall will scan bot_memory_entries.",
          cause,
        ),
    ),
  );

  yield* sql`
    CREATE TABLE thread_watches (
      watch_id TEXT PRIMARY KEY,
      watcher_thread_id TEXT NOT NULL,
      watched_thread_id TEXT NOT NULL,
      watched_project_id TEXT,
      triggers_json TEXT NOT NULL,
      note TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      last_notified_event_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX thread_watches_watched_active_idx
    ON thread_watches(watched_thread_id, active)
  `;

  yield* sql`
    CREATE INDEX thread_watches_watcher_active_idx
    ON thread_watches(watcher_thread_id, active)
  `;

  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN bot_id TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN silent_unless_sent INTEGER NOT NULL DEFAULT 0`;

  yield* sql`
    CREATE INDEX scheduled_tasks_bot_id_idx
    ON scheduled_tasks(bot_id)
    WHERE bot_id IS NOT NULL
  `;
});
