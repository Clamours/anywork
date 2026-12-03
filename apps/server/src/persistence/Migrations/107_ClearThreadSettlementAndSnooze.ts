import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Strips retired thread settlement and snooze fields from persisted V2 thread projections
 * so historical settled/snoozed threads appear as normal active conversations.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_remove(
      payload_json,
      '$.settledOverride',
      '$.settledAt',
      '$.unsettledAt',
      '$.snoozedUntil',
      '$.snoozedAt',
      '$.lastSnoozeWakeAt',
      '$.autoSettleDisabledAt',
      '$.limitRecovery.snooze'
    )
    WHERE json_valid(payload_json)
      AND (
        json_type(payload_json, '$.settledOverride') IS NOT NULL
        OR json_type(payload_json, '$.settledAt') IS NOT NULL
        OR json_type(payload_json, '$.unsettledAt') IS NOT NULL
        OR json_type(payload_json, '$.snoozedUntil') IS NOT NULL
        OR json_type(payload_json, '$.snoozedAt') IS NOT NULL
        OR json_type(payload_json, '$.lastSnoozeWakeAt') IS NOT NULL
        OR json_type(payload_json, '$.autoSettleDisabledAt') IS NOT NULL
        OR json_type(payload_json, '$.limitRecovery.snooze') IS NOT NULL
      )
  `;
  yield* sql`
    UPDATE projection_projects
    SET scripts_json = (
      SELECT json_group_array(
        json_remove(script.value, '$.runOnSettle', '$.stopOnSettle')
        ORDER BY script.key
      )
      FROM json_each(scripts_json) AS script
    )
    WHERE json_valid(scripts_json)
      AND json_type(scripts_json) = 'array'
      AND EXISTS (
        SELECT 1
        FROM json_each(scripts_json) AS script
        WHERE json_type(script.value, '$.runOnSettle') IS NOT NULL
           OR json_type(script.value, '$.stopOnSettle') IS NOT NULL
      )
  `;
});
