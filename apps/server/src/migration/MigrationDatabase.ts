// @effect-diagnostics nodeBuiltinImport:off -- Standalone SQLite snapshot, sanitization, and database merge require node:sqlite/crypto/fs helpers.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  type ApplicationStoredEvent,
  EventId,
  IsoDateTime,
  type MigrationConflictStrategy,
  MigrationError,
  type MigrationPathMapping,
  OrchestrationV2AppThreadJson,
  type OrchestrationV2DomainEvent,
  ProjectId,
  RuntimeMode,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { CURRENT_DATABASE_MIGRATION_HEAD, runMigrations } from "../persistence/Migrations.ts";
import type * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import type {
  MigrationScheduledTaskWebhookSecret,
  MigrationSecretFileRecord,
} from "./MigrationSecrets.ts";

const BOT_CHANNEL_SECRET_STORE_SENTINEL = "__secret_store__";
const BOT_CHANNEL_PREVIEW_PREFIX = "preview:";
const BOT_CHANNEL_SECRET_PREFIX = "bot-notification-channel-";

/** Transient, auth, receipt, and machine-scoped tables cleared from every exported snapshot. */
const TRANSIENT_EXPORT_TABLES = [
  "auth_sessions",
  "auth_connect_devices",
  "auth_connect_denied_requests",
  "auth_pairing_links",
  "peer_environment_links",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_thread_launch_workflows",
  "orchestration_command_receipts",
  "orchestration_v2_command_receipts",
  "orchestration_v2_projection_runtime_requests",
  "thread_watches",
  "provider_session_runtime",
  "scheduled_task_webhook_deliveries",
  "scheduled_task_webhook_relay_deliveries",
  "scheduled_task_webhook_replay_keys",
  "scheduled_task_webhook_pending",
] as const;

/** Child projection tables keyed directly by `thread_id`. Ordered so `messages` is deleted first for FTS5 triggers. */
const THREAD_CHILD_TABLES_DELETE_ORDER = [
  "orchestration_v2_projection_messages",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_thread_file_changes",
  "mcp_app_model_context",
  "bot_threads",
] as const;

/** Child tables copied directly by `WHERE thread_id = ?` after `orchestration_v2_projection_threads` is inserted. */
const THREAD_CHILD_TABLES_COPY_ORDER = [
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_thread_file_changes",
  "mcp_app_model_context",
] as const;

const FREE_TEXT_JSON_KEYS = new Set<string>([
  "text",
  "prompt",
  "summary",
  "summaryText",
  "diffStr",
  "content",
  "title",
  "preview",
  "message",
  "stdout",
  "stderr",
]);

const isMigrationError = Schema.is(MigrationError);

export interface NormalizedPathMapping {
  readonly fromPosix: string;
  readonly caseInsensitive: boolean;
  readonly to: string;
}

export interface ExportedProjectRow {
  readonly projectId: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface ExportSnapshotResult {
  readonly migrationHead: number;
  readonly projects: ReadonlyArray<ExportedProjectRow>;
  readonly scheduledTaskWebhooks: ReadonlyArray<MigrationScheduledTaskWebhookSecret>;
  readonly legacyBotChannelSecrets: ReadonlyArray<MigrationSecretFileRecord>;
}

export interface ImportedDatabaseSummary {
  readonly migrationHead: number;
  readonly projects: number;
  readonly threads: number;
  readonly bots: number;
  readonly scheduledTasks: number;
}

export interface ExportedBotRow {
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

export interface ExportedBotThreadRow {
  readonly thread_id: string;
  readonly bot_id: string;
  readonly role: string;
  readonly created_at: string;
}

export interface ExportedWorkspaceMetadata {
  readonly projects: ReadonlyArray<ExportedProjectRow>;
  readonly threads: ReadonlyArray<{
    readonly threadId: string;
    readonly projectId: string;
    readonly title: string;
  }>;
  readonly scheduledTasks: ReadonlyArray<{
    readonly taskId: string;
    readonly title: string;
    readonly projectId: string;
  }>;
}

export interface ExportedBotChannelRow {
  readonly channel_id: string;
  readonly bot_id: string;
  readonly name: string;
  readonly kind: string;
  readonly mode: string;
  readonly endpoint_url: string;
  readonly app_id: string | null;
  readonly chat_id: string | null;
  readonly secret_token: string | null;
  readonly has_app_token: number;
  readonly allowed_sender_ids_json: string;
  readonly events_json: string;
  readonly enabled: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ExportedBotMemoryRow {
  readonly fact_id: string;
  readonly owner_bot_id: string;
  readonly scope: string;
  readonly tier: string;
  readonly date: string;
  readonly content: string;
  readonly source: string;
  readonly thread_id: string | null;
  readonly file_path: string;
  readonly updated_at: string;
}

const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeRuntimeModeOption = Schema.decodeUnknownOption(RuntimeMode);
const decodeAppThreadJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);

function queryAll<Row>(db: NodeSqlite.DatabaseSync, sql: string): ReadonlyArray<Row> {
  return db.prepare(sql).all() as unknown as ReadonlyArray<Row>;
}

function dbError(detail: string): MigrationError {
  return new MigrationError({ code: "internal_error", detail });
}

function normalizeToPosix(inputPath: string): string {
  const replaced = inputPath.replaceAll("\\", "/");
  if (replaced === "/") return "/";
  return replaced.replace(/\/+$/, "");
}

function isWindowsDrivePath(posixPath: string): boolean {
  return /^[a-zA-Z]:(?:\/|$)/.test(posixPath);
}

/**
 * Builds longest-first prefix rewrite mappings from managed source/target roots plus user `--map-path` entries.
 */
export function buildPathRewriteMappings(input: {
  readonly sourceBaseDir: string;
  readonly sourceStateDir: string;
  readonly targetBaseDir: string;
  readonly targetStateDir: string;
  readonly userMappings?: ReadonlyArray<MigrationPathMapping>;
}): ReadonlyArray<NormalizedPathMapping> {
  const rawPairs: Array<{ readonly from: string; readonly to: string }> = [
    ...(input.userMappings ?? []),
    {
      from: `${normalizeToPosix(input.sourceStateDir)}/bots/workspaces`,
      to: NodePath.join(input.targetStateDir, "bots", "workspaces"),
    },
    {
      from: `${normalizeToPosix(input.sourceStateDir)}/bots`,
      to: NodePath.join(input.targetStateDir, "bots"),
    },
    {
      from: `${normalizeToPosix(input.sourceStateDir)}/attachments`,
      to: NodePath.join(input.targetStateDir, "attachments"),
    },
    {
      from: `${normalizeToPosix(input.sourceStateDir)}/plugins`,
      to: NodePath.join(input.targetStateDir, "plugins"),
    },
    {
      from: `${normalizeToPosix(input.sourceStateDir)}/themes`,
      to: NodePath.join(input.targetStateDir, "themes"),
    },
    {
      from: `${normalizeToPosix(input.sourceBaseDir)}/projects`,
      to: NodePath.join(input.targetBaseDir, "projects"),
    },
    {
      from: `${normalizeToPosix(input.sourceBaseDir)}/scratch`,
      to: NodePath.join(input.targetBaseDir, "scratch"),
    },
    {
      from: input.sourceStateDir,
      to: input.targetStateDir,
    },
    {
      from: input.sourceBaseDir,
      to: input.targetBaseDir,
    },
  ];

  const deduped = new Map<string, NormalizedPathMapping>();
  for (const pair of rawPairs) {
    const fromPosix = normalizeToPosix(pair.from.trim());
    const to = pair.to.trim();
    if (fromPosix.length === 0 || to.length === 0) continue;
    const caseInsensitive = isWindowsDrivePath(fromPosix);
    const key = caseInsensitive ? fromPosix.toLowerCase() : fromPosix;
    // User mappings are listed first so explicit overrides take precedence over managed defaults.
    if (!deduped.has(key)) {
      deduped.set(key, { fromPosix, caseInsensitive, to });
    }
  }

  return [...deduped.values()].toSorted((a, b) => b.fromPosix.length - a.fromPosix.length);
}

/** Rewrites an absolute path when it matches any configured source prefix on a segment boundary. */
export function rewritePathPrefix(
  rawPath: string,
  mappings: ReadonlyArray<NormalizedPathMapping>,
  targetPlatform: NodeJS.Platform,
): string {
  if (rawPath.length === 0 || mappings.length === 0) return rawPath;
  const normalized = normalizeToPosix(rawPath);
  const lowerNormalized = normalized.toLowerCase();
  const sep = targetPlatform === "win32" ? "\\" : "/";

  for (const mapping of mappings) {
    const haystack = mapping.caseInsensitive ? lowerNormalized : normalized;
    const needle = mapping.caseInsensitive ? mapping.fromPosix.toLowerCase() : mapping.fromPosix;
    if (haystack === needle) {
      return mapping.to;
    }
    const prefixWithSlash = needle === "/" ? "/" : `${needle}/`;
    if (haystack.startsWith(prefixWithSlash)) {
      const restPosix = normalized.slice(prefixWithSlash.length);
      const targetBase = mapping.to.replace(/[/\\]+$/, "");
      const restNative = sep === "\\" ? restPosix.replaceAll("/", "\\") : restPosix;
      return `${targetBase}${sep}${restNative}`;
    }
  }
  return rawPath;
}

/** Normalizes a workspace root into a comparable lookup key for project deduplication. */
export function normalizeWorkspaceRootKey(
  rawPath: string,
  targetPlatform: NodeJS.Platform,
): string {
  const posix = normalizeToPosix(rawPath.trim());
  return targetPlatform === "win32" || isWindowsDrivePath(posix) ? posix.toLowerCase() : posix;
}

/**
 * Recursively rewrites string values in parsed JSON that match any path prefix mapping,
 * skipping free-text prose fields (like `text`, `prompt`, `diffStr`, `content`, `title`).
 */
function rewriteStructuredJsonPaths(
  value: unknown,
  mappings: ReadonlyArray<NormalizedPathMapping>,
  targetPlatform: NodeJS.Platform,
): { readonly value: unknown; readonly changed: boolean } {
  if (typeof value === "string") {
    const rewritten = rewritePathPrefix(value, mappings, targetPlatform);
    return rewritten === value ? { value, changed: false } : { value: rewritten, changed: true };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const result = rewriteStructuredJsonPaths(item, mappings, targetPlatform);
      if (result.changed) changed = true;
      return result.value;
    });
    return changed ? { value: next, changed: true } : { value, changed: false };
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (FREE_TEXT_JSON_KEYS.has(key)) {
        next[key] = entry;
        continue;
      }
      const result = rewriteStructuredJsonPaths(entry, mappings, targetPlatform);
      if (result.changed) changed = true;
      next[key] = result.value;
    }
    return changed ? { value: next, changed: true } : { value, changed: false };
  }
  return { value, changed: false };
}

export function rewritePluginRegistryJsonPaths(
  rawJson: string,
  mappings: ReadonlyArray<NormalizedPathMapping>,
  targetPlatform: NodeJS.Platform,
): string {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return rawJson;
    const doc = parsed as Record<string, unknown>;
    if (!Array.isArray(doc.packages)) return rawJson;
    let changed = false;
    const packages = doc.packages.map((pkg) => {
      if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) return pkg;
      const record = pkg as Record<string, unknown>;
      if (typeof record.spaceRoot !== "string") return pkg;
      const rewritten = rewritePathPrefix(record.spaceRoot, mappings, targetPlatform);
      if (rewritten === record.spaceRoot) return pkg;
      changed = true;
      return { ...record, spaceRoot: rewritten };
    });
    return changed ? `${JSON.stringify({ ...doc, packages }, null, 2)}\n` : rawJson;
  } catch {
    return rawJson;
  }
}

export function rewriteConnectorsJsonPaths(
  rawJson: string,
  mappings: ReadonlyArray<NormalizedPathMapping>,
  targetPlatform: NodeJS.Platform,
): string {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return rawJson;
    const doc = parsed as Record<string, unknown>;
    if (!Array.isArray(doc.connectors)) return rawJson;
    let changed = false;
    const connectors = doc.connectors.map((connector) => {
      if (connector === null || typeof connector !== "object" || Array.isArray(connector)) {
        return connector;
      }
      const record = connector as Record<string, unknown>;
      if (
        record.transport === null ||
        typeof record.transport !== "object" ||
        Array.isArray(record.transport)
      ) {
        return connector;
      }
      const transport = record.transport as Record<string, unknown>;
      if (transport.kind !== "stdio" || typeof transport.cwd !== "string") return connector;
      const rewritten = rewritePathPrefix(transport.cwd, mappings, targetPlatform);
      if (rewritten === transport.cwd) return connector;
      changed = true;
      return { ...record, transport: { ...transport, cwd: rewritten } };
    });
    return changed ? `${JSON.stringify({ ...doc, connectors }, null, 2)}\n` : rawJson;
  } catch {
    return rawJson;
  }
}

function tableExists(db: NodeSqlite.DatabaseSync, tableName: string, schema = "main"): boolean {
  const row = db
    .prepare(`SELECT 1 AS found FROM "${schema}".sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { readonly found?: number } | undefined;
  return row?.found === 1;
}

function tableColumns(
  db: NodeSqlite.DatabaseSync,
  tableName: string,
  schema = "main",
): ReadonlySet<string> {
  const rows = queryAll<{ readonly name: string }>(
    db,
    `PRAGMA "${schema}".table_info("${tableName}")`,
  );
  return new Set(rows.map((row) => row.name));
}

function readMigrationHeadSync(db: NodeSqlite.DatabaseSync): number {
  if (!tableExists(db, "effect_sql_migrations")) return 0;
  const row = db.prepare("SELECT MAX(migration_id) AS head FROM effect_sql_migrations").get() as
    | { readonly head: number | null }
    | undefined;
  return typeof row?.head === "number" ? row.head : 0;
}

function quoteSqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function neutralizeStatusInPayload(
  rawJson: string,
  nextStatus: string,
  extra?: {
    readonly completedAt?: string;
    readonly removeQueueFields?: boolean;
    readonly clearPendingBackgroundTasks?: boolean;
    readonly setStreamingFalse?: boolean;
  },
): string {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return rawJson;
    const obj = { ...(parsed as Record<string, unknown>) };
    if ("status" in obj) {
      obj.status = nextStatus;
    }
    if (extra?.completedAt !== undefined && (obj.completedAt === null || !("completedAt" in obj))) {
      obj.completedAt = extra.completedAt;
    }
    if (extra?.removeQueueFields) {
      delete obj.queuePosition;
      delete obj.queueHeld;
    }
    if (extra?.clearPendingBackgroundTasks && Array.isArray(obj.pendingBackgroundTasks)) {
      obj.pendingBackgroundTasks = [];
    }
    if (extra?.setStreamingFalse && "streaming" in obj) {
      obj.streaming = false;
    }
    return JSON.stringify(obj);
  } catch {
    return rawJson;
  }
}

function cleanThreadPayloadForExport(rawJson: string): string {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return rawJson;
    const obj = { ...(parsed as Record<string, unknown>) };
    let changed = false;
    if ("limitRecovery" in obj) {
      delete obj.limitRecovery;
      changed = true;
    }
    if (Array.isArray(obj.pullRequests)) {
      const nextPrs = obj.pullRequests.map((pr) => {
        if (pr !== null && typeof pr === "object" && !Array.isArray(pr) && "watch" in pr) {
          changed = true;
          const { watch: _removed, ...rest } = pr as Record<string, unknown>;
          return rest;
        }
        return pr;
      });
      if (changed) {
        obj.pullRequests = nextPrs;
      }
    }
    return changed ? JSON.stringify(obj) : rawJson;
  } catch {
    return rawJson;
  }
}

/**
 * Produces an online-safe, sanitized, compacted SQLite snapshot for export without locking live writers.
 */
export const createSanitizedExportSnapshot = Effect.fn(
  "MigrationDatabase.createSanitizedExportSnapshot",
)(function* (input: {
  readonly liveDbPath: string;
  readonly snapshotPath: string;
  readonly includeCredentials: boolean;
}) {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(NodePath.dirname(input.snapshotPath), { recursive: true, mode: 0o700 });
      await NodeFSP.rm(input.snapshotPath, { force: true });

      // VACUUM INTO creates a consistent standalone snapshot via a shared read transaction.
      const sourceDb = new NodeSqlite.DatabaseSync(input.liveDbPath, { readOnly: true });
      try {
        sourceDb.exec("PRAGMA busy_timeout = 10000");
        sourceDb.exec(`VACUUM INTO ${quoteSqlString(input.snapshotPath)}`);
      } finally {
        sourceDb.close();
      }

      const db = new NodeSqlite.DatabaseSync(input.snapshotPath);
      try {
        db.exec("PRAGMA foreign_keys = OFF");
        const migrationHead = readMigrationHeadSync(db);

        const projects: ExportedProjectRow[] = [];
        if (tableExists(db, "projection_projects")) {
          const rows = queryAll<{
            readonly project_id: string;
            readonly title: string;
            readonly workspace_root: string;
          }>(
            db,
            "SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL ORDER BY project_id ASC",
          );
          for (const row of rows) {
            projects.push({
              projectId: row.project_id,
              title: row.title,
              workspaceRoot: row.workspace_root,
            });
          }
        }

        const scheduledTaskWebhooks: MigrationScheduledTaskWebhookSecret[] = [];
        const legacyBotChannelSecrets: MigrationSecretFileRecord[] = [];

        db.exec("BEGIN IMMEDIATE");
        try {
          // 1. Extract and scrub scheduled_tasks plaintext webhook columns (always NULL in exported SQLite).
          if (tableExists(db, "scheduled_tasks")) {
            const cols = tableColumns(db, "scheduled_tasks");
            if (cols.has("webhook_token") || cols.has("webhook_secret")) {
              const selectToken = cols.has("webhook_token")
                ? "webhook_token"
                : "NULL AS webhook_token";
              const selectSecret = cols.has("webhook_secret")
                ? "webhook_secret"
                : "NULL AS webhook_secret";
              const taskRows = queryAll<{
                readonly task_id: string;
                readonly webhook_token: string | null;
                readonly webhook_secret: string | null;
              }>(db, `SELECT task_id, ${selectToken}, ${selectSecret} FROM scheduled_tasks`);
              if (input.includeCredentials) {
                for (const row of taskRows) {
                  if (row.webhook_token !== null || row.webhook_secret !== null) {
                    scheduledTaskWebhooks.push({
                      taskId: row.task_id,
                      webhookToken: row.webhook_token,
                      webhookSecret: row.webhook_secret,
                    });
                  }
                }
              }
              const assignments: string[] = [];
              if (cols.has("webhook_token")) assignments.push("webhook_token = NULL");
              if (cols.has("webhook_secret")) assignments.push("webhook_secret = NULL");
              if (assignments.length > 0) {
                db.exec(`UPDATE scheduled_tasks SET ${assignments.join(", ")}`);
              }
            }
          }

          // 2. Scrub bot_notification_channels plaintext credentials.
          if (tableExists(db, "bot_notification_channels")) {
            const cols = tableColumns(db, "bot_notification_channels");
            const channels = queryAll<{
              readonly channel_id: string;
              readonly endpoint_url: string;
              readonly secret_token: string | null;
            }>(db, "SELECT channel_id, endpoint_url, secret_token FROM bot_notification_channels");
            const updateChannel = cols.has("has_app_token")
              ? db.prepare(
                  "UPDATE bot_notification_channels SET endpoint_url = ?, secret_token = ?, has_app_token = CASE WHEN ? = 1 THEN has_app_token ELSE 0 END WHERE channel_id = ?",
                )
              : db.prepare(
                  "UPDATE bot_notification_channels SET endpoint_url = ?, secret_token = ? WHERE channel_id = ?",
                );

            for (const channel of channels) {
              const hasPlaintextEndpoint = !channel.endpoint_url.startsWith(
                BOT_CHANNEL_PREVIEW_PREFIX,
              );
              const hasPlaintextSecret =
                channel.secret_token !== null &&
                channel.secret_token.length > 0 &&
                channel.secret_token !== BOT_CHANNEL_SECRET_STORE_SENTINEL;

              if (input.includeCredentials && (hasPlaintextEndpoint || hasPlaintextSecret)) {
                const secretName = `${BOT_CHANNEL_SECRET_PREFIX}${channel.channel_id.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
                legacyBotChannelSecrets.push({
                  name: secretName,
                  base64: Buffer.from(
                    encodeJsonUnknown({
                      endpointUrl: channel.endpoint_url,
                      secretToken: hasPlaintextSecret ? channel.secret_token : null,
                      appToken: null,
                    }),
                    "utf8",
                  ).toString("base64"),
                });
              }

              const nextEndpoint = hasPlaintextEndpoint
                ? `${BOT_CHANNEL_PREVIEW_PREFIX}redacted`
                : channel.endpoint_url;
              const nextSecretToken = input.includeCredentials
                ? channel.secret_token !== null && channel.secret_token.length > 0
                  ? BOT_CHANNEL_SECRET_STORE_SENTINEL
                  : null
                : null;
              if (cols.has("has_app_token")) {
                updateChannel.run(
                  nextEndpoint,
                  nextSecretToken,
                  input.includeCredentials ? 1 : 0,
                  channel.channel_id,
                );
              } else {
                updateChannel.run(nextEndpoint, nextSecretToken, channel.channel_id);
              }
            }
          }

          // 3. Clear all transient / machine / auth tables.
          for (const table of TRANSIENT_EXPORT_TABLES) {
            if (tableExists(db, table)) {
              db.exec(`DELETE FROM "${table}"`);
            }
          }

          // 4. Neutralize in-flight orchestration states.
          if (tableExists(db, "orchestration_v2_projection_runs")) {
            const runs = queryAll<{
              readonly run_id: string;
              readonly status: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT run_id, status, payload_json FROM orchestration_v2_projection_runs WHERE status IN ('queued','preparing','starting','running','waiting')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_runs SET status = ?, completed_at = COALESCE(completed_at, ?), payload_json = ? WHERE run_id = ?",
            );
            for (const run of runs) {
              const nextStatus = run.status === "queued" ? "cancelled" : "interrupted";
              stmt.run(
                nextStatus,
                nowIso,
                neutralizeStatusInPayload(run.payload_json, nextStatus, {
                  completedAt: nowIso,
                  removeQueueFields: true,
                }),
                run.run_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_run_attempts")) {
            const attempts = queryAll<{
              readonly attempt_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT attempt_id, payload_json FROM orchestration_v2_projection_run_attempts WHERE status IN ('pending','running')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_run_attempts SET status = 'interrupted', payload_json = ? WHERE attempt_id = ?",
            );
            for (const attempt of attempts) {
              stmt.run(
                neutralizeStatusInPayload(attempt.payload_json, "interrupted", {
                  completedAt: nowIso,
                }),
                attempt.attempt_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_nodes")) {
            const nodes = queryAll<{
              readonly node_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT node_id, payload_json FROM orchestration_v2_projection_nodes WHERE status IN ('pending','running','waiting')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_nodes SET status = 'interrupted', completed_at = COALESCE(completed_at, ?), payload_json = ? WHERE node_id = ?",
            );
            for (const node of nodes) {
              stmt.run(
                nowIso,
                neutralizeStatusInPayload(node.payload_json, "interrupted", {
                  completedAt: nowIso,
                }),
                node.node_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_turn_items")) {
            const items = queryAll<{
              readonly turn_item_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items WHERE status IN ('pending','running','waiting')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_turn_items SET status = 'interrupted', payload_json = ? WHERE turn_item_id = ?",
            );
            for (const item of items) {
              stmt.run(
                neutralizeStatusInPayload(item.payload_json, "interrupted"),
                item.turn_item_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_provider_turns")) {
            const turns = queryAll<{
              readonly provider_turn_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT provider_turn_id, payload_json FROM orchestration_v2_projection_provider_turns WHERE status IN ('pending','running')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_provider_turns SET status = 'interrupted', completed_at = COALESCE(completed_at, ?), payload_json = ? WHERE provider_turn_id = ?",
            );
            for (const turn of turns) {
              stmt.run(
                nowIso,
                neutralizeStatusInPayload(turn.payload_json, "interrupted", {
                  completedAt: nowIso,
                }),
                turn.provider_turn_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_provider_sessions")) {
            const sessions = queryAll<{
              readonly provider_session_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT provider_session_id, payload_json FROM orchestration_v2_projection_provider_sessions WHERE status IN ('starting','ready','running','waiting')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_provider_sessions SET status = 'stopped', payload_json = ? WHERE provider_session_id = ?",
            );
            for (const session of sessions) {
              stmt.run(
                neutralizeStatusInPayload(session.payload_json, "stopped"),
                session.provider_session_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_provider_threads")) {
            const pThreads = queryAll<{
              readonly provider_thread_id: string;
              readonly status: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT provider_thread_id, status, payload_json FROM orchestration_v2_projection_provider_threads",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_provider_threads SET status = ?, payload_json = ? WHERE provider_thread_id = ?",
            );
            for (const pt of pThreads) {
              const nextStatus = pt.status === "active" ? "idle" : pt.status;
              const nextPayload = neutralizeStatusInPayload(pt.payload_json, nextStatus, {
                clearPendingBackgroundTasks: true,
              });
              if (nextStatus !== pt.status || nextPayload !== pt.payload_json) {
                stmt.run(nextStatus, nextPayload, pt.provider_thread_id);
              }
            }
          }

          if (tableExists(db, "orchestration_v2_projection_subagents")) {
            const subagents = queryAll<{
              readonly subagent_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT subagent_id, payload_json FROM orchestration_v2_projection_subagents WHERE status IN ('pending','running','waiting')",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_subagents SET status = 'interrupted', payload_json = ? WHERE subagent_id = ?",
            );
            for (const subagent of subagents) {
              stmt.run(
                neutralizeStatusInPayload(subagent.payload_json, "interrupted", {
                  completedAt: nowIso,
                }),
                subagent.subagent_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_messages")) {
            const streamingMessages = queryAll<{
              readonly message_id: string;
              readonly payload_json: string;
            }>(
              db,
              "SELECT message_id, payload_json FROM orchestration_v2_projection_messages WHERE streaming = 1",
            );
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_messages SET streaming = 0, payload_json = ? WHERE message_id = ?",
            );
            for (const msg of streamingMessages) {
              stmt.run(
                neutralizeStatusInPayload(msg.payload_json, "completed", {
                  setStreamingFalse: true,
                }),
                msg.message_id,
              );
            }
          }

          if (tableExists(db, "orchestration_v2_projection_threads")) {
            const threads = queryAll<{
              readonly thread_id: string;
              readonly payload_json: string;
            }>(db, "SELECT thread_id, payload_json FROM orchestration_v2_projection_threads");
            const stmt = db.prepare(
              "UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?",
            );
            for (const thread of threads) {
              const cleaned = cleanThreadPayloadForExport(thread.payload_json);
              if (cleaned !== thread.payload_json) {
                stmt.run(cleaned, thread.thread_id);
              }
            }
          }

          // 5. Strip FTS5 shadow table bloat (rebuilt cleanly on import).
          if (tableExists(db, "orchestration_v2_message_search")) {
            db.exec(
              "INSERT INTO orchestration_v2_message_search (orchestration_v2_message_search) VALUES ('delete-all')",
            );
          }
          if (tableExists(db, "bot_memory_fts")) {
            try {
              db.exec("DELETE FROM bot_memory_fts");
            } catch {
              // FTS5 may be unavailable on older SQLite builds.
            }
          }

          db.exec("COMMIT");
        } catch (cause) {
          db.exec("ROLLBACK");
          throw cause;
        }

        db.exec("VACUUM");
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        db.exec("PRAGMA journal_mode = DELETE");

        return {
          migrationHead,
          projects,
          scheduledTaskWebhooks,
          legacyBotChannelSecrets,
        } satisfies ExportSnapshotResult;
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      dbError(
        `Failed to create export database snapshot: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });
});

/** Reads read-only summary counts and migration head from an archive's extracted SQLite database. */
export const inspectImportedDatabase = Effect.fn("MigrationDatabase.inspectImportedDatabase")(
  function* (dbPath: string) {
    return yield* Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          const countTable = (sql: string, table: string) => {
            if (!tableExists(db, table)) return 0;
            const row = db.prepare(sql).get() as { readonly cnt?: number } | undefined;
            return Number(row?.cnt ?? 0);
          };
          return {
            migrationHead: readMigrationHeadSync(db),
            projects: countTable(
              "SELECT COUNT(*) AS cnt FROM projection_projects WHERE deleted_at IS NULL",
              "projection_projects",
            ),
            threads: countTable(
              "SELECT COUNT(*) AS cnt FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL",
              "orchestration_v2_projection_threads",
            ),
            bots: countTable("SELECT COUNT(*) AS cnt FROM bots", "bots"),
            scheduledTasks: countTable(
              "SELECT COUNT(*) AS cnt FROM scheduled_tasks",
              "scheduled_tasks",
            ),
          } satisfies ImportedDatabaseSummary;
        } finally {
          db.close();
        }
      },
      catch: (cause) =>
        new MigrationError({
          code: "invalid_archive",
          detail: `Could not inspect archive database: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });
  },
);

/**
 * Prepares an extracted SQLite database for import: checks migration head, runs upgrades,
 * rewrites 8 path locations, flags Claude threads, clamps modes, backfills webhooks, and rebuilds FTS5.
 */
export const prepareImportedDatabase = Effect.fn("MigrationDatabase.prepareImportedDatabase")(
  function* (input: {
    readonly stagedDbPath: string;
    readonly mappings: ReadonlyArray<NormalizedPathMapping>;
    readonly targetPlatform: NodeJS.Platform;
    readonly keepTasksAndChannelsEnabled: boolean;
    readonly scheduledTaskWebhooks?: ReadonlyArray<MigrationScheduledTaskWebhookSecret>;
    readonly maxRuntimeMode?: RuntimeMode;
  }) {
    const initialHead = yield* Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(input.stagedDbPath, { readOnly: true });
        try {
          return readMigrationHeadSync(db);
        } finally {
          db.close();
        }
      },
      catch: (cause) =>
        new MigrationError({
          code: "invalid_archive",
          detail: `Archive database could not be opened: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });

    if (initialHead > CURRENT_DATABASE_MIGRATION_HEAD) {
      return yield* new MigrationError({
        code: "incompatible_version",
        detail: `Archive database schema version (${initialHead}) is newer than this AnyWork installation (${CURRENT_DATABASE_MIGRATION_HEAD}). Upgrade AnyWork before importing.`,
      });
    }

    // Upgrade older schemas via the real Effect Migrator before rewriting columns.
    if (initialHead < CURRENT_DATABASE_MIGRATION_HEAD) {
      yield* runMigrations().pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: input.stagedDbPath })),
        Effect.mapError((cause) =>
          dbError(
            `Failed to upgrade archive database schema from v${initialHead} to v${CURRENT_DATABASE_MIGRATION_HEAD}: ${String(cause)}`,
          ),
        ),
      );
    }

    // Apply deterministic path rewrites, Claude transcript requirement markers, safety disables, and webhooks.
    yield* Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(input.stagedDbPath);
        try {
          db.exec("PRAGMA foreign_keys = OFF");
          db.exec("BEGIN IMMEDIATE");
          try {
            // (1) projection_projects.workspace_root & favicon_path
            if (tableExists(db, "projection_projects")) {
              const cols = tableColumns(db, "projection_projects");
              const hasFavicon = cols.has("favicon_path");
              const rows = queryAll<{
                readonly project_id: string;
                readonly workspace_root: string;
                readonly favicon_path?: string | null;
              }>(
                db,
                `SELECT project_id, workspace_root${hasFavicon ? ", favicon_path" : ""} FROM projection_projects`,
              );
              const stmt = hasFavicon
                ? db.prepare(
                    "UPDATE projection_projects SET workspace_root = ?, favicon_path = ? WHERE project_id = ?",
                  )
                : db.prepare(
                    "UPDATE projection_projects SET workspace_root = ? WHERE project_id = ?",
                  );
              for (const row of rows) {
                const nextRoot = rewritePathPrefix(
                  row.workspace_root,
                  input.mappings,
                  input.targetPlatform,
                );
                const nextFavicon =
                  typeof row.favicon_path === "string"
                    ? rewritePathPrefix(row.favicon_path, input.mappings, input.targetPlatform)
                    : (row.favicon_path ?? null);
                if (nextRoot !== row.workspace_root || nextFavicon !== (row.favicon_path ?? null)) {
                  if (hasFavicon) {
                    stmt.run(nextRoot, nextFavicon, row.project_id);
                  } else {
                    stmt.run(nextRoot, row.project_id);
                  }
                }
              }
            }

            // (2) orchestration_v2_projection_threads.payload_json.$.worktreePath + maxRuntimeMode clamp
            if (tableExists(db, "orchestration_v2_projection_threads")) {
              const rows = queryAll<{
                readonly thread_id: string;
                readonly runtime_mode: string;
                readonly payload_json: string;
              }>(
                db,
                "SELECT thread_id, runtime_mode, payload_json FROM orchestration_v2_projection_threads",
              );
              const stmt = db.prepare(
                "UPDATE orchestration_v2_projection_threads SET runtime_mode = ?, payload_json = ? WHERE thread_id = ?",
              );
              for (const row of rows) {
                const parsedOpt = decodeJsonUnknown(row.payload_json);
                let nextRuntimeMode = row.runtime_mode;
                let changed = false;
                if (input.maxRuntimeMode !== undefined) {
                  const decoded = decodeRuntimeModeOption(row.runtime_mode);
                  if (
                    Option.isSome(decoded) &&
                    isRuntimeModeAbove(decoded.value, input.maxRuntimeMode)
                  ) {
                    nextRuntimeMode = input.maxRuntimeMode;
                    changed = true;
                  }
                }
                let nextPayloadJson = row.payload_json;
                if (Option.isSome(parsedOpt)) {
                  const val = parsedOpt.value;
                  if (val !== null && typeof val === "object" && !Array.isArray(val)) {
                    const parsed = { ...(val as Record<string, unknown>) };
                    let payloadChanged = false;
                    if (typeof parsed.worktreePath === "string") {
                      const nextWorktree = rewritePathPrefix(
                        parsed.worktreePath,
                        input.mappings,
                        input.targetPlatform,
                      );
                      if (nextWorktree !== parsed.worktreePath) {
                        parsed.worktreePath = nextWorktree;
                        payloadChanged = true;
                      }
                    }
                    if (
                      input.maxRuntimeMode !== undefined &&
                      typeof parsed.runtimeMode === "string"
                    ) {
                      const decoded = decodeRuntimeModeOption(parsed.runtimeMode);
                      if (
                        Option.isSome(decoded) &&
                        isRuntimeModeAbove(decoded.value, input.maxRuntimeMode)
                      ) {
                        parsed.runtimeMode = input.maxRuntimeMode;
                        payloadChanged = true;
                      }
                    }
                    if (payloadChanged) {
                      nextPayloadJson = encodeJsonUnknown(parsed);
                      changed = true;
                    }
                  }
                }
                if (changed) {
                  stmt.run(nextRuntimeMode, nextPayloadJson, row.thread_id);
                }
              }
            }

            // (3) orchestration_v2_projection_runs.payload_json.$.workspacePreparation.worktreePath
            if (tableExists(db, "orchestration_v2_projection_runs")) {
              const rows = queryAll<{
                readonly run_id: string;
                readonly payload_json: string;
              }>(db, "SELECT run_id, payload_json FROM orchestration_v2_projection_runs");
              const stmt = db.prepare(
                "UPDATE orchestration_v2_projection_runs SET payload_json = ? WHERE run_id = ?",
              );
              for (const row of rows) {
                const parsedOpt = decodeJsonUnknown(row.payload_json);
                if (Option.isNone(parsedOpt)) continue;
                const val = parsedOpt.value;
                if (val === null || typeof val !== "object" || Array.isArray(val)) continue;
                const parsed = val as Record<string, unknown>;
                const prep = parsed.workspacePreparation;
                if (
                  prep !== null &&
                  typeof prep === "object" &&
                  !Array.isArray(prep) &&
                  typeof (prep as Record<string, unknown>).worktreePath === "string"
                ) {
                  const prepRecord = prep as Record<string, unknown>;
                  const currentWorktree = prepRecord.worktreePath as string;
                  const nextWorktree = rewritePathPrefix(
                    currentWorktree,
                    input.mappings,
                    input.targetPlatform,
                  );
                  if (nextWorktree !== currentWorktree) {
                    stmt.run(
                      encodeJsonUnknown({
                        ...parsed,
                        workspacePreparation: { ...prepRecord, worktreePath: nextWorktree },
                      }),
                      row.run_id,
                    );
                  }
                }
              }
            }

            // (4) orchestration_v2_projection_checkpoint_scopes.payload_json.$.cwd
            if (tableExists(db, "orchestration_v2_projection_checkpoint_scopes")) {
              const rows = queryAll<{
                readonly scope_id: string;
                readonly payload_json: string;
              }>(
                db,
                "SELECT scope_id, payload_json FROM orchestration_v2_projection_checkpoint_scopes",
              );
              const stmt = db.prepare(
                "UPDATE orchestration_v2_projection_checkpoint_scopes SET payload_json = ? WHERE scope_id = ?",
              );
              for (const row of rows) {
                const parsedOpt = decodeJsonUnknown(row.payload_json);
                if (Option.isNone(parsedOpt)) continue;
                const val = parsedOpt.value;
                if (val === null || typeof val !== "object" || Array.isArray(val)) continue;
                const parsed = val as Record<string, unknown>;
                if (typeof parsed.cwd === "string") {
                  const nextCwd = rewritePathPrefix(
                    parsed.cwd,
                    input.mappings,
                    input.targetPlatform,
                  );
                  if (nextCwd !== parsed.cwd) {
                    stmt.run(encodeJsonUnknown({ ...parsed, cwd: nextCwd }), row.scope_id);
                  }
                }
              }
            }

            // (5) orchestration_v2_projection_provider_sessions.payload_json.$.cwd
            if (tableExists(db, "orchestration_v2_projection_provider_sessions")) {
              const rows = queryAll<{
                readonly provider_session_id: string;
                readonly payload_json: string;
              }>(
                db,
                "SELECT provider_session_id, payload_json FROM orchestration_v2_projection_provider_sessions",
              );
              const stmt = db.prepare(
                "UPDATE orchestration_v2_projection_provider_sessions SET payload_json = ? WHERE provider_session_id = ?",
              );
              for (const row of rows) {
                const parsedOpt = decodeJsonUnknown(row.payload_json);
                if (Option.isNone(parsedOpt)) continue;
                const val = parsedOpt.value;
                if (val === null || typeof val !== "object" || Array.isArray(val)) continue;
                const parsed = val as Record<string, unknown>;
                if (typeof parsed.cwd === "string") {
                  const nextCwd = rewritePathPrefix(
                    parsed.cwd,
                    input.mappings,
                    input.targetPlatform,
                  );
                  if (nextCwd !== parsed.cwd) {
                    stmt.run(
                      encodeJsonUnknown({ ...parsed, cwd: nextCwd }),
                      row.provider_session_id,
                    );
                  }
                }
              }
            }

            // (6) orchestration_v2_projection_provider_threads.payload_json.$.nativeMetadata.cursorStoreCwd
            //     + mark Claude threads with nativeMetadata.requireNativeTranscript = true (preserving nativeThreadRef).
            if (tableExists(db, "orchestration_v2_projection_provider_threads")) {
              const rows = queryAll<{
                readonly provider_thread_id: string;
                readonly provider: string;
                readonly payload_json: string;
              }>(
                db,
                "SELECT provider_thread_id, provider, payload_json FROM orchestration_v2_projection_provider_threads",
              );
              const stmt = db.prepare(
                "UPDATE orchestration_v2_projection_provider_threads SET payload_json = ? WHERE provider_thread_id = ?",
              );
              for (const row of rows) {
                const parsedOpt = decodeJsonUnknown(row.payload_json);
                if (Option.isNone(parsedOpt)) continue;
                const val = parsedOpt.value;
                if (val === null || typeof val !== "object" || Array.isArray(val)) continue;
                const parsed = val as Record<string, unknown>;
                let changed = false;
                const meta =
                  parsed.nativeMetadata !== null &&
                  typeof parsed.nativeMetadata === "object" &&
                  !Array.isArray(parsed.nativeMetadata)
                    ? { ...(parsed.nativeMetadata as Record<string, unknown>) }
                    : null;

                let nextMeta = meta;
                if (nextMeta !== null && typeof nextMeta.cursorStoreCwd === "string") {
                  const nextCwd = rewritePathPrefix(
                    nextMeta.cursorStoreCwd,
                    input.mappings,
                    input.targetPlatform,
                  );
                  if (nextCwd !== nextMeta.cursorStoreCwd) {
                    nextMeta.cursorStoreCwd = nextCwd;
                    changed = true;
                  }
                }

                const driver = typeof parsed.driver === "string" ? parsed.driver : row.provider;
                if (
                  driver === "claudeAgent" &&
                  parsed.nativeThreadRef !== null &&
                  parsed.nativeThreadRef !== undefined
                ) {
                  nextMeta = { ...nextMeta, requireNativeTranscript: true };
                  changed = true;
                }

                if (changed) {
                  stmt.run(
                    encodeJsonUnknown({ ...parsed, nativeMetadata: nextMeta }),
                    row.provider_thread_id,
                  );
                }
              }
            }

            // (7) orchestration_v2_projection_turn_items.payload_json structured path fields (batched by rowid)
            if (tableExists(db, "orchestration_v2_projection_turn_items")) {
              const selectBatch = db.prepare(
                "SELECT rowid, payload_json FROM orchestration_v2_projection_turn_items WHERE rowid > ? ORDER BY rowid ASC LIMIT 1000",
              );
              const updateStmt = db.prepare(
                "UPDATE orchestration_v2_projection_turn_items SET payload_json = ? WHERE rowid = ?",
              );
              let lastRowId = 0;
              while (true) {
                const batch = selectBatch.all(lastRowId) as unknown as ReadonlyArray<{
                  readonly rowid: number;
                  readonly payload_json: string;
                }>;
                if (batch.length === 0) break;
                for (const row of batch) {
                  lastRowId = row.rowid;
                  const parsedOpt = decodeJsonUnknown(row.payload_json);
                  if (Option.isNone(parsedOpt)) continue;
                  const rewritten = rewriteStructuredJsonPaths(
                    parsedOpt.value,
                    input.mappings,
                    input.targetPlatform,
                  );
                  if (rewritten.changed) {
                    updateStmt.run(encodeJsonUnknown(rewritten.value), row.rowid);
                  }
                }
              }
            }

            // (8) orchestration_v2_projection_thread_file_changes.raw_path (composite PK without rowid)
            if (tableExists(db, "orchestration_v2_projection_thread_file_changes")) {
              const rows = queryAll<{
                readonly thread_id: string;
                readonly source_kind: string;
                readonly source_id: string;
                readonly run_id: string | null;
                readonly raw_path: string;
                readonly status: string;
                readonly additions: number;
                readonly deletions: number;
                readonly updated_at: string;
              }>(
                db,
                "SELECT thread_id, source_kind, source_id, run_id, raw_path, status, additions, deletions, updated_at FROM orchestration_v2_projection_thread_file_changes",
              );
              const deleteStmt = db.prepare(
                "DELETE FROM orchestration_v2_projection_thread_file_changes WHERE source_kind = ? AND source_id = ? AND raw_path = ?",
              );
              const upsertStmt = db.prepare(
                `INSERT OR REPLACE INTO orchestration_v2_projection_thread_file_changes (
                   thread_id, source_kind, source_id, run_id, raw_path, status, additions, deletions, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              );
              for (const row of rows) {
                const nextPath = rewritePathPrefix(
                  row.raw_path,
                  input.mappings,
                  input.targetPlatform,
                );
                if (nextPath !== row.raw_path) {
                  deleteStmt.run(row.source_kind, row.source_id, row.raw_path);
                  upsertStmt.run(
                    row.thread_id,
                    row.source_kind,
                    row.source_id,
                    row.run_id,
                    nextPath,
                    row.status,
                    row.additions,
                    row.deletions,
                    row.updated_at,
                  );
                }
              }
            }

            // (9) bot_memory_entries.file_path
            if (tableExists(db, "bot_memory_entries")) {
              const rows = queryAll<{
                readonly owner_bot_id: string;
                readonly scope: string;
                readonly tier: string;
                readonly fact_id: string;
                readonly file_path: string;
              }>(
                db,
                "SELECT owner_bot_id, scope, tier, fact_id, file_path FROM bot_memory_entries",
              );
              const stmt = db.prepare(
                "UPDATE bot_memory_entries SET file_path = ? WHERE owner_bot_id = ? AND scope = ? AND tier = ? AND fact_id = ?",
              );
              for (const row of rows) {
                const nextPath = rewritePathPrefix(
                  row.file_path,
                  input.mappings,
                  input.targetPlatform,
                );
                if (nextPath !== row.file_path) {
                  stmt.run(nextPath, row.owner_bot_id, row.scope, row.tier, row.fact_id);
                }
              }
            }

            // Clamp bots.runtime_mode and scheduled_tasks.runtime_mode if target ManagedPolicy enforces maxRuntimeMode.
            if (input.maxRuntimeMode !== undefined) {
              if (tableExists(db, "bots")) {
                const bots = queryAll<{
                  readonly bot_id: string;
                  readonly runtime_mode: string;
                }>(db, "SELECT bot_id, runtime_mode FROM bots");
                const stmt = db.prepare("UPDATE bots SET runtime_mode = ? WHERE bot_id = ?");
                for (const bot of bots) {
                  const decoded = decodeRuntimeModeOption(bot.runtime_mode);
                  if (
                    Option.isSome(decoded) &&
                    isRuntimeModeAbove(decoded.value, input.maxRuntimeMode)
                  ) {
                    stmt.run(input.maxRuntimeMode, bot.bot_id);
                  }
                }
              }
              if (tableExists(db, "scheduled_tasks")) {
                const cols = tableColumns(db, "scheduled_tasks");
                if (cols.has("runtime_mode")) {
                  const tasks = queryAll<{
                    readonly task_id: string;
                    readonly runtime_mode: string;
                  }>(db, "SELECT task_id, runtime_mode FROM scheduled_tasks");
                  const stmt = db.prepare(
                    "UPDATE scheduled_tasks SET runtime_mode = ? WHERE task_id = ?",
                  );
                  for (const task of tasks) {
                    const decoded = decodeRuntimeModeOption(task.runtime_mode);
                    if (
                      Option.isSome(decoded) &&
                      isRuntimeModeAbove(decoded.value, input.maxRuntimeMode)
                    ) {
                      stmt.run(input.maxRuntimeMode, task.task_id);
                    }
                  }
                }
              }
            }

            // Disable scheduled tasks & bot notification channels by default to avoid dual-run / IM kicking.
            if (!input.keepTasksAndChannelsEnabled) {
              if (tableExists(db, "scheduled_tasks")) {
                db.exec("UPDATE scheduled_tasks SET enabled = 0");
              }
              if (tableExists(db, "bot_notification_channels")) {
                db.exec("UPDATE bot_notification_channels SET enabled = 0");
              }
            }

            // Backfill decrypted scheduled_tasks webhook credentials when imported.
            if (
              input.scheduledTaskWebhooks !== undefined &&
              input.scheduledTaskWebhooks.length > 0 &&
              tableExists(db, "scheduled_tasks")
            ) {
              const cols = tableColumns(db, "scheduled_tasks");
              if (cols.has("webhook_token") && cols.has("webhook_secret")) {
                const stmt = db.prepare(
                  "UPDATE scheduled_tasks SET webhook_token = ?, webhook_secret = ? WHERE task_id = ?",
                );
                for (const hook of input.scheduledTaskWebhooks) {
                  stmt.run(hook.webhookToken, hook.webhookSecret, hook.taskId);
                }
              }
            }

            db.exec("COMMIT");
          } catch (cause) {
            db.exec("ROLLBACK");
            throw cause;
          }
        } finally {
          db.close();
        }
      },
      catch: (cause) =>
        dbError(
          `Failed to prepare imported database: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    });
  },
);

/**
 * Produces an online-safe rollback snapshot of the live SQLite database using read-only `VACUUM INTO`.
 */
export const createOnlineDatabaseBackupSnapshot = Effect.fn(
  "MigrationDatabase.createOnlineDatabaseBackupSnapshot",
)(function* (input: { readonly liveDbPath: string; readonly backupPath: string }) {
  const exists = yield* Effect.promise(() =>
    NodeFSP.stat(input.liveDbPath)
      .then((info) => info.isFile())
      .catch(() => false),
  );
  if (!exists) return;

  yield* Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(NodePath.dirname(input.backupPath), { recursive: true, mode: 0o700 });
      await NodeFSP.rm(input.backupPath, { force: true });
      const sourceDb = new NodeSqlite.DatabaseSync(input.liveDbPath, { readOnly: true });
      try {
        sourceDb.exec("PRAGMA busy_timeout = 10000");
        sourceDb.exec(`VACUUM INTO ${quoteSqlString(input.backupPath)}`);
      } finally {
        sourceDb.close();
      }
    },
    catch: (cause) =>
      dbError(
        `Failed to create pre-import database backup snapshot: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });
});

/** Reads active projects, active threads, and scheduled tasks from an archive SQLite DB for preflight & path auto-matching. */
export const readExportedWorkspaceMetadata = Effect.fn(
  "MigrationDatabase.readExportedWorkspaceMetadata",
)(function* (dbPath: string) {
  return yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
      try {
        const projects: ExportedProjectRow[] = [];
        const threads: Array<{
          readonly threadId: string;
          readonly projectId: string;
          readonly title: string;
        }> = [];
        const scheduledTasks: Array<{
          readonly taskId: string;
          readonly title: string;
          readonly projectId: string;
        }> = [];

        if (tableExists(db, "projection_projects")) {
          const rows = queryAll<{
            readonly project_id: string;
            readonly title: string;
            readonly workspace_root: string;
          }>(
            db,
            "SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL ORDER BY created_at ASC, project_id ASC",
          );
          for (const row of rows) {
            projects.push({
              projectId: row.project_id,
              title: row.title,
              workspaceRoot: row.workspace_root,
            });
          }
        }

        if (tableExists(db, "orchestration_v2_projection_threads")) {
          const rows = queryAll<{
            readonly thread_id: string;
            readonly project_id: string;
            readonly title: string;
          }>(
            db,
            "SELECT thread_id, project_id, title FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY created_at ASC, thread_id ASC",
          );
          for (const row of rows) {
            threads.push({
              threadId: row.thread_id,
              projectId: row.project_id,
              title: row.title,
            });
          }
        }

        if (tableExists(db, "scheduled_tasks")) {
          const rows = queryAll<{
            readonly task_id: string;
            readonly title: string;
            readonly project_id: string;
          }>(
            db,
            "SELECT task_id, title, project_id FROM scheduled_tasks ORDER BY created_at ASC, task_id ASC",
          );
          for (const row of rows) {
            scheduledTasks.push({
              taskId: row.task_id,
              title: row.title,
              projectId: row.project_id,
            });
          }
        }

        return { projects, threads, scheduledTasks } satisfies ExportedWorkspaceMetadata;
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      new MigrationError({
        code: "invalid_archive",
        detail: `Could not read workspace metadata from archive database: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });
});

/** Reads exported bots, notification channels, bot-thread links, and memory rows from an archive SQLite DB. */
export const readExportedBotsSnapshot = Effect.fn("MigrationDatabase.readExportedBotsSnapshot")(
  function* (dbPath: string) {
    return yield* Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          const bots: ExportedBotRow[] = [];
          const channels: ExportedBotChannelRow[] = [];
          const memories: ExportedBotMemoryRow[] = [];
          const botThreads: ExportedBotThreadRow[] = [];

          if (tableExists(db, "bots")) {
            const cols = tableColumns(db, "bots");
            const avatarShapeCol = cols.has("avatar_shape")
              ? "avatar_shape"
              : "'orb' AS avatar_shape";
            const avatarToneCol = cols.has("avatar_tone")
              ? "avatar_tone"
              : "'indigo' AS avatar_tone";
            const autoMemoryCol = cols.has("auto_memory") ? "auto_memory" : "1 AS auto_memory";
            const homeProjectCol = cols.has("home_project_id")
              ? "home_project_id"
              : "NULL AS home_project_id";
            const managedWorkspaceCol = cols.has("managed_workspace_project_id")
              ? "managed_workspace_project_id"
              : "NULL AS managed_workspace_project_id";
            const primaryThreadCol = cols.has("primary_thread_id")
              ? "primary_thread_id"
              : "NULL AS primary_thread_id";
            const rows = queryAll<ExportedBotRow>(
              db,
              `SELECT bot_id, slug, name, description, ${avatarShapeCol}, ${avatarToneCol}, status,
                  ${homeProjectCol}, ${managedWorkspaceCol}, ${primaryThreadCol},
                  model_selection_json, runtime_mode, interaction_mode, connector_policy_json,
                  toolkit_policy_json, isolate_native_mcp, ${autoMemoryCol}, browser_profile_id,
                  created_at, updated_at
                FROM bots ORDER BY created_at ASC, bot_id ASC`,
            );
            bots.push(...rows);
          }

          if (tableExists(db, "bot_notification_channels")) {
            const cols = tableColumns(db, "bot_notification_channels");
            const modeCol = cols.has("mode") ? "mode" : "'outbound' AS mode";
            const appIdCol = cols.has("app_id") ? "app_id" : "NULL AS app_id";
            const hasAppTokenCol = cols.has("has_app_token")
              ? "has_app_token"
              : "0 AS has_app_token";
            const allowedSendersCol = cols.has("allowed_sender_ids_json")
              ? "allowed_sender_ids_json"
              : "'[]' AS allowed_sender_ids_json";
            const rows = queryAll<ExportedBotChannelRow>(
              db,
              `SELECT channel_id, bot_id, name, kind, ${modeCol}, endpoint_url, ${appIdCol},
                  chat_id, secret_token, ${hasAppTokenCol}, ${allowedSendersCol}, events_json,
                  enabled, created_at, updated_at
                FROM bot_notification_channels ORDER BY created_at ASC`,
            );
            channels.push(...rows);
          }

          if (tableExists(db, "bot_memory_entries")) {
            const rows = queryAll<ExportedBotMemoryRow>(
              db,
              `SELECT fact_id, owner_bot_id, scope, tier, date, content, source, thread_id,
                  file_path, updated_at
                FROM bot_memory_entries ORDER BY date ASC, fact_id ASC`,
            );
            memories.push(...rows);
          }

          if (tableExists(db, "bot_threads")) {
            const rows = queryAll<ExportedBotThreadRow>(
              db,
              "SELECT thread_id, bot_id, role, created_at FROM bot_threads ORDER BY created_at ASC",
            );
            botThreads.push(...rows);
          }

          return { bots, channels, memories, botThreads };
        } finally {
          db.close();
        }
      },
      catch: (cause) =>
        new MigrationError({
          code: "invalid_archive",
          detail: `Could not read bots from archive database: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });
  },
);

type SqlPrimitive = string | number | Uint8Array | null;
type RawSqlRow = Readonly<Record<string, SqlPrimitive | undefined>>;

const liveTableColumns = Effect.fn("MigrationDatabase.liveTableColumns")(function* (
  sql: SqlClient.SqlClient,
  tableName: string,
) {
  const rows = yield* sql.unsafe<{ readonly name: string }>(
    `SELECT name FROM pragma_table_info(${quoteSqlString(tableName)})`,
  );
  return new Set(rows.map((row) => row.name));
});

const insertRowsByCommonColumns = Effect.fn("MigrationDatabase.insertRowsByCommonColumns")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly tableName: string;
    readonly columns: ReadonlyArray<string>;
    readonly rows: ReadonlyArray<RawSqlRow>;
    readonly conflictMode: "ignore" | "replace";
  }) {
    if (input.columns.length === 0 || input.rows.length === 0) return;
    const quotedCols = input.columns.map((col) => `"${col}"`).join(", ");
    const placeholders = input.columns.map(() => "?").join(", ");
    const verb = input.conflictMode === "replace" ? "INSERT OR REPLACE" : "INSERT OR IGNORE";
    const statement = `${verb} INTO "${input.tableName}" (${quotedCols}) VALUES (${placeholders})`;
    for (const row of input.rows) {
      const params: Array<SqlPrimitive> = input.columns.map((col) => row[col] ?? null);
      yield* input.sql.unsafe(statement, params);
    }
  },
);

/**
 * Merges active `projection_projects` (and `issue_tracker_bindings`) from a prepared archive SQLite DB
 * into the live target database atomically. Matches existing active target projects by `project_id` first,
 * then by normalized rewritten `workspace_root`, preserving local paths unless explicitly remapped.
 */
export const mergeProjectsIntoLiveDatabase = Effect.fn(
  "MigrationDatabase.mergeProjectsIntoLiveDatabase",
)(function* (input: {
  readonly preparedStagedDbPath: string;
  readonly sql: SqlClient.SqlClient;
  readonly applicationEventsOpt: Option.Option<
    OrchestrationEventStore.OrchestrationEventStore["Service"]
  >;
  readonly conflictStrategy: MigrationConflictStrategy;
  readonly targetPlatform: NodeJS.Platform;
  readonly explicitMappedTargetRoots: ReadonlySet<string>;
}) {
  const nowUtc = yield* DateTime.now;
  const nowIso = IsoDateTime.make(DateTime.formatIso(nowUtc));

  const archiveData = yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(input.preparedStagedDbPath, { readOnly: true });
      try {
        const projectCols = tableExists(db, "projection_projects")
          ? tableColumns(db, "projection_projects")
          : new Set<string>();
        const projects = tableExists(db, "projection_projects")
          ? queryAll<RawSqlRow>(
              db,
              "SELECT * FROM projection_projects WHERE deleted_at IS NULL ORDER BY created_at ASC, project_id ASC",
            )
          : [];
        const bindingCols = tableExists(db, "issue_tracker_bindings")
          ? tableColumns(db, "issue_tracker_bindings")
          : new Set<string>();
        const bindings = tableExists(db, "issue_tracker_bindings")
          ? queryAll<RawSqlRow>(db, "SELECT * FROM issue_tracker_bindings")
          : [];
        return { projectCols, projects, bindingCols, bindings };
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      dbError(
        `Failed to read projects from prepared archive database: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });

  return yield* input.sql
    .withTransaction(
      Effect.gen(function* () {
        const liveProjectCols = yield* liveTableColumns(input.sql, "projection_projects");
        const commonProjectCols = [...archiveData.projectCols].filter((col) =>
          liveProjectCols.has(col),
        );
        const existingRows = yield* input.sql.unsafe<{
          readonly project_id: string;
          readonly workspace_root: string;
          readonly deleted_at: string | null;
        }>("SELECT project_id, workspace_root, deleted_at FROM projection_projects");

        const activeById = new Map<
          string,
          { readonly project_id: string; readonly workspace_root: string }
        >();
        const activeByRootKey = new Map<
          string,
          { readonly project_id: string; readonly workspace_root: string }
        >();
        for (const existing of existingRows) {
          if (existing.deleted_at !== null) continue;
          activeById.set(existing.project_id, existing);
          activeByRootKey.set(
            normalizeWorkspaceRootKey(existing.workspace_root, input.targetPlatform),
            existing,
          );
        }

        const projectIdMap = new Map<string, string>();
        const changedProjectIds: string[] = [];
        let imported = 0;
        let overwritten = 0;
        let skipped = 0;

        for (const row of archiveData.projects) {
          const sourceProjectId = typeof row.project_id === "string" ? row.project_id : "";
          const sourceRoot = typeof row.workspace_root === "string" ? row.workspace_root : "";
          if (!sourceProjectId || !sourceRoot) continue;

          const rootKey = normalizeWorkspaceRootKey(sourceRoot, input.targetPlatform);
          const matched = activeById.get(sourceProjectId) ?? activeByRootKey.get(rootKey);

          if (matched !== undefined) {
            projectIdMap.set(sourceProjectId, matched.project_id);
            if (input.conflictStrategy === "skip") {
              skipped += 1;
              continue;
            }
            const nextRoot = input.explicitMappedTargetRoots.has(rootKey)
              ? sourceRoot
              : matched.workspace_root;
            const updateCols = commonProjectCols.filter((col) => col !== "project_id");
            if (updateCols.length > 0) {
              const assignments = updateCols.map((col) => `"${col}" = ?`).join(", ");
              const params: Array<SqlPrimitive> = updateCols.map((col) => {
                if (col === "workspace_root") return nextRoot;
                if (col === "deleted_at") return null;
                return row[col] ?? null;
              });
              params.push(matched.project_id);
              yield* input.sql.unsafe(
                `UPDATE projection_projects SET ${assignments} WHERE project_id = ?`,
                params,
              );
            }
            overwritten += 1;
            changedProjectIds.push(matched.project_id);
            continue;
          }

          projectIdMap.set(sourceProjectId, sourceProjectId);
          const nextRow: Record<string, SqlPrimitive | undefined> = {
            ...row,
            project_id: sourceProjectId,
            deleted_at: null,
          };
          yield* insertRowsByCommonColumns({
            sql: input.sql,
            tableName: "projection_projects",
            columns: commonProjectCols,
            rows: [nextRow],
            conflictMode: "replace",
          });
          activeById.set(sourceProjectId, {
            project_id: sourceProjectId,
            workspace_root: sourceRoot,
          });
          activeByRootKey.set(rootKey, {
            project_id: sourceProjectId,
            workspace_root: sourceRoot,
          });
          imported += 1;
          changedProjectIds.push(sourceProjectId);
        }

        // Merge issue_tracker_bindings for mapped projects.
        const liveBindingCols = yield* liveTableColumns(input.sql, "issue_tracker_bindings");
        const commonBindingCols = [...archiveData.bindingCols].filter((col) =>
          liveBindingCols.has(col),
        );
        if (commonBindingCols.length > 0 && archiveData.bindings.length > 0) {
          const mappedBindings: Array<RawSqlRow> = [];
          for (const binding of archiveData.bindings) {
            const srcProjId = typeof binding.project_id === "string" ? binding.project_id : "";
            const targetProjId = projectIdMap.get(srcProjId);
            if (targetProjId === undefined) continue;
            mappedBindings.push({ ...binding, project_id: targetProjId });
          }
          yield* insertRowsByCommonColumns({
            sql: input.sql,
            tableName: "issue_tracker_bindings",
            columns: commonBindingCols,
            rows: mappedBindings,
            conflictMode: input.conflictStrategy === "overwrite" ? "replace" : "ignore",
          });
        }

        const committedEvents: ApplicationStoredEvent[] = [];
        if (Option.isSome(input.applicationEventsOpt)) {
          for (const targetProjectId of changedProjectIds) {
            const stored = yield* input.applicationEventsOpt.value
              .appendProjectEvent({
                eventId: EventId.make(
                  `migration:project:${targetProjectId}:${NodeCrypto.randomUUID()}`,
                ),
                aggregateKind: "project",
                aggregateId: ProjectId.make(targetProjectId),
                type: "project.meta-updated",
                occurredAt: nowIso,
                commandId: null,
                causationEventId: null,
                correlationId: null,
                metadata: {},
                payload: {
                  projectId: ProjectId.make(targetProjectId),
                  updatedAt: nowIso,
                },
              })
              .pipe(Effect.option);
            if (Option.isSome(stored)) {
              committedEvents.push(stored.value);
            }
          }
        }

        return {
          projectIdMap,
          imported,
          overwritten,
          skipped,
          committedEvents,
        };
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        isMigrationError(cause)
          ? cause
          : dbError(
              `Failed to merge projects into target database: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
      ),
    );
});

/**
 * Merges active threads and all 20 projection child tables (plus `bot_threads` links and `bots.primary_thread_id`
 * backfills) from a prepared archive SQLite DB into the live target database inside a single transaction.
 * Inserts `orchestration_v2_projection_threads` before `messages` so SQLite FTS5 triggers index automatically.
 */
export const mergeThreadsIntoLiveDatabase = Effect.fn(
  "MigrationDatabase.mergeThreadsIntoLiveDatabase",
)(function* (input: {
  readonly preparedStagedDbPath: string;
  readonly sql: SqlClient.SqlClient;
  readonly applicationEventsOpt: Option.Option<
    OrchestrationEventStore.OrchestrationEventStore["Service"]
  >;
  readonly projectIdMap: ReadonlyMap<string, string>;
  readonly allBotIdMap: ReadonlyMap<string, string>;
  readonly newBotPrimaryThreadTargets: ReadonlyMap<string, string>;
  readonly conflictStrategy: MigrationConflictStrategy;
}) {
  const nowUtc = yield* DateTime.now;

  const archiveDb = yield* Effect.try({
    try: () => new NodeSqlite.DatabaseSync(input.preparedStagedDbPath, { readOnly: true }),
    catch: (cause) =>
      dbError(
        `Failed to open prepared archive database for thread merge: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });

  return yield* Effect.gen(function* () {
    if (!tableExists(archiveDb, "orchestration_v2_projection_threads")) {
      return {
        imported: 0,
        overwritten: 0,
        skipped: 0,
        importedOrUpdatedThreadIds: new Set<string>(),
        warnings: [] as string[],
        committedEvents: [] as ApplicationStoredEvent[],
      };
    }

    const archiveThreadCols = tableColumns(archiveDb, "orchestration_v2_projection_threads");
    const archiveThreads = queryAll<RawSqlRow>(
      archiveDb,
      "SELECT * FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY created_at ASC, thread_id ASC",
    );

    const archiveChildColsByTable = new Map<string, ReadonlySet<string>>();
    for (const table of [
      ...THREAD_CHILD_TABLES_COPY_ORDER,
      "orchestration_v2_projection_provider_sessions",
      "orchestration_v2_projection_context_transfers",
      "bot_threads",
    ] as const) {
      if (tableExists(archiveDb, table)) {
        archiveChildColsByTable.set(table, tableColumns(archiveDb, table));
      }
    }

    return yield* input.sql.withTransaction(
      Effect.gen(function* () {
        const liveThreadCols = yield* liveTableColumns(
          input.sql,
          "orchestration_v2_projection_threads",
        );
        const commonThreadCols = [...archiveThreadCols].filter((col) => liveThreadCols.has(col));

        const commonChildCols = new Map<string, ReadonlyArray<string>>();
        for (const [table, archiveCols] of archiveChildColsByTable) {
          const liveCols = yield* liveTableColumns(input.sql, table);
          if (liveCols.size > 0) {
            commonChildCols.set(
              table,
              [...archiveCols].filter((col) => liveCols.has(col)),
            );
          }
        }
        const liveDeleteTables: string[] = [];
        for (const table of THREAD_CHILD_TABLES_DELETE_ORDER) {
          const cols = yield* liveTableColumns(input.sql, table);
          if (cols.size > 0) liveDeleteTables.push(table);
        }
        const hasLiveContextTransfers =
          (yield* liveTableColumns(input.sql, "orchestration_v2_projection_context_transfers"))
            .size > 0;

        const targetProjects = yield* input.sql.unsafe<{ readonly project_id: string }>(
          "SELECT project_id FROM projection_projects WHERE deleted_at IS NULL",
        );
        const targetActiveProjectIds = new Set(targetProjects.map((row) => row.project_id));

        const targetBots = yield* input.sql.unsafe<{ readonly bot_id: string }>(
          "SELECT bot_id FROM bots",
        );
        const targetBotIds = new Set(targetBots.map((row) => row.bot_id));

        const targetThreads = yield* input.sql.unsafe<{
          readonly thread_id: string;
          readonly deleted_at: string | null;
        }>("SELECT thread_id, deleted_at FROM orchestration_v2_projection_threads");
        const targetThreadDeletedById = new Map<string, string | null>(
          targetThreads.map((row) => [row.thread_id, row.deleted_at] as const),
        );

        const activeRunRows = yield* input.sql.unsafe<{ readonly thread_id: string }>(
          "SELECT DISTINCT thread_id FROM orchestration_v2_projection_runs WHERE status IN ('queued','preparing','starting','running','waiting')",
        );
        const activeRunningThreadIds = new Set(activeRunRows.map((row) => row.thread_id));

        let imported = 0;
        let overwritten = 0;
        let skipped = 0;
        const warnings: string[] = [];
        const importedOrUpdatedThreadIds = new Set<string>();
        const threadEventsToAppend: OrchestrationV2DomainEvent[] = [];

        for (const row of archiveThreads) {
          const threadId = typeof row.thread_id === "string" ? row.thread_id : "";
          const sourceProjectId = typeof row.project_id === "string" ? row.project_id : "";
          const title = typeof row.title === "string" ? row.title : threadId;
          if (!threadId || !sourceProjectId) continue;

          const targetProjectId =
            input.projectIdMap.get(sourceProjectId) ??
            (targetActiveProjectIds.has(sourceProjectId) ? sourceProjectId : undefined);
          if (targetProjectId === undefined) {
            skipped += 1;
            warnings.push(
              `Skipped thread '${title}' because its parent project (${sourceProjectId}) was not found.`,
            );
            continue;
          }

          const existsInTarget = targetThreadDeletedById.has(threadId);
          const isActiveInTarget = existsInTarget && targetThreadDeletedById.get(threadId) === null;

          if (isActiveInTarget) {
            if (input.conflictStrategy === "skip") {
              skipped += 1;
              continue;
            }
            if (activeRunningThreadIds.has(threadId)) {
              skipped += 1;
              warnings.push(
                `Skipped overwriting thread '${title}' because it currently has an active run.`,
              );
              continue;
            }
          }

          // Clear existing rows when overwriting an active thread or reviving a soft-deleted row.
          if (existsInTarget) {
            for (const table of liveDeleteTables) {
              yield* input.sql.unsafe(`DELETE FROM "${table}" WHERE thread_id = ?`, [threadId]);
            }
            if (hasLiveContextTransfers) {
              yield* input.sql.unsafe(
                "DELETE FROM orchestration_v2_projection_context_transfers WHERE target_thread_id = ?",
                [threadId],
              );
            }
            yield* input.sql.unsafe(
              "DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ?",
              [threadId],
            );
          }

          // Rewrite projectId and botOwnership.botId inside thread payload_json.
          let nextPayloadJson = typeof row.payload_json === "string" ? row.payload_json : "{}";
          const parsedOpt = decodeJsonUnknown(nextPayloadJson);
          if (Option.isSome(parsedOpt)) {
            const val = parsedOpt.value;
            if (val !== null && typeof val === "object" && !Array.isArray(val)) {
              const parsed = { ...(val as Record<string, unknown>) };
              let payloadChanged = false;
              if (parsed.projectId !== targetProjectId) {
                parsed.projectId = targetProjectId;
                payloadChanged = true;
              }
              if (
                parsed.botOwnership !== null &&
                typeof parsed.botOwnership === "object" &&
                !Array.isArray(parsed.botOwnership)
              ) {
                const ownership = { ...(parsed.botOwnership as Record<string, unknown>) };
                if (typeof ownership.botId === "string") {
                  const mappedBotId = input.allBotIdMap.get(ownership.botId);
                  if (mappedBotId !== undefined && mappedBotId !== ownership.botId) {
                    ownership.botId = mappedBotId;
                    parsed.botOwnership = ownership;
                    payloadChanged = true;
                  }
                }
              }
              if (payloadChanged) {
                nextPayloadJson = encodeJsonUnknown(parsed);
              }
            }
          }

          // Insert thread row FIRST so AFTER INSERT triggers on messages see subagent lineage.
          yield* insertRowsByCommonColumns({
            sql: input.sql,
            tableName: "orchestration_v2_projection_threads",
            columns: commonThreadCols,
            rows: [
              {
                ...row,
                project_id: targetProjectId,
                deleted_at: null,
                payload_json: nextPayloadJson,
              },
            ],
            conflictMode: "replace",
          });

          // Copy all direct thread_id-keyed child tables.
          for (const table of THREAD_CHILD_TABLES_COPY_ORDER) {
            const cols = commonChildCols.get(table);
            if (!cols || cols.length === 0) continue;
            const childRows = archiveDb
              .prepare(`SELECT * FROM "${table}" WHERE thread_id = ?`)
              .all(threadId) as unknown as ReadonlyArray<RawSqlRow>;
            if (childRows.length === 0) continue;
            yield* insertRowsByCommonColumns({
              sql: input.sql,
              tableName: table,
              columns: cols,
              rows: childRows,
              conflictMode: "replace",
            });
          }

          // Copy referenced provider sessions (INSERT OR IGNORE so shared sessions never disrupt other threads).
          const sessionCols = commonChildCols.get("orchestration_v2_projection_provider_sessions");
          if (sessionCols && sessionCols.length > 0) {
            const hasBindings = archiveChildColsByTable.has(
              "orchestration_v2_projection_provider_session_bindings",
            );
            const hasProviderThreads = archiveChildColsByTable.has(
              "orchestration_v2_projection_provider_threads",
            );
            const clauses = ["thread_id = ?"];
            const params: string[] = [threadId];
            if (hasBindings) {
              clauses.push(
                "provider_session_id IN (SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings WHERE thread_id = ?)",
              );
              params.push(threadId);
            }
            if (hasProviderThreads) {
              clauses.push(
                "provider_session_id IN (SELECT provider_session_id FROM orchestration_v2_projection_provider_threads WHERE thread_id = ? AND provider_session_id IS NOT NULL)",
              );
              params.push(threadId);
            }
            const sessionRows = archiveDb
              .prepare(
                `SELECT * FROM orchestration_v2_projection_provider_sessions WHERE ${clauses.join(" OR ")}`,
              )
              .all(...params) as unknown as ReadonlyArray<RawSqlRow>;
            if (sessionRows.length > 0) {
              yield* insertRowsByCommonColumns({
                sql: input.sql,
                tableName: "orchestration_v2_projection_provider_sessions",
                columns: sessionCols,
                rows: sessionRows,
                conflictMode: "ignore",
              });
            }
          }

          // Copy context transfers targeting this thread.
          const transferCols = commonChildCols.get("orchestration_v2_projection_context_transfers");
          if (transferCols && transferCols.length > 0) {
            const transferRows = archiveDb
              .prepare(
                "SELECT * FROM orchestration_v2_projection_context_transfers WHERE target_thread_id = ?",
              )
              .all(threadId) as unknown as ReadonlyArray<RawSqlRow>;
            if (transferRows.length > 0) {
              yield* insertRowsByCommonColumns({
                sql: input.sql,
                tableName: "orchestration_v2_projection_context_transfers",
                columns: transferCols,
                rows: transferRows,
                conflictMode: "replace",
              });
            }
          }

          // Copy bot_threads link if the mapped bot exists in target.
          const botThreadCols = commonChildCols.get("bot_threads");
          if (botThreadCols && botThreadCols.length > 0) {
            const btRows = archiveDb
              .prepare("SELECT * FROM bot_threads WHERE thread_id = ?")
              .all(threadId) as unknown as ReadonlyArray<RawSqlRow>;
            const mappedBotThreads: RawSqlRow[] = [];
            for (const bt of btRows) {
              const srcBotId = typeof bt.bot_id === "string" ? bt.bot_id : "";
              const targetBotId =
                input.allBotIdMap.get(srcBotId) ??
                (targetBotIds.has(srcBotId) ? srcBotId : undefined);
              if (targetBotId === undefined || !targetBotIds.has(targetBotId)) continue;
              mappedBotThreads.push({ ...bt, bot_id: targetBotId });
            }
            if (mappedBotThreads.length > 0) {
              yield* insertRowsByCommonColumns({
                sql: input.sql,
                tableName: "bot_threads",
                columns: botThreadCols,
                rows: mappedBotThreads,
                conflictMode: "replace",
              });
            }
          }

          importedOrUpdatedThreadIds.add(threadId);
          targetThreadDeletedById.set(threadId, null);
          if (isActiveInTarget) overwritten += 1;
          else imported += 1;

          const decodedThreadOpt = decodeAppThreadJson(nextPayloadJson);
          if (Option.isSome(decodedThreadOpt)) {
            const appThread = decodedThreadOpt.value;
            threadEventsToAppend.push({
              id: EventId.make(`migration:thread:${appThread.id}:${NodeCrypto.randomUUID()}`),
              type: "thread.created",
              threadId: appThread.id,
              providerInstanceId: appThread.providerInstanceId,
              occurredAt: nowUtc,
              payload: appThread,
            });
          }
        }

        // Backfill primary_thread_id for newly imported bots whose primary thread now exists in target.
        for (const [targetBotId, sourcePrimaryThreadId] of input.newBotPrimaryThreadTargets) {
          if (targetThreadDeletedById.get(sourcePrimaryThreadId) !== null) continue;
          yield* input.sql.unsafe(
            "UPDATE bots SET primary_thread_id = ? WHERE bot_id = ? AND primary_thread_id IS NULL",
            [sourcePrimaryThreadId, targetBotId],
          );
        }

        const committedEvents: ApplicationStoredEvent[] = [];
        if (Option.isSome(input.applicationEventsOpt) && threadEventsToAppend.length > 0) {
          const appended = yield* input.applicationEventsOpt.value
            .appendAgentEvents({ events: threadEventsToAppend })
            .pipe(Effect.option);
          if (Option.isSome(appended)) {
            committedEvents.push(...appended.value);
          }
        }

        return {
          imported,
          overwritten,
          skipped,
          importedOrUpdatedThreadIds,
          warnings,
          committedEvents,
        };
      }),
    );
  }).pipe(
    Effect.ensuring(Effect.sync(() => archiveDb.close())),
    Effect.mapError((cause) =>
      isMigrationError(cause)
        ? cause
        : dbError(
            `Failed to merge threads into target database: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
    ),
  );
});

/**
 * Merges `scheduled_tasks` and `scheduled_task_runs` from a prepared archive SQLite DB into the live target
 * database inside a single transaction, mapping `project_id`, `thread_id`, and `bot_id`.
 */
export const mergeScheduledTasksIntoLiveDatabase = Effect.fn(
  "MigrationDatabase.mergeScheduledTasksIntoLiveDatabase",
)(function* (input: {
  readonly preparedStagedDbPath: string;
  readonly sql: SqlClient.SqlClient;
  readonly projectIdMap: ReadonlyMap<string, string>;
  readonly allBotIdMap: ReadonlyMap<string, string>;
  readonly conflictStrategy: MigrationConflictStrategy;
}) {
  const archiveData = yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(input.preparedStagedDbPath, { readOnly: true });
      try {
        const taskCols = tableExists(db, "scheduled_tasks")
          ? tableColumns(db, "scheduled_tasks")
          : new Set<string>();
        const tasks = tableExists(db, "scheduled_tasks")
          ? queryAll<RawSqlRow>(
              db,
              "SELECT * FROM scheduled_tasks ORDER BY created_at ASC, task_id ASC",
            )
          : [];
        const runCols = tableExists(db, "scheduled_task_runs")
          ? tableColumns(db, "scheduled_task_runs")
          : new Set<string>();
        const runsByTaskId = new Map<string, Array<RawSqlRow>>();
        if (tableExists(db, "scheduled_task_runs")) {
          const runs = queryAll<RawSqlRow>(
            db,
            "SELECT * FROM scheduled_task_runs ORDER BY started_at ASC",
          );
          for (const run of runs) {
            const taskId = typeof run.task_id === "string" ? run.task_id : "";
            if (!taskId) continue;
            const bucket = runsByTaskId.get(taskId) ?? [];
            bucket.push(run);
            runsByTaskId.set(taskId, bucket);
          }
        }
        return { taskCols, tasks, runCols, runsByTaskId };
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      dbError(
        `Failed to read scheduled tasks from prepared archive database: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });

  if (archiveData.tasks.length === 0) {
    return { imported: 0, overwritten: 0, skipped: 0, warnings: [] as string[] };
  }

  return yield* input.sql
    .withTransaction(
      Effect.gen(function* () {
        const liveTaskCols = yield* liveTableColumns(input.sql, "scheduled_tasks");
        const commonTaskCols = [...archiveData.taskCols].filter((col) => liveTaskCols.has(col));
        const liveRunCols = yield* liveTableColumns(input.sql, "scheduled_task_runs");
        const commonRunCols = [...archiveData.runCols].filter((col) => liveRunCols.has(col));

        const targetProjects = yield* input.sql.unsafe<{ readonly project_id: string }>(
          "SELECT project_id FROM projection_projects WHERE deleted_at IS NULL",
        );
        const targetActiveProjectIds = new Set(targetProjects.map((row) => row.project_id));

        const targetThreads = yield* input.sql.unsafe<{ readonly thread_id: string }>(
          "SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL",
        );
        const targetActiveThreadIds = new Set(targetThreads.map((row) => row.thread_id));

        const targetBots = yield* input.sql.unsafe<{ readonly bot_id: string }>(
          "SELECT bot_id FROM bots",
        );
        const targetBotIds = new Set(targetBots.map((row) => row.bot_id));

        const hasWebhookToken = liveTaskCols.has("webhook_token");
        const hasWebhookSecret = liveTaskCols.has("webhook_secret");
        const existingTasks = yield* input.sql.unsafe<{
          readonly task_id: string;
          readonly webhook_token?: string | null;
          readonly webhook_secret?: string | null;
        }>(
          `SELECT task_id${hasWebhookToken ? ", webhook_token" : ""}${hasWebhookSecret ? ", webhook_secret" : ""} FROM scheduled_tasks`,
        );
        const existingTaskById = new Map(existingTasks.map((row) => [row.task_id, row] as const));

        let imported = 0;
        let overwritten = 0;
        let skipped = 0;
        const warnings: string[] = [];

        for (const task of archiveData.tasks) {
          const taskId = typeof task.task_id === "string" ? task.task_id : "";
          const sourceProjectId = typeof task.project_id === "string" ? task.project_id : "";
          const title = typeof task.title === "string" ? task.title : taskId;
          if (!taskId || !sourceProjectId) continue;

          const targetProjectId =
            input.projectIdMap.get(sourceProjectId) ??
            (targetActiveProjectIds.has(sourceProjectId) ? sourceProjectId : undefined);
          if (targetProjectId === undefined) {
            skipped += 1;
            warnings.push(
              `Skipped scheduled task '${title}' because its project (${sourceProjectId}) was not found locally.`,
            );
            continue;
          }

          const existingTask = existingTaskById.get(taskId);
          const exists = existingTask !== undefined;
          if (exists && input.conflictStrategy === "skip") {
            skipped += 1;
            continue;
          }

          const sourceThreadId = typeof task.thread_id === "string" ? task.thread_id : null;
          const targetThreadId =
            sourceThreadId !== null && targetActiveThreadIds.has(sourceThreadId)
              ? sourceThreadId
              : null;
          const sourceBotId = typeof task.bot_id === "string" ? task.bot_id : null;
          const targetBotId =
            sourceBotId !== null
              ? (input.allBotIdMap.get(sourceBotId) ??
                (targetBotIds.has(sourceBotId) ? sourceBotId : null))
              : null;

          // Preserve local webhook secrets when overwriting from an archive without credentials.
          const mergedTaskRow: RawSqlRow = {
            ...task,
            project_id: targetProjectId,
            thread_id: targetThreadId,
            bot_id: targetBotId,
            ...(hasWebhookToken && task.webhook_token == null && existingTask?.webhook_token != null
              ? { webhook_token: existingTask.webhook_token }
              : {}),
            ...(hasWebhookSecret &&
            task.webhook_secret == null &&
            existingTask?.webhook_secret != null
              ? { webhook_secret: existingTask.webhook_secret }
              : {}),
          };

          yield* insertRowsByCommonColumns({
            sql: input.sql,
            tableName: "scheduled_tasks",
            columns: commonTaskCols,
            rows: [mergedTaskRow],
            conflictMode: "replace",
          });

          const taskRuns = archiveData.runsByTaskId.get(taskId) ?? [];
          if (commonRunCols.length > 0 && taskRuns.length > 0) {
            const mappedRuns = taskRuns.map((run) => {
              const rThread = typeof run.thread_id === "string" ? run.thread_id : null;
              const rBot = typeof run.bot_id === "string" ? run.bot_id : null;
              return {
                ...run,
                thread_id: rThread !== null && targetActiveThreadIds.has(rThread) ? rThread : null,
                bot_id:
                  rBot !== null
                    ? (input.allBotIdMap.get(rBot) ?? (targetBotIds.has(rBot) ? rBot : null))
                    : null,
              };
            });
            yield* insertRowsByCommonColumns({
              sql: input.sql,
              tableName: "scheduled_task_runs",
              columns: commonRunCols,
              rows: mappedRuns,
              conflictMode: input.conflictStrategy === "overwrite" ? "replace" : "ignore",
            });
          }

          existingTaskById.set(taskId, {
            task_id: taskId,
            webhook_token:
              typeof mergedTaskRow.webhook_token === "string" ? mergedTaskRow.webhook_token : null,
            webhook_secret:
              typeof mergedTaskRow.webhook_secret === "string"
                ? mergedTaskRow.webhook_secret
                : null,
          });
          if (exists) overwritten += 1;
          else imported += 1;
        }

        return { imported, overwritten, skipped, warnings };
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        isMigrationError(cause)
          ? cause
          : dbError(
              `Failed to merge scheduled tasks into target database: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
      ),
    );
});
