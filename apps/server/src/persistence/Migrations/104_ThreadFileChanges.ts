import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  extractFileChangeDiffStats,
  extractFileChangePaths,
} from "../../orchestration-v2/threadFileChangeExtract.ts";

const BACKFILL_PAGE_SIZE = 500;

interface TurnItemBackfillRow {
  readonly row_id: number;
  readonly turn_item_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly status: string;
  readonly updated_at: string;
  readonly payload_json: string;
}

interface CheckpointBackfillRow {
  readonly row_id: number;
  readonly checkpoint_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly captured_at: string;
  readonly payload_json: string;
}

function parseJsonRecord(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Incremental projection of files touched per thread across both `file_change` turn items
 * and `ready` checkpoints so thread content-change queries never re-scan `payload_json`.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE orchestration_v2_projection_thread_file_changes (
      thread_id TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      run_id TEXT,
      raw_path TEXT NOT NULL,
      status TEXT NOT NULL,
      additions INTEGER NOT NULL DEFAULT 0,
      deletions INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_kind, source_id, raw_path)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX orchestration_v2_projection_thread_file_changes_thread_idx
    ON orchestration_v2_projection_thread_file_changes(thread_id, updated_at DESC)
  `;

  let lastTurnItemRowId = 0;
  for (;;) {
    const rows = yield* sql<TurnItemBackfillRow>`
      SELECT rowid AS row_id, turn_item_id, thread_id, run_id, status, updated_at, payload_json
      FROM orchestration_v2_projection_turn_items
      WHERE rowid > ${lastTurnItemRowId}
        AND type = 'file_change'
        AND status IN ('completed', 'interrupted')
      ORDER BY rowid ASC
      LIMIT ${BACKFILL_PAGE_SIZE}
    `;
    if (rows.length === 0) break;
    lastTurnItemRowId = rows[rows.length - 1]!.row_id;

    for (const row of rows) {
      const payload = parseJsonRecord(row.payload_json);
      const rawPaths = extractFileChangePaths(payload);
      if (rawPaths.length === 0) continue;
      const stats =
        rawPaths.length === 1
          ? extractFileChangeDiffStats(payload)
          : { additions: 0, deletions: 0 };
      for (const rawPath of rawPaths) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_thread_file_changes (
            thread_id,
            source_kind,
            source_id,
            run_id,
            raw_path,
            status,
            additions,
            deletions,
            updated_at
          )
          VALUES (
            ${row.thread_id},
            'file_change',
            ${row.turn_item_id},
            ${row.run_id},
            ${rawPath},
            ${row.status},
            ${stats.additions},
            ${stats.deletions},
            ${row.updated_at}
          )
          ON CONFLICT(source_kind, source_id, raw_path) DO UPDATE SET
            thread_id = excluded.thread_id,
            run_id = excluded.run_id,
            status = excluded.status,
            additions = excluded.additions,
            deletions = excluded.deletions,
            updated_at = excluded.updated_at
        `;
      }
    }
  }

  let lastCheckpointRowId = 0;
  for (;;) {
    const rows = yield* sql<CheckpointBackfillRow>`
      SELECT rowid AS row_id, checkpoint_id, thread_id, run_id, captured_at, payload_json
      FROM orchestration_v2_projection_checkpoints
      WHERE rowid > ${lastCheckpointRowId}
        AND status = 'ready'
      ORDER BY rowid ASC
      LIMIT ${BACKFILL_PAGE_SIZE}
    `;
    if (rows.length === 0) break;
    lastCheckpointRowId = rows[rows.length - 1]!.row_id;

    for (const row of rows) {
      const payload = parseJsonRecord(row.payload_json);
      const files = Array.isArray(payload?.files) ? payload.files : [];
      if (files.length === 0) continue;
      for (const entry of files) {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const rawPath = typeof rec.path === "string" ? rec.path.trim() : "";
        if (!rawPath) continue;
        const additions =
          typeof rec.additions === "number" && Number.isFinite(rec.additions)
            ? Math.max(0, Math.trunc(rec.additions))
            : 0;
        const deletions =
          typeof rec.deletions === "number" && Number.isFinite(rec.deletions)
            ? Math.max(0, Math.trunc(rec.deletions))
            : 0;
        yield* sql`
          INSERT INTO orchestration_v2_projection_thread_file_changes (
            thread_id,
            source_kind,
            source_id,
            run_id,
            raw_path,
            status,
            additions,
            deletions,
            updated_at
          )
          VALUES (
            ${row.thread_id},
            'checkpoint',
            ${row.checkpoint_id},
            ${row.run_id},
            ${rawPath},
            'ready',
            ${additions},
            ${deletions},
            ${row.captured_at}
          )
          ON CONFLICT(source_kind, source_id, raw_path) DO UPDATE SET
            thread_id = excluded.thread_id,
            run_id = excluded.run_id,
            status = excluded.status,
            additions = excluded.additions,
            deletions = excluded.deletions,
            updated_at = excluded.updated_at
        `;
      }
    }
  }
});
