import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Adds Bot avatar styling, managed-workspace ownership tracking (so auto-provisioned
 * isolated Bot folders stay hidden from the user's Projects tree), and per-bot read
 * watermarks for GrokBot-style unread/needs-attention triage.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN avatar_shape TEXT NOT NULL DEFAULT 'squircle'`;
  yield* sql`ALTER TABLE bots ADD COLUMN avatar_tone TEXT NOT NULL DEFAULT 'blue'`;
  yield* sql`ALTER TABLE bots ADD COLUMN managed_workspace_project_id TEXT`;
  yield* sql`ALTER TABLE bots ADD COLUMN last_read_at TEXT`;

  // Backfill existing bots whose home_project_id was auto-provisioned as an isolated "Bot ..." folder.
  yield* sql`
    UPDATE bots
    SET managed_workspace_project_id = home_project_id
    WHERE home_project_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM projection_projects
        WHERE projection_projects.project_id = bots.home_project_id
          AND (
            projection_projects.title LIKE 'Bot %'
            OR projection_projects.workspace_root LIKE '%/bots/%'
            OR projection_projects.workspace_root LIKE '%\\bots\\%'
          )
      )
  `;
});
