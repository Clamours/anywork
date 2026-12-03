import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Stamps first-class `botOwnership` onto existing projected threads bound in `bot_threads`
 * (or referenced as `bots.primary_thread_id`) so user-facing thread lists exclude them
 * directly from the wire thread shell without client-side race conditions.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(
      payload_json,
      '$.botOwnership',
      json_object(
        'botId',
        (SELECT bt.bot_id FROM bot_threads AS bt WHERE bt.thread_id = orchestration_v2_projection_threads.thread_id LIMIT 1),
        'role',
        (SELECT bt.role FROM bot_threads AS bt WHERE bt.thread_id = orchestration_v2_projection_threads.thread_id LIMIT 1)
      )
    )
    WHERE json_valid(payload_json)
      AND json_extract(payload_json, '$.botOwnership') IS NULL
      AND EXISTS (
        SELECT 1
        FROM bot_threads AS bt
        WHERE bt.thread_id = orchestration_v2_projection_threads.thread_id
      )
  `;

  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(
      payload_json,
      '$.botOwnership',
      json_object(
        'botId',
        (SELECT b.bot_id FROM bots AS b WHERE b.primary_thread_id = orchestration_v2_projection_threads.thread_id LIMIT 1),
        'role',
        'primary'
      )
    )
    WHERE json_valid(payload_json)
      AND json_extract(payload_json, '$.botOwnership') IS NULL
      AND EXISTS (
        SELECT 1
        FROM bots AS b
        WHERE b.primary_thread_id = orchestration_v2_projection_threads.thread_id
      )
  `;
});
