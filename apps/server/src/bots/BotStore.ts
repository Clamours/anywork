import {
  BotAvatarShape,
  BotAvatarTone,
  BotConnectorPolicy,
  BotError,
  BotId,
  BotRecord,
  BotSlug,
  BotStatus,
  type BotThreadRole,
  BotToolkitPolicy,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  IsoDateTime,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type { BotThreadRole };

interface BotRow {
  readonly bot_id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly avatar_shape: string;
  readonly avatar_tone: string;
  readonly status: string;
  readonly home_project_id: string | null;
  readonly managed_workspace_project_id: string | null;
  readonly primary_thread_id: string | null;
  readonly last_read_at: string | null;
  readonly model_selection_json: string | null;
  readonly runtime_mode: string;
  readonly interaction_mode: string;
  readonly connector_policy_json: string;
  readonly toolkit_policy_json: string;
  readonly isolate_native_mcp: number;
  readonly auto_memory: number;
  readonly browser_profile_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const decodeAvatarShape = Schema.decodeUnknownOption(BotAvatarShape);
const decodeAvatarTone = Schema.decodeUnknownOption(BotAvatarTone);

const decodeModelSelectionJson = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
const encodeModelSelectionJson = Schema.encodeSync(Schema.fromJsonString(ModelSelection));
const decodeConnectorPolicyJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(BotConnectorPolicy),
);
const encodeConnectorPolicyJson = Schema.encodeSync(Schema.fromJsonString(BotConnectorPolicy));
const decodeToolkitPolicyJson = Schema.decodeUnknownOption(Schema.fromJsonString(BotToolkitPolicy));
const encodeToolkitPolicyJson = Schema.encodeSync(Schema.fromJsonString(BotToolkitPolicy));
const decodeStatus = Schema.decodeUnknownOption(BotStatus);
const decodeRuntimeMode = Schema.decodeUnknownOption(RuntimeMode);
const decodeInteractionMode = Schema.decodeUnknownOption(ProviderInteractionMode);

function storageError(operation: string, cause: unknown): BotError {
  return new BotError({
    code: "storage_error",
    message: `Bot store ${operation} failed: ${String(cause)}`,
  });
}

function decodeBotRow(row: BotRow): BotRecord {
  const modelSelection =
    row.model_selection_json === null
      ? null
      : Option.getOrElse(decodeModelSelectionJson(row.model_selection_json), () => null);
  const connectorPolicy = Option.getOrElse(
    decodeConnectorPolicyJson(row.connector_policy_json),
    () => DEFAULT_BOT_CONNECTOR_POLICY,
  );
  const toolkitPolicy = Option.getOrElse(
    decodeToolkitPolicyJson(row.toolkit_policy_json),
    () => DEFAULT_BOT_TOOLKIT_POLICY,
  );
  const status = Option.getOrElse(decodeStatus(row.status), () => "active" as const);
  const runtimeMode = Option.getOrElse(
    decodeRuntimeMode(row.runtime_mode),
    () => "approval-required" as const,
  );
  const interactionMode = Option.getOrElse(
    decodeInteractionMode(row.interaction_mode),
    () => "default" as const,
  );
  const avatarShape = Option.getOrElse(
    decodeAvatarShape(row.avatar_shape),
    () => DEFAULT_BOT_AVATAR.shape,
  );
  const avatarTone = Option.getOrElse(
    decodeAvatarTone(row.avatar_tone),
    () => DEFAULT_BOT_AVATAR.tone,
  );

  return {
    id: BotId.make(row.bot_id),
    slug: BotSlug.make(row.slug),
    name: row.name,
    description: row.description,
    avatar: { shape: avatarShape, tone: avatarTone },
    status,
    homeProjectId: row.home_project_id !== null ? ProjectId.make(row.home_project_id) : null,
    managedWorkspaceProjectId:
      row.managed_workspace_project_id !== null
        ? ProjectId.make(row.managed_workspace_project_id)
        : null,
    primaryThreadId: row.primary_thread_id !== null ? ThreadId.make(row.primary_thread_id) : null,
    lastReadAt: row.last_read_at !== null ? IsoDateTime.make(row.last_read_at) : null,
    modelSelection,
    runtimeMode,
    interactionMode,
    connectorPolicy,
    toolkitPolicy,
    isolateNativeMcp: row.isolate_native_mcp !== 0,
    autoMemory: row.auto_memory !== 0,
    browserProfileId: row.browser_profile_id,
    createdAt: IsoDateTime.make(row.created_at),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
}

export class BotStore extends Context.Service<
  BotStore,
  {
    readonly list: (options?: {
      readonly includeArchived?: boolean;
    }) => Effect.Effect<ReadonlyArray<BotRecord>, BotError>;
    readonly getById: (id: BotId) => Effect.Effect<Option.Option<BotRecord>, BotError>;
    readonly getBySlug: (slug: BotSlug) => Effect.Effect<Option.Option<BotRecord>, BotError>;
    readonly upsert: (record: BotRecord) => Effect.Effect<BotRecord, BotError>;
    readonly setStatus: (
      id: BotId,
      status: BotStatus,
    ) => Effect.Effect<Option.Option<BotRecord>, BotError>;
    readonly setPrimaryThread: (
      id: BotId,
      threadId: ThreadId | null,
    ) => Effect.Effect<void, BotError>;
    readonly markRead: (
      id: BotId,
      readAt?: IsoDateTime,
    ) => Effect.Effect<Option.Option<IsoDateTime>, BotError>;
    readonly touch: (id: BotId) => Effect.Effect<void, BotError>;
    readonly delete: (id: BotId) => Effect.Effect<boolean, BotError>;
    readonly bindThread: (input: {
      readonly threadId: ThreadId;
      readonly botId: BotId;
      readonly role: BotThreadRole;
    }) => Effect.Effect<void, BotError>;
    readonly resolveBotForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<BotRecord>, BotError>;
    readonly listThreadIdsForBot: (
      botId: BotId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, BotError>;
    readonly listBotsByIds: (
      ids: ReadonlyArray<BotId>,
    ) => Effect.Effect<ReadonlyMap<BotId, BotRecord>, BotError>;
  }
>()("t3/bots/BotStore") {}

export const layer = Layer.effect(
  BotStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const list: BotStore["Service"]["list"] = Effect.fn("BotStore.list")(function* (options) {
      const includeArchived = options?.includeArchived === true;
      const rows = yield* (
        includeArchived
          ? sql<BotRow>`
              SELECT
                bot_id, slug, name, description, avatar_shape, avatar_tone, status,
                home_project_id, managed_workspace_project_id, primary_thread_id, last_read_at,
                model_selection_json, runtime_mode, interaction_mode,
                connector_policy_json, toolkit_policy_json, isolate_native_mcp, auto_memory,
                browser_profile_id, created_at, updated_at
              FROM bots
              ORDER BY created_at ASC, bot_id ASC
            `
          : sql<BotRow>`
              SELECT
                bot_id, slug, name, description, avatar_shape, avatar_tone, status,
                home_project_id, managed_workspace_project_id, primary_thread_id, last_read_at,
                model_selection_json, runtime_mode, interaction_mode,
                connector_policy_json, toolkit_policy_json, isolate_native_mcp, auto_memory,
                browser_profile_id, created_at, updated_at
              FROM bots
              WHERE status != 'archived'
              ORDER BY created_at ASC, bot_id ASC
            `
      ).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("list", cause)),
      );
      return rows.map(decodeBotRow);
    });

    const getById: BotStore["Service"]["getById"] = Effect.fn("BotStore.getById")(function* (id) {
      const rows = yield* sql<BotRow>`
        SELECT
          bot_id, slug, name, description, avatar_shape, avatar_tone, status,
          home_project_id, managed_workspace_project_id, primary_thread_id, last_read_at,
          model_selection_json, runtime_mode, interaction_mode,
          connector_policy_json, toolkit_policy_json, isolate_native_mcp, auto_memory,
          browser_profile_id, created_at, updated_at
        FROM bots
        WHERE bot_id = ${id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("getById", cause)),
      );
      return rows[0] === undefined ? Option.none() : Option.some(decodeBotRow(rows[0]));
    });

    const getBySlug: BotStore["Service"]["getBySlug"] = Effect.fn("BotStore.getBySlug")(
      function* (slug) {
        const rows = yield* sql<BotRow>`
          SELECT
            bot_id, slug, name, description, avatar_shape, avatar_tone, status,
            home_project_id, managed_workspace_project_id, primary_thread_id, last_read_at,
            model_selection_json, runtime_mode, interaction_mode,
            connector_policy_json, toolkit_policy_json, isolate_native_mcp, auto_memory,
            browser_profile_id, created_at, updated_at
          FROM bots
          WHERE slug = ${slug}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("getBySlug", cause)),
        );
        return rows[0] === undefined ? Option.none() : Option.some(decodeBotRow(rows[0]));
      },
    );

    const upsert: BotStore["Service"]["upsert"] = Effect.fn("BotStore.upsert")(function* (record) {
      const modelSelectionJson =
        record.modelSelection === null ? null : encodeModelSelectionJson(record.modelSelection);
      const connectorPolicyJson = encodeConnectorPolicyJson(record.connectorPolicy);
      const toolkitPolicyJson = encodeToolkitPolicyJson(record.toolkitPolicy);
      const isolateNativeMcp = record.isolateNativeMcp ? 1 : 0;
      const autoMemory = record.autoMemory ? 1 : 0;

      yield* sql`
        INSERT INTO bots (
          bot_id,
          slug,
          name,
          description,
          avatar_shape,
          avatar_tone,
          status,
          home_project_id,
          managed_workspace_project_id,
          primary_thread_id,
          last_read_at,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          connector_policy_json,
          toolkit_policy_json,
          isolate_native_mcp,
          auto_memory,
          browser_profile_id,
          created_at,
          updated_at
        )
        VALUES (
          ${record.id},
          ${record.slug},
          ${record.name},
          ${record.description},
          ${record.avatar.shape},
          ${record.avatar.tone},
          ${record.status},
          ${record.homeProjectId},
          ${record.managedWorkspaceProjectId},
          ${record.primaryThreadId},
          ${record.lastReadAt},
          ${modelSelectionJson},
          ${record.runtimeMode},
          ${record.interactionMode},
          ${connectorPolicyJson},
          ${toolkitPolicyJson},
          ${isolateNativeMcp},
          ${autoMemory},
          ${record.browserProfileId},
          ${record.createdAt},
          ${record.updatedAt}
        )
        ON CONFLICT(bot_id) DO UPDATE SET
          slug = excluded.slug,
          name = excluded.name,
          description = excluded.description,
          avatar_shape = excluded.avatar_shape,
          avatar_tone = excluded.avatar_tone,
          status = excluded.status,
          home_project_id = excluded.home_project_id,
          managed_workspace_project_id = excluded.managed_workspace_project_id,
          primary_thread_id = excluded.primary_thread_id,
          last_read_at = excluded.last_read_at,
          model_selection_json = excluded.model_selection_json,
          runtime_mode = excluded.runtime_mode,
          interaction_mode = excluded.interaction_mode,
          connector_policy_json = excluded.connector_policy_json,
          toolkit_policy_json = excluded.toolkit_policy_json,
          isolate_native_mcp = excluded.isolate_native_mcp,
          auto_memory = excluded.auto_memory,
          browser_profile_id = excluded.browser_profile_id,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError((cause) => storageError("upsert", cause)));

      return record;
    });

    const setStatus: BotStore["Service"]["setStatus"] = Effect.fn("BotStore.setStatus")(
      function* (id, status) {
        const updatedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* sql`
          UPDATE bots
          SET status = ${status}, updated_at = ${updatedAt}
          WHERE bot_id = ${id}
        `.pipe(Effect.mapError((cause) => storageError("setStatus", cause)));
        return yield* getById(id);
      },
    );

    const setPrimaryThread: BotStore["Service"]["setPrimaryThread"] = Effect.fn(
      "BotStore.setPrimaryThread",
    )(function* (id, threadId) {
      const updatedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      yield* sql`
        UPDATE bots
        SET primary_thread_id = ${threadId}, updated_at = ${updatedAt}
        WHERE bot_id = ${id}
      `.pipe(Effect.mapError((cause) => storageError("setPrimaryThread", cause)));
    });

    const markRead: BotStore["Service"]["markRead"] = Effect.fn("BotStore.markRead")(
      function* (id, readAt) {
        const ts = readAt ?? IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        const rows = yield* sql<{ readonly bot_id: string }>`
          UPDATE bots
          SET last_read_at = CASE
            WHEN last_read_at IS NULL OR last_read_at < ${ts} THEN ${ts}
            ELSE last_read_at
          END
          WHERE bot_id = ${id}
          RETURNING bot_id
        `.pipe(Effect.mapError((cause) => storageError("markRead", cause)));
        return rows.length > 0 ? Option.some(ts) : Option.none();
      },
    );

    const touch: BotStore["Service"]["touch"] = Effect.fn("BotStore.touch")(function* (id) {
      const updatedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      yield* sql`
        UPDATE bots
        SET updated_at = ${updatedAt}
        WHERE bot_id = ${id}
      `.pipe(Effect.mapError((cause) => storageError("touch", cause)));
    });

    const del: BotStore["Service"]["delete"] = Effect.fn("BotStore.delete")(function* (id) {
      const existing = yield* getById(id);
      if (Option.isNone(existing)) return false;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM bot_threads WHERE bot_id = ${id}`;
            yield* sql`
              DELETE FROM scheduled_task_webhook_deliveries
              WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE bot_id = ${id})
            `;
            yield* sql`
              DELETE FROM scheduled_task_webhook_pending
              WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE bot_id = ${id})
            `;
            yield* sql`
              DELETE FROM scheduled_task_runs
              WHERE bot_id = ${id}
                OR task_id IN (SELECT task_id FROM scheduled_tasks WHERE bot_id = ${id})
            `;
            yield* sql`DELETE FROM scheduled_tasks WHERE bot_id = ${id}`;
            yield* sql`DELETE FROM bots WHERE bot_id = ${id}`;
          }),
        )
        .pipe(Effect.mapError((cause) => storageError("delete", cause)));
      return true;
    });

    const bindThread: BotStore["Service"]["bindThread"] = Effect.fn("BotStore.bindThread")(
      function* (input) {
        const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* sql`
          INSERT INTO bot_threads (thread_id, bot_id, role, created_at)
          VALUES (${input.threadId}, ${input.botId}, ${input.role}, ${now})
          ON CONFLICT(thread_id) DO UPDATE SET
            bot_id = excluded.bot_id,
            role = excluded.role
        `.pipe(Effect.mapError((cause) => storageError("bindThread", cause)));
      },
    );

    const resolveBotForThread: BotStore["Service"]["resolveBotForThread"] = Effect.fn(
      "BotStore.resolveBotForThread",
    )(function* (threadId) {
      const rows = yield* sql<BotRow>`
        SELECT
          b.bot_id, b.slug, b.name, b.description, b.avatar_shape, b.avatar_tone, b.status,
          b.home_project_id, b.managed_workspace_project_id, b.primary_thread_id, b.last_read_at,
          b.model_selection_json, b.runtime_mode, b.interaction_mode,
          b.connector_policy_json, b.toolkit_policy_json, b.isolate_native_mcp, b.auto_memory,
          b.browser_profile_id, b.created_at, b.updated_at
        FROM bot_threads AS bt
        INNER JOIN bots AS b ON b.bot_id = bt.bot_id
        WHERE bt.thread_id = ${threadId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("resolveBotForThread", cause)),
      );
      return rows[0] === undefined ? Option.none() : Option.some(decodeBotRow(rows[0]));
    });

    const listThreadIdsForBot: BotStore["Service"]["listThreadIdsForBot"] = Effect.fn(
      "BotStore.listThreadIdsForBot",
    )(function* (botId) {
      const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id
        FROM bot_threads
        WHERE bot_id = ${botId}
        ORDER BY created_at DESC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("listThreadIdsForBot", cause)),
      );
      return rows.map((row) => ThreadId.make(row.thread_id));
    });

    const listBotsByIds: BotStore["Service"]["listBotsByIds"] = Effect.fn("BotStore.listBotsByIds")(
      function* (ids) {
        const uniqueIds = Array.from(new Set(ids));
        if (uniqueIds.length === 0) return new Map();
        const rows = yield* sql<BotRow>`
        SELECT
          bot_id, slug, name, description, avatar_shape, avatar_tone, status,
          home_project_id, managed_workspace_project_id, primary_thread_id, last_read_at,
          model_selection_json, runtime_mode, interaction_mode,
          connector_policy_json, toolkit_policy_json, isolate_native_mcp, auto_memory,
          browser_profile_id, created_at, updated_at
        FROM bots
        WHERE bot_id IN ${sql.in(uniqueIds)}
      `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("listBotsByIds", cause)),
        );
        const map = new Map<BotId, BotRecord>();
        for (const row of rows) {
          const record = decodeBotRow(row);
          map.set(record.id, record);
        }
        return map;
      },
    );

    return BotStore.of({
      list,
      getById,
      getBySlug,
      upsert,
      setStatus,
      setPrimaryThread,
      markRead,
      touch,
      delete: del,
      bindThread,
      resolveBotForThread,
      listThreadIdsForBot,
      listBotsByIds,
    });
  }),
);
