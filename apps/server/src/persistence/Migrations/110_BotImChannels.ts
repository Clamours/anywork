import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Extends `bot_notification_channels` to support bidirectional IM connections
 * (Feishu long connection, Telegram long polling, Slack Socket Mode).
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_notification_channels ADD COLUMN mode TEXT NOT NULL DEFAULT 'outbound'`;
  yield* sql`ALTER TABLE bot_notification_channels ADD COLUMN app_id TEXT`;
  yield* sql`ALTER TABLE bot_notification_channels ADD COLUMN has_app_token INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE bot_notification_channels ADD COLUMN allowed_sender_ids_json TEXT NOT NULL DEFAULT '[]'`;
  yield* sql`ALTER TABLE bot_notification_channels ADD COLUMN last_inbound_at TEXT`;
});
