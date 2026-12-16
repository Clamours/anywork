// @effect-diagnostics nodeBuiltinImport:off -- Archive assembly, fsync backup/rollback, and disk space checks require Node fs/crypto/stream APIs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import {
  DATA_MIGRATION_DOWNLOAD_ROUTE_PREFIX,
  DATA_MIGRATION_FILE_EXTENSION,
  DATA_MIGRATION_SCHEMA_VERSION,
  DATA_MIGRATION_UPLOAD_CHUNK_BYTES,
  DATA_MIGRATION_UPLOAD_ROUTE_PREFIX,
  DEFAULT_MIGRATION_MERGE_CATEGORIES,
  MigrationError,
  ProjectId,
  type MigrationCreateExportInput,
  type MigrationCreateExportResult,
  type MigrationEstimateInput,
  type MigrationEstimateResult,
  type MigrationExecuteImportInput,
  type MigrationExecuteImportResult,
  type MigrationInitUploadInput,
  type MigrationInitUploadResult,
  type MigrationManifest,
  type MigrationManifestRepository,
  type MigrationMissingRepository,
  type MigrationPathMapping,
  type MigrationPreflightInput,
  type MigrationPreflightReport,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../package.json" with { type: "json" };
import * as BotMemoryService from "../bots/BotMemoryService.ts";
import * as BotNotificationService from "../bots/BotNotificationService.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotStore from "../bots/BotStore.ts";
import { resolveHostCliCommand } from "../cli/invocation.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Keybindings from "../keybindings.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { CURRENT_DATABASE_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as McpHubService from "../plugins/McpHubService.ts";
import * as PluginManagerService from "../plugins/PluginManagerService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  DEFAULT_MAX_EXTRACT_BYTES,
  type MigrationArchiveSourceEntry,
  extractVerifiedMigrationArchive,
  inspectMigrationArchive,
  readArchiveEntryBytes,
  writeMigrationArchive,
} from "./MigrationArchive.ts";
import {
  buildPathRewriteMappings,
  createSanitizedExportSnapshot,
  inspectImportedDatabase,
  normalizeWorkspaceRootKey,
  readExportedWorkspaceMetadata,
  rewritePathPrefix,
} from "./MigrationDatabase.ts";
import { executeSelectiveMerge, inspectMergeConflicts } from "./MigrationMerge.ts";
import {
  type MigrationSecretFileRecord,
  type MigrationSecretsBundle,
  SECRETS_ARCHIVE_ENTRY_PATH,
  collectPortableSecretFiles,
  decryptMigrationSecretsBundle,
  encryptMigrationSecretsBundle,
  estimatePortableSecretFiles,
  sanitizeSettingsJsonForExport,
  stripConnectorLiteralSecretsFromJson,
} from "./MigrationSecrets.ts";

const EXPORT_TICKET_TTL_MS = 60 * 60 * 1000; // 1 hour
const UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MIN_UPLOAD_CHUNK_BYTES = 1024 * 1024; // 1 MiB
const MAX_UPLOAD_CHUNK_BYTES = 32 * 1024 * 1024; // 32 MiB
const POST_BOOT_MARKER_FILE = ".migration-post-boot.json";

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

interface DownloadTicket {
  readonly exportId: string;
  readonly token: string;
  readonly fileName: string;
  readonly filePath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly expiresAt: number;
}

interface UploadSession {
  readonly uploadId: string;
  readonly fileName: string;
  readonly totalBytes: number;
  readonly chunkBytes: number;
  readonly totalChunks: number;
  readonly sessionDir: string;
  readonly archivePath: string;
  readonly expiresAt: number;
  readonly receivedChunks: Set<number>;
  assembled: boolean;
  assemblingPromise: Promise<void> | null;
}

export interface MigrationDownloadFile {
  readonly filePath: string;
  readonly fileName: string;
  readonly bytes: number;
}

export interface ReceiveChunkResult {
  readonly ok: true;
  readonly receivedChunks: number;
  readonly totalChunks: number;
  readonly assembled: boolean;
}

export class DataMigrationService extends Context.Service<
  DataMigrationService,
  {
    readonly estimate: (
      input?: MigrationEstimateInput,
    ) => Effect.Effect<MigrationEstimateResult, MigrationError>;
    readonly createExport: (
      input: MigrationCreateExportInput,
    ) => Effect.Effect<MigrationCreateExportResult, MigrationError>;
    readonly exportToFile: (
      input: MigrationCreateExportInput & { readonly outputPath: string },
    ) => Effect.Effect<MigrationCreateExportResult, MigrationError>;
    readonly resolveDownloadTicket: (
      token: string,
    ) => Effect.Effect<Option.Option<MigrationDownloadFile>>;
    readonly initUpload: (
      input: MigrationInitUploadInput,
    ) => Effect.Effect<MigrationInitUploadResult, MigrationError>;
    readonly receiveUploadChunk: (input: {
      readonly uploadId: string;
      readonly chunkIndex: number;
      readonly bodyStream: Stream.Stream<Uint8Array, unknown>;
      readonly contentLength?: number;
    }) => Effect.Effect<ReceiveChunkResult, MigrationError>;
    readonly preflightImport: (
      input: MigrationPreflightInput,
    ) => Effect.Effect<MigrationPreflightReport, MigrationError>;
    readonly preflightArchiveFile: (input: {
      readonly archivePath: string;
      readonly passphrase?: string;
    }) => Effect.Effect<MigrationPreflightReport, MigrationError>;
    readonly executeImport: (
      input: MigrationExecuteImportInput,
    ) => Effect.Effect<MigrationExecuteImportResult, MigrationError>;
    readonly executeArchiveImport: (input: {
      readonly archivePath: string;
      readonly passphrase?: string;
      readonly includeCredentials?: boolean;
      readonly conflictStrategy?: "skip" | "overwrite";
      readonly categories?: MigrationExecuteImportInput["categories"];
      readonly pathMappings?: ReadonlyArray<MigrationPathMapping>;
      readonly keepTasksAndChannelsEnabled?: boolean;
    }) => Effect.Effect<MigrationExecuteImportResult, MigrationError>;
  }
>()("t3/migration/DataMigrationService") {}

async function pathExists(filePath: string): Promise<boolean> {
  return await NodeFSP.lstat(filePath)
    .then(() => true)
    .catch(() => false);
}

function splitPathDirAndBase(
  rawPath: string,
): { readonly dir: string; readonly base: string } | null {
  const trimmed = rawPath.replace(/[\\/]+$/, "");
  const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSep <= 0) return null;
  const dir = trimmed.slice(0, lastSep);
  const base = trimmed.slice(lastSep + 1);
  if (dir.length === 0 || base.length === 0) return null;
  return { dir, base };
}

/**
 * When source and target share the same AnyWork data-directory name (e.g. `.anywork`) under
 * different user home directories, suggests the corresponding local directory if it already
 * exists on disk.
 */
async function inferHomeReplacementDirectory(input: {
  readonly sourceWorkspaceRoot: string;
  readonly sourceBaseDir: string;
  readonly targetBaseDir: string;
  readonly targetPlatform: NodeJS.Platform;
}): Promise<string | null> {
  const sourceSplit = splitPathDirAndBase(input.sourceBaseDir);
  const targetSplit = splitPathDirAndBase(input.targetBaseDir);
  if (sourceSplit === null || targetSplit === null || sourceSplit.base !== targetSplit.base) {
    return null;
  }
  const sourceHome = sourceSplit.dir;
  const targetHome = targetSplit.dir;
  if (sourceHome === targetHome || sourceHome === "/" || targetHome === "/") {
    return null;
  }
  const sourceIsWin = sourceHome.includes("\\") || /^[a-zA-Z]:/.test(sourceHome);
  const normalizedSourceHome = sourceHome.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedRoot = input.sourceWorkspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const prefix = `${normalizedSourceHome}/`;
  const matches =
    sourceIsWin || input.targetPlatform === "win32"
      ? normalizedRoot.toLowerCase().startsWith(prefix.toLowerCase())
      : normalizedRoot.startsWith(prefix);
  if (!matches) return null;
  const remainder = normalizedRoot.slice(prefix.length);
  if (remainder.length === 0) return null;
  const candidate = NodePath.join(targetHome, ...remainder.split("/"));
  const stat = await NodeFSP.stat(candidate).catch(() => null);
  return stat !== null && stat.isDirectory() ? candidate : null;
}

async function collectFilesUnderDir(input: {
  readonly rootDir: string;
  readonly archivePrefix: string;
  readonly excludeRelative?: (relPosix: string) => boolean;
}): Promise<{
  readonly entries: ReadonlyArray<MigrationArchiveSourceEntry>;
  readonly bytes: number;
  readonly fileCount: number;
}> {
  const entries: MigrationArchiveSourceEntry[] = [];
  let bytes = 0;
  if (!(await pathExists(input.rootDir))) {
    return { entries, bytes: 0, fileCount: 0 };
  }
  const walk = async (curDir: string, relPrefix: string) => {
    const names = (await NodeFSP.readdir(curDir)).toSorted((a, b) => a.localeCompare(b));
    for (const name of names) {
      if (name === "." || name === "..") continue;
      const relPosix = relPrefix.length === 0 ? name : `${relPrefix}/${name}`;
      if (input.excludeRelative?.(relPosix)) continue;
      const fullPath = NodePath.join(curDir, name);
      const stat = await NodeFSP.lstat(fullPath).catch(() => null);
      if (stat === null || stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        await walk(fullPath, relPosix);
      } else if (stat.isFile()) {
        entries.push({
          kind: "file",
          archivePath: `${input.archivePrefix}/${relPosix}`,
          sourcePath: fullPath,
        });
        bytes += stat.size;
      }
    }
  };
  await walk(input.rootDir, "");
  return { entries, bytes, fileCount: entries.length };
}

async function measureDirectoryTree(
  rootDir: string,
  excludeRelative?: (relPosix: string) => boolean,
): Promise<{ readonly bytes: number; readonly itemCount: number }> {
  if (!(await pathExists(rootDir))) return { bytes: 0, itemCount: 0 };
  let bytes = 0;
  let itemCount = 0;
  const walk = async (curDir: string, relPrefix: string) => {
    const names = await NodeFSP.readdir(curDir).catch(() => [] as string[]);
    for (const name of names) {
      if (name === "." || name === "..") continue;
      const relPosix = relPrefix.length === 0 ? name : `${relPrefix}/${name}`;
      if (excludeRelative?.(relPosix)) continue;
      const fullPath = NodePath.join(curDir, name);
      const stat = await NodeFSP.lstat(fullPath).catch(() => null);
      if (stat === null || stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        await walk(fullPath, relPosix);
      } else if (stat.isFile()) {
        bytes += stat.size;
        itemCount += 1;
      }
    }
  };
  await walk(rootDir, "");
  return { bytes, itemCount };
}

async function measureFileSize(filePath: string): Promise<number> {
  const stat = await NodeFSP.lstat(filePath).catch(() => null);
  return stat !== null && !stat.isSymbolicLink() && stat.isFile() ? stat.size : 0;
}

async function queryAvailableDiskBytes(directory: string): Promise<number | null> {
  try {
    await NodeFSP.mkdir(directory, { recursive: true });
    const stats = await NodeFSP.statfs(directory);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

function isAnyworkTmpPath(relPosix: string): boolean {
  return (
    relPosix === ".anywork/tmp" ||
    relPosix.startsWith(".anywork/tmp/") ||
    relPosix.includes("/.anywork/tmp/") ||
    relPosix.endsWith("/.anywork/tmp")
  );
}

function isStaleAttachmentRelative(relPosix: string): boolean {
  return relPosix.endsWith(".part") || relPosix.startsWith("pending-");
}

function isBotArchivePathExcluded(relPosix: string, includeManagedWorkspaces: boolean): boolean {
  if (isAnyworkTmpPath(relPosix)) return true;
  if (relPosix === "workspaces" || relPosix.startsWith("workspaces/")) {
    return !includeManagedWorkspaces;
  }
  // Include <botId>/SOUL.md, <botId>/memory/**, user-memory/by-agent/**
  if (
    relPosix === "user-memory" ||
    relPosix === "user-memory/by-agent" ||
    relPosix.startsWith("user-memory/by-agent/")
  ) {
    return false;
  }
  const segments = relPosix.split("/");
  if (segments.length === 1) {
    // Allow walking bot directories (top-level dirs that aren't user-memory/workspaces)
    return false;
  }
  const second = segments[1];
  return second !== "SOUL.md" && second !== "memory";
}

function isInsideManagedDirs(workspaceRoot: string, baseDir: string, stateDir: string): boolean {
  const normalized = NodePath.resolve(workspaceRoot);
  const managedRoots = [
    NodePath.resolve(baseDir, "projects"),
    NodePath.resolve(baseDir, "scratch"),
    NodePath.resolve(stateDir, "bots", "workspaces"),
  ];
  return managedRoots.some(
    (root) =>
      normalized === root ||
      normalized.startsWith(root.endsWith(NodePath.sep) ? root : `${root}${NodePath.sep}`),
  );
}

function defaultExportFileName(nowIso: string): string {
  const stamp = nowIso.slice(0, 19).replace(/[:T]/g, "-");
  return `anywork-backup-${stamp}${DATA_MIGRATION_FILE_EXTENSION}`;
}

/**
 * Post-boot hook invoked during `serverRuntimeStartup.ts` after an offline CLI data import:
 * triggers idempotent personal skill re-projection when a post-boot marker is present.
 */
export const runPostBootMigrationTasks = Effect.fn("DataMigration.runPostBootMigrationTasks")(
  function* (input: {
    readonly config: Pick<ServerConfig.ServerConfig["Service"], "baseDir" | "stateDir">;
    readonly pluginManagerOpt: Option.Option<PluginManagerService.PluginManagerService["Service"]>;
  }) {
    const postBootPath = NodePath.join(input.config.stateDir, POST_BOOT_MARKER_FILE);
    const exists = yield* Effect.promise(() => pathExists(postBootPath));
    if (!exists) return;

    yield* Effect.promise(() => NodeFSP.rm(postBootPath, { force: true }).catch(() => undefined));
    if (Option.isSome(input.pluginManagerOpt) && input.pluginManagerOpt.value.resyncFromDisk) {
      yield* Effect.logInfo("Re-projecting migrated personal skills after data migration.");
      yield* input.pluginManagerOpt.value
        .resyncFromDisk()
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Post-migration skill re-projection failed.", { cause }),
          ),
        );
    }
  },
);

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const serverEnvironmentOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const repositoryIdentityOpt = yield* Effect.serviceOption(
    RepositoryIdentityResolver.RepositoryIdentityResolver,
  );
  const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const keybindingsOpt = yield* Effect.serviceOption(Keybindings.Keybindings);
  const pluginManagerOpt = yield* Effect.serviceOption(PluginManagerService.PluginManagerService);
  const mcpHubOpt = yield* Effect.serviceOption(McpHubService.McpHubService);
  const botStoreOpt = yield* Effect.serviceOption(BotStore.BotStore);
  const botServiceOpt = yield* Effect.serviceOption(BotService.BotService);
  const botMemoryOpt = yield* Effect.serviceOption(BotMemoryService.BotMemoryService);
  const botNotificationOpt = yield* Effect.serviceOption(
    BotNotificationService.BotNotificationService,
  );
  const scheduledTaskServiceOpt = yield* Effect.serviceOption(
    ScheduledTaskService.ScheduledTaskService,
  );
  const applicationEventsOpt = yield* Effect.serviceOption(
    OrchestrationEventStore.OrchestrationEventStore,
  );
  const sqlOpt = yield* Effect.serviceOption(SqlClient.SqlClient);

  const downloadTicketsRef = yield* Ref.make<ReadonlyMap<string, DownloadTicket>>(new Map());
  const uploadSessionsRef = yield* Ref.make<ReadonlyMap<string, UploadSession>>(new Map());

  const tmpRoot = path.join(config.stateDir, ".migration-tmp");
  const exportsTmpDir = path.join(tmpRoot, "exports");
  const uploadsTmpDir = path.join(tmpRoot, "uploads");
  const provideFs = Effect.provide(
    Layer.merge(Layer.succeed(FileSystem.FileSystem, fs), Layer.succeed(Path.Path, path)),
  );

  const sweepExpired = Effect.fn("DataMigrationService.sweepExpired")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const expiredTickets: DownloadTicket[] = [];
    yield* Ref.update(downloadTicketsRef, (map) => {
      const next = new Map(map);
      for (const [token, ticket] of next) {
        if (ticket.expiresAt <= now) {
          expiredTickets.push(ticket);
          next.delete(token);
        }
      }
      return next;
    });
    for (const ticket of expiredTickets) {
      yield* Effect.promise(() =>
        NodeFSP.rm(NodePath.dirname(ticket.filePath), { recursive: true, force: true }).catch(
          () => undefined,
        ),
      );
    }

    const expiredUploads: UploadSession[] = [];
    yield* Ref.update(uploadSessionsRef, (map) => {
      const next = new Map(map);
      for (const [id, session] of next) {
        if (session.expiresAt <= now) {
          expiredUploads.push(session);
          next.delete(id);
        }
      }
      return next;
    });
    for (const session of expiredUploads) {
      yield* Effect.promise(() =>
        NodeFSP.rm(session.sessionDir, { recursive: true, force: true }).catch(() => undefined),
      );
    }
  });

  const readEnvironmentId = Effect.fn("DataMigrationService.readEnvironmentId")(function* () {
    if (Option.isSome(serverEnvironmentOpt)) {
      return yield* serverEnvironmentOpt.value.getEnvironmentId;
    }
    const raw = yield* fs
      .readFileString(config.environmentIdPath)
      .pipe(Effect.orElseSucceed(() => ""));
    return raw.trim() || "offline-environment";
  });

  const estimate: DataMigrationService["Service"]["estimate"] = Effect.fn(
    "DataMigrationService.estimate",
  )(function* (input = {}) {
    const includeAttachments = input.includeAttachments ?? true;
    const includeManagedWorkspaces = input.includeManagedWorkspaces ?? true;
    const includeCredentials = input.includeCredentials ?? false;

    const [
      dbMainBytes,
      settingsBytes,
      keybindingsBytes,
      clientSettingsBytes,
      themesStats,
      pluginsStats,
      botsBaseStats,
      botWorkspacesStats,
      attachmentsStats,
      projectsStats,
      scratchStats,
      credentialsStats,
    ] = yield* Effect.all([
      Effect.promise(() => measureFileSize(config.dbPath)),
      Effect.promise(() => measureFileSize(config.settingsPath)),
      Effect.promise(() => measureFileSize(config.keybindingsConfigPath)),
      Effect.promise(() => measureFileSize(path.join(config.stateDir, "client-settings.json"))),
      Effect.promise(() => measureDirectoryTree(config.environmentThemesDir)),
      Effect.promise(() => measureDirectoryTree(path.join(config.stateDir, "plugins"))),
      Effect.promise(() =>
        measureDirectoryTree(path.join(config.stateDir, "bots"), (rel) =>
          isBotArchivePathExcluded(rel, false),
        ),
      ),
      Effect.promise(() =>
        measureDirectoryTree(path.join(config.stateDir, "bots", "workspaces"), isAnyworkTmpPath),
      ),
      Effect.promise(() => measureDirectoryTree(config.attachmentsDir, isStaleAttachmentRelative)),
      Effect.promise(() =>
        measureDirectoryTree(path.join(config.baseDir, "projects"), isAnyworkTmpPath),
      ),
      Effect.promise(() =>
        measureDirectoryTree(path.join(config.baseDir, "scratch"), isAnyworkTmpPath),
      ),
      estimatePortableSecretFiles(config.secretsDir),
    ]);

    const database = { bytes: dbMainBytes, itemCount: dbMainBytes > 0 ? 1 : 0 };
    const configFilesCount =
      (settingsBytes > 0 ? 1 : 0) +
      (keybindingsBytes > 0 ? 1 : 0) +
      (clientSettingsBytes > 0 ? 1 : 0) +
      themesStats.itemCount;
    const configEstimate = {
      bytes: settingsBytes + keybindingsBytes + clientSettingsBytes + themesStats.bytes,
      itemCount: configFilesCount,
    };
    const managedWorkspaces = {
      bytes: projectsStats.bytes + scratchStats.bytes + botWorkspacesStats.bytes,
      itemCount: projectsStats.itemCount + scratchStats.itemCount + botWorkspacesStats.itemCount,
    };

    const totalBytes =
      database.bytes +
      configEstimate.bytes +
      pluginsStats.bytes +
      botsBaseStats.bytes +
      (includeAttachments ? attachmentsStats.bytes : 0) +
      (includeManagedWorkspaces ? managedWorkspaces.bytes : 0) +
      (includeCredentials ? credentialsStats.bytes : 0);

    return {
      totalBytes,
      database,
      config: configEstimate,
      plugins: pluginsStats,
      bots: botsBaseStats,
      attachments: attachmentsStats,
      managedWorkspaces,
      credentials: credentialsStats,
    } satisfies MigrationEstimateResult;
  });

  const buildArchiveToPath = Effect.fn("DataMigrationService.buildArchiveToPath")(
    function* (input: {
      readonly options: MigrationCreateExportInput;
      readonly outputPath: string;
      readonly fileName: string;
      readonly exportId: string;
    }) {
      if (input.options.includeCredentials) {
        if (!input.options.passphrase || input.options.passphrase.length === 0) {
          return yield* new MigrationError({
            code: "passphrase_required",
            detail: "A passphrase is required when exporting with credentials.",
          });
        }
      }

      const workDir = path.join(tmpRoot, "build", input.exportId);
      const snapshotDbPath = path.join(workDir, "statev2.sqlite");

      return yield* Effect.gen(function* () {
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        const sourceEnvironmentId = yield* readEnvironmentId();
        const snapshot = yield* createSanitizedExportSnapshot({
          liveDbPath: config.dbPath,
          snapshotPath: snapshotDbPath,
          includeCredentials: input.options.includeCredentials,
        });

        const entries: MigrationArchiveSourceEntry[] = [];
        const inlineSettingsSecrets = new Map<string, Uint8Array>();

        // 1. Database
        const dbSize = yield* Effect.promise(() => measureFileSize(snapshotDbPath));
        entries.push({
          kind: "file",
          archivePath: "database/statev2.sqlite",
          sourcePath: snapshotDbPath,
        });

        // 2. Config files
        const rawSettings = yield* Effect.promise(() =>
          NodeFSP.readFile(config.settingsPath, "utf8").catch(() => null),
        );
        if (rawSettings !== null) {
          const sanitizedSettings = sanitizeSettingsJsonForExport({
            rawSettingsJson: rawSettings,
            includeCredentials: input.options.includeCredentials,
            inlineSecretsOut: inlineSettingsSecrets,
          });
          entries.push({
            kind: "buffer",
            archivePath: "config/settings.json",
            bytes: Buffer.from(sanitizedSettings, "utf8"),
          });
        }
        if (yield* Effect.promise(() => pathExists(config.keybindingsConfigPath))) {
          entries.push({
            kind: "file",
            archivePath: "config/keybindings.json",
            sourcePath: config.keybindingsConfigPath,
          });
        }
        const clientSettingsPath = path.join(config.stateDir, "client-settings.json");
        if (yield* Effect.promise(() => pathExists(clientSettingsPath))) {
          entries.push({
            kind: "file",
            archivePath: "config/client-settings.json",
            sourcePath: clientSettingsPath,
          });
        }
        const themesCollected = yield* Effect.promise(() =>
          collectFilesUnderDir({
            rootDir: config.environmentThemesDir,
            archivePrefix: "config/themes",
          }),
        );
        entries.push(...themesCollected.entries);

        // 3. Plugins (registry, connectors, skills, packages)
        const pluginsRoot = path.join(config.stateDir, "plugins");
        let pluginsBytes = 0;
        let pluginsFiles = 0;
        const registryPath = path.join(pluginsRoot, "registry.json");
        if (yield* Effect.promise(() => pathExists(registryPath))) {
          const sz = yield* Effect.promise(() => measureFileSize(registryPath));
          entries.push({
            kind: "file",
            archivePath: "plugins/registry.json",
            sourcePath: registryPath,
          });
          pluginsBytes += sz;
          pluginsFiles += 1;
        }
        const connectorsPath = path.join(pluginsRoot, "connectors.json");
        const rawConnectors = yield* Effect.promise(() =>
          NodeFSP.readFile(connectorsPath, "utf8").catch(() => null),
        );
        if (rawConnectors !== null) {
          const connectorJson = input.options.includeCredentials
            ? rawConnectors
            : stripConnectorLiteralSecretsFromJson(rawConnectors);
          const bytes = Buffer.from(connectorJson, "utf8");
          entries.push({
            kind: "buffer",
            archivePath: "plugins/connectors.json",
            bytes,
          });
          pluginsBytes += bytes.byteLength;
          pluginsFiles += 1;
        }
        const skillsCollected = yield* Effect.promise(() =>
          collectFilesUnderDir({
            rootDir: path.join(pluginsRoot, "skills"),
            archivePrefix: "plugins/skills",
          }),
        );
        const packagesCollected = yield* Effect.promise(() =>
          collectFilesUnderDir({
            rootDir: path.join(pluginsRoot, "packages"),
            archivePrefix: "plugins/packages",
          }),
        );
        entries.push(...skillsCollected.entries, ...packagesCollected.entries);
        pluginsBytes += skillsCollected.bytes + packagesCollected.bytes;
        pluginsFiles += skillsCollected.fileCount + packagesCollected.fileCount;

        // 4. Bots (SOUL.md, memory/, user-memory/by-agent/, optional workspaces/)
        const botsCollected = yield* Effect.promise(() =>
          collectFilesUnderDir({
            rootDir: path.join(config.stateDir, "bots"),
            archivePrefix: "bots",
            excludeRelative: (rel) =>
              isBotArchivePathExcluded(rel, input.options.includeManagedWorkspaces),
          }),
        );
        entries.push(...botsCollected.entries);

        // 5. Optional attachments
        let attachmentsBytes = 0;
        let attachmentsFiles = 0;
        if (input.options.includeAttachments) {
          const attachmentsCollected = yield* Effect.promise(() =>
            collectFilesUnderDir({
              rootDir: config.attachmentsDir,
              archivePrefix: "attachments",
              excludeRelative: isStaleAttachmentRelative,
            }),
          );
          entries.push(...attachmentsCollected.entries);
          attachmentsBytes = attachmentsCollected.bytes;
          attachmentsFiles = attachmentsCollected.fileCount;
        }

        // 6. Optional managed workspaces (projects/ & scratch/)
        let workspacesBytes = 0;
        let workspacesFiles = 0;
        if (input.options.includeManagedWorkspaces) {
          const projectsCollected = yield* Effect.promise(() =>
            collectFilesUnderDir({
              rootDir: path.join(config.baseDir, "projects"),
              archivePrefix: "workspaces/projects",
              excludeRelative: isAnyworkTmpPath,
            }),
          );
          const scratchCollected = yield* Effect.promise(() =>
            collectFilesUnderDir({
              rootDir: path.join(config.baseDir, "scratch"),
              archivePrefix: "workspaces/scratch",
              excludeRelative: isAnyworkTmpPath,
            }),
          );
          entries.push(...projectsCollected.entries, ...scratchCollected.entries);
          workspacesBytes = projectsCollected.bytes + scratchCollected.bytes;
          workspacesFiles = projectsCollected.fileCount + scratchCollected.fileCount;
        }

        // 7. Optional encrypted credentials bundle
        let credentialsBytes = 0;
        let credentialsFiles = 0;
        if (input.options.includeCredentials) {
          const diskSecrets = yield* collectPortableSecretFiles(config.secretsDir);
          const mergedSecrets = new Map<string, MigrationSecretFileRecord>();
          for (const item of snapshot.legacyBotChannelSecrets) {
            mergedSecrets.set(item.name, item);
          }
          for (const item of diskSecrets) {
            mergedSecrets.set(item.name, item);
          }
          // Explicit inline values in settings.json take precedence over stale .bin slots.
          for (const [name, rawBytes] of inlineSettingsSecrets) {
            mergedSecrets.set(name, { name, base64: Buffer.from(rawBytes).toString("base64") });
          }
          const encrypted = yield* encryptMigrationSecretsBundle({
            bundle: {
              version: 1,
              secretFiles: [...mergedSecrets.values()],
              scheduledTaskWebhooks: snapshot.scheduledTaskWebhooks,
            },
            passphrase: input.options.passphrase!,
            aadContext: {
              schemaVersion: DATA_MIGRATION_SCHEMA_VERSION,
              createdAt,
              appVersion: packageJson.version,
              sourceEnvironmentId,
            },
          });
          entries.push({
            kind: "buffer",
            archivePath: SECRETS_ARCHIVE_ENTRY_PATH,
            bytes: encrypted,
            compress: false,
          });
          credentialsBytes = encrypted.byteLength;
          credentialsFiles = 1;
        }

        // 8. Resolve repository identities for external projects.
        const repositories: MigrationManifestRepository[] = [];
        for (const project of snapshot.projects) {
          if (isInsideManagedDirs(project.workspaceRoot, config.baseDir, config.stateDir)) {
            continue;
          }
          const identity = Option.isSome(repositoryIdentityOpt)
            ? yield* repositoryIdentityOpt.value
                .resolve(project.workspaceRoot)
                .pipe(Effect.orElseSucceed(() => null))
            : null;
          repositories.push({
            projectId: ProjectId.make(project.projectId),
            title: project.title,
            workspaceRoot: project.workspaceRoot,
            repositoryIdentity: identity,
          });
        }

        const written = yield* writeMigrationArchive({
          outputPath: input.outputPath,
          entries,
          buildManifest: (files): MigrationManifest => ({
            schemaVersion: DATA_MIGRATION_SCHEMA_VERSION,
            createdAt,
            appVersion: packageJson.version,
            databaseMigrationHead: snapshot.migrationHead,
            source: {
              platform,
              arch,
              baseDir: config.baseDir,
              stateDir: config.stateDir,
              environmentId: sourceEnvironmentId,
            },
            contents: {
              database: { included: true, bytes: dbSize, fileCount: 1 },
              attachments: {
                included: input.options.includeAttachments,
                bytes: attachmentsBytes,
                fileCount: attachmentsFiles,
              },
              managedWorkspaces: {
                included: input.options.includeManagedWorkspaces,
                bytes: workspacesBytes,
                fileCount: workspacesFiles,
              },
              plugins: { included: pluginsFiles > 0, bytes: pluginsBytes, fileCount: pluginsFiles },
              bots: {
                included: botsCollected.fileCount > 0,
                bytes: botsCollected.bytes,
                fileCount: botsCollected.fileCount,
              },
              credentials: {
                included: input.options.includeCredentials,
                bytes: credentialsBytes,
                fileCount: credentialsFiles,
              },
            },
            repositories,
            files,
          }),
        });

        return written;
      }).pipe(
        Effect.ensuring(
          Effect.promise(() =>
            NodeFSP.rm(workDir, { recursive: true, force: true }).catch(() => undefined),
          ),
        ),
      );
    },
  );

  const exportToFile: DataMigrationService["Service"]["exportToFile"] = Effect.fn(
    "DataMigrationService.exportToFile",
  )(function* (input) {
    yield* sweepExpired();
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const exportId = NodeCrypto.randomUUID();
    const resolvedOutput = path.resolve(input.outputPath);
    const fileName = path.basename(resolvedOutput) || defaultExportFileName(nowIso);

    const written = yield* buildArchiveToPath({
      options: input,
      outputPath: resolvedOutput,
      fileName,
      exportId,
    });

    const { command: importCommandHint } = yield* resolveHostCliCommand("import", [
      resolvedOutput,
    ]).pipe(provideFs);

    return {
      exportId,
      fileName,
      bytes: written.bytes,
      sha256: written.sha256,
      hostPath: resolvedOutput,
      importCommandHint,
      manifest: written.manifest,
    } satisfies MigrationCreateExportResult;
  });

  const createExport: DataMigrationService["Service"]["createExport"] = Effect.fn(
    "DataMigrationService.createExport",
  )(function* (input) {
    yield* sweepExpired();
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const exportId = NodeCrypto.randomUUID();
    const fileName = defaultExportFileName(nowIso);

    if (input.hostOnly === true) {
      const backupsDir = path.join(config.baseDir, "backups");
      const hostPath = path.join(backupsDir, fileName);
      const written = yield* buildArchiveToPath({
        options: input,
        outputPath: hostPath,
        fileName,
        exportId,
      });
      const { command: importCommandHint } = yield* resolveHostCliCommand("import", [
        hostPath,
      ]).pipe(provideFs);
      return {
        exportId,
        fileName,
        bytes: written.bytes,
        sha256: written.sha256,
        hostPath,
        importCommandHint,
        manifest: written.manifest,
      } satisfies MigrationCreateExportResult;
    }

    const archivePath = path.join(exportsTmpDir, exportId, fileName);
    const written = yield* buildArchiveToPath({
      options: input,
      outputPath: archivePath,
      fileName,
      exportId,
    });

    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const expiresAt = (yield* Clock.currentTimeMillis) + EXPORT_TICKET_TTL_MS;
    yield* Ref.update(downloadTicketsRef, (map) =>
      new Map(map).set(token, {
        exportId,
        token,
        fileName,
        filePath: archivePath,
        bytes: written.bytes,
        sha256: written.sha256,
        expiresAt,
      }),
    );

    const { command: importCommandHint } = yield* resolveHostCliCommand("import", [fileName]).pipe(
      provideFs,
    );

    return {
      exportId,
      fileName,
      bytes: written.bytes,
      sha256: written.sha256,
      downloadRelativeUrl: `${DATA_MIGRATION_DOWNLOAD_ROUTE_PREFIX}/${token}`,
      importCommandHint,
      expiresAt,
      manifest: written.manifest,
    } satisfies MigrationCreateExportResult;
  });

  const resolveDownloadTicket: DataMigrationService["Service"]["resolveDownloadTicket"] = Effect.fn(
    "DataMigrationService.resolveDownloadTicket",
  )(function* (token) {
    yield* sweepExpired();
    const now = yield* Clock.currentTimeMillis;
    const ticket = (yield* Ref.get(downloadTicketsRef)).get(token);
    if (ticket === undefined || ticket.expiresAt <= now) {
      return Option.none<MigrationDownloadFile>();
    }
    const exists = yield* Effect.promise(() => pathExists(ticket.filePath));
    if (!exists) {
      return Option.none<MigrationDownloadFile>();
    }
    return Option.some<MigrationDownloadFile>({
      filePath: ticket.filePath,
      fileName: ticket.fileName,
      bytes: ticket.bytes,
    });
  });

  const initUpload: DataMigrationService["Service"]["initUpload"] = Effect.fn(
    "DataMigrationService.initUpload",
  )(function* (input) {
    yield* sweepExpired();
    if (input.totalBytes > DEFAULT_MAX_EXTRACT_BYTES) {
      return yield* new MigrationError({
        code: "invalid_input",
        detail: `Archive exceeds maximum supported upload size (${DEFAULT_MAX_EXTRACT_BYTES} bytes).`,
      });
    }
    const available = yield* Effect.promise(() => queryAvailableDiskBytes(config.stateDir));
    if (available !== null && available < Math.ceil(input.totalBytes * 1.25)) {
      return yield* new MigrationError({
        code: "insufficient_space",
        detail: "Not enough free disk space on the target environment to receive this backup.",
      });
    }

    const chunkBytes = Math.min(
      MAX_UPLOAD_CHUNK_BYTES,
      Math.max(MIN_UPLOAD_CHUNK_BYTES, input.chunkBytes ?? DATA_MIGRATION_UPLOAD_CHUNK_BYTES),
    );
    const totalChunks = Math.max(1, Math.ceil(input.totalBytes / chunkBytes));
    const uploadId = NodeCrypto.randomBytes(32).toString("base64url");
    const sessionDir = path.join(uploadsTmpDir, uploadId);
    const archivePath = path.join(sessionDir, "uploaded.anywork-backup");
    const expiresAt = (yield* Clock.currentTimeMillis) + UPLOAD_SESSION_TTL_MS;

    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(path.join(sessionDir, "chunks"), { recursive: true, mode: 0o700 }),
      catch: (cause) =>
        new MigrationError({
          code: "internal_error",
          detail: `Failed to initialize upload directory: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });

    const session: UploadSession = {
      uploadId,
      fileName: input.fileName,
      totalBytes: input.totalBytes,
      chunkBytes,
      totalChunks,
      sessionDir,
      archivePath,
      expiresAt,
      receivedChunks: new Set<number>(),
      assembled: false,
      assemblingPromise: null,
    };
    yield* Ref.update(uploadSessionsRef, (map) => new Map(map).set(uploadId, session));

    return {
      uploadId,
      chunkBytes,
      totalChunks,
      uploadBaseRelativeUrl: `${DATA_MIGRATION_UPLOAD_ROUTE_PREFIX}/${uploadId}`,
      expiresAt,
    } satisfies MigrationInitUploadResult;
  });

  const receiveUploadChunk: DataMigrationService["Service"]["receiveUploadChunk"] = Effect.fn(
    "DataMigrationService.receiveUploadChunk",
  )(function* (input) {
    const now = yield* Clock.currentTimeMillis;
    const session = (yield* Ref.get(uploadSessionsRef)).get(input.uploadId);
    if (session === undefined || session.expiresAt <= now) {
      return yield* new MigrationError({
        code: "not_found",
        detail: "Upload session was not found or has expired.",
      });
    }
    if (
      !Number.isInteger(input.chunkIndex) ||
      input.chunkIndex < 0 ||
      input.chunkIndex >= session.totalChunks
    ) {
      return yield* new MigrationError({
        code: "invalid_input",
        detail: `Invalid chunk index ${input.chunkIndex} (expected 0..${session.totalChunks - 1}).`,
      });
    }
    const expectedSize =
      input.chunkIndex === session.totalChunks - 1
        ? session.totalBytes - input.chunkIndex * session.chunkBytes
        : session.chunkBytes;
    if (input.contentLength !== undefined && input.contentLength !== expectedSize) {
      return yield* new MigrationError({
        code: "invalid_input",
        detail: `Chunk size mismatch (expected ${expectedSize} bytes, got ${input.contentLength}).`,
      });
    }

    // Idempotent retry after assembly has already started or completed.
    if (session.assembled) {
      return {
        ok: true,
        receivedChunks: session.totalChunks,
        totalChunks: session.totalChunks,
        assembled: true,
      } satisfies ReceiveChunkResult;
    }
    if (session.assemblingPromise !== null) {
      yield* Effect.tryPromise({
        try: () => session.assemblingPromise!,
        catch: (cause) =>
          new MigrationError({
            code: "internal_error",
            detail: `Failed to finalize uploaded archive: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      });
      return {
        ok: true,
        receivedChunks: session.receivedChunks.size,
        totalChunks: session.totalChunks,
        assembled: session.assembled,
      } satisfies ReceiveChunkResult;
    }

    const chunkDir = path.join(session.sessionDir, "chunks");
    const partPath = path.join(
      chunkDir,
      `${input.chunkIndex}.${NodeCrypto.randomUUID().slice(0, 8)}.part`,
    );
    const finalChunkPath = path.join(chunkDir, `${input.chunkIndex}.bin`);

    const isNoSpaceError = (cause: unknown): boolean => {
      if (cause !== null && typeof cause === "object") {
        const code = (cause as { readonly code?: unknown }).code;
        if (code === "ENOSPC") return true;
        if ("cause" in cause && isNoSpaceError((cause as { readonly cause?: unknown }).cause)) {
          return true;
        }
      }
      return String(cause).includes("ENOSPC");
    };

    let receivedBytes = 0;
    const sink = fs.sink(partPath);
    yield* Stream.run(
      input.bodyStream.pipe(
        Stream.mapError(
          (cause) =>
            new MigrationError({
              code: isNoSpaceError(cause) ? "insufficient_space" : "internal_error",
              detail: isNoSpaceError(cause)
                ? "Not enough free disk space on the target environment while receiving backup chunk."
                : `Chunk upload stream failed: ${String(cause)}`,
            }),
        ),
        Stream.takeWhile((chunk) => {
          receivedBytes += chunk.byteLength;
          return receivedBytes <= expectedSize;
        }),
      ),
      sink,
    ).pipe(
      Effect.mapError((cause) =>
        cause._tag === "MigrationError"
          ? cause
          : new MigrationError({
              code: isNoSpaceError(cause) ? "insufficient_space" : "internal_error",
              detail: isNoSpaceError(cause)
                ? "Not enough free disk space on the target environment while storing backup chunk."
                : `Failed to store uploaded chunk: ${String(cause)}`,
            }),
      ),
      Effect.tapError(() =>
        Effect.promise(() => NodeFSP.rm(partPath, { force: true }).catch(() => undefined)),
      ),
    );

    if (receivedBytes !== expectedSize) {
      yield* Effect.promise(() => NodeFSP.rm(partPath, { force: true }).catch(() => undefined));
      return yield* new MigrationError({
        code: "invalid_input",
        detail: `Chunk ${input.chunkIndex} length was ${receivedBytes} bytes, expected ${expectedSize}.`,
      });
    }

    yield* Effect.tryPromise({
      try: async () => {
        if (session.assembled) {
          await NodeFSP.rm(partPath, { force: true }).catch(() => undefined);
          return;
        }
        if (session.assemblingPromise !== null) {
          await NodeFSP.rm(partPath, { force: true }).catch(() => undefined);
          await session.assemblingPromise;
          return;
        }
        await NodeFSP.rename(partPath, finalChunkPath);
        session.receivedChunks.add(input.chunkIndex);
        if (session.receivedChunks.size === session.totalChunks && !session.assembled) {
          const assemble = (async () => {
            const out = NodeFS.createWriteStream(session.archivePath, { mode: 0o600 });
            try {
              for (let idx = 0; idx < session.totalChunks; idx++) {
                const chunkPath = NodePath.join(chunkDir, `${idx}.bin`);
                await NodeStream.promises.pipeline(NodeFS.createReadStream(chunkPath), out, {
                  end: false,
                });
              }
              await new Promise<void>((resolve, reject) => {
                out.once("finish", resolve);
                out.once("error", reject);
                out.end();
              });
            } catch (cause) {
              out.destroy();
              await NodeFSP.rm(session.archivePath, { force: true }).catch(() => undefined);
              throw cause;
            }
            session.assembled = true;
            await NodeFSP.rm(chunkDir, { recursive: true, force: true }).catch(() => undefined);
          })();
          session.assemblingPromise = assemble;
          try {
            await assemble;
          } finally {
            session.assemblingPromise = null;
          }
        }
      },
      catch: (cause) =>
        new MigrationError({
          code: isNoSpaceError(cause) ? "insufficient_space" : "internal_error",
          detail: isNoSpaceError(cause)
            ? "Not enough free disk space on the target environment while assembling backup."
            : `Failed to finalize uploaded chunk: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });

    return {
      ok: true,
      receivedChunks: session.receivedChunks.size,
      totalChunks: session.totalChunks,
      assembled: session.assembled,
    } satisfies ReceiveChunkResult;
  });

  const preflightArchiveInternal = Effect.fn("DataMigrationService.preflightArchiveInternal")(
    function* (input: {
      readonly uploadId: string;
      readonly archivePath: string;
      readonly passphrase?: string;
    }) {
      const inspected = yield* inspectMigrationArchive(input.archivePath, { verifyHashes: true });
      const manifest = inspected.manifest;

      const compatible = manifest.databaseMigrationHead <= CURRENT_DATABASE_MIGRATION_HEAD;
      const incompatibilityReason = compatible
        ? undefined
        : `Backup database schema version (${manifest.databaseMigrationHead}) is newer than this AnyWork build (${CURRENT_DATABASE_MIGRATION_HEAD}). Please upgrade AnyWork first.`;

      const hasSecretsEntry = manifest.files.some((f) => f.path === SECRETS_ARCHIVE_ENTRY_PATH);
      let passphraseValid: boolean | undefined;
      if (hasSecretsEntry && input.passphrase !== undefined && input.passphrase.length > 0) {
        const encOpt = yield* readArchiveEntryBytes(input.archivePath, SECRETS_ARCHIVE_ENTRY_PATH);
        if (Option.isSome(encOpt)) {
          const decrypted = yield* decryptMigrationSecretsBundle({
            encryptedBytes: encOpt.value,
            passphrase: input.passphrase,
            aadContext: {
              schemaVersion: manifest.schemaVersion,
              createdAt: manifest.createdAt,
              appVersion: manifest.appVersion,
              sourceEnvironmentId: manifest.source.environmentId,
            },
          }).pipe(Effect.result);
          if (decrypted._tag === "Failure") {
            return yield* decrypted.failure;
          }
          passphraseValid = true;
        }
      }

      // Extract lightweight inspection files (database + config + plugins metadata) to a temp dir.
      const inspectDir = path.join(tmpRoot, "inspect", NodeCrypto.randomUUID());
      const onlyPaths = new Set(
        manifest.files
          .map((f) => f.path)
          .filter(
            (p) =>
              p === "database/statev2.sqlite" ||
              p.startsWith("config/") ||
              p === "plugins/registry.json" ||
              p === "plugins/connectors.json" ||
              p.startsWith("plugins/skills/"),
          ),
      );

      return yield* Effect.gen(function* () {
        yield* extractVerifiedMigrationArchive({
          archivePath: input.archivePath,
          destinationDir: inspectDir,
          onlyPaths,
        });

        const dbPathInInspect = path.join(inspectDir, "database", "statev2.sqlite");
        const hasDbInArchive = onlyPaths.has("database/statev2.sqlite");
        const emptyDbSummary = {
          migrationHead: manifest.databaseMigrationHead,
          projects: 0,
          threads: 0,
          bots: 0,
          scheduledTasks: 0,
        };
        const dbSummary = hasDbInArchive
          ? compatible
            ? yield* inspectImportedDatabase(dbPathInInspect)
            : yield* inspectImportedDatabase(dbPathInInspect).pipe(
                Effect.orElseSucceed(() => emptyDbSummary),
              )
          : emptyDbSummary;

        const skillSlugs = new Set<string>();
        for (const f of manifest.files) {
          if (f.path.startsWith("plugins/skills/")) {
            const slug = f.path.slice("plugins/skills/".length).split("/")[0];
            if (slug) skillSlugs.add(slug);
          }
        }
        const pluginsCount = yield* Effect.promise(async () => {
          const raw = await NodeFSP.readFile(
            NodePath.join(inspectDir, "plugins", "registry.json"),
            "utf8",
          ).catch(() => null);
          if (raw === null) return 0;
          const parsedOpt = decodeUnknownJsonOption(raw);
          if (Option.isNone(parsedOpt)) return 0;
          const parsed = parsedOpt.value as { readonly packages?: ReadonlyArray<unknown> } | null;
          return parsed !== null && Array.isArray(parsed.packages) ? parsed.packages.length : 0;
        });
        const mcpConnectorsCount = yield* Effect.promise(async () => {
          const raw = await NodeFSP.readFile(
            NodePath.join(inspectDir, "plugins", "connectors.json"),
            "utf8",
          ).catch(() => null);
          if (raw === null) return 0;
          const parsedOpt = decodeUnknownJsonOption(raw);
          if (Option.isNone(parsedOpt)) return 0;
          const parsed = parsedOpt.value as { readonly connectors?: ReadonlyArray<unknown> } | null;
          return parsed !== null && Array.isArray(parsed.connectors) ? parsed.connectors.length : 0;
        });

        // Resolve active local projects for projectId & canonicalKey matching against archive repos.
        const localProjects: Array<{
          readonly projectId: string;
          readonly workspaceRoot: string;
        }> = [];
        if (Option.isSome(projectStoreOpt)) {
          const shells = yield* projectStoreOpt.value
            .listShells()
            .pipe(Effect.orElseSucceed(() => []));
          for (const shell of shells) {
            localProjects.push({
              projectId: String(shell.id),
              workspaceRoot: shell.workspaceRoot,
            });
          }
        } else if (Option.isSome(sqlOpt)) {
          const rows = yield* sqlOpt.value<{
            readonly project_id: string;
            readonly workspace_root: string;
          }>`SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL`.pipe(
            Effect.orElseSucceed(() => []),
          );
          for (const row of rows) {
            localProjects.push({
              projectId: row.project_id,
              workspaceRoot: row.workspace_root,
            });
          }
        }

        const localByProjectId = new Map<string, string>();
        const localByCanonicalKey = new Map<string, string>();
        for (const localProject of localProjects) {
          localByProjectId.set(localProject.projectId, localProject.workspaceRoot);
          if (Option.isSome(repositoryIdentityOpt)) {
            const id = yield* repositoryIdentityOpt.value
              .resolve(localProject.workspaceRoot)
              .pipe(Effect.orElseSucceed(() => null));
            if (id !== null) {
              localByCanonicalKey.set(id.canonicalKey, localProject.workspaceRoot);
            }
          }
        }

        const autoPreflightMappings: MigrationPathMapping[] = [];
        if (hasDbInArchive && compatible) {
          const archiveMeta = yield* readExportedWorkspaceMetadata(dbPathInInspect).pipe(
            Effect.orElseSucceed(() => ({ projects: [], threads: [], scheduledTasks: [] })),
          );
          for (const archiveProject of archiveMeta.projects) {
            const localRoot = localByProjectId.get(archiveProject.projectId);
            if (localRoot !== undefined && localRoot !== archiveProject.workspaceRoot) {
              autoPreflightMappings.push({
                from: archiveProject.workspaceRoot,
                to: localRoot,
              });
            }
          }
        }

        const preflightMappings = buildPathRewriteMappings({
          sourceBaseDir: manifest.source.baseDir,
          sourceStateDir: manifest.source.stateDir,
          targetBaseDir: config.baseDir,
          targetStateDir: config.stateDir,
          userMappings: autoPreflightMappings,
        });

        const conflicts = yield* inspectMergeConflicts({
          extractedDir: inspectDir,
          config,
          managedPolicy,
          botStoreOpt,
          sqlOpt,
          mappings: preflightMappings,
          targetPlatform: platform,
        });

        const missingRepositories: MigrationMissingRepository[] = [];
        for (const repo of manifest.repositories) {
          const existsLocally = yield* Effect.promise(() => pathExists(repo.workspaceRoot));
          if (!existsLocally) {
            const canonicalKey = repo.repositoryIdentity?.canonicalKey ?? null;
            const suggestedLocalPath =
              localByProjectId.get(String(repo.projectId)) ??
              (canonicalKey !== null ? (localByCanonicalKey.get(canonicalKey) ?? null) : null) ??
              (yield* Effect.promise(() =>
                inferHomeReplacementDirectory({
                  sourceWorkspaceRoot: repo.workspaceRoot,
                  sourceBaseDir: manifest.source.baseDir,
                  targetBaseDir: config.baseDir,
                  targetPlatform: platform,
                }),
              ));
            missingRepositories.push({
              projectId: repo.projectId,
              title: repo.title,
              sourceWorkspaceRoot: repo.workspaceRoot,
              canonicalKey,
              suggestedLocalPath,
            });
          }
        }

        const estimatedDiskBytesNeeded = Math.ceil(inspected.totalUncompressedBytes * 1.6);
        const availableDiskBytes = yield* Effect.promise(() =>
          queryAvailableDiskBytes(config.stateDir),
        );
        const hasEnoughDiskSpace =
          availableDiskBytes === null || availableDiskBytes >= estimatedDiskBytesNeeded;

        const maxRuntimeMode = managedPolicy.document?.limits?.maxRuntimeMode;
        const maxRuntimeModeWarning =
          maxRuntimeMode !== undefined
            ? `This environment enforces a maximum runtime mode of "${maxRuntimeMode}". Imported settings, threads, bots, and scheduled tasks above this ceiling will be clamped.`
            : undefined;

        return {
          uploadId: input.uploadId,
          manifest,
          currentDatabaseMigrationHead: CURRENT_DATABASE_MIGRATION_HEAD,
          compatible,
          ...(incompatibilityReason !== undefined ? { incompatibilityReason } : {}),
          requiresPassphrase: hasSecretsEntry,
          ...(passphraseValid !== undefined ? { passphraseValid } : {}),
          counts: {
            projects: dbSummary.projects,
            threads: dbSummary.threads,
            bots: dbSummary.bots,
            skills: skillSlugs.size,
            plugins: pluginsCount,
            mcpConnectors: mcpConnectorsCount,
            scheduledTasks: dbSummary.scheduledTasks,
          },
          conflicts,
          missingRepositories,
          estimatedDiskBytesNeeded,
          availableDiskBytes,
          hasEnoughDiskSpace,
          ...(maxRuntimeModeWarning !== undefined ? { maxRuntimeModeWarning } : {}),
        } satisfies MigrationPreflightReport;
      }).pipe(
        Effect.ensuring(
          Effect.promise(() =>
            NodeFSP.rm(inspectDir, { recursive: true, force: true }).catch(() => undefined),
          ),
        ),
      );
    },
  );

  const preflightImport: DataMigrationService["Service"]["preflightImport"] = Effect.fn(
    "DataMigrationService.preflightImport",
  )(function* (input) {
    yield* sweepExpired();
    const session = (yield* Ref.get(uploadSessionsRef)).get(input.uploadId);
    if (session === undefined) {
      return yield* new MigrationError({
        code: "not_found",
        detail: "Upload session not found or expired.",
      });
    }
    if (!session.assembled) {
      return yield* new MigrationError({
        code: "upload_incomplete",
        detail: `Upload is incomplete (${session.receivedChunks.size}/${session.totalChunks} chunks received).`,
      });
    }
    return yield* preflightArchiveInternal({
      uploadId: input.uploadId,
      archivePath: session.archivePath,
      ...(input.passphrase !== undefined ? { passphrase: input.passphrase } : {}),
    });
  });

  const preflightArchiveFile: DataMigrationService["Service"]["preflightArchiveFile"] = Effect.fn(
    "DataMigrationService.preflightArchiveFile",
  )(function* (input) {
    return yield* preflightArchiveInternal({
      uploadId: "local-file",
      archivePath: path.resolve(input.archivePath),
      ...(input.passphrase !== undefined ? { passphrase: input.passphrase } : {}),
    });
  });

  const executeArchiveImport: DataMigrationService["Service"]["executeArchiveImport"] = Effect.fn(
    "DataMigrationService.executeArchiveImport",
  )(function* (input) {
    const archivePath = path.resolve(input.archivePath);
    const inspected = yield* inspectMigrationArchive(archivePath, { verifyHashes: true });
    const manifest = inspected.manifest;

    if (manifest.databaseMigrationHead > CURRENT_DATABASE_MIGRATION_HEAD) {
      return yield* new MigrationError({
        code: "incompatible_version",
        detail: `Backup database schema version (${manifest.databaseMigrationHead}) is newer than this AnyWork build (${CURRENT_DATABASE_MIGRATION_HEAD}).`,
      });
    }

    const hasSecretsEntry = manifest.files.some((f) => f.path === SECRETS_ARCHIVE_ENTRY_PATH);
    const shouldIncludeCredentials =
      hasSecretsEntry &&
      (input.includeCredentials ?? (input.passphrase !== undefined && input.passphrase.length > 0));

    let decryptedSecrets: MigrationSecretsBundle | undefined;
    if (shouldIncludeCredentials) {
      if (!input.passphrase || input.passphrase.length === 0) {
        return yield* new MigrationError({
          code: "passphrase_required",
          detail: "Enter the archive passphrase to import encrypted credentials.",
        });
      }
      const encOpt = yield* readArchiveEntryBytes(archivePath, SECRETS_ARCHIVE_ENTRY_PATH);
      if (Option.isSome(encOpt)) {
        decryptedSecrets = yield* decryptMigrationSecretsBundle({
          encryptedBytes: encOpt.value,
          passphrase: input.passphrase,
          aadContext: {
            schemaVersion: manifest.schemaVersion,
            createdAt: manifest.createdAt,
            appVersion: manifest.appVersion,
            sourceEnvironmentId: manifest.source.environmentId,
          },
        });
      }
    }

    const categories = input.categories ?? DEFAULT_MIGRATION_MERGE_CATEGORIES;
    const conflictStrategy = input.conflictStrategy ?? "skip";
    const includeProjectsAndThreads = categories.projectsAndThreads === true;
    const includeScheduledTasks = categories.scheduledTasks === true;

    const mergeOnlyPaths = new Set<string>();
    let selectedUncompressedBytes = 0;
    for (const fileEntry of manifest.files) {
      const entryPath = fileEntry.path;
      const included =
        (categories.settings &&
          (entryPath === "config/settings.json" || entryPath === "config/client-settings.json")) ||
        (categories.keybindings && entryPath === "config/keybindings.json") ||
        (categories.themes && entryPath.startsWith("config/themes/")) ||
        (categories.skillsAndPlugins &&
          (entryPath === "plugins/registry.json" ||
            entryPath.startsWith("plugins/skills/") ||
            entryPath.startsWith("plugins/packages/"))) ||
        (categories.mcpConnectors && entryPath === "plugins/connectors.json") ||
        (categories.bots &&
          (entryPath === "database/statev2.sqlite" ||
            (entryPath.startsWith("bots/") && !entryPath.startsWith("bots/workspaces/")))) ||
        (includeProjectsAndThreads &&
          (entryPath === "database/statev2.sqlite" ||
            entryPath.startsWith("attachments/") ||
            entryPath.startsWith("workspaces/projects/") ||
            entryPath.startsWith("workspaces/scratch/") ||
            entryPath.startsWith("bots/workspaces/"))) ||
        (includeScheduledTasks && entryPath === "database/statev2.sqlite");
      if (included) {
        mergeOnlyPaths.add(entryPath);
        selectedUncompressedBytes += fileEntry.bytes;
      }
    }

    const estimatedNeeded = Math.ceil(selectedUncompressedBytes * 1.5);
    const available = yield* Effect.promise(() => queryAvailableDiskBytes(config.stateDir));
    if (available !== null && available < estimatedNeeded) {
      return yield* new MigrationError({
        code: "insufficient_space",
        detail:
          "Not enough free disk space on the target environment to stage and import this backup.",
      });
    }

    const mergeWorkDir = path.join(tmpRoot, "merge", NodeCrypto.randomUUID());

    return yield* Effect.gen(function* () {
      yield* extractVerifiedMigrationArchive({
        archivePath,
        destinationDir: mergeWorkDir,
        onlyPaths: mergeOnlyPaths,
      });

      const explicitUserMappings = input.pathMappings ?? [];
      const explicitMappedTargetRoots = new Set<string>(
        explicitUserMappings.map((m) => normalizeWorkspaceRootKey(m.to, platform)),
      );
      const autoProjectMappings: MigrationPathMapping[] = [];

      const importedDbPath = path.join(mergeWorkDir, "database", "statev2.sqlite");
      if (
        Option.isSome(sqlOpt) &&
        mergeOnlyPaths.has("database/statev2.sqlite") &&
        (yield* Effect.promise(() => pathExists(importedDbPath)))
      ) {
        const localProjectRows = yield* sqlOpt.value<{
          readonly project_id: string;
          readonly workspace_root: string;
        }>`SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL`.pipe(
          Effect.orElseSucceed(() => []),
        );
        const localById = new Map(
          localProjectRows.map((row) => [row.project_id, row.workspace_root] as const),
        );
        const archiveMeta = yield* readExportedWorkspaceMetadata(importedDbPath).pipe(
          Effect.orElseSucceed(() => ({ projects: [], threads: [], scheduledTasks: [] })),
        );
        const explicitNormalized = buildPathRewriteMappings({
          sourceBaseDir: manifest.source.baseDir,
          sourceStateDir: manifest.source.stateDir,
          targetBaseDir: config.baseDir,
          targetStateDir: config.stateDir,
          userMappings: explicitUserMappings,
        });
        const userOnlyNormalized =
          explicitUserMappings.length > 0
            ? buildPathRewriteMappings({
                sourceBaseDir: "",
                sourceStateDir: "",
                targetBaseDir: "",
                targetStateDir: "",
                userMappings: explicitUserMappings,
              })
            : [];
        for (const archiveProject of archiveMeta.projects) {
          if (userOnlyNormalized.length > 0) {
            const rewrittenByUser = rewritePathPrefix(
              archiveProject.workspaceRoot,
              userOnlyNormalized,
              platform,
            );
            if (rewrittenByUser !== archiveProject.workspaceRoot) {
              explicitMappedTargetRoots.add(normalizeWorkspaceRootKey(rewrittenByUser, platform));
            }
          }
          const localRoot = localById.get(archiveProject.projectId);
          if (localRoot === undefined || localRoot === archiveProject.workspaceRoot) continue;
          const alreadyRewritten = rewritePathPrefix(
            archiveProject.workspaceRoot,
            explicitNormalized,
            platform,
          );
          if (alreadyRewritten !== archiveProject.workspaceRoot) continue;
          autoProjectMappings.push({
            from: archiveProject.workspaceRoot,
            to: localRoot,
          });
        }
      }

      const mappings = buildPathRewriteMappings({
        sourceBaseDir: manifest.source.baseDir,
        sourceStateDir: manifest.source.stateDir,
        targetBaseDir: config.baseDir,
        targetStateDir: config.stateDir,
        userMappings: [...explicitUserMappings, ...autoProjectMappings],
      });

      const mergeResult = yield* executeSelectiveMerge({
        extractedDir: mergeWorkDir,
        categories,
        conflictStrategy,
        includeCredentials: shouldIncludeCredentials,
        ...(decryptedSecrets !== undefined ? { decryptedSecrets } : {}),
        mappings,
        explicitMappedTargetRoots,
        targetPlatform: platform,
        keepTasksAndChannelsEnabled: input.keepTasksAndChannelsEnabled === true,
        config,
        managedPolicy,
        serverSettingsOpt,
        keybindingsOpt,
        pluginManagerOpt,
        mcpHubOpt,
        botStoreOpt,
        botServiceOpt,
        botMemoryOpt,
        botNotificationOpt,
        scheduledTaskServiceOpt,
        applicationEventsOpt,
        sqlOpt,
      });

      return {
        backupDir: mergeResult.backupDir,
        mergeSummary: mergeResult.mergeSummary,
        warnings: mergeResult.warnings,
      } satisfies MigrationExecuteImportResult;
    }).pipe(
      Effect.ensuring(
        Effect.promise(() =>
          NodeFSP.rm(mergeWorkDir, { recursive: true, force: true }).catch(() => undefined),
        ),
      ),
    );
  });

  const executeImport: DataMigrationService["Service"]["executeImport"] = Effect.fn(
    "DataMigrationService.executeImport",
  )(function* (input) {
    yield* sweepExpired();
    const session = (yield* Ref.get(uploadSessionsRef)).get(input.uploadId);
    if (session === undefined) {
      return yield* new MigrationError({
        code: "not_found",
        detail: "Upload session not found or expired.",
      });
    }
    if (!session.assembled) {
      return yield* new MigrationError({
        code: "upload_incomplete",
        detail: `Upload is incomplete (${session.receivedChunks.size}/${session.totalChunks} chunks received).`,
      });
    }
    return yield* executeArchiveImport({
      archivePath: session.archivePath,
      ...(input.passphrase !== undefined ? { passphrase: input.passphrase } : {}),
      ...(input.includeCredentials !== undefined
        ? { includeCredentials: input.includeCredentials }
        : {}),
      ...(input.conflictStrategy !== undefined ? { conflictStrategy: input.conflictStrategy } : {}),
      ...(input.categories !== undefined ? { categories: input.categories } : {}),
      ...(input.pathMappings !== undefined ? { pathMappings: input.pathMappings } : {}),
      ...(input.keepTasksAndChannelsEnabled !== undefined
        ? { keepTasksAndChannelsEnabled: input.keepTasksAndChannelsEnabled }
        : {}),
    });
  });

  return DataMigrationService.of({
    estimate,
    createExport,
    exportToFile,
    resolveDownloadTicket,
    initUpload,
    receiveUploadChunk,
    preflightImport,
    preflightArchiveFile,
    executeImport,
    executeArchiveImport,
  });
});

export const layer = Layer.effect(DataMigrationService, make);
