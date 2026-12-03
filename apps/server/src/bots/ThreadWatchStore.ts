import {
  BotError,
  DEFAULT_THREAD_WATCH_TRIGGERS,
  IsoDateTime,
  ProjectId,
  ThreadId,
  ThreadWatchId,
  ThreadWatchRecord,
  ThreadWatchTrigger,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

interface ThreadWatchRow {
  readonly watch_id: string;
  readonly watcher_thread_id: string;
  readonly watched_thread_id: string;
  readonly watched_project_id: string | null;
  readonly triggers_json: string;
  readonly note: string | null;
  readonly active: number;
  readonly last_notified_event_key: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const TriggersJsonSchema = Schema.fromJsonString(Schema.Array(ThreadWatchTrigger));
const decodeTriggersJson = Schema.decodeUnknownOption(TriggersJsonSchema);
const encodeTriggersJson = Schema.encodeSync(TriggersJsonSchema);

function storageError(operation: string, cause: unknown): BotError {
  return new BotError({
    code: "storage_error",
    message: `ThreadWatchStore ${operation} failed: ${String(cause)}`,
  });
}

function decodeRow(row: ThreadWatchRow): ThreadWatchRecord {
  const decoded = Option.getOrElse(
    decodeTriggersJson(row.triggers_json),
    () => DEFAULT_THREAD_WATCH_TRIGGERS,
  );
  const triggers = decoded.length > 0 ? decoded : DEFAULT_THREAD_WATCH_TRIGGERS;

  return {
    id: ThreadWatchId.make(row.watch_id),
    watcherThreadId: ThreadId.make(row.watcher_thread_id),
    watchedThreadId: ThreadId.make(row.watched_thread_id),
    watchedProjectId:
      row.watched_project_id !== null ? ProjectId.make(row.watched_project_id) : null,
    triggers,
    note: row.note,
    active: row.active !== 0,
    createdAt: IsoDateTime.make(row.created_at),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
}

export class ThreadWatchStore extends Context.Service<
  ThreadWatchStore,
  {
    readonly create: (input: {
      readonly watcherThreadId: ThreadId;
      readonly watchedThreadId: ThreadId;
      readonly watchedProjectId: ProjectId | null;
      readonly triggers?: ReadonlyArray<ThreadWatchTrigger>;
      readonly note?: string | null;
    }) => Effect.Effect<ThreadWatchRecord, BotError>;
    readonly getById: (
      watchId: ThreadWatchId,
    ) => Effect.Effect<Option.Option<ThreadWatchRecord>, BotError>;
    readonly list: (input?: {
      readonly watcherThreadId?: ThreadId;
      readonly watcherThreadIds?: ReadonlyArray<ThreadId>;
      readonly watchedThreadId?: ThreadId;
      readonly includeInactive?: boolean;
    }) => Effect.Effect<ReadonlyArray<ThreadWatchRecord>, BotError>;
    readonly listActiveByWatchedThread: (
      watchedThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadWatchRecord>, BotError>;
    readonly cancel: (watchId: ThreadWatchId) => Effect.Effect<boolean, BotError>;
    readonly cancelByThreads: (input: {
      readonly watcherThreadId: ThreadId;
      readonly watchedThreadId: ThreadId;
    }) => Effect.Effect<number, BotError>;
    /**
     * Atomically checks whether `eventKey` has already been delivered for this active watch
     * and records delivery. Returns `true` iff the caller owns dispatching this notification.
     */
    readonly claimNotification: (input: {
      readonly watchId: ThreadWatchId;
      readonly eventKey: string;
      readonly deactivate: boolean;
    }) => Effect.Effect<boolean, BotError>;
  }
>()("t3/bots/ThreadWatchStore") {}

export const layer = Layer.effect(
  ThreadWatchStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;
    const randomUUID = random.uuidV4();

    const create: ThreadWatchStore["Service"]["create"] = Effect.fn("ThreadWatchStore.create")(
      function* (input) {
        if (input.watcherThreadId === input.watchedThreadId) {
          return yield* new BotError({
            code: "invalid_input",
            message: "A thread cannot watch itself.",
          });
        }
        const triggers = Array.from(
          new Set(
            input.triggers && input.triggers.length > 0
              ? input.triggers
              : DEFAULT_THREAD_WATCH_TRIGGERS,
          ),
        );
        const triggersJson = encodeTriggersJson(triggers);
        const note = input.note?.trim() ? input.note.trim().slice(0, 500) : null;
        const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));

        const existing = yield* sql<ThreadWatchRow>`
          SELECT
            watch_id, watcher_thread_id, watched_thread_id, watched_project_id,
            triggers_json, note, active, last_notified_event_key, created_at, updated_at
          FROM thread_watches
          WHERE watcher_thread_id = ${input.watcherThreadId}
            AND watched_thread_id = ${input.watchedThreadId}
            AND active = 1
          LIMIT 1
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("create.lookup", cause)),
        );

        if (existing[0] !== undefined) {
          const watchId = ThreadWatchId.make(existing[0].watch_id);
          yield* sql`
            UPDATE thread_watches
            SET
              watched_project_id = ${input.watchedProjectId},
              triggers_json = ${triggersJson},
              note = ${note},
              updated_at = ${now}
            WHERE watch_id = ${watchId}
          `.pipe(Effect.mapError((cause) => storageError("create.update", cause)));
          return {
            ...decodeRow(existing[0]),
            watchedProjectId: input.watchedProjectId,
            triggers,
            note,
            updatedAt: now,
          };
        }

        const watchId = ThreadWatchId.make(`tw_${yield* randomUUID}`);
        yield* sql`
          INSERT INTO thread_watches (
            watch_id,
            watcher_thread_id,
            watched_thread_id,
            watched_project_id,
            triggers_json,
            note,
            active,
            last_notified_event_key,
            created_at,
            updated_at
          )
          VALUES (
            ${watchId},
            ${input.watcherThreadId},
            ${input.watchedThreadId},
            ${input.watchedProjectId},
            ${triggersJson},
            ${note},
            1,
            NULL,
            ${now},
            ${now}
          )
        `.pipe(Effect.mapError((cause) => storageError("create.insert", cause)));

        return {
          id: watchId,
          watcherThreadId: input.watcherThreadId,
          watchedThreadId: input.watchedThreadId,
          watchedProjectId: input.watchedProjectId,
          triggers,
          note,
          active: true,
          createdAt: now,
          updatedAt: now,
        };
      },
    );

    const getById: ThreadWatchStore["Service"]["getById"] = Effect.fn("ThreadWatchStore.getById")(
      function* (watchId) {
        const rows = yield* sql<ThreadWatchRow>`
          SELECT
            watch_id, watcher_thread_id, watched_thread_id, watched_project_id,
            triggers_json, note, active, last_notified_event_key, created_at, updated_at
          FROM thread_watches
          WHERE watch_id = ${watchId}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("getById", cause)),
        );
        return rows[0] === undefined ? Option.none() : Option.some(decodeRow(rows[0]));
      },
    );

    const list: ThreadWatchStore["Service"]["list"] = Effect.fn("ThreadWatchStore.list")(
      function* (input) {
        const includeInactive = input?.includeInactive === true;
        if (input?.watcherThreadIds !== undefined && input.watcherThreadIds.length === 0) {
          return [];
        }

        const rows = yield* sql<ThreadWatchRow>`
          SELECT
            watch_id, watcher_thread_id, watched_thread_id, watched_project_id,
            triggers_json, note, active, last_notified_event_key, created_at, updated_at
          FROM thread_watches
          ORDER BY created_at DESC, watch_id ASC
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("list", cause)),
        );

        const watcherSet =
          input?.watcherThreadIds !== undefined ? new Set(input.watcherThreadIds) : null;
        return rows
          .filter((row) => {
            if (!includeInactive && row.active === 0) return false;
            if (
              input?.watcherThreadId !== undefined &&
              row.watcher_thread_id !== input.watcherThreadId
            ) {
              return false;
            }
            if (watcherSet !== null && !watcherSet.has(ThreadId.make(row.watcher_thread_id))) {
              return false;
            }
            if (
              input?.watchedThreadId !== undefined &&
              row.watched_thread_id !== input.watchedThreadId
            ) {
              return false;
            }
            return true;
          })
          .map(decodeRow);
      },
    );

    const listActiveByWatchedThread: ThreadWatchStore["Service"]["listActiveByWatchedThread"] =
      Effect.fn("ThreadWatchStore.listActiveByWatchedThread")(function* (watchedThreadId) {
        const rows = yield* sql<ThreadWatchRow>`
          SELECT
            watch_id, watcher_thread_id, watched_thread_id, watched_project_id,
            triggers_json, note, active, last_notified_event_key, created_at, updated_at
          FROM thread_watches
          WHERE watched_thread_id = ${watchedThreadId}
            AND active = 1
          ORDER BY created_at ASC, watch_id ASC
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("listActiveByWatchedThread", cause)),
        );
        return rows.map(decodeRow);
      });

    const cancel: ThreadWatchStore["Service"]["cancel"] = Effect.fn("ThreadWatchStore.cancel")(
      function* (watchId) {
        const existing = yield* getById(watchId);
        if (Option.isNone(existing) || !existing.value.active) return false;
        const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* sql`
          UPDATE thread_watches
          SET active = 0, updated_at = ${now}
          WHERE watch_id = ${watchId} AND active = 1
        `.pipe(Effect.mapError((cause) => storageError("cancel", cause)));
        return true;
      },
    );

    const cancelByThreads: ThreadWatchStore["Service"]["cancelByThreads"] = Effect.fn(
      "ThreadWatchStore.cancelByThreads",
    )(function* (input) {
      const existing = yield* sql<{ readonly watch_id: string }>`
        SELECT watch_id
        FROM thread_watches
        WHERE watcher_thread_id = ${input.watcherThreadId}
          AND watched_thread_id = ${input.watchedThreadId}
          AND active = 1
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("cancelByThreads.select", cause)),
      );
      if (existing.length === 0) return 0;
      const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      yield* sql`
        UPDATE thread_watches
        SET active = 0, updated_at = ${now}
        WHERE watcher_thread_id = ${input.watcherThreadId}
          AND watched_thread_id = ${input.watchedThreadId}
          AND active = 1
      `.pipe(Effect.mapError((cause) => storageError("cancelByThreads.update", cause)));
      return existing.length;
    });

    const claimNotification: ThreadWatchStore["Service"]["claimNotification"] = Effect.fn(
      "ThreadWatchStore.claimNotification",
    )(function* (input) {
      const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const nextActive = input.deactivate ? 0 : 1;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly active: number;
              readonly last_notified_event_key: string | null;
            }>`
              SELECT active, last_notified_event_key
              FROM thread_watches
              WHERE watch_id = ${input.watchId}
            `;
            const row = rows[0];
            if (row === undefined || row.active === 0) return false;
            if (row.last_notified_event_key === input.eventKey) return false;

            yield* sql`
              UPDATE thread_watches
              SET
                last_notified_event_key = ${input.eventKey},
                active = ${nextActive},
                updated_at = ${now}
              WHERE watch_id = ${input.watchId}
            `;
            return true;
          }),
        )
        .pipe(Effect.mapError((cause) => storageError("claimNotification", cause)));
    });

    return ThreadWatchStore.of({
      create,
      getById,
      list,
      listActiveByWatchedThread,
      cancel,
      cancelByThreads,
      claimNotification,
    });
  }),
);
