// @effect-diagnostics nodeBuiltinImport:off -- Merge backup snapshots, recursive directory copies, and guarded file operations require Node fs/crypto helpers.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  type ApplicationStoredEvent,
  BotAvatarShape,
  BotAvatarTone,
  BotConnectorPolicy,
  BotId,
  BotSlug,
  BotStatus,
  BotToolkitPolicy,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  EnvironmentThemeId,
  IsoDateTime,
  KeybindingRule,
  MAX_KEYBINDINGS_COUNT,
  MCP_CONNECTOR_ID_PATTERN,
  MigrationError,
  ModelSelection,
  PLUGIN_ID_PATTERN,
  ProjectId,
  ProviderDriverKind,
  ProviderInteractionMode,
  RuntimeMode,
  SKILL_SLUG_PATTERN,
  type BotMemoryFact,
  type BotMemoryScope,
  type BotMemoryTier,
  type BotRecord,
  type MigrationConflictItem,
  type MigrationConflictStrategy,
  type MigrationMergeCategories,
  type MigrationMergeSummaryItem,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import { compileResolvedKeybindingRule } from "@t3tools/shared/keybindings";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import * as BotMemoryService from "../bots/BotMemoryService.ts";
import * as BotNotificationService from "../bots/BotNotificationService.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotStore from "../bots/BotStore.ts";
import {
  isSafeBotPathSegment,
  parseMemoryMarkdown,
  serializeMemoryMarkdown,
} from "../bots/botMemoryFormat.ts";
import * as ServerConfig from "../config.ts";
import * as Keybindings from "../keybindings.ts";
import type * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as McpHubService from "../plugins/McpHubService.ts";
import * as PluginManagerService from "../plugins/PluginManagerService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  type NormalizedPathMapping,
  createOnlineDatabaseBackupSnapshot,
  mergeProjectsIntoLiveDatabase,
  mergeScheduledTasksIntoLiveDatabase,
  mergeThreadsIntoLiveDatabase,
  normalizeWorkspaceRootKey,
  prepareImportedDatabase,
  readExportedBotsSnapshot,
  readExportedWorkspaceMetadata,
  rewriteConnectorsJsonPaths,
  rewritePathPrefix,
  rewritePluginRegistryJsonPaths,
} from "./MigrationDatabase.ts";
import {
  type MigrationSecretsBundle,
  isBotChannelSecretName,
  isMcpConnectorSecretName,
  isPortableSecretName,
  isSettingsSecretName,
  sanitizeSettingsJsonForExport,
  stripConnectorLiteralSecretsFromJson,
  writePortableSecretFiles,
} from "./MigrationSecrets.ts";

const THEME_BACKGROUND_EXTENSIONS = ["webp", "png", "jpg", "jpeg"] as const;
const BOT_CHANNEL_SECRET_PREFIX = "bot-notification-channel-";
const BOT_CHANNEL_PREVIEW_PREFIX = "preview:";
const POST_BOOT_MARKER_FILE = ".migration-post-boot.json";

/** Machine-local / exposure / project-bound settings that selective merge never overwrites. */
const LOCAL_ONLY_MERGE_SETTINGS_KEYS = new Set<string>([
  "worktreesDirectory",
  "previousWorktreesDirectories",
  "addProjectBaseDirectory",
  "projectSettingsOverrides",
  "projectAgentBrowserAccessOverrides",
  "projectAutoPullOverrides",
  "projectScriptOverrides",
  "projectSettingsFolded",
  "requireConnectDeviceApproval",
  "guestSharingEnabled",
  "linkedEnvironmentsEnabled",
  "enablePreviewTunnel",
]);

const encodePrettyJson = Schema.encodeSync(fromJsonStringPretty(Schema.Unknown));
const decodeLenientRecord = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeLenientArray = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Array(Schema.Unknown)),
);
const decodeKeybindingRuleOption = Schema.decodeUnknownOption(KeybindingRule);
const isEnvironmentThemeId = Schema.is(EnvironmentThemeId);
const decodeAvatarShape = Schema.decodeUnknownOption(BotAvatarShape);
const decodeAvatarTone = Schema.decodeUnknownOption(BotAvatarTone);
const decodeBotStatus = Schema.decodeUnknownOption(BotStatus);
const decodeRuntimeMode = Schema.decodeUnknownOption(RuntimeMode);
const decodeInteractionMode = Schema.decodeUnknownOption(ProviderInteractionMode);
const decodeModelSelectionJson = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
const decodeConnectorPolicyJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(BotConnectorPolicy),
);
const decodeToolkitPolicyJson = Schema.decodeUnknownOption(Schema.fromJsonString(BotToolkitPolicy));

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function pathExists(filePath: string): Promise<boolean> {
  return await NodeFSP.lstat(filePath)
    .then(() => true)
    .catch(() => false);
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await NodeFSP.readFile(filePath, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

async function writeTextAtomically(filePath: string, content: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${NodeCrypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    await NodeFSP.writeFile(tempPath, content, { encoding: "utf8", mode: 0o600 });
    await NodeFSP.rename(tempPath, filePath);
  } catch (cause) {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
    throw cause;
  }
}

async function copyTreeNoSymlinks(sourceDir: string, targetDir: string): Promise<void> {
  if (!(await pathExists(sourceDir))) return;
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const entries = await NodeFSP.readdir(sourceDir);
  for (const entryName of entries) {
    if (entryName === "." || entryName === "..") continue;
    const src = NodePath.join(sourceDir, entryName);
    const dst = NodePath.join(targetDir, entryName);
    const stat = await NodeFSP.lstat(src).catch(() => null);
    if (stat === null || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      await copyTreeNoSymlinks(src, dst);
    } else if (stat.isFile()) {
      await NodeFSP.copyFile(src, dst);
    }
  }
}

async function copyFileAtomically(sourcePath: string, destinationPath: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.${NodeCrypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    await NodeFSP.copyFile(sourcePath, tempPath);
    await NodeFSP.rename(tempPath, destinationPath);
  } catch (cause) {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
    throw cause;
  }
}

function isAnyworkTmpRelative(relPosix: string): boolean {
  return (
    relPosix === ".anywork/tmp" ||
    relPosix.startsWith(".anywork/tmp/") ||
    relPosix.includes("/.anywork/tmp/") ||
    relPosix.endsWith("/.anywork/tmp")
  );
}

/**
 * Merges a file tree into `targetDir` without deleting unrelated local files.
 * Under `skip`, existing target files are untouched. Under `overwrite`, any existing target file
 * is copied into `backupTargetDir` before being atomically replaced.
 */
async function mergeFileTreeWithBackup(input: {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly backupTargetDir: string;
  readonly conflictStrategy: MigrationConflictStrategy;
  readonly excludeRelative?: (relPosix: string) => boolean;
}): Promise<void> {
  if (!(await pathExists(input.sourceDir))) return;
  const walk = async (curSrc: string, curDst: string, curBackup: string, relPrefix: string) => {
    const entries = await NodeFSP.readdir(curSrc);
    for (const entryName of entries) {
      if (entryName === "." || entryName === "..") continue;
      const relPosix = relPrefix.length === 0 ? entryName : `${relPrefix}/${entryName}`;
      if (input.excludeRelative?.(relPosix)) continue;
      const src = NodePath.join(curSrc, entryName);
      const dst = NodePath.join(curDst, entryName);
      const bak = NodePath.join(curBackup, entryName);
      if (!isInsideRoot(input.sourceDir, src) || !isInsideRoot(input.targetDir, dst)) {
        continue;
      }
      const stat = await NodeFSP.lstat(src).catch(() => null);
      if (stat === null || stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        await NodeFSP.mkdir(dst, { recursive: true });
        await walk(src, dst, bak, relPosix);
      } else if (stat.isFile()) {
        const dstStat = await NodeFSP.lstat(dst).catch(() => null);
        if (dstStat !== null) {
          if (dstStat.isSymbolicLink() || dstStat.isDirectory()) continue;
          if (input.conflictStrategy === "skip") continue;
          await NodeFSP.mkdir(NodePath.dirname(bak), { recursive: true });
          await NodeFSP.copyFile(dst, bak);
        }
        await copyFileAtomically(src, dst);
      }
    }
  };
  await NodeFSP.mkdir(input.targetDir, { recursive: true });
  await walk(input.sourceDir, input.targetDir, input.backupTargetDir, "");
}

function isInsideRoot(root: string, candidate: string): boolean {
  const resolvedRoot = NodePath.resolve(root);
  const resolvedCandidate = NodePath.resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(
      resolvedRoot.endsWith(NodePath.sep) ? resolvedRoot : `${resolvedRoot}${NodePath.sep}`,
    )
  );
}

function isTopLevelPathLocked(key: string, lockedPaths: ReadonlyArray<string>): boolean {
  return lockedPaths.some((locked) => locked === key || locked.startsWith(`${key}.`));
}

function clampRuntimeModeValue(mode: RuntimeMode, ceiling: RuntimeMode | undefined): RuntimeMode {
  if (ceiling === undefined) return mode;
  return isRuntimeModeAbove(mode, ceiling) ? ceiling : mode;
}

/**
 * Inspects an extracted archive directory against the live target environment to compute
 * merge conflicts and policy lock warnings for preflight reporting.
 */
export const inspectMergeConflicts = Effect.fn("MigrationMerge.inspectMergeConflicts")(
  function* (input: {
    readonly extractedDir: string;
    readonly config: ServerConfig.ServerConfig["Service"];
    readonly managedPolicy: ManagedPolicy.ManagedPolicy["Service"];
    readonly botStoreOpt: Option.Option<BotStore.BotStore["Service"]>;
    readonly sqlOpt: Option.Option<SqlClient.SqlClient>;
    readonly mappings: ReadonlyArray<NormalizedPathMapping>;
    readonly targetPlatform: NodeJS.Platform;
  }) {
    const conflicts: MigrationConflictItem[] = [];
    const lockedPaths = input.managedPolicy.settings.lockedPaths;
    const lockedInstanceFields = input.managedPolicy.providers.lockedInstanceFields;

    // 1. Settings conflicts & ManagedPolicy locks
    const importedSettingsRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(input.extractedDir, "config", "settings.json")),
    );
    const targetSettingsRaw = yield* Effect.promise(() =>
      readTextIfExists(input.config.settingsPath),
    );
    if (importedSettingsRaw !== null) {
      const importedObj = Option.getOrUndefined(decodeLenientRecord(importedSettingsRaw));
      const targetObj = Option.getOrUndefined(decodeLenientRecord(targetSettingsRaw ?? "{}")) ?? {};
      if (importedObj !== undefined) {
        for (const key of Object.keys(importedObj)) {
          if (LOCAL_ONLY_MERGE_SETTINGS_KEYS.has(key)) continue;
          if (isTopLevelPathLocked(key, lockedPaths)) {
            conflicts.push({
              category: "settings",
              key,
              label: key,
              reason: "managed_policy_locked",
            });
            continue;
          }
          if (key === "providerInstances" && isPlainRecord(importedObj.providerInstances)) {
            const targetInstances = isPlainRecord(targetObj.providerInstances)
              ? targetObj.providerInstances
              : {};
            for (const [instanceId, rawInst] of Object.entries(importedObj.providerInstances)) {
              if (!isPlainRecord(rawInst)) continue;
              const driver = typeof rawInst.driver === "string" ? rawInst.driver : undefined;
              if (
                driver !== undefined &&
                !input.managedPolicy.providers.isDriverAllowed(ProviderDriverKind.make(driver))
              ) {
                conflicts.push({
                  category: "settings",
                  key: `providerInstances.${instanceId}`,
                  label: instanceId,
                  reason: "disallowed_driver",
                });
                continue;
              }
              if (
                driver !== undefined &&
                lockedInstanceFields[driver] !== undefined &&
                lockedInstanceFields[driver].length > 0
              ) {
                conflicts.push({
                  category: "settings",
                  key: `providerInstances.${instanceId}`,
                  label: instanceId,
                  reason: "managed_policy_locked",
                });
                continue;
              }
              if (Object.hasOwn(targetInstances, instanceId)) {
                conflicts.push({
                  category: "settings",
                  key: `providerInstances.${instanceId}`,
                  label: instanceId,
                  reason: "exists",
                });
              }
            }
            continue;
          }
          if (Object.hasOwn(targetObj, key)) {
            conflicts.push({ category: "settings", key, label: key, reason: "exists" });
          }
        }
      }
    }

    // 2. Keybindings conflicts
    const importedKbRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(input.extractedDir, "config", "keybindings.json")),
    );
    const targetKbRaw = yield* Effect.promise(() =>
      readTextIfExists(input.config.keybindingsConfigPath),
    );
    if (importedKbRaw !== null && targetKbRaw !== null) {
      const importedRules = Option.getOrElse(decodeLenientArray(importedKbRaw), () => []);
      const targetRules = Option.getOrElse(decodeLenientArray(targetKbRaw), () => []);
      const targetCommands = new Set<string>();
      for (const rawRule of targetRules) {
        const rule = decodeKeybindingRuleOption(rawRule);
        if (Option.isSome(rule)) targetCommands.add(rule.value.command);
      }
      const seen = new Set<string>();
      for (const rawRule of importedRules) {
        const rule = decodeKeybindingRuleOption(rawRule);
        if (Option.isNone(rule)) continue;
        if (targetCommands.has(rule.value.command) && !seen.has(rule.value.command)) {
          seen.add(rule.value.command);
          conflicts.push({
            category: "keybindings",
            key: rule.value.command,
            label: rule.value.command,
            reason: "exists",
          });
        }
      }
    }

    // 3. Themes conflicts
    const importedThemesDir = NodePath.join(input.extractedDir, "config", "themes");
    const importedThemeEntries = yield* Effect.promise(() =>
      NodeFSP.readdir(importedThemesDir).catch(() => [] as string[]),
    );
    for (const entry of importedThemeEntries) {
      if (!entry.endsWith(".json")) continue;
      const themeId = entry.slice(0, -".json".length);
      if (!isEnvironmentThemeId(themeId)) continue;
      const targetFile = NodePath.join(input.config.environmentThemesDir, entry);
      if (yield* Effect.promise(() => pathExists(targetFile))) {
        conflicts.push({ category: "themes", key: themeId, label: themeId, reason: "exists" });
      }
    }

    // 4. Skills & Plugins conflicts
    const importedSkillsDir = NodePath.join(input.extractedDir, "plugins", "skills");
    const targetSkillsDir = NodePath.join(input.config.stateDir, "plugins", "skills");
    const importedSkillSlugs = yield* Effect.promise(() =>
      NodeFSP.readdir(importedSkillsDir).catch(() => [] as string[]),
    );
    for (const slug of importedSkillSlugs) {
      if (!SKILL_SLUG_PATTERN.test(slug)) continue;
      if (yield* Effect.promise(() => pathExists(NodePath.join(targetSkillsDir, slug)))) {
        conflicts.push({ category: "skills", key: slug, label: slug, reason: "exists" });
      }
    }

    const importedRegistryRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(input.extractedDir, "plugins", "registry.json")),
    );
    const targetRegistryRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(input.config.stateDir, "plugins", "registry.json")),
    );
    if (importedRegistryRaw !== null && targetRegistryRaw !== null) {
      const importedReg = Option.getOrUndefined(decodeLenientRecord(importedRegistryRaw));
      const targetReg = Option.getOrUndefined(decodeLenientRecord(targetRegistryRaw));
      const targetPkgIds = new Set<string>(
        Array.isArray(targetReg?.packages)
          ? targetReg.packages
              .filter(isPlainRecord)
              .map((p) => (typeof p.id === "string" ? p.id : ""))
              .filter(Boolean)
          : [],
      );
      if (Array.isArray(importedReg?.packages)) {
        for (const pkg of importedReg.packages) {
          if (!isPlainRecord(pkg) || typeof pkg.id !== "string") continue;
          if (targetPkgIds.has(pkg.id)) {
            conflicts.push({
              category: "plugins",
              key: pkg.id,
              label: typeof pkg.name === "string" ? pkg.name : pkg.id,
              reason: "exists",
            });
          }
        }
      }
    }

    // 5. MCP Connectors conflicts
    const importedConnectorsRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(input.extractedDir, "plugins", "connectors.json")),
    );
    const targetConnectorsRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(input.config.stateDir, "plugins", "connectors.json")),
    );
    if (importedConnectorsRaw !== null && targetConnectorsRaw !== null) {
      const importedConns = Option.getOrUndefined(decodeLenientRecord(importedConnectorsRaw));
      const targetConns = Option.getOrUndefined(decodeLenientRecord(targetConnectorsRaw));
      const targetIds = new Set<string>(
        Array.isArray(targetConns?.connectors)
          ? targetConns.connectors
              .filter(isPlainRecord)
              .map((c) => (typeof c.id === "string" ? c.id : ""))
              .filter(Boolean)
          : [],
      );
      if (Array.isArray(importedConns?.connectors)) {
        for (const conn of importedConns.connectors) {
          if (!isPlainRecord(conn) || typeof conn.id !== "string") continue;
          if (targetIds.has(conn.id)) {
            conflicts.push({
              category: "mcpConnectors",
              key: conn.id,
              label: typeof conn.name === "string" ? conn.name : conn.id,
              reason: "exists",
            });
          }
        }
      }
    }

    // 6. Projects, Threads, Scheduled Tasks & Bots conflicts
    const importedDbPath = NodePath.join(input.extractedDir, "database", "statev2.sqlite");
    const hasImportedDb = yield* Effect.promise(() => pathExists(importedDbPath));

    if (hasImportedDb && Option.isSome(input.sqlOpt)) {
      const sql = input.sqlOpt.value;
      const exportedMeta = yield* readExportedWorkspaceMetadata(importedDbPath).pipe(
        Effect.orElseSucceed(() => ({ projects: [], threads: [], scheduledTasks: [] })),
      );
      const localProjects = yield* sql<{
        readonly project_id: string;
        readonly workspace_root: string;
      }>`SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL`.pipe(
        Effect.orElseSucceed(() => []),
      );
      const localProjectIds = new Set(localProjects.map((p) => p.project_id));
      const localProjectRoots = new Set(
        localProjects.map((p) => normalizeWorkspaceRootKey(p.workspace_root, input.targetPlatform)),
      );
      for (const proj of exportedMeta.projects) {
        const rewrittenRoot = rewritePathPrefix(
          proj.workspaceRoot,
          input.mappings,
          input.targetPlatform,
        );
        const rootKey = normalizeWorkspaceRootKey(rewrittenRoot, input.targetPlatform);
        if (localProjectIds.has(proj.projectId) || localProjectRoots.has(rootKey)) {
          conflicts.push({
            category: "projects",
            key: proj.projectId,
            label: proj.title,
            reason: "exists",
          });
        }
      }

      const localThreads = yield* sql<{
        readonly thread_id: string;
      }>`SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL`.pipe(
        Effect.orElseSucceed(() => []),
      );
      const localThreadIds = new Set(localThreads.map((t) => t.thread_id));
      for (const thread of exportedMeta.threads) {
        if (localThreadIds.has(thread.threadId)) {
          conflicts.push({
            category: "threads",
            key: thread.threadId,
            label: thread.title,
            reason: "exists",
          });
        }
      }

      const localTasks = yield* sql<{
        readonly task_id: string;
      }>`SELECT task_id FROM scheduled_tasks`.pipe(Effect.orElseSucceed(() => []));
      const localTaskIds = new Set(localTasks.map((t) => t.task_id));
      for (const task of exportedMeta.scheduledTasks) {
        if (localTaskIds.has(task.taskId)) {
          conflicts.push({
            category: "scheduledTasks",
            key: task.taskId,
            label: task.title,
            reason: "exists",
          });
        }
      }
    }

    if (hasImportedDb && Option.isSome(input.botStoreOpt)) {
      const exportedBots = yield* readExportedBotsSnapshot(importedDbPath).pipe(
        Effect.orElseSucceed(() => ({ bots: [], channels: [], memories: [], botThreads: [] })),
      );
      const existingBots = yield* input.botStoreOpt.value
        .list({ includeArchived: true })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRecord>));
      const existingSlugs = new Set(existingBots.map((bot) => String(bot.slug)));
      for (const bot of exportedBots.bots) {
        if (existingSlugs.has(bot.slug)) {
          conflicts.push({
            category: "bots",
            key: bot.slug,
            label: bot.name,
            reason: "exists",
          });
        }
      }
    }

    return conflicts;
  },
);

function mergeMemoryFactArrays(
  existingFacts: ReadonlyArray<BotMemoryFact>,
  incomingFacts: ReadonlyArray<BotMemoryFact>,
  strategy: MigrationConflictStrategy,
): ReadonlyArray<BotMemoryFact> {
  const byId = new Map<string, BotMemoryFact>();
  for (const fact of existingFacts) {
    byId.set(fact.id, fact);
  }
  for (const fact of incomingFacts) {
    if (byId.has(fact.id) && strategy === "skip") {
      continue;
    }
    byId.set(fact.id, fact);
  }
  return [...byId.values()];
}

async function mergeBotMemoryMarkdownFile(input: {
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly ownerBotId: BotId;
  readonly scope: BotMemoryScope;
  readonly tier: BotMemoryTier;
  readonly strategy: MigrationConflictStrategy;
}): Promise<boolean> {
  const sourceText = await readTextIfExists(input.sourcePath);
  if (sourceText === null) return false;
  const incoming = parseMemoryMarkdown({
    markdown: sourceText,
    ownerBotId: input.ownerBotId,
    scope: input.scope,
    tier: input.tier,
  });
  const targetText = await readTextIfExists(input.targetPath);
  const existing =
    targetText === null
      ? { preambleLines: incoming.preambleLines, facts: [] as ReadonlyArray<BotMemoryFact> }
      : parseMemoryMarkdown({
          markdown: targetText,
          ownerBotId: input.ownerBotId,
          scope: input.scope,
          tier: input.tier,
        });
  const incomingWithoutSourceThreads: ReadonlyArray<BotMemoryFact> = incoming.facts.map(
    ({ threadId: _danglingThreadId, ...rest }) => rest,
  );
  const mergedFacts = mergeMemoryFactArrays(
    existing.facts,
    incomingWithoutSourceThreads,
    input.strategy,
  );
  const preamble =
    existing.preambleLines.length > 0 ? existing.preambleLines : incoming.preambleLines;
  const serialized = serializeMemoryMarkdown({
    scope: input.scope,
    tier: input.tier,
    preambleLines: preamble,
    facts: mergedFacts,
  });
  await writeTextAtomically(input.targetPath, serialized);
  return true;
}

function botChannelSecretName(channelId: string): string {
  return `${BOT_CHANNEL_SECRET_PREFIX}${channelId.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
}

export interface ExecuteSelectiveMergeInput {
  readonly extractedDir: string;
  readonly categories: MigrationMergeCategories;
  readonly conflictStrategy: MigrationConflictStrategy;
  readonly includeCredentials: boolean;
  readonly decryptedSecrets?: MigrationSecretsBundle;
  readonly mappings: ReadonlyArray<NormalizedPathMapping>;
  readonly explicitMappedTargetRoots: ReadonlySet<string>;
  readonly targetPlatform: NodeJS.Platform;
  readonly keepTasksAndChannelsEnabled: boolean;
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly managedPolicy: ManagedPolicy.ManagedPolicy["Service"];
  readonly serverSettingsOpt: Option.Option<ServerSettings.ServerSettingsService["Service"]>;
  readonly keybindingsOpt: Option.Option<Keybindings.Keybindings["Service"]>;
  readonly pluginManagerOpt: Option.Option<PluginManagerService.PluginManagerService["Service"]>;
  readonly mcpHubOpt: Option.Option<McpHubService.McpHubService["Service"]>;
  readonly botStoreOpt: Option.Option<BotStore.BotStore["Service"]>;
  readonly botServiceOpt: Option.Option<BotService.BotService["Service"]>;
  readonly botMemoryOpt: Option.Option<BotMemoryService.BotMemoryService["Service"]>;
  readonly botNotificationOpt: Option.Option<
    BotNotificationService.BotNotificationService["Service"]
  >;
  readonly scheduledTaskServiceOpt: Option.Option<
    ScheduledTaskService.ScheduledTaskService["Service"]
  >;
  readonly applicationEventsOpt: Option.Option<
    OrchestrationEventStore.OrchestrationEventStore["Service"]
  >;
  readonly sqlOpt: Option.Option<SqlClient.SqlClient>;
}

/**
 * Executes an online backup import into the live environment.
 * Backs up the database snapshot and all affected files before modifying anything,
 * then merges selected categories and publishes live updates to connected clients.
 */
export const executeSelectiveMerge = Effect.fn("MigrationMerge.executeSelectiveMerge")(function* (
  input: ExecuteSelectiveMergeInput,
) {
  const includeProjectsAndThreads = input.categories.projectsAndThreads === true;
  const includeScheduledTasks = input.categories.scheduledTasks === true;
  const timestamp = DateTime.formatIso(yield* DateTime.now).replace(/[:.]/g, "-");
  const backupDir = NodePath.join(
    input.config.stateDir,
    ".migration-backups",
    `${timestamp}-import`,
  );

  // 0. Backup live SQLite snapshot and affected target files before any mutation.
  yield* Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(backupDir, { recursive: true, mode: 0o700 });
      const backupFileIfExists = async (src: string, relDest: string) => {
        if (!(await pathExists(src))) return;
        const dest = NodePath.join(backupDir, relDest);
        await NodeFSP.mkdir(NodePath.dirname(dest), { recursive: true });
        await NodeFSP.copyFile(src, dest);
      };
      if (input.categories.settings) {
        await backupFileIfExists(input.config.settingsPath, "config/settings.json");
        await backupFileIfExists(
          NodePath.join(input.config.stateDir, "client-settings.json"),
          "config/client-settings.json",
        );
      }
      if (input.categories.keybindings) {
        await backupFileIfExists(input.config.keybindingsConfigPath, "config/keybindings.json");
      }
      if (input.categories.themes) {
        await copyTreeNoSymlinks(
          input.config.environmentThemesDir,
          NodePath.join(backupDir, "config/themes"),
        );
      }
      if (input.categories.skillsAndPlugins) {
        await copyTreeNoSymlinks(
          NodePath.join(input.config.stateDir, "plugins"),
          NodePath.join(backupDir, "plugins"),
        );
      } else if (input.categories.mcpConnectors) {
        await backupFileIfExists(
          NodePath.join(input.config.stateDir, "plugins", "connectors.json"),
          "plugins/connectors.json",
        );
      }
      if (input.categories.bots) {
        await copyTreeNoSymlinks(
          NodePath.join(input.config.stateDir, "bots"),
          NodePath.join(backupDir, "bots"),
        );
      }
      if (input.includeCredentials) {
        const secretEntries = await NodeFSP.readdir(input.config.secretsDir).catch(
          () => [] as string[],
        );
        for (const fileName of secretEntries) {
          if (!fileName.endsWith(".bin")) continue;
          const secretName = fileName.slice(0, -".bin".length);
          if (!isPortableSecretName(secretName)) continue;
          await backupFileIfExists(
            NodePath.join(input.config.secretsDir, fileName),
            NodePath.join("portable-secrets", fileName),
          );
        }
      }
    },
    catch: (cause) =>
      new MigrationError({
        code: "internal_error",
        detail: `Failed to create pre-import backup: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

  if (includeProjectsAndThreads || includeScheduledTasks || input.categories.bots) {
    yield* createOnlineDatabaseBackupSnapshot({
      liveDbPath: input.config.dbPath,
      backupPath: NodePath.join(backupDir, "statev2.sqlite"),
    });
  }

  // Also backup live bots & bot_notification_channels SQL rows as JSON for auditability/rollback.
  if (input.categories.bots && Option.isSome(input.botStoreOpt)) {
    const existingBots = yield* input.botStoreOpt.value
      .list({ includeArchived: true })
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRecord>));
    yield* Effect.promise(() =>
      writeTextAtomically(
        NodePath.join(backupDir, "bots-records.json"),
        `${encodePrettyJson(existingBots)}\n`,
      ).catch(() => undefined),
    );
    if (Option.isSome(input.sqlOpt)) {
      const existingChannels = yield* input.sqlOpt.value`
        SELECT * FROM bot_notification_channels ORDER BY created_at ASC
      `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<unknown>));
      yield* Effect.promise(() =>
        writeTextAtomically(
          NodePath.join(backupDir, "bot-channels-records.json"),
          `${encodePrettyJson(existingChannels)}\n`,
        ).catch(() => undefined),
      );
    }
  }

  const primarySummaries: MigrationMergeSummaryItem[] = [];
  const secondarySummaries: MigrationMergeSummaryItem[] = [];
  const warnings: string[] = [];
  const committedEvents: ApplicationStoredEvent[] = [];
  const maxRuntimeMode = input.managedPolicy.document?.limits?.maxRuntimeMode;

  // Prepare extracted archive SQLite DB once (schema upgrades, all 9 path rewrites, Claude transcript flags, policy clamps, webhooks).
  const importedDbPath = NodePath.join(input.extractedDir, "database", "statev2.sqlite");
  const hasImportedDb = yield* Effect.promise(() => pathExists(importedDbPath));
  if (
    hasImportedDb &&
    (includeProjectsAndThreads || includeScheduledTasks || input.categories.bots)
  ) {
    yield* prepareImportedDatabase({
      stagedDbPath: importedDbPath,
      mappings: input.mappings,
      targetPlatform: input.targetPlatform,
      keepTasksAndChannelsEnabled: input.keepTasksAndChannelsEnabled,
      ...(input.includeCredentials && input.decryptedSecrets !== undefined
        ? { scheduledTaskWebhooks: input.decryptedSecrets.scheduledTaskWebhooks }
        : {}),
      ...(maxRuntimeMode !== undefined ? { maxRuntimeMode } : {}),
    });
  }

  // 1. Settings merge
  if (input.categories.settings) {
    const importedSettingsPath = NodePath.join(input.extractedDir, "config", "settings.json");
    const rawImported = yield* Effect.promise(() => readTextIfExists(importedSettingsPath));
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;
    const skippedByPolicy: string[] = [];

    if (rawImported !== null) {
      const sanitizedImportedText = input.includeCredentials
        ? rawImported
        : sanitizeSettingsJsonForExport({
            rawSettingsJson: rawImported,
            includeCredentials: false,
          });
      const importedObj = Option.getOrUndefined(decodeLenientRecord(sanitizedImportedText));
      const rawTarget =
        (yield* Effect.promise(() => readTextIfExists(input.config.settingsPath))) ?? "{}";
      const targetObj = {
        ...Option.getOrUndefined(decodeLenientRecord(rawTarget)),
      };

      if (importedObj !== undefined) {
        const lockedPaths = input.managedPolicy.settings.lockedPaths;
        const lockedInstanceFields = input.managedPolicy.providers.lockedInstanceFields;
        const skippedTopLevelKeys = new Set<string>();
        const skippedInstanceIds = new Set<string>();
        const lockedAppliedInstanceFields = new Map<
          string,
          { readonly driver: string; readonly fields: ReadonlyArray<string> }
        >();

        for (const [key, value] of Object.entries(importedObj)) {
          if (LOCAL_ONLY_MERGE_SETTINGS_KEYS.has(key)) {
            skipped += 1;
            skippedTopLevelKeys.add(key);
            continue;
          }
          if (isTopLevelPathLocked(key, lockedPaths)) {
            skippedByPolicy.push(key);
            skippedTopLevelKeys.add(key);
            continue;
          }
          if (key === "providerInstances" && isPlainRecord(value)) {
            const targetInstances: Record<string, unknown> = isPlainRecord(
              targetObj.providerInstances,
            )
              ? { ...targetObj.providerInstances }
              : {};
            for (const [instanceId, rawInst] of Object.entries(value)) {
              if (!isPlainRecord(rawInst)) continue;
              const driver = typeof rawInst.driver === "string" ? rawInst.driver : undefined;
              if (
                driver !== undefined &&
                !input.managedPolicy.providers.isDriverAllowed(ProviderDriverKind.make(driver))
              ) {
                skippedByPolicy.push(`providerInstances.${instanceId}`);
                skippedInstanceIds.add(instanceId);
                continue;
              }
              const exists = Object.hasOwn(targetInstances, instanceId);
              if (exists && input.conflictStrategy === "skip") {
                skipped += 1;
                skippedInstanceIds.add(instanceId);
                continue;
              }
              let nextInst: Record<string, unknown> = { ...rawInst };
              const lockedFields = driver !== undefined ? lockedInstanceFields[driver] : undefined;
              if (lockedFields !== undefined && lockedFields.length > 0 && driver !== undefined) {
                lockedAppliedInstanceFields.set(instanceId, { driver, fields: lockedFields });
                const existingInst = isPlainRecord(targetInstances[instanceId])
                  ? (targetInstances[instanceId] as Record<string, unknown>)
                  : undefined;
                const nextConfig = isPlainRecord(nextInst.config)
                  ? { ...nextInst.config }
                  : undefined;
                const existingConfig = isPlainRecord(existingInst?.config)
                  ? (existingInst.config as Record<string, unknown>)
                  : undefined;
                for (const field of lockedFields) {
                  skippedByPolicy.push(`providerInstances.${instanceId}.${field}`);
                  if (field === "environment") {
                    if (existingInst?.environment !== undefined) {
                      nextInst.environment = existingInst.environment;
                    } else {
                      delete nextInst.environment;
                    }
                  } else if (nextConfig !== undefined) {
                    if (existingConfig !== undefined && field in existingConfig) {
                      nextConfig[field] = existingConfig[field];
                    } else {
                      delete nextConfig[field];
                    }
                  }
                }
                if (nextConfig !== undefined) {
                  nextInst = { ...nextInst, config: nextConfig };
                }
              }
              targetInstances[instanceId] = nextInst;
              if (exists) overwritten += 1;
              else imported += 1;
            }
            targetObj.providerInstances = targetInstances;
            continue;
          }

          let nextValue = value;
          if (
            key === "defaultRuntimeMode" &&
            typeof value === "string" &&
            maxRuntimeMode !== undefined
          ) {
            const decodedMode = decodeRuntimeMode(value);
            if (
              Option.isSome(decodedMode) &&
              isRuntimeModeAbove(decodedMode.value, maxRuntimeMode)
            ) {
              nextValue = maxRuntimeMode;
              warnings.push(
                `Clamped defaultRuntimeMode from '${decodedMode.value}' to managed policy ceiling '${maxRuntimeMode}'.`,
              );
            }
          }

          const exists = Object.hasOwn(targetObj, key);
          if (exists && input.conflictStrategy === "skip") {
            skipped += 1;
            skippedTopLevelKeys.add(key);
            continue;
          }
          targetObj[key] = nextValue;
          if (exists) overwritten += 1;
          else imported += 1;
        }

        yield* Effect.tryPromise({
          try: () =>
            writeTextAtomically(input.config.settingsPath, `${encodePrettyJson(targetObj)}\n`),
          catch: (cause) =>
            new MigrationError({
              code: "internal_error",
              detail: `Failed to write merged settings.json: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        });

        if (input.includeCredentials && input.decryptedSecrets !== undefined) {
          const encodeB64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
          const blockedInstancePrefixes: string[] = [];
          const blockedExactSecrets = new Set<string>();
          for (const instanceId of skippedInstanceIds) {
            const enc = encodeB64(instanceId);
            blockedInstancePrefixes.push(
              `provider-config-${enc}-`,
              `provider-env-${enc}-`,
              `provider-config-${instanceId}-`,
              `provider-env-${instanceId}-`,
            );
            blockedExactSecrets.add(`provider-config-${instanceId}`);
          }
          for (const [instanceId, meta] of lockedAppliedInstanceFields) {
            const encInst = encodeB64(instanceId);
            const encDrv = encodeB64(meta.driver);
            for (const field of meta.fields) {
              if (field === "environment") {
                blockedInstancePrefixes.push(`provider-env-${encInst}-`);
              } else {
                const slot = `provider-config-${encInst}-${encDrv}-${encodeB64(field)}`;
                blockedExactSecrets.add(slot);
                blockedInstancePrefixes.push(`${slot}-`);
              }
            }
          }
          const isTopLevelBlocked = (key: string) =>
            skippedTopLevelKeys.has(key) || isTopLevelPathLocked(key, lockedPaths);

          yield* writePortableSecretFiles({
            secretsDir: input.config.secretsDir,
            files: input.decryptedSecrets.secretFiles,
            overwriteExisting: input.conflictStrategy === "overwrite",
            filter: (secretName) => {
              if (!isSettingsSecretName(secretName)) return false;
              if (blockedExactSecrets.has(secretName)) return false;
              if (blockedInstancePrefixes.some((prefix) => secretName.startsWith(prefix))) {
                return false;
              }
              if (
                isTopLevelBlocked("providerInstances") &&
                (secretName.startsWith("provider-config-") ||
                  secretName.startsWith("provider-env-") ||
                  secretName.startsWith("provider-auth-"))
              ) {
                return false;
              }
              if (
                isTopLevelBlocked("sourceControlHosts") &&
                (secretName.startsWith("source-control-") ||
                  secretName.startsWith("github-token-") ||
                  secretName === "bitbucket-access-token" ||
                  secretName === "bitbucket-api-token")
              ) {
                return false;
              }
              if (
                isTopLevelBlocked("usageLimitSources") &&
                secretName.startsWith("usage-limit-source-")
              ) {
                return false;
              }
              if (isTopLevelBlocked("textGenerators") && secretName.startsWith("text-generator-")) {
                return false;
              }
              if (isTopLevelBlocked("easDeviceHosts") && secretName.startsWith("device-host-")) {
                return false;
              }
              if (
                isTopLevelBlocked("simlockDeviceHosts") &&
                secretName.startsWith("simlock-device-host-")
              ) {
                return false;
              }
              if (
                isTopLevelBlocked("cloudSpeechCredentials") &&
                secretName.startsWith("voice-cloud-")
              ) {
                return false;
              }
              return true;
            },
          });
        }

        if (Option.isSome(input.serverSettingsOpt) && input.serverSettingsOpt.value.reload) {
          yield* input.serverSettingsOpt.value.reload.pipe(
            Effect.catch((cause) =>
              Effect.sync(() => {
                warnings.push(`Settings merged on disk, live reload warning: ${cause.message}`);
              }),
            ),
          );
        }
      }
    }

    // Also merge config/client-settings.json (top-level keys) when present in archive.
    const importedClientSettingsPath = NodePath.join(
      input.extractedDir,
      "config",
      "client-settings.json",
    );
    const rawImportedClient = yield* Effect.promise(() =>
      readTextIfExists(importedClientSettingsPath),
    );
    if (rawImportedClient !== null) {
      const importedClientObj = Option.getOrUndefined(decodeLenientRecord(rawImportedClient));
      if (importedClientObj !== undefined) {
        const targetClientPath = NodePath.join(input.config.stateDir, "client-settings.json");
        const rawTargetClient =
          (yield* Effect.promise(() => readTextIfExists(targetClientPath))) ?? "{}";
        const targetClientObj: Record<string, unknown> = {
          ...Option.getOrUndefined(decodeLenientRecord(rawTargetClient)),
        };
        let clientChanged = false;
        for (const [key, value] of Object.entries(importedClientObj)) {
          const exists = Object.hasOwn(targetClientObj, key);
          if (exists && input.conflictStrategy === "skip") {
            continue;
          }
          targetClientObj[key] = value;
          clientChanged = true;
        }
        if (clientChanged) {
          yield* Effect.tryPromise({
            try: () =>
              writeTextAtomically(targetClientPath, `${encodePrettyJson(targetClientObj)}\n`),
            catch: (cause) =>
              new MigrationError({
                code: "internal_error",
                detail: `Failed to write merged client-settings.json: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          });
        }
      }
    }

    secondarySummaries.push({
      category: "settings",
      imported,
      overwritten,
      skipped,
      skippedByPolicy,
    });
  }

  // 2. Keybindings merge
  if (input.categories.keybindings) {
    const importedKbPath = NodePath.join(input.extractedDir, "config", "keybindings.json");
    const rawImported = yield* Effect.promise(() => readTextIfExists(importedKbPath));
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;

    if (rawImported !== null) {
      const importedEntries = Option.getOrElse(decodeLenientArray(rawImported), () => []);
      const validImported: KeybindingRule[] = [];
      for (const entry of importedEntries) {
        const ruleOpt = decodeKeybindingRuleOption(entry);
        if (Option.isNone(ruleOpt)) continue;
        if (compileResolvedKeybindingRule(ruleOpt.value) === null) continue;
        validImported.push(ruleOpt.value);
      }

      const targetRaw =
        (yield* Effect.promise(() => readTextIfExists(input.config.keybindingsConfigPath))) ?? "[]";
      const targetEntries = Option.getOrElse(decodeLenientArray(targetRaw), () => []);
      const validTarget: KeybindingRule[] = [];
      for (const entry of targetEntries) {
        const ruleOpt = decodeKeybindingRuleOption(entry);
        if (Option.isSome(ruleOpt)) validTarget.push(ruleOpt.value);
      }

      const targetCommands = new Set(validTarget.map((rule) => rule.command));
      const importedCommands = new Set(validImported.map((rule) => rule.command));
      let merged: KeybindingRule[];

      if (input.conflictStrategy === "overwrite") {
        merged = validTarget.filter((rule) => !importedCommands.has(rule.command));
        for (const rule of validImported) {
          if (targetCommands.has(rule.command)) overwritten += 1;
          else imported += 1;
          merged.push(rule);
        }
      } else {
        merged = [...validTarget];
        for (const rule of validImported) {
          if (targetCommands.has(rule.command)) {
            skipped += 1;
            continue;
          }
          imported += 1;
          merged.push(rule);
        }
      }

      if (merged.length > MAX_KEYBINDINGS_COUNT) {
        merged = merged.slice(0, MAX_KEYBINDINGS_COUNT);
      }

      if (imported > 0 || overwritten > 0) {
        yield* Effect.tryPromise({
          try: () =>
            writeTextAtomically(
              input.config.keybindingsConfigPath,
              `${encodePrettyJson(merged)}\n`,
            ),
          catch: (cause) =>
            new MigrationError({
              code: "internal_error",
              detail: `Failed to write merged keybindings.json: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        });

        if (Option.isSome(input.keybindingsOpt)) {
          yield* input.keybindingsOpt.value.revalidate.pipe(Effect.ignore);
        }
      }
    }

    secondarySummaries.push({
      category: "keybindings",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 3. Themes merge
  if (input.categories.themes) {
    const importedThemesDir = NodePath.join(input.extractedDir, "config", "themes");
    const targetThemesDir = input.config.environmentThemesDir;
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;

    const entries = yield* Effect.promise(() =>
      NodeFSP.readdir(importedThemesDir).catch(() => [] as string[]),
    );
    const entrySet = new Set(entries);
    for (const fileName of entries) {
      if (!fileName.endsWith(".json")) continue;
      const themeId = fileName.slice(0, -".json".length);
      if (!isEnvironmentThemeId(themeId)) continue;
      const srcJson = NodePath.join(importedThemesDir, fileName);
      const dstJson = NodePath.join(targetThemesDir, fileName);
      if (!isInsideRoot(importedThemesDir, srcJson) || !isInsideRoot(targetThemesDir, dstJson)) {
        continue;
      }
      const exists = yield* Effect.promise(() => pathExists(dstJson));
      if (exists && input.conflictStrategy === "skip") {
        skipped += 1;
        continue;
      }
      yield* Effect.tryPromise({
        try: async () => {
          await NodeFSP.mkdir(targetThemesDir, { recursive: true });
          const rawJson = await NodeFSP.readFile(srcJson, "utf8");
          await writeTextAtomically(dstJson, rawJson);
          // Copy or replace associated background image safely.
          for (const ext of THEME_BACKGROUND_EXTENSIONS) {
            const bgName = `${themeId}.${ext}`;
            const dstBg = NodePath.join(targetThemesDir, bgName);
            if (!isInsideRoot(targetThemesDir, dstBg)) continue;
            if (entrySet.has(bgName)) {
              const srcBg = NodePath.join(importedThemesDir, bgName);
              const stat = await NodeFSP.lstat(srcBg).catch(() => null);
              if (stat !== null && !stat.isSymbolicLink() && stat.isFile()) {
                await NodeFSP.copyFile(srcBg, dstBg);
              }
            } else if (exists) {
              await NodeFSP.rm(dstBg, { force: true }).catch(() => undefined);
            }
          }
        },
        catch: (cause) =>
          new MigrationError({
            code: "internal_error",
            detail: `Failed to merge theme '${themeId}': ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      });
      if (exists) overwritten += 1;
      else imported += 1;
    }

    secondarySummaries.push({
      category: "themes",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 4. Skills & Plugins merge
  if (input.categories.skillsAndPlugins) {
    const importedPluginsRoot = NodePath.join(input.extractedDir, "plugins");
    const targetPluginsRoot = NodePath.join(input.config.stateDir, "plugins");
    const importedSkillsRoot = NodePath.join(importedPluginsRoot, "skills");
    const targetSkillsRoot = NodePath.join(targetPluginsRoot, "skills");
    const importedPackagesRoot = NodePath.join(importedPluginsRoot, "packages");
    const targetPackagesRoot = NodePath.join(targetPluginsRoot, "packages");
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;

    // 4a. Personal skills
    const skillSlugs = yield* Effect.promise(() =>
      NodeFSP.readdir(importedSkillsRoot).catch(() => [] as string[]),
    );
    for (const slug of skillSlugs) {
      if (!SKILL_SLUG_PATTERN.test(slug)) continue;
      const srcDir = NodePath.join(importedSkillsRoot, slug);
      const dstDir = NodePath.join(targetSkillsRoot, slug);
      if (!isInsideRoot(importedSkillsRoot, srcDir) || !isInsideRoot(targetSkillsRoot, dstDir)) {
        continue;
      }
      const stat = yield* Effect.promise(() => NodeFSP.lstat(srcDir).catch(() => null));
      if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) continue;
      const exists = yield* Effect.promise(() => pathExists(dstDir));
      if (exists && input.conflictStrategy === "skip") {
        skipped += 1;
        continue;
      }
      yield* Effect.tryPromise({
        try: async () => {
          if (exists) {
            await NodeFSP.rm(dstDir, { recursive: true, force: true });
          }
          await copyTreeNoSymlinks(srcDir, dstDir);
        },
        catch: (cause) =>
          new MigrationError({
            code: "internal_error",
            detail: `Failed to merge skill '${slug}': ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      });
      if (exists) overwritten += 1;
      else imported += 1;
    }

    // 4b. Plugin registry & packages
    const importedRegRaw = yield* Effect.promise(() =>
      readTextIfExists(NodePath.join(importedPluginsRoot, "registry.json")),
    );
    if (importedRegRaw !== null) {
      const rewrittenRegRaw = rewritePluginRegistryJsonPaths(
        importedRegRaw,
        input.mappings,
        input.targetPlatform,
      );
      const importedReg = Option.getOrUndefined(decodeLenientRecord(rewrittenRegRaw));
      const targetRegPath = NodePath.join(targetPluginsRoot, "registry.json");
      const targetRegRaw = yield* Effect.promise(() => readTextIfExists(targetRegPath));
      const targetReg = Option.getOrUndefined(decodeLenientRecord(targetRegRaw ?? "{}")) ?? {};

      const targetPackages = new Map<string, Record<string, unknown>>();
      if (Array.isArray(targetReg.packages)) {
        for (const pkg of targetReg.packages) {
          if (isPlainRecord(pkg) && typeof pkg.id === "string") {
            targetPackages.set(pkg.id, pkg);
          }
        }
      }

      if (Array.isArray(importedReg?.packages)) {
        for (const pkg of importedReg.packages) {
          if (
            !isPlainRecord(pkg) ||
            typeof pkg.id !== "string" ||
            !PLUGIN_ID_PATTERN.test(pkg.id)
          ) {
            continue;
          }
          const exists = targetPackages.has(pkg.id);
          if (exists && input.conflictStrategy === "skip") {
            skipped += 1;
            continue;
          }
          const srcPkgDir = NodePath.join(importedPackagesRoot, pkg.id);
          const dstPkgDir = NodePath.join(targetPackagesRoot, pkg.id);
          if (
            (yield* Effect.promise(() => pathExists(srcPkgDir))) &&
            isInsideRoot(importedPackagesRoot, srcPkgDir) &&
            isInsideRoot(targetPackagesRoot, dstPkgDir)
          ) {
            yield* Effect.tryPromise({
              try: async () => {
                if (exists) {
                  await NodeFSP.rm(dstPkgDir, { recursive: true, force: true });
                }
                await copyTreeNoSymlinks(srcPkgDir, dstPkgDir);
              },
              catch: (cause) =>
                new MigrationError({
                  code: "internal_error",
                  detail: `Failed to merge plugin package '${pkg.id}': ${cause instanceof Error ? cause.message : String(cause)}`,
                }),
            });
          }
          targetPackages.set(pkg.id, pkg);
          if (exists) overwritten += 1;
          else imported += 1;
        }
      }

      const mergeStringSet = (a: unknown, b: unknown) => [
        ...new Set([
          ...(Array.isArray(a) ? a.filter((v): v is string => typeof v === "string") : []),
          ...(Array.isArray(b) ? b.filter((v): v is string => typeof v === "string") : []),
        ]),
      ];

      const mergedRegistry: Record<string, unknown> = {
        version: 1,
        packages: [...targetPackages.values()],
        disabledPersonalSkills: mergeStringSet(
          targetReg.disabledPersonalSkills,
          importedReg?.disabledPersonalSkills,
        ),
        disabledBundledSkills: mergeStringSet(
          targetReg.disabledBundledSkills,
          importedReg?.disabledBundledSkills,
        ),
        ...(targetReg.skillGroups !== undefined ? { skillGroups: targetReg.skillGroups } : {}),
      };

      yield* Effect.tryPromise({
        try: () => writeTextAtomically(targetRegPath, `${encodePrettyJson(mergedRegistry)}\n`),
        catch: (cause) =>
          new MigrationError({
            code: "internal_error",
            detail: `Failed to write merged plugins/registry.json: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      });
    }

    if (Option.isSome(input.pluginManagerOpt) && input.pluginManagerOpt.value.resyncFromDisk) {
      yield* input.pluginManagerOpt.value.resyncFromDisk();
    } else if (imported > 0 || overwritten > 0) {
      // Offline CLI merge: schedule idempotent personal skill re-projection for next server boot.
      yield* Effect.promise(() =>
        writeTextAtomically(
          NodePath.join(input.config.stateDir, POST_BOOT_MARKER_FILE),
          `${encodePrettyJson({ version: 1, appliedAt: timestamp, backupDir })}\n`,
        ).catch(() => undefined),
      );
    }

    secondarySummaries.push({
      category: "skillsAndPlugins",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 5. MCP Connectors merge
  if (input.categories.mcpConnectors) {
    const importedConnPath = NodePath.join(input.extractedDir, "plugins", "connectors.json");
    const targetConnPath = NodePath.join(input.config.stateDir, "plugins", "connectors.json");
    const rawImported = yield* Effect.promise(() => readTextIfExists(importedConnPath));
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;

    if (rawImported !== null) {
      const pathRewritten = rewriteConnectorsJsonPaths(
        rawImported,
        input.mappings,
        input.targetPlatform,
      );
      const preparedJson = input.includeCredentials
        ? pathRewritten
        : stripConnectorLiteralSecretsFromJson(pathRewritten);
      const importedDoc = Option.getOrUndefined(decodeLenientRecord(preparedJson));
      const targetRaw = yield* Effect.promise(() => readTextIfExists(targetConnPath));
      const targetDoc = Option.getOrUndefined(decodeLenientRecord(targetRaw ?? "{}")) ?? {};

      const mergedById = new Map<string, Record<string, unknown>>();
      if (Array.isArray(targetDoc.connectors)) {
        for (const conn of targetDoc.connectors) {
          if (isPlainRecord(conn) && typeof conn.id === "string") {
            mergedById.set(conn.id, conn);
          }
        }
      }

      const appliedConnectorIds = new Set<string>();
      if (Array.isArray(importedDoc?.connectors)) {
        for (const conn of importedDoc.connectors) {
          if (
            !isPlainRecord(conn) ||
            typeof conn.id !== "string" ||
            !MCP_CONNECTOR_ID_PATTERN.test(conn.id)
          ) {
            continue;
          }
          const exists = mergedById.has(conn.id);
          if (exists && input.conflictStrategy === "skip") {
            skipped += 1;
            continue;
          }
          mergedById.set(conn.id, conn);
          appliedConnectorIds.add(conn.id);
          if (exists) overwritten += 1;
          else imported += 1;
        }
      }

      yield* Effect.tryPromise({
        try: () =>
          writeTextAtomically(
            targetConnPath,
            `${encodePrettyJson({ version: 1, connectors: [...mergedById.values()] })}\n`,
          ),
        catch: (cause) =>
          new MigrationError({
            code: "internal_error",
            detail: `Failed to write merged plugins/connectors.json: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      });

      if (
        input.includeCredentials &&
        input.decryptedSecrets !== undefined &&
        appliedConnectorIds.size > 0
      ) {
        const encodedIds = [...appliedConnectorIds].map((id) =>
          Buffer.from(id, "utf8").toString("base64url"),
        );
        yield* writePortableSecretFiles({
          secretsDir: input.config.secretsDir,
          files: input.decryptedSecrets.secretFiles,
          overwriteExisting: input.conflictStrategy === "overwrite",
          filter: (name) => {
            if (!isMcpConnectorSecretName(name)) return false;
            return encodedIds.some(
              (encId) =>
                name.startsWith(`mcp-hub-${encId}-bearer-`) ||
                name.startsWith(`mcp-hub-${encId}-header-`) ||
                name.startsWith(`mcp-hub-${encId}-env-`) ||
                name === `mcp-connector-oauth-${encId}` ||
                name === `mcp-connector-oauth-dcr-${encId}`,
            );
          },
        });
      }

      if (Option.isSome(input.mcpHubOpt) && input.mcpHubOpt.value.reloadFromDisk) {
        yield* input.mcpHubOpt.value.reloadFromDisk();
      }
    }

    secondarySummaries.push({
      category: "mcpConnectors",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 6. Projects merge (part 1 of projectsAndThreads — establishes projectIdMap before bots & threads)
  let projectIdMap: ReadonlyMap<string, string> = new Map();
  if (includeProjectsAndThreads) {
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;
    if (hasImportedDb && Option.isSome(input.sqlOpt)) {
      const mergedProjects = yield* mergeProjectsIntoLiveDatabase({
        preparedStagedDbPath: importedDbPath,
        sql: input.sqlOpt.value,
        applicationEventsOpt: input.applicationEventsOpt,
        conflictStrategy: input.conflictStrategy,
        targetPlatform: input.targetPlatform,
        explicitMappedTargetRoots: input.explicitMappedTargetRoots,
      });
      projectIdMap = mergedProjects.projectIdMap;
      imported = mergedProjects.imported;
      overwritten = mergedProjects.overwritten;
      skipped = mergedProjects.skipped;
      committedEvents.push(...mergedProjects.committedEvents);
    }
    primarySummaries.push({
      category: "projects",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 7. Bots (persona, memory, channels) merge
  const allBotIdMap = new Map<string, string>();
  const newBotPrimaryThreadTargets = new Map<string, string>();
  if (input.categories.bots) {
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;

    if (hasImportedDb && Option.isSome(input.botStoreOpt)) {
      const botStore = input.botStoreOpt.value;
      const snapshot = yield* readExportedBotsSnapshot(importedDbPath);
      const existingBots = yield* botStore
        .list({ includeArchived: true })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRecord>));
      const existingBySlug = new Map(existingBots.map((bot) => [String(bot.slug), bot] as const));
      const existingIds = new Set(existingBots.map((bot) => String(bot.id)));

      const importedBotsDir = NodePath.join(input.extractedDir, "bots");
      const targetBotsDir = NodePath.join(input.config.stateDir, "bots");
      const appliedBotIdMap = new Map<string, BotId>();
      let mergedAnyChannel = false;

      for (const row of snapshot.bots) {
        const existing = existingBySlug.get(row.slug);
        if (existing !== undefined) {
          allBotIdMap.set(row.bot_id, String(existing.id));
        }
        if (existing !== undefined && input.conflictStrategy === "skip") {
          skipped += 1;
          continue;
        }

        let targetBotId: BotId;
        if (existing !== undefined) {
          targetBotId = existing.id;
        } else if (existingIds.has(row.bot_id) || !isSafeBotPathSegment(row.bot_id)) {
          targetBotId = BotId.make(
            `bot_${NodeCrypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
          );
        } else {
          targetBotId = BotId.make(row.bot_id);
        }
        existingIds.add(String(targetBotId));
        appliedBotIdMap.set(row.bot_id, targetBotId);
        allBotIdMap.set(row.bot_id, String(targetBotId));

        const decodedRuntimeMode = Option.getOrElse(
          decodeRuntimeMode(row.runtime_mode),
          () => "approval-required" as const,
        );
        const clampedRuntimeMode = clampRuntimeModeValue(decodedRuntimeMode, maxRuntimeMode);
        if (clampedRuntimeMode !== decodedRuntimeMode) {
          warnings.push(
            `Clamped bot '${row.name}' runtimeMode from '${decodedRuntimeMode}' to '${clampedRuntimeMode}'.`,
          );
        }

        // Preserve target's own workspace/thread bindings when overwriting.
        // For new bots, bind mapped project IDs only when projectsAndThreads is also imported;
        // otherwise keep null so opening them auto-provisions a fresh local isolated workspace without dangling IDs.
        const mappedHomeProjectId =
          includeProjectsAndThreads && row.home_project_id !== null
            ? (projectIdMap.get(row.home_project_id) ?? null)
            : null;
        const mappedManagedWorkspaceProjectId =
          includeProjectsAndThreads && row.managed_workspace_project_id !== null
            ? (projectIdMap.get(row.managed_workspace_project_id) ?? null)
            : null;
        if (existing === undefined && includeProjectsAndThreads && row.primary_thread_id !== null) {
          newBotPrimaryThreadTargets.set(String(targetBotId), row.primary_thread_id);
        }

        const record: BotRecord = {
          id: targetBotId,
          slug: BotSlug.make(row.slug),
          name: row.name,
          description: row.description,
          avatar: {
            shape: Option.getOrElse(
              decodeAvatarShape(row.avatar_shape),
              () => DEFAULT_BOT_AVATAR.shape,
            ),
            tone: Option.getOrElse(
              decodeAvatarTone(row.avatar_tone),
              () => DEFAULT_BOT_AVATAR.tone,
            ),
          },
          status: Option.getOrElse(decodeBotStatus(row.status), () => "active" as const),
          homeProjectId:
            existing?.homeProjectId ??
            (mappedHomeProjectId !== null ? ProjectId.make(mappedHomeProjectId) : null),
          managedWorkspaceProjectId:
            existing?.managedWorkspaceProjectId ??
            (mappedManagedWorkspaceProjectId !== null
              ? ProjectId.make(mappedManagedWorkspaceProjectId)
              : null),
          primaryThreadId: existing?.primaryThreadId ?? null,
          lastReadAt: existing?.lastReadAt ?? null,
          modelSelection:
            row.model_selection_json === null
              ? null
              : Option.getOrElse(decodeModelSelectionJson(row.model_selection_json), () => null),
          runtimeMode: clampedRuntimeMode,
          interactionMode: Option.getOrElse(
            decodeInteractionMode(row.interaction_mode),
            () => "default" as const,
          ),
          connectorPolicy: Option.getOrElse(
            decodeConnectorPolicyJson(row.connector_policy_json),
            () => DEFAULT_BOT_CONNECTOR_POLICY,
          ),
          toolkitPolicy: Option.getOrElse(
            decodeToolkitPolicyJson(row.toolkit_policy_json),
            () => DEFAULT_BOT_TOOLKIT_POLICY,
          ),
          isolateNativeMcp: row.isolate_native_mcp !== 0,
          autoMemory: row.auto_memory !== 0,
          browserProfileId: row.browser_profile_id,
          createdAt: existing?.createdAt ?? IsoDateTime.make(row.created_at),
          updatedAt: IsoDateTime.make(row.updated_at),
        };

        yield* botStore.upsert(record).pipe(
          Effect.mapError(
            (cause) =>
              new MigrationError({
                code: "internal_error",
                detail: `Failed to merge bot '${row.slug}': ${cause.message}`,
              }),
          ),
        );

        // Merge SOUL.md and sharded memory markdown files on disk, then sync disk -> SQLite/FTS5 index.
        if (isSafeBotPathSegment(row.bot_id) && isSafeBotPathSegment(String(targetBotId))) {
          const srcSoul = NodePath.join(importedBotsDir, row.bot_id, "SOUL.md");
          const dstSoul = NodePath.join(targetBotsDir, String(targetBotId), "SOUL.md");
          yield* Effect.promise(async () => {
            const soulContent = await readTextIfExists(srcSoul);
            if (soulContent !== null) {
              if (input.conflictStrategy === "overwrite" || !(await pathExists(dstSoul))) {
                await writeTextAtomically(dstSoul, soulContent);
              }
            }

            // Agent memory: profile.md + log/*.md
            const srcAgentMemDir = NodePath.join(importedBotsDir, row.bot_id, "memory");
            const dstAgentMemDir = NodePath.join(targetBotsDir, String(targetBotId), "memory");
            await mergeBotMemoryMarkdownFile({
              sourcePath: NodePath.join(srcAgentMemDir, "profile.md"),
              targetPath: NodePath.join(dstAgentMemDir, "profile.md"),
              ownerBotId: targetBotId,
              scope: "agent",
              tier: "profile",
              strategy: input.conflictStrategy,
            });
            const agentLogs = await NodeFSP.readdir(NodePath.join(srcAgentMemDir, "log")).catch(
              () => [] as string[],
            );
            for (const logFile of agentLogs) {
              if (!logFile.endsWith(".md")) continue;
              await mergeBotMemoryMarkdownFile({
                sourcePath: NodePath.join(srcAgentMemDir, "log", logFile),
                targetPath: NodePath.join(dstAgentMemDir, "log", logFile),
                ownerBotId: targetBotId,
                scope: "agent",
                tier: "log",
                strategy: input.conflictStrategy,
              });
            }

            // User memory shard: user-memory/by-agent/<botId>/{profile.md, log/*.md}
            const srcUserMemDir = NodePath.join(
              importedBotsDir,
              "user-memory",
              "by-agent",
              row.bot_id,
            );
            const dstUserMemDir = NodePath.join(
              targetBotsDir,
              "user-memory",
              "by-agent",
              String(targetBotId),
            );
            await mergeBotMemoryMarkdownFile({
              sourcePath: NodePath.join(srcUserMemDir, "profile.md"),
              targetPath: NodePath.join(dstUserMemDir, "profile.md"),
              ownerBotId: targetBotId,
              scope: "user",
              tier: "profile",
              strategy: input.conflictStrategy,
            });
            const userLogs = await NodeFSP.readdir(NodePath.join(srcUserMemDir, "log")).catch(
              () => [] as string[],
            );
            for (const logFile of userLogs) {
              if (!logFile.endsWith(".md")) continue;
              await mergeBotMemoryMarkdownFile({
                sourcePath: NodePath.join(srcUserMemDir, "log", logFile),
                targetPath: NodePath.join(dstUserMemDir, "log", logFile),
                ownerBotId: targetBotId,
                scope: "user",
                tier: "log",
                strategy: input.conflictStrategy,
              });
            }
          });

          if (Option.isSome(input.botMemoryOpt) && input.botMemoryOpt.value.syncBotFromDisk) {
            yield* input.botMemoryOpt.value.syncBotFromDisk(targetBotId).pipe(
              Effect.catch((cause) =>
                Effect.sync(() => {
                  warnings.push(
                    `Merged memory files for bot '${row.name}', index sync warning: ${cause.message}`,
                  );
                }),
              ),
            );
          }
        }

        if (existing !== undefined) overwritten += 1;
        else imported += 1;
      }

      // Merge bot_notification_channels for imported/overwritten bots (disabled by default!).
      if (Option.isSome(input.sqlOpt) && snapshot.channels.length > 0 && appliedBotIdMap.size > 0) {
        const sql = input.sqlOpt.value;
        const secretByName = new Map(
          (input.decryptedSecrets?.secretFiles ?? [])
            .filter((file) => isBotChannelSecretName(file.name))
            .map((file) => [file.name, file] as const),
        );
        const remappedSecrets: Array<{ readonly name: string; readonly base64: string }> = [];

        for (const ch of snapshot.channels) {
          const targetBotId = appliedBotIdMap.get(ch.bot_id);
          if (targetBotId === undefined) continue;
          const existingChannel = yield* sql<{
            readonly channel_id: string;
            readonly bot_id: string;
          }>`
            SELECT channel_id, bot_id FROM bot_notification_channels WHERE channel_id = ${ch.channel_id}
          `.pipe(Effect.orElseSucceed(() => []));
          const sameBotConflict = existingChannel.some((r) => r.bot_id === String(targetBotId));
          if (sameBotConflict && input.conflictStrategy === "skip") {
            continue;
          }
          const targetChannelId =
            existingChannel.length > 0 && !sameBotConflict
              ? `chan_${NodeCrypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
              : ch.channel_id;
          const enabled = input.keepTasksAndChannelsEnabled ? ch.enabled : 0;
          const endpointUrl = ch.endpoint_url.startsWith(BOT_CHANNEL_PREVIEW_PREFIX)
            ? ch.endpoint_url
            : `${BOT_CHANNEL_PREVIEW_PREFIX}redacted`;
          const secretToken = input.includeCredentials ? ch.secret_token : null;
          const hasAppToken = input.includeCredentials ? ch.has_app_token : 0;

          const upsertChannelResult = yield* sql`
            INSERT INTO bot_notification_channels (
              channel_id, bot_id, name, kind, mode, endpoint_url, app_id, chat_id,
              secret_token, has_app_token, allowed_sender_ids_json, events_json,
              enabled, created_at, updated_at
            ) VALUES (
              ${targetChannelId}, ${String(targetBotId)}, ${ch.name}, ${ch.kind}, ${ch.mode},
              ${endpointUrl}, ${ch.app_id}, ${ch.chat_id}, ${secretToken}, ${hasAppToken},
              ${ch.allowed_sender_ids_json}, ${ch.events_json}, ${enabled},
              ${ch.created_at}, ${ch.updated_at}
            )
            ON CONFLICT(channel_id) DO UPDATE SET
              name = excluded.name,
              kind = excluded.kind,
              mode = excluded.mode,
              endpoint_url = excluded.endpoint_url,
              app_id = excluded.app_id,
              chat_id = excluded.chat_id,
              secret_token = excluded.secret_token,
              has_app_token = excluded.has_app_token,
              allowed_sender_ids_json = excluded.allowed_sender_ids_json,
              events_json = excluded.events_json,
              enabled = excluded.enabled,
              updated_at = excluded.updated_at
          `.pipe(Effect.result);

          if (upsertChannelResult._tag === "Failure") {
            warnings.push(
              `Skipped bot notification channel '${ch.name}': ${String(upsertChannelResult.failure)}`,
            );
            continue;
          }

          if (input.includeCredentials) {
            const sourceSecret = secretByName.get(botChannelSecretName(ch.channel_id));
            if (sourceSecret !== undefined) {
              remappedSecrets.push({
                name: botChannelSecretName(targetChannelId),
                base64: sourceSecret.base64,
              });
            }
          }
          mergedAnyChannel = true;
        }

        if (remappedSecrets.length > 0) {
          yield* writePortableSecretFiles({
            secretsDir: input.config.secretsDir,
            files: remappedSecrets,
            overwriteExisting: input.conflictStrategy === "overwrite",
          });
        }
        if (mergedAnyChannel && Option.isSome(input.botNotificationOpt)) {
          yield* input.botNotificationOpt.value.notifyChannelsChanged();
        }
      }

      if ((imported > 0 || overwritten > 0) && Option.isSome(input.botServiceOpt)) {
        yield* input.botServiceOpt.value.notifyChanged();
      }
    }

    secondarySummaries.push({
      category: "bots",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 8. Threads, attachments & managed workspaces merge (part 2 of projectsAndThreads)
  if (includeProjectsAndThreads) {
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;
    if (hasImportedDb && Option.isSome(input.sqlOpt)) {
      const mergedThreads = yield* mergeThreadsIntoLiveDatabase({
        preparedStagedDbPath: importedDbPath,
        sql: input.sqlOpt.value,
        applicationEventsOpt: input.applicationEventsOpt,
        projectIdMap,
        allBotIdMap,
        newBotPrimaryThreadTargets,
        conflictStrategy: input.conflictStrategy,
      });
      imported = mergedThreads.imported;
      overwritten = mergedThreads.overwritten;
      skipped = mergedThreads.skipped;
      warnings.push(...mergedThreads.warnings);
      committedEvents.push(...mergedThreads.committedEvents);
    }

    // Merge attachments and managed workspaces on disk BEFORE publishing live events so clients
    // opening newly imported threads immediately find every attachment and workspace file on disk.
    yield* Effect.tryPromise({
      try: async () => {
        await mergeFileTreeWithBackup({
          sourceDir: NodePath.join(input.extractedDir, "attachments"),
          targetDir: input.config.attachmentsDir,
          backupTargetDir: NodePath.join(backupDir, "attachments"),
          conflictStrategy: input.conflictStrategy,
        });
        await mergeFileTreeWithBackup({
          sourceDir: NodePath.join(input.extractedDir, "workspaces", "projects"),
          targetDir: NodePath.join(input.config.baseDir, "projects"),
          backupTargetDir: NodePath.join(backupDir, "workspaces", "projects"),
          conflictStrategy: input.conflictStrategy,
          excludeRelative: isAnyworkTmpRelative,
        });
        await mergeFileTreeWithBackup({
          sourceDir: NodePath.join(input.extractedDir, "workspaces", "scratch"),
          targetDir: NodePath.join(input.config.baseDir, "scratch"),
          backupTargetDir: NodePath.join(backupDir, "workspaces", "scratch"),
          conflictStrategy: input.conflictStrategy,
          excludeRelative: isAnyworkTmpRelative,
        });
        await mergeFileTreeWithBackup({
          sourceDir: NodePath.join(input.extractedDir, "bots", "workspaces"),
          targetDir: NodePath.join(input.config.stateDir, "bots", "workspaces"),
          backupTargetDir: NodePath.join(backupDir, "bots", "workspaces"),
          conflictStrategy: input.conflictStrategy,
          excludeRelative: isAnyworkTmpRelative,
        });
      },
      catch: (cause) =>
        new MigrationError({
          code: "internal_error",
          detail: `Failed to merge attachments or managed workspaces: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });

    primarySummaries.push({
      category: "threads",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 9. Scheduled tasks merge
  if (includeScheduledTasks) {
    let imported = 0;
    let overwritten = 0;
    let skipped = 0;
    if (hasImportedDb && Option.isSome(input.sqlOpt)) {
      const mergedTasks = yield* mergeScheduledTasksIntoLiveDatabase({
        preparedStagedDbPath: importedDbPath,
        sql: input.sqlOpt.value,
        projectIdMap,
        allBotIdMap,
        conflictStrategy: input.conflictStrategy,
      });
      imported = mergedTasks.imported;
      overwritten = mergedTasks.overwritten;
      skipped = mergedTasks.skipped;
      warnings.push(...mergedTasks.warnings);
      if (
        (imported > 0 || overwritten > 0) &&
        Option.isSome(input.scheduledTaskServiceOpt) &&
        input.scheduledTaskServiceOpt.value.notifyChanged
      ) {
        yield* input.scheduledTaskServiceOpt.value.notifyChanged();
      }
    }
    primarySummaries.push({
      category: "scheduledTasks",
      imported,
      overwritten,
      skipped,
      skippedByPolicy: [],
    });
  }

  // 10. Publish committed project & thread events to all connected WebSocket clients.
  if (committedEvents.length > 0 && Option.isSome(input.applicationEventsOpt)) {
    yield* input.applicationEventsOpt.value.publishCommitted(committedEvents);
  }

  return {
    backupDir,
    mergeSummary: [...primarySummaries, ...secondarySummaries],
    warnings,
  };
});
