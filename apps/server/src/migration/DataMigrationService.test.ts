// @effect-diagnostics nodeBuiltinImport:off -- Migration integration tests inspect real SQLite files and on-disk directories.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DATA_MIGRATION_SCHEMA_VERSION,
  DEFAULT_MIGRATION_MERGE_CATEGORIES,
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  type ApplicationStoredEvent,
  type ManagedPolicyDocument,
  type MigrationManifest,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

import * as BotMemoryService from "../bots/BotMemoryService.ts";
import * as BotNotificationService from "../bots/BotNotificationService.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { CURRENT_DATABASE_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpHubService from "../plugins/McpHubService.ts";
import * as PluginManagerService from "../plugins/PluginManagerService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import * as DataMigrationService from "./DataMigrationService.ts";
import { readArchiveEntryBytes, writeMigrationArchive } from "./MigrationArchive.ts";

function makeHomeLayer(
  baseDir: string,
  options?: {
    readonly policy?: ManagedPolicyDocument;
    readonly onPluginResync?: () => void;
    readonly onMcpReload?: () => void;
    readonly onBotNotify?: () => void;
    readonly onTaskNotify?: () => void;
    readonly onEventsPublished?: (events: ReadonlyArray<ApplicationStoredEvent>) => void;
    readonly omitPluginManager?: boolean;
  },
) {
  const baseConfigLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
  );
  const secretStoreLayer = ServerSecretStore.layer.pipe(Layer.provideMerge(baseConfigLayer));
  const sqliteLayer = SqlitePersistence.layerConfig.pipe(Layer.provideMerge(secretStoreLayer));
  const projectStoreLayer = ProjectStore.layer.pipe(Layer.provideMerge(sqliteLayer));
  const rawEventStoreLayer = OrchestrationEventStore.layer.pipe(Layer.provideMerge(sqliteLayer));
  const eventStoreLayer =
    options?.onEventsPublished !== undefined
      ? Layer.effect(
          OrchestrationEventStore.OrchestrationEventStore,
          Effect.gen(function* () {
            const inner = yield* OrchestrationEventStore.OrchestrationEventStore;
            return {
              ...inner,
              publishCommitted: (events) =>
                Effect.sync(() => {
                  options.onEventsPublished?.(events);
                }).pipe(Effect.andThen(inner.publishCommitted(events))),
            };
          }),
        ).pipe(Layer.provide(rawEventStoreLayer))
      : rawEventStoreLayer;
  const botStoreLayer = BotStore.layer.pipe(Layer.provideMerge(sqliteLayer));
  const botMemoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(botStoreLayer));
  const botNotificationLayer = BotNotificationService.layer.pipe(
    Layer.provideMerge(botMemoryLayer),
  );
  const botServiceLayer = Layer.mock(BotService.BotService)({
    notifyChanged: () =>
      Effect.sync(() => {
        options?.onBotNotify?.();
      }),
  });
  const scheduledTaskServiceLayer = Layer.mock(ScheduledTaskService.ScheduledTaskService)({
    notifyChanged: () =>
      Effect.sync(() => {
        options?.onTaskNotify?.();
      }),
  });
  const policyLayer = ManagedPolicy.layerTest(options?.policy);
  const mcpHubLayer = Layer.mock(McpHubService.McpHubService)({
    reloadFromDisk: () =>
      Effect.sync(() => {
        options?.onMcpReload?.();
      }),
  });
  const baseDeps = Layer.mergeAll(
    projectStoreLayer,
    eventStoreLayer,
    botNotificationLayer,
    botServiceLayer,
    scheduledTaskServiceLayer,
    policyLayer,
    mcpHubLayer,
  );

  if (options?.omitPluginManager) {
    return DataMigrationService.layer.pipe(Layer.provideMerge(baseDeps));
  }

  const pluginManagerLayer = Layer.mock(PluginManagerService.PluginManagerService)({
    resyncFromDisk: () =>
      Effect.sync(() => {
        options?.onPluginResync?.();
      }),
  });

  return DataMigrationService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(baseDeps, pluginManagerLayer)),
  );
}

async function seedSourceHome(sourceBaseDir: string, dbPath: string) {
  const stateDir = NodePath.join(sourceBaseDir, "userdata");
  const managedProjectDir = NodePath.join(sourceBaseDir, "projects", "managed-1");
  const scratchDir = NodePath.join(sourceBaseDir, "scratch", "scratch-1");
  const externalRepoDir = "/old/ext/repo";
  const windowsRepoDir = "C:\\Users\\alice\\win-repo";
  const botDir = NodePath.join(stateDir, "bots", "bot-alpha");
  const botMemLogDir = NodePath.join(botDir, "memory", "log");
  const botMemFile = NodePath.join(botMemLogDir, "2026-12.md");
  const botUserMemDir = NodePath.join(stateDir, "bots", "user-memory", "by-agent", "bot-alpha");
  const themesDir = NodePath.join(stateDir, "themes");
  const pluginsDir = NodePath.join(stateDir, "plugins");
  const skillsDir = NodePath.join(pluginsDir, "skills", "code-review");
  const secretsDir = NodePath.join(stateDir, "secrets");
  const attachmentsDir = NodePath.join(stateDir, "attachments");

  for (const dir of [
    managedProjectDir,
    NodePath.join(managedProjectDir, ".anywork", "tmp"),
    scratchDir,
    botMemLogDir,
    botUserMemDir,
    themesDir,
    skillsDir,
    secretsDir,
    attachmentsDir,
  ]) {
    await NodeFSP.mkdir(dir, { recursive: true });
  }

  await NodeFSP.writeFile(NodePath.join(stateDir, "environment-id"), "env-source-123\n");
  await NodeFSP.writeFile(NodePath.join(managedProjectDir, "AGENTS.md"), "# Managed rules\n");
  await NodeFSP.writeFile(
    NodePath.join(managedProjectDir, ".anywork", "tmp", "ephemeral.txt"),
    "exclude me",
  );
  await NodeFSP.writeFile(NodePath.join(scratchDir, "note.txt"), "scratch note");
  await NodeFSP.writeFile(NodePath.join(attachmentsDir, "diagram.png"), "PNGDATA");

  await NodeFSP.writeFile(
    NodePath.join(stateDir, "settings.json"),
    JSON.stringify(
      {
        defaultRuntimeMode: "full-access",
        sourceControlWritingStyle: {
          ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
          mode: "custom",
          customInstructions: "Source instructions",
        },
        providerInstances: {
          "cursor-default": {
            id: "cursor-default",
            driver: "cursor",
            enabled: true,
          },
        },
        providers: {
          codex: {
            enabled: true,
            apiKey: SECRET_REDACTED,
            env: [
              {
                name: "OPENAI_API_KEY",
                value: SECRET_REDACTED,
                valueRedacted: true,
                sensitive: true,
              },
            ],
          },
        },
      },
      null,
      2,
    ),
  );
  await NodeFSP.writeFile(
    NodePath.join(stateDir, "keybindings.json"),
    JSON.stringify([{ key: "mod+shift+k", command: "thread.new" }], null, 2),
  );
  await NodeFSP.writeFile(
    NodePath.join(stateDir, "client-settings.json"),
    JSON.stringify({ sidebarWidth: 320, compactMode: true }, null, 2),
  );
  await NodeFSP.writeFile(
    NodePath.join(themesDir, "aurora.json"),
    JSON.stringify({ id: "aurora", name: "Aurora", colors: { background: "#09090b" } }),
  );
  await NodeFSP.writeFile(NodePath.join(skillsDir, "SKILL.md"), "# Code Review Skill\n");
  await NodeFSP.writeFile(
    NodePath.join(pluginsDir, "registry.json"),
    JSON.stringify({
      version: 1,
      packages: [
        {
          id: "pkg-1",
          name: "Demo Plugin",
          enabled: true,
          spaceRoot: managedProjectDir,
        },
      ],
    }),
  );
  await NodeFSP.writeFile(
    NodePath.join(pluginsDir, "connectors.json"),
    JSON.stringify({
      version: 1,
      connectors: [
        {
          id: "mcp-1",
          name: "Local Tools",
          enabled: true,
          transport: {
            kind: "stdio",
            command: "node",
            args: ["server.js"],
            cwd: managedProjectDir,
            secretEnv: {
              API_KEY: { kind: "literal", secretName: "mcp-hub-mcp-1" },
            },
          },
        },
      ],
    }),
  );

  await NodeFSP.writeFile(NodePath.join(botDir, "SOUL.md"), "# Alpha Bot Persona\n");
  await NodeFSP.writeFile(
    NodePath.join(botDir, "memory", "profile.md"),
    "# Agent profile\n\n- (2026-12-10) Uses structured release notes <!-- id:fact-profile source:user -->\n",
  );
  await NodeFSP.writeFile(
    botMemFile,
    "# Agent log\n\n- (2026-12-10) Prefers concise deployment checklists <!-- id:fact-1 source:user -->\n",
  );
  await NodeFSP.writeFile(
    NodePath.join(botUserMemDir, "profile.md"),
    "# User profile\n\n- (2026-12-10) Works in UTC+8 <!-- id:fact-user source:user -->\n",
  );

  // Portable + forbidden secrets (using real base64url slot names for MCP & provider instances)
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
  await NodeFSP.writeFile(NodePath.join(secretsDir, "provider-config-codex.bin"), "sk-portable");
  await NodeFSP.writeFile(
    NodePath.join(
      secretsDir,
      `provider-config-${b64("cursor-default")}-${b64("cursor")}-${b64("apiKey")}.bin`,
    ),
    "sk-cursor-disallowed",
  );
  await NodeFSP.writeFile(
    NodePath.join(secretsDir, `mcp-hub-${b64("mcp-1")}-env-${b64("API_KEY")}.bin`),
    "mcp-secret-val",
  );
  await NodeFSP.writeFile(
    NodePath.join(secretsDir, `mcp-connector-oauth-${b64("mcp-10")}.bin`),
    "mcp-unrelated-secret",
  );
  await NodeFSP.writeFile(
    NodePath.join(secretsDir, "server-signing-key.bin"),
    "SOURCE-SIGNING-KEY",
  );
  await NodeFSP.writeFile(NodePath.join(secretsDir, "cloud-refresh-token.bin"), "SOURCE-CLOUD-KEY");

  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    const now = "2026-12-14T12:00:00.000Z";
    db.prepare(
      `INSERT INTO projection_projects
       (project_id, title, workspace_root, scripts_json, created_at, updated_at, favicon_path)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "proj-managed",
      "Managed Project",
      managedProjectDir,
      "[]",
      now,
      now,
      NodePath.join(managedProjectDir, "icon.png"),
    );
    db.prepare(
      `INSERT INTO projection_projects
       (project_id, title, workspace_root, scripts_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run("proj-ext", "External Repo", externalRepoDir, "[]", now, now);
    db.prepare(
      `INSERT INTO projection_projects
       (project_id, title, workspace_root, scripts_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run("proj-win", "Windows Repo", windowsRepoDir, "[]", now, now);
    db.prepare(
      `INSERT INTO projection_projects
       (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run("proj-deleted", "Deleted Project", "/old/deleted", "[]", now, now, now);

    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads
       (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, active_provider_thread_id, created_at, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "thread-1",
      "proj-managed",
      "Migration Thread",
      "claudeAgent",
      "full-access",
      "default",
      "pt-claude-1",
      now,
      now,
      JSON.stringify({
        createdBy: "user",
        creationSource: "web",
        id: "thread-1",
        projectId: "proj-managed",
        title: "Migration Thread",
        providerInstanceId: "claudeAgent",
        modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-6" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: scratchDir,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: "pt-claude-1",
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: "thread-1",
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        limitRecovery: { active: true, resumeAt: now },
        pullRequests: [{ number: 42, watch: { active: true } }],
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads
       (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "thread-win",
      "proj-win",
      "Windows Thread",
      "codex",
      "auto",
      "default",
      now,
      now,
      JSON.stringify({
        createdBy: "user",
        creationSource: "web",
        id: "thread-win",
        projectId: "proj-win",
        title: "Windows Thread",
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-5" },
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: "thread-win",
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads
       (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "thread-running",
      "proj-managed",
      "Archive Version Of Running Thread",
      "codex",
      "auto",
      "default",
      now,
      now,
      JSON.stringify({
        createdBy: "user",
        creationSource: "web",
        id: "thread-running",
        projectId: "proj-managed",
        title: "Archive Version Of Running Thread",
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-5" },
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: "thread-running",
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads
       (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, deleted_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "thread-deleted",
      "proj-managed",
      "Soft Deleted Thread",
      "codex",
      "auto",
      "default",
      now,
      now,
      now,
      JSON.stringify({
        id: "thread-deleted",
        projectId: "proj-managed",
        title: "Soft Deleted Thread",
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_messages
       (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "msg-1",
      "thread-1",
      "run-1",
      "node-1",
      "assistant",
      1,
      now,
      now,
      JSON.stringify({
        id: "msg-1",
        threadId: "thread-1",
        role: "assistant",
        text: "Quantum zebra migration payload verified",
        streaming: true,
        createdAt: now,
        updatedAt: now,
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_runs
       (run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "run-1",
      "thread-1",
      1,
      "claudeAgent",
      "pt-claude-1",
      "running",
      now,
      JSON.stringify({
        id: "run-1",
        status: "running",
        workspacePreparation: { worktreePath: scratchDir },
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_run_attempts
       (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "att-1",
      "thread-1",
      "run-1",
      1,
      "node-1",
      "claudeAgent",
      "pt-claude-1",
      "running",
      JSON.stringify({ id: "att-1", status: "running" }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_nodes
       (node_id, thread_id, run_id, root_node_id, kind, status, started_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "node-1",
      "thread-1",
      "run-1",
      "node-1",
      "root",
      "running",
      now,
      JSON.stringify({ id: "node-1", status: "running" }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_turn_items
       (turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "ti-1",
      "thread-1",
      "run-1",
      "node-1",
      1,
      "command",
      "running",
      now,
      JSON.stringify({
        id: "ti-1",
        status: "running",
        viewedImagePath: NodePath.join(managedProjectDir, "shot.png"),
        fileName: NodePath.join(externalRepoDir, "README.md"),
        output: {
          renderedPages: [{ path: NodePath.join(managedProjectDir, "page1.png") }],
        },
        text: `Original log mentions ${managedProjectDir}`,
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_thread_file_changes
       (thread_id, source_kind, source_id, run_id, raw_path, status, additions, deletions, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "thread-1",
      "turn",
      "ti-1",
      "run-1",
      `${externalRepoDir}/src/app.ts`,
      "modified",
      3,
      1,
      now,
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_checkpoint_scopes
       (scope_id, thread_id, run_id, node_id, kind, ordinal_within_parent, advances_app_run_count, created_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "scope-1",
      "thread-1",
      "run-1",
      "node-1",
      "turn",
      1,
      1,
      now,
      JSON.stringify({ id: "scope-1", cwd: externalRepoDir }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_sessions
       (provider_session_id, thread_id, provider, status, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "ps-1",
      "thread-1",
      "claudeAgent",
      "running",
      now,
      JSON.stringify({ id: "ps-1", status: "running", cwd: managedProjectDir }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads
       (provider_thread_id, thread_id, provider, provider_session_id, status, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "pt-claude-1",
      "thread-1",
      "claudeAgent",
      "ps-1",
      "active",
      now,
      JSON.stringify({
        id: "pt-claude-1",
        provider: "claudeAgent",
        status: "active",
        nativeThreadRef: {
          driver: "claudeAgent",
          nativeId: "claude-native-99",
          strength: "strong",
        },
        nativeMetadata: { cursorStoreCwd: externalRepoDir },
      }),
    );

    db.prepare(
      `INSERT INTO orchestration_v2_events
       (sequence, event_id, thread_id, event_type, occurred_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      1,
      "evt-1",
      "thread-1",
      "thread.created",
      now,
      JSON.stringify({ workspaceRoot: managedProjectDir }),
    );

    // Transient / auth rows that MUST be scrubbed on export
    db.prepare(
      `INSERT INTO auth_sessions
       (session_id, subject, scopes, method, issued_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "src-sess-1",
      "src-user",
      '["orchestration:read"]',
      "bearer",
      now,
      "2027-01-01T00:00:00.000Z",
    );

    db.prepare(
      `INSERT INTO scheduled_tasks
       (task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode, created_by, creation_source, created_at, updated_at, last_run_status, run_count, webhook_token, webhook_secret)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "task-1",
      "Daily Check",
      "Check status",
      1,
      '{"kind":"cron","expression":"0 9 * * *"}',
      "proj-managed",
      '{"kind":"project"}',
      '{"provider":"codex","model":"gpt-5"}',
      "full-access",
      "default",
      "user",
      "web",
      now,
      now,
      "idle",
      1,
      "secret-wh-token",
      "secret-wh-hmac",
    );

    db.prepare(
      `INSERT INTO scheduled_task_runs
       (run_id, task_id, bot_id, thread_id, trigger, status, delivered, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run("task-run-1", "task-1", "bot-alpha", "thread-1", "cron", "completed", 1, now, now);

    db.prepare(
      `INSERT INTO bots
       (bot_id, slug, name, description, status, home_project_id, managed_workspace_project_id, primary_thread_id, runtime_mode, interaction_mode, connector_policy_json, toolkit_policy_json, isolate_native_mcp, auto_memory, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "bot-alpha",
      "alpha-bot",
      "Alpha Bot",
      "Ops assistant",
      "active",
      "proj-managed",
      "proj-managed",
      "thread-1",
      "auto",
      "default",
      '{"mode":"all","connectorIds":[]}',
      '{"preset":"standard"}',
      1,
      1,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO bot_threads (thread_id, bot_id, role, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run("thread-1", "bot-alpha", "primary", now);

    db.prepare(
      `INSERT INTO bot_memory_entries
       (fact_id, owner_bot_id, scope, tier, date, content, source, file_path, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "fact-1",
      "bot-alpha",
      "agent",
      "log",
      "2026-12-10",
      "Prefers concise deployment checklists",
      "user",
      botMemFile,
      now,
    );

    db.prepare(
      `INSERT INTO bot_notification_channels
       (channel_id, bot_id, name, kind, endpoint_url, events_json, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "chan-1",
      "bot-alpha",
      "Ops Webhook",
      "webhook",
      "https://hooks.example.test/ops",
      '["completed"]',
      1,
      now,
      now,
    );
  } finally {
    db.close();
  }
}

describe("DataMigrationService", () => {
  it.effect(
    "exports sanitized archives and imports projects, threads, workspaces, tasks, bots, settings, and credentials with path rewrites, project dedup, FTS5 search, live events, and rollback backup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-migration-e2e-" });
          const sourceBase = NodePath.join(root, "source");
          const targetBase = NodePath.join(root, "target");
          const archivePlain = NodePath.join(root, "plain.anywork-backup");
          const archiveCreds = NodePath.join(root, "creds.anywork-backup");

          // 1. Initialize & seed source environment
          yield* Effect.gen(function* () {
            const cfg = yield* ServerConfig.ServerConfig;
            yield* Effect.promise(() => seedSourceHome(sourceBase, cfg.dbPath));
            const migration = yield* DataMigrationService.DataMigrationService;

            const est = yield* migration.estimate({
              includeAttachments: true,
              includeManagedWorkspaces: true,
              includeCredentials: true,
            });
            expect(est.database.bytes).toBeGreaterThan(0);
            expect(est.credentials.itemCount).toBe(4);

            // Export WITHOUT credentials
            const plainExport = yield* migration.exportToFile({
              outputPath: archivePlain,
              includeAttachments: true,
              includeManagedWorkspaces: true,
              includeCredentials: false,
            });
            expect(plainExport.manifest.contents.credentials.included).toBe(false);
            expect(plainExport.manifest.files.some((f) => f.path === "secrets.enc")).toBe(false);
            expect(plainExport.manifest.files.some((f) => f.path.includes(".anywork/tmp"))).toBe(
              false,
            );
            expect(plainExport.importCommandHint).not.toContain("--mode");

            const exportedSettingsOpt = yield* readArchiveEntryBytes(
              archivePlain,
              "config/settings.json",
            );
            expect(Option.isSome(exportedSettingsOpt)).toBe(true);
            if (Option.isSome(exportedSettingsOpt)) {
              const exportedSettingsText = Buffer.from(exportedSettingsOpt.value).toString("utf8");
              expect(exportedSettingsText).not.toContain(SECRET_REDACTED);
              expect(exportedSettingsText).not.toContain("valueRedacted");
            }

            // Export WITH credentials
            const credsExport = yield* migration.exportToFile({
              outputPath: archiveCreds,
              includeAttachments: true,
              includeManagedWorkspaces: true,
              includeCredentials: true,
              passphrase: "migration-passphrase!",
            });
            expect(credsExport.manifest.contents.credentials.included).toBe(true);
            expect(credsExport.manifest.files.some((f) => f.path === "secrets.enc")).toBe(true);
          }).pipe(Effect.provide(makeHomeLayer(sourceBase)));

          // 2. Seed target environment with its own identity, signing key, auth tables, local projects, and a running thread
          let targetDbPath = "";
          let targetStateDir = "";
          let targetConfig!: ServerConfig.ServerConfig["Service"];
          const publishedEvents: ApplicationStoredEvent[] = [];
          let botNotifyCount = 0;
          let taskNotifyCount = 0;
          let mcpReloadCount = 0;

          yield* Effect.gen(function* () {
            const cfg = yield* ServerConfig.ServerConfig;
            targetConfig = cfg;
            targetDbPath = cfg.dbPath;
            targetStateDir = cfg.stateDir;
            const now = "2026-12-15T01:00:00.000Z";
            yield* Effect.promise(async () => {
              await NodeFSP.mkdir(cfg.secretsDir, { recursive: true });
              await NodeFSP.mkdir(NodePath.join(targetBase, "projects", "managed-1"), {
                recursive: true,
              });
              await NodeFSP.writeFile(
                NodePath.join(targetBase, "projects", "managed-1", "AGENTS.md"),
                "# Local Managed\n",
              );
              await NodeFSP.writeFile(cfg.environmentIdPath, "env-target-keep\n");
              await NodeFSP.writeFile(
                NodePath.join(cfg.secretsDir, "server-signing-key.bin"),
                "TARGET-SIGNING-KEY",
              );

              const db = new NodeSqlite.DatabaseSync(cfg.dbPath);
              try {
                db.prepare(
                  `INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                ).run(
                  "target-sess-1",
                  "alice",
                  '["environment:maintain"]',
                  "bearer",
                  now,
                  "2027-01-01T00:00:00.000Z",
                );
                db.prepare(
                  `INSERT INTO auth_connect_devices (proof_key_thumbprint, client_json, approved_at)
                   VALUES (?, ?, ?)`,
                ).run("thumb-1", '{"label":"iPhone"}', now);
                db.prepare(
                  `INSERT INTO auth_pairing_links (id, credential, method, scopes, subject, created_at, expires_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`,
                ).run(
                  "pair-1",
                  "cred-1",
                  "one-time-token",
                  '["orchestration:read"]',
                  "alice",
                  now,
                  "2027-01-01T00:00:00.000Z",
                );
                db.prepare(
                  `INSERT INTO peer_environment_links (environment_id, secret_name, label, urls_json, access, linked_at, expires_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`,
                ).run(
                  "peer-1",
                  "peer-link-1",
                  "Linux Box",
                  '["https://linux.test"]',
                  "auto",
                  now,
                  "2027-01-01T00:00:00.000Z",
                );
                // Local-only project & thread that must survive untouched
                db.prepare(
                  `INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                ).run("local-proj", "Keep Local Project", "/local/keep", "[]", now, now);
                db.prepare(
                  `INSERT INTO orchestration_v2_projection_threads
                   (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                ).run(
                  "local-thread",
                  "local-proj",
                  "Keep Local Thread",
                  "codex",
                  "auto",
                  "default",
                  now,
                  now,
                  JSON.stringify({
                    id: "local-thread",
                    projectId: "local-proj",
                    title: "Keep Local Thread",
                  }),
                );
                // Existing project with same project_id as archive's proj-ext, at a different local path
                db.prepare(
                  `INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                ).run("proj-ext", "Local Ext Repo", "/local/already-cloned-ext", "[]", now, now);
                // Existing project with a DIFFERENT project_id at the mapped Windows target path
                db.prepare(
                  `INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                ).run("local-win-id", "Local Win Repo", "/new/win/repo", "[]", now, now);
                // Existing thread with an active running run (must never be clobbered even under overwrite)
                db.prepare(
                  `INSERT INTO orchestration_v2_projection_threads
                   (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                ).run(
                  "thread-running",
                  "local-proj",
                  "Live Running Thread",
                  "codex",
                  "auto",
                  "default",
                  now,
                  now,
                  JSON.stringify({
                    id: "thread-running",
                    projectId: "local-proj",
                    title: "Live Running Thread",
                  }),
                );
                db.prepare(
                  `INSERT INTO orchestration_v2_projection_runs
                   (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`,
                ).run(
                  "live-run-1",
                  "thread-running",
                  1,
                  "codex",
                  "running",
                  now,
                  JSON.stringify({ id: "live-run-1", status: "running" }),
                );
              } finally {
                db.close();
              }
            });

            const migration = yield* DataMigrationService.DataMigrationService;

            // 3. Preflight (wrong vs right passphrase, excludes soft-deleted rows, suggests local match by projectId)
            const badPreflightErr = yield* migration
              .preflightArchiveFile({
                archivePath: archiveCreds,
                passphrase: "wrong-pass",
              })
              .pipe(Effect.flip);
            expect(badPreflightErr.code).toBe("invalid_passphrase");

            const goodPreflight = yield* migration.preflightArchiveFile({
              archivePath: archiveCreds,
              passphrase: "migration-passphrase!",
            });
            expect(goodPreflight.compatible).toBe(true);
            expect(goodPreflight.passphraseValid).toBe(true);
            expect(goodPreflight.counts.projects).toBe(3);
            expect(goodPreflight.counts.threads).toBe(3);
            expect(goodPreflight.counts.bots).toBe(1);
            expect(goodPreflight.counts.scheduledTasks).toBe(1);
            expect(goodPreflight.maxRuntimeModeWarning).toBeDefined();
            const extMissing = goodPreflight.missingRepositories.find(
              (r) => String(r.projectId) === "proj-ext",
            );
            expect(extMissing?.suggestedLocalPath).toBe("/local/already-cloned-ext");

            // 4. Execute unified import with conflictStrategy: "skip" (no explicit mapping for proj-ext!)
            const skipResult = yield* migration.executeArchiveImport({
              archivePath: archiveCreds,
              includeCredentials: true,
              passphrase: "migration-passphrase!",
              conflictStrategy: "skip",
              categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
              pathMappings: [{ from: "c:\\users\\alice\\win-repo", to: "/new/win/repo" }],
            });
            expect(skipResult.backupDir).toBeDefined();
            expect(skipResult.mergeSummary.find((s) => s.category === "projects")).toMatchObject({
              imported: 1,
              skipped: 2,
            });
            expect(skipResult.mergeSummary.find((s) => s.category === "threads")).toMatchObject({
              imported: 2,
              skipped: 1,
            });
            expect(
              skipResult.mergeSummary.find((s) => s.category === "scheduledTasks"),
            ).toMatchObject({
              imported: 1,
            });
            expect(botNotifyCount).toBeGreaterThanOrEqual(1);
            expect(taskNotifyCount).toBeGreaterThanOrEqual(1);
            expect(mcpReloadCount).toBeGreaterThanOrEqual(1);
            expect(
              publishedEvents.some((e) => "type" in e && e.type === "project.meta-updated"),
            ).toBe(true);
            expect(
              publishedEvents.some((e) => "event" in e && e.event.type === "thread.created"),
            ).toBe(true);

            // Verify pre-import VACUUM INTO database backup exists and contains target's pre-import state
            const backupDb = new NodeSqlite.DatabaseSync(
              NodePath.join(skipResult.backupDir!, "statev2.sqlite"),
              { readOnly: true },
            );
            try {
              const backedProjects = backupDb
                .prepare("SELECT project_id FROM projection_projects ORDER BY project_id")
                .all() as Array<{ project_id: string }>;
              expect(backedProjects.map((r) => r.project_id)).toEqual([
                "local-proj",
                "local-win-id",
                "proj-ext",
              ]);
            } finally {
              backupDb.close();
            }

            // On skip, existing local AGENTS.md is preserved while new scratch/attachments are imported
            const agentsAfterSkip = yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(targetBase, "projects", "managed-1", "AGENTS.md"),
                "utf8",
              ),
            );
            expect(agentsAfterSkip).toBe("# Local Managed\n");
            const attachmentImported = yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(targetStateDir, "attachments", "diagram.png"), "utf8"),
            );
            expect(attachmentImported).toBe("PNGDATA");
            const scratchImported = yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(targetBase, "scratch", "scratch-1", "note.txt"),
                "utf8",
              ),
            );
            expect(scratchImported).toBe("scratch note");
            const clientSettingsAfter = JSON.parse(
              yield* Effect.promise(() =>
                NodeFSP.readFile(NodePath.join(targetStateDir, "client-settings.json"), "utf8"),
              ),
            ) as { sidebarWidth: number };
            expect(clientSettingsAfter.sidebarWidth).toBe(320);

            // 5. Re-run with conflictStrategy: "overwrite" to verify workspace backup + active running thread guard
            const overwriteResult = yield* migration.executeArchiveImport({
              archivePath: archiveCreds,
              includeCredentials: false,
              conflictStrategy: "overwrite",
              categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
              pathMappings: [{ from: "c:\\users\\alice\\win-repo", to: "/new/win/repo" }],
            });
            expect(overwriteResult.warnings.some((w) => w.includes("active run"))).toBe(true);
            const agentsAfterOverwrite = yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(targetBase, "projects", "managed-1", "AGENTS.md"),
                "utf8",
              ),
            );
            expect(agentsAfterOverwrite).toBe("# Managed rules\n");
            const backedUpAgents = yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(
                  overwriteResult.backupDir!,
                  "workspaces",
                  "projects",
                  "managed-1",
                  "AGENTS.md",
                ),
                "utf8",
              ),
            );
            expect(backedUpAgents).toBe("# Local Managed\n");
          }).pipe(
            Effect.provide(
              makeHomeLayer(targetBase, {
                omitPluginManager: true,
                policy: {
                  schemaVersion: 1,
                  organization: "Acme",
                  limits: {
                    maxRuntimeMode: "approval-required",
                  },
                },
                onBotNotify: () => {
                  botNotifyCount += 1;
                },
                onTaskNotify: () => {
                  taskNotifyCount += 1;
                },
                onMcpReload: () => {
                  mcpReloadCount += 1;
                },
                onEventsPublished: (events) => {
                  publishedEvents.push(...events);
                },
              }),
            ),
          );

          // 6. Verify target state on disk and in SQLite
          const envIdAfter = (yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(targetStateDir, "environment-id"), "utf8"),
          )).trim();
          expect(envIdAfter).toBe("env-target-keep");

          const signingKeyAfter = yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(targetStateDir, "secrets", "server-signing-key.bin"),
              "utf8",
            ),
          );
          expect(signingKeyAfter).toBe("TARGET-SIGNING-KEY");

          const portableSecretAfter = yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(targetStateDir, "secrets", "provider-config-codex.bin"),
              "utf8",
            ),
          );
          expect(portableSecretAfter).toBe("sk-portable");

          // Source cloud key must NOT have leaked into target secrets.
          const leakedCloudExists = yield* Effect.promise(() =>
            NodeFSP.lstat(NodePath.join(targetStateDir, "secrets", "cloud-refresh-token.bin"))
              .then(() => true)
              .catch(() => false),
          );
          expect(leakedCloudExists).toBe(false);

          // Verify plugin registry.json & connectors.json paths rewritten
          const registryAfter = yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(targetStateDir, "plugins", "registry.json"), "utf8"),
          );
          expect(registryAfter).toContain(NodePath.join(targetBase, "projects", "managed-1"));
          expect(registryAfter).not.toContain(sourceBase);

          const connectorsAfter = yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(targetStateDir, "plugins", "connectors.json"), "utf8"),
          );
          expect(connectorsAfter).toContain(NodePath.join(targetBase, "projects", "managed-1"));
          expect(connectorsAfter).not.toContain(sourceBase);

          // Verify SQLite contents
          const db = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
          try {
            // 4 target auth & peer-link tables preserved (source session scrubbed!)
            const sessions = db.prepare("SELECT session_id FROM auth_sessions").all() as Array<{
              session_id: string;
            }>;
            expect(sessions.map((r) => r.session_id)).toEqual(["target-sess-1"]);
            expect(
              (db.prepare("SELECT COUNT(*) AS c FROM auth_connect_devices").get() as { c: number })
                .c,
            ).toBe(1);
            expect(
              (db.prepare("SELECT COUNT(*) AS c FROM auth_pairing_links").get() as { c: number }).c,
            ).toBe(1);
            expect(
              (
                db.prepare("SELECT COUNT(*) AS c FROM peer_environment_links").get() as {
                  c: number;
                }
              ).c,
            ).toBe(1);

            // Projects: local-proj, local-win-id, proj-ext, proj-managed (soft-deleted proj-deleted NOT imported!)
            const projects = db
              .prepare(
                "SELECT project_id, workspace_root FROM projection_projects ORDER BY project_id",
              )
              .all() as Array<{ project_id: string; workspace_root: string }>;
            expect(projects).toEqual([
              { project_id: "local-proj", workspace_root: "/local/keep" },
              { project_id: "local-win-id", workspace_root: "/new/win/repo" },
              { project_id: "proj-ext", workspace_root: "/local/already-cloned-ext" },
              {
                project_id: "proj-managed",
                workspace_root: NodePath.join(targetBase, "projects", "managed-1"),
              },
            ]);
            const projManaged = db
              .prepare("SELECT favicon_path FROM projection_projects WHERE project_id = ?")
              .get("proj-managed") as { favicon_path: string };
            expect(projManaged.favicon_path).toBe(
              NodePath.join(targetBase, "projects", "managed-1", "icon.png"),
            );

            // Threads: local-thread, thread-1, thread-running (kept live!), thread-win (remapped to local-win-id!); thread-deleted absent!
            const threads = db
              .prepare(
                "SELECT thread_id, project_id, title, runtime_mode FROM orchestration_v2_projection_threads ORDER BY thread_id",
              )
              .all() as Array<{
              thread_id: string;
              project_id: string;
              title: string;
              runtime_mode: string;
            }>;
            expect(threads).toEqual([
              {
                thread_id: "local-thread",
                project_id: "local-proj",
                title: "Keep Local Thread",
                runtime_mode: "auto",
              },
              {
                thread_id: "thread-1",
                project_id: "proj-managed",
                title: "Migration Thread",
                runtime_mode: "approval-required",
              },
              {
                thread_id: "thread-running",
                project_id: "local-proj",
                title: "Live Running Thread",
                runtime_mode: "auto",
              },
              {
                thread_id: "thread-win",
                project_id: "local-win-id",
                title: "Windows Thread",
                runtime_mode: "approval-required",
              },
            ]);

            const threadWinPayload = JSON.parse(
              (
                db
                  .prepare(
                    "SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?",
                  )
                  .get("thread-win") as { payload_json: string }
              ).payload_json,
            ) as { projectId: string };
            expect(threadWinPayload.projectId).toBe("local-win-id");

            // In-flight state neutralized
            const run1 = db
              .prepare(
                "SELECT status, payload_json FROM orchestration_v2_projection_runs WHERE run_id = ?",
              )
              .get("run-1") as { status: string; payload_json: string };
            expect(run1.status).toBe("interrupted");
            expect(
              (
                JSON.parse(run1.payload_json) as {
                  workspacePreparation: { worktreePath: string };
                }
              ).workspacePreparation.worktreePath,
            ).toBe(NodePath.join(targetBase, "scratch", "scratch-1"));

            expect(
              (
                db
                  .prepare(
                    "SELECT status FROM orchestration_v2_projection_run_attempts WHERE attempt_id = ?",
                  )
                  .get("att-1") as { status: string }
              ).status,
            ).toBe("interrupted");
            expect(
              (
                db
                  .prepare("SELECT status FROM orchestration_v2_projection_nodes WHERE node_id = ?")
                  .get("node-1") as { status: string }
              ).status,
            ).toBe("interrupted");

            const turnItem = db
              .prepare(
                "SELECT status, payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?",
              )
              .get("ti-1") as { status: string; payload_json: string };
            expect(turnItem.status).toBe("interrupted");
            const turnItemPayload = JSON.parse(turnItem.payload_json) as {
              viewedImagePath: string;
              fileName: string;
              output: { renderedPages: Array<{ path: string }> };
              text: string;
            };
            expect(turnItemPayload.viewedImagePath).toBe(
              NodePath.join(targetBase, "projects", "managed-1", "shot.png"),
            );
            expect(turnItemPayload.fileName).toBe("/local/already-cloned-ext/README.md");
            expect(turnItemPayload.output.renderedPages[0]?.path).toBe(
              NodePath.join(targetBase, "projects", "managed-1", "page1.png"),
            );
            // Free-text field must NOT be rewritten
            expect(turnItemPayload.text).toContain(sourceBase);

            const fileChangeRow = db
              .prepare(
                "SELECT raw_path FROM orchestration_v2_projection_thread_file_changes WHERE thread_id = ?",
              )
              .get("thread-1") as { raw_path: string };
            expect(fileChangeRow.raw_path).toBe("/local/already-cloned-ext/src/app.ts");

            const threadPayload = JSON.parse(
              (
                db
                  .prepare(
                    "SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?",
                  )
                  .get("thread-1") as { payload_json: string }
              ).payload_json,
            ) as {
              worktreePath: string;
              runtimeMode: string;
              limitRecovery?: unknown;
              pullRequests: Array<{ watch?: unknown }>;
            };
            expect(threadPayload.worktreePath).toBe(
              NodePath.join(targetBase, "scratch", "scratch-1"),
            );
            expect(threadPayload.runtimeMode).toBe("approval-required");
            expect(threadPayload.limitRecovery).toBeUndefined();
            expect(threadPayload.pullRequests[0]?.watch).toBeUndefined();

            const scopePayload = JSON.parse(
              (
                db
                  .prepare(
                    "SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes WHERE scope_id = ?",
                  )
                  .get("scope-1") as { payload_json: string }
              ).payload_json,
            ) as { cwd: string };
            expect(scopePayload.cwd).toBe("/local/already-cloned-ext");

            const sessionPayload = JSON.parse(
              (
                db
                  .prepare(
                    "SELECT payload_json FROM orchestration_v2_projection_provider_sessions WHERE provider_session_id = ?",
                  )
                  .get("ps-1") as { payload_json: string }
              ).payload_json,
            ) as { cwd: string };
            expect(sessionPayload.cwd).toBe(NodePath.join(targetBase, "projects", "managed-1"));

            // Claude provider thread keeps nativeThreadRef AND sets requireNativeTranscript: true + rewrites cursorStoreCwd
            const ptPayload = JSON.parse(
              (
                db
                  .prepare(
                    "SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = ?",
                  )
                  .get("pt-claude-1") as { payload_json: string }
              ).payload_json,
            ) as {
              nativeThreadRef: { nativeId: string };
              nativeMetadata: { cursorStoreCwd: string; requireNativeTranscript: boolean };
            };
            expect(ptPayload.nativeThreadRef.nativeId).toBe("claude-native-99");
            expect(ptPayload.nativeMetadata.cursorStoreCwd).toBe("/local/already-cloned-ext");
            expect(ptPayload.nativeMetadata.requireNativeTranscript).toBe(true);

            // Scheduled task disabled by default, runtime_mode clamped, webhook secrets restored, and task run copied
            const taskRow = db
              .prepare(
                "SELECT enabled, runtime_mode, webhook_token, webhook_secret, project_id FROM scheduled_tasks WHERE task_id = ?",
              )
              .get("task-1") as {
              enabled: number;
              runtime_mode: string;
              webhook_token: string;
              webhook_secret: string;
              project_id: string;
            };
            expect(taskRow.enabled).toBe(0);
            expect(taskRow.runtime_mode).toBe("approval-required");
            expect(taskRow.webhook_token).toBe("secret-wh-token");
            expect(taskRow.webhook_secret).toBe("secret-wh-hmac");
            expect(taskRow.project_id).toBe("proj-managed");
            const taskRuns = db
              .prepare("SELECT run_id, thread_id FROM scheduled_task_runs WHERE task_id = ?")
              .all("task-1") as Array<{ run_id: string; thread_id: string }>;
            expect(taskRuns).toEqual([{ run_id: "task-run-1", thread_id: "thread-1" }]);

            // Bot runtime mode clamped, bound to mapped project & primary_thread_id, bot_threads copied, channel disabled
            const botRow = db
              .prepare(
                "SELECT bot_id, runtime_mode, home_project_id, managed_workspace_project_id, primary_thread_id FROM bots WHERE slug = ?",
              )
              .get("alpha-bot") as {
              bot_id: string;
              runtime_mode: string;
              home_project_id: string | null;
              managed_workspace_project_id: string | null;
              primary_thread_id: string | null;
            };
            expect(botRow.runtime_mode).toBe("approval-required");
            expect(botRow.home_project_id).toBe("proj-managed");
            expect(botRow.managed_workspace_project_id).toBe("proj-managed");
            expect(botRow.primary_thread_id).toBe("thread-1");
            const botThreads = db
              .prepare("SELECT thread_id, bot_id FROM bot_threads WHERE thread_id = ?")
              .all("thread-1") as Array<{ thread_id: string; bot_id: string }>;
            expect(botThreads).toEqual([{ thread_id: "thread-1", bot_id: botRow.bot_id }]);
            const chanRow = db
              .prepare("SELECT enabled FROM bot_notification_channels WHERE bot_id = ?")
              .get(botRow.bot_id) as { enabled: number };
            expect(chanRow.enabled).toBe(0);

            // Both FTS5 indexes searchable (message search populated via automatic SQLite trigger!)
            const msgMatches = db
              .prepare(
                `SELECT m.thread_id
                 FROM orchestration_v2_message_search s
                 JOIN orchestration_v2_projection_messages m ON m.rowid = s.rowid
                 WHERE orchestration_v2_message_search MATCH ?`,
              )
              .all("Quantum") as Array<{ thread_id: string }>;
            expect(msgMatches.map((m) => m.thread_id)).toEqual(["thread-1"]);

            const botFtsMatches = db
              .prepare("SELECT fact_id FROM bot_memory_fts WHERE bot_memory_fts MATCH ?")
              .all("checklists") as Array<{ fact_id: string }>;
            expect(botFtsMatches.map((m) => m.fact_id)).toEqual(["fact-1"]);
          } finally {
            db.close();
          }

          // 7. Offline post-boot hook consumes marker written when pluginManagerOpt was absent
          let pluginResyncCalls = 0;
          const mockPluginManager = {
            resyncFromDisk: () =>
              Effect.sync(() => {
                pluginResyncCalls += 1;
              }),
          } as unknown as PluginManagerService.PluginManagerService["Service"];
          yield* DataMigrationService.runPostBootMigrationTasks({
            config: targetConfig,
            pluginManagerOpt: Option.some(mockPluginManager),
          });
          expect(pluginResyncCalls).toBe(1);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects archives from a newer database migration head", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-migration-guard-" });
        const targetBase = NodePath.join(root, "target");
        const futureArchive = NodePath.join(root, "future.anywork-backup");

        // Build a valid archive claiming a future databaseMigrationHead
        yield* writeMigrationArchive({
          outputPath: futureArchive,
          entries: [
            {
              kind: "buffer",
              archivePath: "config/settings.json",
              bytes: Buffer.from("{}", "utf8"),
            },
          ],
          buildManifest: (files): MigrationManifest => ({
            schemaVersion: DATA_MIGRATION_SCHEMA_VERSION,
            createdAt: "2026-12-15T00:00:00.000Z",
            appVersion: "99.0.0",
            databaseMigrationHead: CURRENT_DATABASE_MIGRATION_HEAD + 5,
            source: {
              platform: "darwin",
              arch: "arm64",
              baseDir: "/future",
              stateDir: "/future/userdata",
              environmentId: "env-future",
            },
            contents: {
              database: { included: true, bytes: 1, fileCount: 1 },
              attachments: { included: false, bytes: 0, fileCount: 0 },
              managedWorkspaces: { included: false, bytes: 0, fileCount: 0 },
              plugins: { included: false, bytes: 0, fileCount: 0 },
              bots: { included: false, bytes: 0, fileCount: 0 },
              credentials: { included: false, bytes: 0, fileCount: 0 },
            },
            repositories: [],
            files,
          }),
        });

        yield* Effect.gen(function* () {
          const migration = yield* DataMigrationService.DataMigrationService;
          const preflight = yield* migration.preflightArchiveFile({ archivePath: futureArchive });
          expect(preflight.compatible).toBe(false);
          expect(preflight.incompatibilityReason).toContain("newer than");

          const err = yield* migration
            .executeArchiveImport({
              archivePath: futureArchive,
            })
            .pipe(Effect.flip);
          expect(err.code).toBe("incompatible_version");
        }).pipe(Effect.provide(makeHomeLayer(targetBase)));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "supports config-only import with skip/overwrite conflicts, ManagedPolicy locks, Bot project unbinding, and chunked upload lifecycle",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-migration-merge-" });
          const sourceBase = NodePath.join(root, "source");
          const targetBase = NodePath.join(root, "target");
          const archivePath = NodePath.join(root, "source.anywork-backup");

          // Export source archive WITH credentials so we also verify policy-scoped & exact-ID secret merging
          yield* Effect.gen(function* () {
            const cfg = yield* ServerConfig.ServerConfig;
            yield* Effect.promise(() => seedSourceHome(sourceBase, cfg.dbPath));
            const migration = yield* DataMigrationService.DataMigrationService;
            yield* migration.exportToFile({
              outputPath: archivePath,
              includeAttachments: false,
              includeManagedWorkspaces: false,
              includeCredentials: true,
              passphrase: "merge-creds-passphrase",
            });
          }).pipe(Effect.provide(makeHomeLayer(sourceBase)));

          // Seed target with existing local project, existing settings/keybinding/theme, and ManagedPolicy lock
          let pluginResyncCount = 0;
          let mcpReloadCount = 0;
          yield* Effect.gen(function* () {
            const cfg = yield* ServerConfig.ServerConfig;
            const now = "2026-12-15T01:00:00.000Z";
            yield* Effect.promise(async () => {
              await NodeFSP.mkdir(cfg.environmentThemesDir, { recursive: true });
              await NodeFSP.writeFile(
                cfg.settingsPath,
                JSON.stringify({
                  ...DEFAULT_SERVER_SETTINGS,
                  sourceControlWritingStyle: {
                    ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
                    mode: "custom",
                    customInstructions: "Target policy instructions",
                  },
                }),
              );
              await NodeFSP.writeFile(
                cfg.keybindingsConfigPath,
                JSON.stringify([{ key: "mod+n", command: "thread.new" }]),
              );
              await NodeFSP.writeFile(
                NodePath.join(cfg.environmentThemesDir, "aurora.json"),
                JSON.stringify({
                  id: "aurora",
                  name: "Local Aurora",
                  colors: { background: "#000000" },
                }),
              );
              const db = new NodeSqlite.DatabaseSync(cfg.dbPath);
              try {
                db.prepare(
                  `INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                ).run("local-proj", "Keep Local Project", "/local/keep", "[]", now, now);
              } finally {
                db.close();
              }
            });

            const migration = yield* DataMigrationService.DataMigrationService;

            // Exercise chunked upload + download ticket lifecycle too!
            const exportedOnline = yield* migration.createExport({
              includeAttachments: false,
              includeManagedWorkspaces: false,
              includeCredentials: false,
            });
            expect(exportedOnline.downloadRelativeUrl).toBeDefined();
            const token = exportedOnline.downloadRelativeUrl!.split("/").at(-1)!;
            expect(Option.isSome(yield* migration.resolveDownloadTicket(token))).toBe(true);
            expect(Option.isNone(yield* migration.resolveDownloadTicket("unknown-token"))).toBe(
              true,
            );

            // Upload source archive via chunked upload (1 MiB chunks)
            const archiveBytes = yield* Effect.promise(() => NodeFSP.readFile(archivePath));
            const chunkSize = 1024 * 1024;
            const init = yield* migration.initUpload({
              fileName: "source.anywork-backup",
              totalBytes: archiveBytes.byteLength,
              chunkBytes: chunkSize,
            });
            for (let i = 0; i < init.totalChunks; i += 1) {
              const slice = archiveBytes.subarray(i * init.chunkBytes, (i + 1) * init.chunkBytes);
              yield* migration.receiveUploadChunk({
                uploadId: init.uploadId,
                chunkIndex: i,
                bodyStream: Stream.make(new Uint8Array(slice)),
                contentLength: slice.byteLength,
              });
            }
            // Duplicate retry PUT after assembly must succeed idempotently without ENOENT.
            const firstSlice = archiveBytes.subarray(
              0,
              Math.min(init.chunkBytes, archiveBytes.byteLength),
            );
            const retryChunk = yield* migration.receiveUploadChunk({
              uploadId: init.uploadId,
              chunkIndex: 0,
              bodyStream: Stream.make(new Uint8Array(firstSlice)),
              contentLength: firstSlice.byteLength,
            });
            expect(retryChunk.assembled).toBe(true);

            const preflight = yield* migration.preflightImport({ uploadId: init.uploadId });
            expect(preflight.compatible).toBe(true);
            expect(preflight.conflicts.some((c) => c.reason === "managed_policy_locked")).toBe(
              true,
            );
            expect(preflight.conflicts.some((c) => c.reason === "disallowed_driver")).toBe(true);
            expect(
              preflight.conflicts.some((c) => c.category === "themes" && c.reason === "exists"),
            ).toBe(true);

            // Execute config-only import (projectsAndThreads & scheduledTasks unchecked) with conflictStrategy: "skip" AND includeCredentials: true
            const configOnlyCategories = {
              ...DEFAULT_MIGRATION_MERGE_CATEGORIES,
              projectsAndThreads: false,
              scheduledTasks: false,
            };
            const skipResult = yield* migration.executeImport({
              uploadId: init.uploadId,
              conflictStrategy: "skip",
              categories: configOnlyCategories,
              includeCredentials: true,
              passphrase: "merge-creds-passphrase",
            });
            expect(skipResult.backupDir).toBeDefined();
            expect(pluginResyncCount).toBeGreaterThanOrEqual(1);
            expect(mcpReloadCount).toBeGreaterThanOrEqual(1);

            const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
            // Policy-blocked driver's secret must NOT be written; exact MCP connector secret IS written; unrelated mcp-10 secret is NOT written.
            const disallowedSecretExists = yield* Effect.promise(() =>
              NodeFSP.lstat(
                NodePath.join(
                  cfg.secretsDir,
                  `provider-config-${b64("cursor-default")}-${b64("cursor")}-${b64("apiKey")}.bin`,
                ),
              )
                .then(() => true)
                .catch(() => false),
            );
            expect(disallowedSecretExists).toBe(false);
            const mcp1Secret = yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(cfg.secretsDir, `mcp-hub-${b64("mcp-1")}-env-${b64("API_KEY")}.bin`),
                "utf8",
              ),
            );
            expect(mcp1Secret).toBe("mcp-secret-val");
            const mcp10SecretExists = yield* Effect.promise(() =>
              NodeFSP.lstat(
                NodePath.join(cfg.secretsDir, `mcp-connector-oauth-${b64("mcp-10")}.bin`),
              )
                .then(() => true)
                .catch(() => false),
            );
            expect(mcp10SecretExists).toBe(false);

            const settingsSummary = skipResult.mergeSummary?.find((s) => s.category === "settings");
            expect(settingsSummary?.skippedByPolicy).toContain("sourceControlWritingStyle");
            expect(settingsSummary?.skippedByPolicy).toContain("providerInstances.cursor-default");

            // Local theme preserved under "skip"
            const themeAfterSkip = JSON.parse(
              yield* Effect.promise(() =>
                NodeFSP.readFile(NodePath.join(cfg.environmentThemesDir, "aurora.json"), "utf8"),
              ),
            ) as { name: string };
            expect(themeAfterSkip.name).toBe("Local Aurora");

            // Local project untouched, merged Bot unbound from source projects/threads & clamped!
            const botStore = yield* BotStore.BotStore;
            const bots = yield* botStore.list();
            expect(bots).toHaveLength(1);
            const mergedBot = bots[0]!;
            expect(mergedBot.slug).toBe("alpha-bot");
            expect(mergedBot.homeProjectId).toBeNull();
            expect(mergedBot.managedWorkspaceProjectId).toBeNull();
            expect(mergedBot.primaryThreadId).toBeNull();
            expect(mergedBot.runtimeMode).toBe("approval-required");

            const db = new NodeSqlite.DatabaseSync(cfg.dbPath, { readOnly: true });
            try {
              const projects = db
                .prepare("SELECT project_id FROM projection_projects")
                .all() as Array<{
                project_id: string;
              }>;
              expect(projects.map((p) => p.project_id)).toEqual(["local-proj"]);
              const channels = db
                .prepare("SELECT enabled FROM bot_notification_channels")
                .all() as Array<{ enabled: number }>;
              expect(channels).toEqual([{ enabled: 0 }]);
              // Real bot memory shards (agent profile + agent log + user profile) synced into bot_memory_fts!
              const mergedBotMemHits = db
                .prepare("SELECT fact_id FROM bot_memory_fts WHERE bot_memory_fts MATCH ?")
                .all("checklists") as Array<{ fact_id: string }>;
              expect(mergedBotMemHits.map((r) => r.fact_id)).toEqual(["fact-1"]);
              const mergedProfileHits = db
                .prepare("SELECT fact_id FROM bot_memory_fts WHERE bot_memory_fts MATCH ?")
                .all("release") as Array<{ fact_id: string }>;
              expect(mergedProfileHits.map((r) => r.fact_id)).toEqual(["fact-profile"]);
            } finally {
              db.close();
            }

            // Re-run with conflictStrategy: "overwrite" → theme overwritten, locked setting STILL protected!
            const overwriteResult = yield* migration.executeImport({
              uploadId: init.uploadId,
              conflictStrategy: "overwrite",
              categories: configOnlyCategories,
              includeCredentials: false,
            });
            expect(overwriteResult.backupDir).toBeDefined();
            const themeAfterOverwrite = JSON.parse(
              yield* Effect.promise(() =>
                NodeFSP.readFile(NodePath.join(cfg.environmentThemesDir, "aurora.json"), "utf8"),
              ),
            ) as { name: string };
            expect(themeAfterOverwrite.name).toBe("Aurora");
            const settingsAfterOverwrite = JSON.parse(
              yield* Effect.promise(() => NodeFSP.readFile(cfg.settingsPath, "utf8")),
            ) as { sourceControlWritingStyle?: { customInstructions?: string } };
            expect(settingsAfterOverwrite.sourceControlWritingStyle?.customInstructions).toBe(
              "Target policy instructions",
            );
          }).pipe(
            Effect.provide(
              makeHomeLayer(targetBase, {
                policy: {
                  schemaVersion: 1,
                  organization: "Acme",
                  settings: {
                    "sourceControlWritingStyle.customInstructions": {
                      value: "Target policy instructions",
                      locked: true,
                    },
                  },
                  limits: {
                    maxRuntimeMode: "approval-required",
                    providers: {
                      allowedDrivers: [
                        ProviderDriverKind.make("codex"),
                        ProviderDriverKind.make("claudeAgent"),
                      ],
                    },
                  },
                },
                onPluginResync: () => {
                  pluginResyncCount += 1;
                },
                onMcpReload: () => {
                  mcpReloadCount += 1;
                },
              }),
            ),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
