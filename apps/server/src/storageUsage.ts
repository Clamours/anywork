import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import {
  STORAGE_USAGE_MAX_CATEGORY_ITEMS,
  StorageUsageError,
  type StorageCleanAction,
  type StorageCleanInput,
  type StorageCleanResult,
  type StorageCleanSkippedEntry,
  type StorageUsageCategory,
  type StorageUsageCategoryId,
  type StorageUsageInput,
  type StorageUsageItem,
  type StorageUsageSnapshot,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  sweepStalePendingAttachments,
} from "./attachmentStore.ts";
import { pinnedRuntimeVersionsDir } from "./cloud/pinnedRuntime.ts";
import { parseServiceState, SERVICE_STATE_FILE } from "./cloud/serviceProtocol.ts";
import * as ServerConfig from "./config.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import { scratchFolderRoot } from "./project/ManagedProjectFolders.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as ManagedWorktrees from "./managedWorktrees.ts";
import {
  isPathInsideRoot,
  measureDirectory,
  measureFile,
  readVolumeSpace,
  resolveContainedChild,
} from "./storageMeasurement.ts";

const CACHE_TTL_MS = 60_000;
const ROTATED_LOG_PATTERN = /\.(?:log|ndjson)\.\d+$/u;
const PENDING_ATTACHMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PARTIAL_UPLOAD_MAX_AGE_MS = 60 * 60 * 1000;

const ActiveVersionRecord = Schema.Struct({
  version: Schema.optionalKey(Schema.String),
  releaseId: Schema.optionalKey(Schema.String),
});
const decodeActiveVersionRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(ActiveVersionRecord),
);

const CACHE_LABELS: Readonly<Record<string, string>> = {
  "worktree-checkouts": "Worktree checkout cache",
  "pull-requests": "Pull request cache",
  "native-app-icons": "Application icons cache",
  "mcp-registry": "MCP registry cache",
  "acp-registry": "ACP registry cache",
  "pi-status-probe": "Pi status probe cache",
};

function toIsoOrNull(ms: number | null): string | null {
  return ms === null || !Number.isFinite(ms) ? null : DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function capCategoryItems(items: ReadonlyArray<StorageUsageItem>): {
  readonly items: ReadonlyArray<StorageUsageItem>;
  readonly omittedCount: number;
  readonly omittedBytes: number;
} {
  const sorted = items.toSorted((left, right) => right.bytes - left.bytes);
  if (sorted.length <= STORAGE_USAGE_MAX_CATEGORY_ITEMS) {
    return { items: sorted, omittedCount: 0, omittedBytes: 0 };
  }
  const kept = sorted.slice(0, STORAGE_USAGE_MAX_CATEGORY_ITEMS);
  const omitted = sorted.slice(STORAGE_USAGE_MAX_CATEGORY_ITEMS);
  return {
    items: kept,
    omittedCount: omitted.length,
    omittedBytes: omitted.reduce((total, entry) => total + entry.bytes, 0),
  };
}

function buildCategory(input: {
  readonly id: StorageUsageCategoryId;
  readonly items: ReadonlyArray<StorageUsageItem>;
  readonly bytes?: number;
  readonly reclaimableBytes?: number;
  readonly itemCount?: number;
  readonly partial: boolean;
  readonly cleanAction: StorageCleanAction | null;
}): StorageUsageCategory {
  const { items, omittedCount, omittedBytes } = capCategoryItems(input.items);
  const bytes = input.bytes ?? input.items.reduce((sum, item) => sum + item.bytes, 0);
  const reclaimableBytes =
    input.reclaimableBytes ??
    input.items.reduce((sum, item) => (item.status === "reclaimable" ? sum + item.bytes : sum), 0);
  return {
    id: input.id,
    bytes,
    reclaimableBytes,
    itemCount: input.itemCount ?? input.items.length,
    partial: input.partial,
    items,
    omittedCount,
    omittedBytes,
    cleanAction: input.cleanAction,
  };
}

function isStalePendingAttachmentEntry(
  fileName: string,
  mtimeMs: number | null,
  nowMs: number,
): boolean {
  if (mtimeMs === null) return false;
  if (fileName.endsWith(".part")) {
    return nowMs - mtimeMs > PARTIAL_UPLOAD_MAX_AGE_MS;
  }
  if (fileName.startsWith(`${PENDING_ATTACHMENT_THREAD_SEGMENT}-`)) {
    return nowMs - mtimeMs > PENDING_ATTACHMENT_MAX_AGE_MS;
  }
  return false;
}

export class StorageUsage extends Context.Service<
  StorageUsage,
  {
    readonly inspect: (
      input?: StorageUsageInput,
    ) => Effect.Effect<StorageUsageSnapshot, StorageUsageError>;
    readonly clean: (
      input: StorageCleanInput,
    ) => Effect.Effect<StorageCleanResult, StorageUsageError>;
    readonly invalidate: Effect.Effect<void>;
  }
>()("t3/storageUsage") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const acpRegistryCatalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const managedWorktrees = yield* ManagedWorktrees.ManagedWorktrees;
  const databaseStorage = yield* DatabaseStorage.DatabaseStorage;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const platform = yield* HostProcess.Platform;
  const provideFs = Effect.provide(
    Layer.merge(Layer.succeed(FileSystem.FileSystem, fs), Layer.succeed(Path.Path, path)),
  );

  const pathKey = (target: string) =>
    platform === "win32" ? path.resolve(target).toLowerCase() : path.resolve(target);

  const cacheRef = yield* Ref.make<{
    readonly snapshot: StorageUsageSnapshot;
    readonly expiresAtMs: number;
  } | null>(null);
  const inFlightRef = yield* Ref.make<Deferred.Deferred<
    StorageUsageSnapshot,
    StorageUsageError
  > | null>(null);
  const cleanGate = yield* Semaphore.make(1);

  const invalidate = Ref.set(cacheRef, null);

  const realPathOption = (target: string) => fs.realPath(target).pipe(Effect.option);

  const readActivePinnedRuntimeVersions = Effect.fn("StorageUsage.readActivePinnedRuntimeVersions")(
    function* (versionsDirReal: string) {
      const active = new Set<string>();
      const execReal = yield* realPathOption(process.execPath);
      if (Option.isSome(execReal) && isPathInsideRoot(path, versionsDirReal, execReal.value)) {
        const relative = path.relative(versionsDirReal, execReal.value);
        const versionSegment = relative.split(path.sep)[0];
        if (versionSegment) active.add(versionSegment);
      }
      const stateFile = path.join(path.dirname(versionsDirReal), SERVICE_STATE_FILE);
      const rawState = yield* fs.readFileString(stateFile).pipe(Effect.option);
      if (Option.isSome(rawState)) {
        const parsed = parseServiceState(rawState.value);
        if (parsed?.activeVersion) active.add(parsed.activeVersion);
        if (parsed?.update?.targetVersion) active.add(parsed.update.targetVersion);
      }
      return active;
    },
  );

  const readDedicatedToolVersion = Effect.fn("StorageUsage.readDedicatedToolVersion")(function* (
    toolDir: string,
  ) {
    const raw = yield* fs.readFileString(path.join(toolDir, "active.json")).pipe(Effect.option);
    if (Option.isNone(raw)) return null;
    const decoded = decodeActiveVersionRecord(raw.value);
    if (Option.isNone(decoded)) return null;
    return decoded.value.version ?? decoded.value.releaseId?.slice(0, 12) ?? null;
  });

  const scan = Effect.fn("StorageUsage.scan")(function* () {
    const startedMs = yield* Clock.currentTimeMillis;
    const baseDirReal = Option.getOrElse(yield* realPathOption(config.baseDir), () =>
      path.resolve(config.baseDir),
    );
    const accountedPaths = new Set<string>();
    const markAccounted = Effect.fnUntraced(function* (target: string) {
      const real = yield* realPathOption(target);
      if (Option.isSome(real)) accountedPaths.add(real.value);
    });

    const volume = yield* readVolumeSpace(baseDirReal);
    const serverSettings = yield* settingsService.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new StorageUsageError({
            reason: cause.message || "Could not load server settings.",
          }),
      ),
    );

    const obsoleteToolItems: Array<StorageUsageItem> = [];
    const activeToolItems: Array<StorageUsageItem> = [];
    let obsoletePartial = false;
    let activeToolsPartial = false;

    // 1. ACP Registry installed tool versions under `<baseDir>/tools/`
    const toolsDir = path.join(config.baseDir, "tools");
    yield* markAccounted(toolsDir);
    const acpVersions = yield* acpRegistryCatalog
      .listInstalledVersions()
      .pipe(
        Effect.orElseSucceed(
          (): ReadonlyArray<AcpRegistrySupport.AcpRegistryInstalledVersion> => [],
        ),
      );
    for (const entry of acpVersions) {
      const measured = yield* measureDirectory(entry.installPath);
      if (entry.status === "obsolete") {
        if (measured.partial) obsoletePartial = true;
        obsoleteToolItems.push({
          id: `acp:${entry.agentId}:${entry.directoryName}`,
          label: `${entry.displayName} ${entry.version}`,
          detail:
            entry.distribution === "unknown"
              ? `ACP Registry · ${entry.agentId}`
              : `ACP Registry (${entry.distribution}) · ${entry.agentId}`,
          bytes: measured.bytes,
          fileCount: measured.fileCount,
          modifiedAt: toIsoOrNull(measured.latestMtimeMs),
          status: "reclaimable",
          protectedReason: null,
          cleanAction: {
            kind: "prune-obsolete-tools",
            agentId: entry.agentId,
            version: entry.version,
          },
        });
      } else {
        if (measured.partial) activeToolsPartial = true;
        activeToolItems.push({
          id: `acp-active:${entry.agentId}:${entry.directoryName}`,
          label: `${entry.displayName} ${entry.version}`,
          detail:
            entry.distribution === "unknown"
              ? `ACP Registry · ${entry.agentId}`
              : `ACP Registry (${entry.distribution}) · ${entry.agentId}`,
          bytes: measured.bytes,
          fileCount: measured.fileCount,
          modifiedAt: toIsoOrNull(measured.latestMtimeMs),
          status: entry.status === "in_use" ? "protected" : "active",
          protectedReason: entry.protectedReason,
          cleanAction: null,
        });
      }
    }

    // 2. Dedicated managed tools inside `<baseDir>/tools/`
    for (const tool of [
      { dir: "codex", label: "Codex", hasActiveJson: true },
      { dir: "antigravity-acp", label: "Antigravity", hasActiveJson: true },
      { dir: "chrome-headless-shell", label: "Chrome Headless Shell", hasActiveJson: false },
    ] as const) {
      const toolPath = path.join(toolsDir, tool.dir);
      const measured = yield* measureDirectory(toolPath);
      if (measured.bytes === 0 && measured.fileCount === 0) continue;
      if (measured.partial) activeToolsPartial = true;
      const version = tool.hasActiveJson ? yield* readDedicatedToolVersion(toolPath) : null;
      activeToolItems.push({
        id: `tool:${tool.dir}`,
        label: version ? `${tool.label} ${version}` : tool.label,
        detail: `tools/${tool.dir}`,
        bytes: measured.bytes,
        fileCount: measured.fileCount,
        modifiedAt: toIsoOrNull(measured.latestMtimeMs),
        status: "active",
        protectedReason: null,
        cleanAction: null,
      });
    }

    // 3. Pinned CLI runtime versions under `<baseDir>/runtime/versions/`
    const runtimeDir = path.join(config.baseDir, "runtime");
    yield* markAccounted(runtimeDir);
    const runtimeVersionsDir = pinnedRuntimeVersionsDir(path, config.baseDir);
    const runtimeVersionsReal = yield* realPathOption(runtimeVersionsDir);
    if (Option.isSome(runtimeVersionsReal)) {
      const activeVersions = yield* readActivePinnedRuntimeVersions(runtimeVersionsReal.value);
      const versionEntries = (yield* fs
        .readDirectory(runtimeVersionsReal.value)
        .pipe(Effect.orElseSucceed((): Array<string> => [])))
        .filter((name) => !name.startsWith("."))
        .toSorted((left, right) => right.localeCompare(left, undefined, { numeric: true }));
      // If we could not match process.execPath or service-state (e.g., dev/desktop hosting), keep newest.
      if (activeVersions.size === 0 && versionEntries.length > 0) {
        activeVersions.add(versionEntries[0]!);
      }
      for (const versionName of versionEntries) {
        const verified = yield* resolveContainedChild(
          runtimeVersionsReal.value,
          path.join(runtimeVersionsReal.value, versionName),
        );
        if (Option.isNone(verified)) continue;
        const measured = yield* measureDirectory(verified.value);
        if (measured.bytes === 0 && measured.fileCount === 0) continue;
        if (activeVersions.has(versionName)) {
          if (measured.partial) activeToolsPartial = true;
          activeToolItems.push({
            id: `runtime-active:${versionName}`,
            label: `AnyWork CLI ${versionName}`,
            detail: `runtime/versions/${versionName}`,
            bytes: measured.bytes,
            fileCount: measured.fileCount,
            modifiedAt: toIsoOrNull(measured.latestMtimeMs),
            status: "active",
            protectedReason: null,
            cleanAction: null,
          });
        } else {
          if (measured.partial) obsoletePartial = true;
          obsoleteToolItems.push({
            id: `runtime-obsolete:${versionName}`,
            label: `AnyWork CLI ${versionName}`,
            detail: `runtime/versions/${versionName}`,
            bytes: measured.bytes,
            fileCount: measured.fileCount,
            modifiedAt: toIsoOrNull(measured.latestMtimeMs),
            status: "reclaimable",
            protectedReason: null,
            cleanAction: {
              kind: "prune-obsolete-tools",
              runtimeVersion: versionName,
            },
          });
        }
      }
    }

    // 4. Managed runtimes (`<baseDir>/runtimes/{office,cua-driver}`) and local speech models (`<stateDir>/speech/models`)
    const runtimesDir = path.join(config.baseDir, "runtimes");
    yield* markAccounted(runtimesDir);
    const officeMeasured = yield* measureDirectory(path.join(runtimesDir, "office"));
    if (officeMeasured.bytes > 0 || officeMeasured.fileCount > 0) {
      if (officeMeasured.partial) activeToolsPartial = true;
      activeToolItems.push({
        id: "runtime:office",
        label: "Office Runtime",
        detail: "runtimes/office",
        bytes: officeMeasured.bytes,
        fileCount: officeMeasured.fileCount,
        modifiedAt: toIsoOrNull(officeMeasured.latestMtimeMs),
        status: "active",
        protectedReason: null,
        cleanAction: null,
      });
    }
    const cuaDriverMeasured = yield* measureDirectory(path.join(runtimesDir, "cua-driver"));
    if (cuaDriverMeasured.bytes > 0 || cuaDriverMeasured.fileCount > 0) {
      if (cuaDriverMeasured.partial) activeToolsPartial = true;
      activeToolItems.push({
        id: "runtime:cua-driver",
        label: "Computer Use driver",
        detail: "runtimes/cua-driver",
        bytes: cuaDriverMeasured.bytes,
        fileCount: cuaDriverMeasured.fileCount,
        modifiedAt: toIsoOrNull(cuaDriverMeasured.latestMtimeMs),
        status: "active",
        protectedReason: null,
        cleanAction: null,
      });
    }

    const speechModelsDir = path.join(config.stateDir, "speech", "models");
    yield* markAccounted(speechModelsDir);
    const speechMeasured = yield* measureDirectory(speechModelsDir);
    if (speechMeasured.bytes > 0 || speechMeasured.fileCount > 0) {
      if (speechMeasured.partial) activeToolsPartial = true;
      activeToolItems.push({
        id: "runtime:speech-models",
        label: "Local speech models",
        detail: "speech/models",
        bytes: speechMeasured.bytes,
        fileCount: speechMeasured.fileCount,
        modifiedAt: toIsoOrNull(speechMeasured.latestMtimeMs),
        status: "active",
        protectedReason: null,
        cleanAction: null,
      });
    }

    // 5. Worktrees & scratch folders (discovered through StorageCleanup's shared discovery)
    yield* markAccounted(config.worktreesDir);
    const scratchRootPath = scratchFolderRoot(config.baseDir, path);
    yield* markAccounted(scratchRootPath);
    const [worktreeDiscovery, threadSnapshot, projects, liveTerminalPaths] = yield* Effect.all([
      managedWorktrees.discoverWorktrees.pipe(
        Effect.orElseSucceed((): ManagedWorktrees.ManagedWorktreeDiscovery => ({
          managedRoots: [],
          scratchRoot: null,
          entries: [],
        })),
      ),
      projections.getShellSnapshot().pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed(() => ({ threads: [], archivedThreads: [] })),
      ),
      projectStore.listShells().pipe(Effect.orElseSucceed(() => [])),
      managedWorktrees.listLiveTerminalPaths,
    ]);
    for (const root of worktreeDiscovery.managedRoots) {
      if (isPathInsideRoot(path, baseDirReal, root)) {
        accountedPaths.add(root);
      }
    }
    if (
      worktreeDiscovery.scratchRoot !== null &&
      isPathInsideRoot(path, baseDirReal, worktreeDiscovery.scratchRoot)
    ) {
      accountedPaths.add(worktreeDiscovery.scratchRoot);
    }

    const projectsById = new Map(projects.map((project) => [project.id, project] as const));
    const archivedThreadIds = new Set(threadSnapshot.archivedThreads.map((thread) => thread.id));
    const allThreads = [...threadSnapshot.threads, ...threadSnapshot.archivedThreads];
    const threadsByWorktreeKey = new Map<string, Array<(typeof allThreads)[number]>>();
    for (const thread of allThreads) {
      if (thread.worktreePath === null) continue;
      const resolved = Option.getOrElse(yield* realPathOption(thread.worktreePath), () =>
        path.resolve(thread.worktreePath!),
      );
      const key = pathKey(resolved);
      const existing = threadsByWorktreeKey.get(key) ?? [];
      existing.push(thread);
      threadsByWorktreeKey.set(key, existing);
    }
    const terminalRealPaths = new Set<string>();
    for (const terminalPath of liveTerminalPaths) {
      const resolved = Option.getOrElse(yield* realPathOption(terminalPath), () =>
        path.resolve(terminalPath),
      );
      terminalRealPaths.add(pathKey(resolved));
    }
    const hasOpenTerminalFor = (worktreeReal: string) => {
      const worktreeKey = pathKey(worktreeReal);
      for (const terminalKey of terminalRealPaths) {
        if (terminalKey === worktreeKey || isPathInsideRoot(path, worktreeKey, terminalKey)) {
          return true;
        }
      }
      return false;
    };

    const worktreeItems: Array<StorageUsageItem> = [];
    const chatDataItems: Array<StorageUsageItem> = [];
    let worktreesPartial = false;
    let chatDataPartial = false;
    const nowMs = yield* Clock.currentTimeMillis;
    for (const entry of worktreeDiscovery.entries) {
      const key = pathKey(entry.realPath);
      const measured = yield* measureDirectory(entry.realPath, {
        skipSharedHardlinks: true,
        skipPnpmVirtualStore: true,
      });
      const ownerThreads = threadsByWorktreeKey.get(key) ?? [];
      const activeThread = ownerThreads.find((thread) => !archivedThreadIds.has(thread.id));
      const archivedThread = ownerThreads.find((thread) => archivedThreadIds.has(thread.id));
      const primaryThread = activeThread ?? archivedThread;
      const folderLabel = path.basename(entry.realPath);

      if (entry.scratch) {
        if (measured.partial) chatDataPartial = true;
        const label = primaryThread?.title.trim() ? primaryThread.title : folderLabel;
        chatDataItems.push({
          id: `chat:scratch:${key}`,
          label,
          detail: entry.realPath,
          bytes: measured.bytes,
          fileCount: measured.fileCount,
          modifiedAt: toIsoOrNull(measured.latestMtimeMs),
          status: activeThread ? "active" : "protected",
          protectedReason: activeThread
            ? "Thread files"
            : archivedThread
              ? "Archived thread"
              : "Orphaned thread folder",
          cleanAction: null,
          ...(activeThread ? { threadId: activeThread.id } : {}),
        });
        continue;
      }

      if (measured.partial) worktreesPartial = true;
      const project = primaryThread ? projectsById.get(primaryThread.projectId) : undefined;
      const relativeToManagedRoot = path
        .relative(entry.managedRoot, entry.realPath)
        .replaceAll("\\", "/");
      const label = primaryThread
        ? project
          ? `${project.title} · ${primaryThread.title}`
          : primaryThread.title
        : relativeToManagedRoot.length > 0 && !relativeToManagedRoot.startsWith("..")
          ? relativeToManagedRoot
          : `${path.basename(path.dirname(entry.realPath))}/${folderLabel}`;
      const detail = primaryThread?.branch
        ? `${primaryThread.branch} · ${entry.realPath}`
        : entry.realPath;

      const hasRunningThread = ownerThreads.some(
        (thread) => !ManagedWorktrees.isThreadIdleForWorktreeRemoval(thread, nowMs, serverSettings),
      );
      const openTerminal = hasOpenTerminalFor(entry.realPath);
      let status: StorageUsageItem["status"] = "reclaimable";
      let protectedReason: string | null = null;
      let cleanAction: StorageCleanAction | null = {
        kind: "remove-worktree",
        worktreePath: entry.realPath,
      };
      if (!entry.linked) {
        status = "protected";
        protectedReason = "Not a linked Git worktree";
        cleanAction = null;
      } else if (hasRunningThread) {
        status = "protected";
        protectedReason = "Active session";
        cleanAction = null;
      } else if (openTerminal) {
        status = "protected";
        protectedReason = "Open terminal";
        cleanAction = null;
      }

      worktreeItems.push({
        id: `worktree:${key}`,
        label,
        detail,
        bytes: measured.bytes,
        fileCount: measured.fileCount,
        modifiedAt: toIsoOrNull(measured.latestMtimeMs),
        status,
        protectedReason,
        cleanAction,
      });
    }

    // 6. Database (`statev2.sqlite` + WAL/SHM + optional pre-0.1.0 `state.sqlite`) -> Chat data
    const dbStatus = Option.getOrNull(
      yield* Stream.runHead(databaseStorage.status).pipe(Effect.orElseSucceed(() => Option.none())),
    );
    const mainDbPaths = [config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`];
    let mainDbBytes = 0;
    let mainDbFiles = 0;
    let mainDbMtimeMs: number | null = null;
    for (const dbFile of mainDbPaths) {
      yield* markAccounted(dbFile);
      const file = yield* measureFile(dbFile);
      if (file === null) continue;
      mainDbBytes += file.bytes;
      mainDbFiles += 1;
      if (file.mtimeMs !== null && (mainDbMtimeMs === null || file.mtimeMs > mainDbMtimeMs)) {
        mainDbMtimeMs = file.mtimeMs;
      }
    }
    const dbReclaimableBytes = Math.min(dbStatus?.reclaimableBytes ?? 0, mainDbBytes);
    if (mainDbBytes > 0) {
      chatDataItems.push({
        id: "database:main",
        label: path.basename(config.dbPath),
        detail: path.relative(config.baseDir, config.dbPath) || path.basename(config.dbPath),
        bytes: mainDbBytes,
        fileCount: mainDbFiles,
        modifiedAt: toIsoOrNull(mainDbMtimeMs),
        status: "active",
        protectedReason: null,
        cleanAction: null,
      });
    }
    const legacyDbBase = path.join(path.dirname(config.dbPath), "state.sqlite");
    let legacyDbBytes = 0;
    let legacyDbFiles = 0;
    let legacyDbMtimeMs: number | null = null;
    for (const legacyFile of [legacyDbBase, `${legacyDbBase}-wal`, `${legacyDbBase}-shm`]) {
      yield* markAccounted(legacyFile);
      const file = yield* measureFile(legacyFile);
      if (file === null) continue;
      legacyDbBytes += file.bytes;
      legacyDbFiles += 1;
      if (file.mtimeMs !== null && (legacyDbMtimeMs === null || file.mtimeMs > legacyDbMtimeMs)) {
        legacyDbMtimeMs = file.mtimeMs;
      }
    }
    if (legacyDbBytes > 0) {
      chatDataItems.push({
        id: "database:legacy",
        label: "state.sqlite (pre-0.1.0)",
        detail: "Legacy rollback database · remove via anywork doctor",
        bytes: legacyDbBytes,
        fileCount: legacyDbFiles,
        modifiedAt: toIsoOrNull(legacyDbMtimeMs),
        status: "protected",
        protectedReason: "Rollback backup",
        cleanAction: null,
      });
    }

    // 7. Rebuildable caches (`<baseDir>/caches`)
    const cachesDirReal = yield* realPathOption(config.providerStatusCacheDir);
    if (Option.isSome(cachesDirReal)) accountedPaths.add(cachesDirReal.value);
    const cacheItems: Array<StorageUsageItem> = [];
    let cachesPartial = false;
    if (Option.isSome(cachesDirReal)) {
      const cacheEntries = (yield* fs
        .readDirectory(cachesDirReal.value)
        .pipe(Effect.orElseSucceed((): Array<string> => [])))
        .filter((name) => !name.startsWith("."))
        .toSorted();
      for (const entryName of cacheEntries) {
        const verified = yield* resolveContainedChild(
          cachesDirReal.value,
          path.join(cachesDirReal.value, entryName),
        );
        if (Option.isNone(verified)) continue;
        if (entryName === "acp-registry") {
          // Preserve registry.json & package-installs receipts; measure remaining cache bytes only as clearable.
          const protectedReceipts = new Set<string>();
          for (const keep of ["registry.json", "package-installs"]) {
            const keepReal = yield* realPathOption(path.join(verified.value, keep));
            if (Option.isSome(keepReal)) protectedReceipts.add(keepReal.value);
          }
          const totalMeasured = yield* measureDirectory(verified.value);
          const clearableMeasured = yield* measureDirectory(verified.value, {
            excludeRealPaths: protectedReceipts,
          });
          if (totalMeasured.partial || clearableMeasured.partial) cachesPartial = true;
          if (clearableMeasured.bytes > 0) {
            cacheItems.push({
              id: `cache:${entryName}`,
              label: CACHE_LABELS[entryName] ?? entryName,
              detail: `caches/${entryName}`,
              bytes: clearableMeasured.bytes,
              fileCount: clearableMeasured.fileCount,
              modifiedAt: toIsoOrNull(clearableMeasured.latestMtimeMs),
              status: "reclaimable",
              protectedReason: null,
              cleanAction: { kind: "clear-caches", cacheKey: entryName },
            });
          }
          const protectedBytes = Math.max(0, totalMeasured.bytes - clearableMeasured.bytes);
          if (protectedBytes > 0) {
            cacheItems.push({
              id: "cache:acp-registry-metadata",
              label: "ACP registry index & receipts",
              detail: "caches/acp-registry",
              bytes: protectedBytes,
              fileCount: Math.max(0, totalMeasured.fileCount - clearableMeasured.fileCount),
              modifiedAt: toIsoOrNull(totalMeasured.latestMtimeMs),
              status: "protected",
              protectedReason: "Required by installed ACP agents",
              cleanAction: null,
            });
          }
          continue;
        }

        const measured = yield* measureDirectory(verified.value);
        if (measured.bytes === 0 && measured.fileCount === 0) continue;
        if (measured.partial) cachesPartial = true;
        cacheItems.push({
          id: `cache:${entryName}`,
          label: CACHE_LABELS[entryName] ?? entryName,
          detail: `caches/${entryName}`,
          bytes: measured.bytes,
          fileCount: measured.fileCount,
          modifiedAt: toIsoOrNull(measured.latestMtimeMs),
          status: "reclaimable",
          protectedReason: null,
          cleanAction: { kind: "clear-caches", cacheKey: entryName },
        });
      }
    }

    // 8. Browser & Computer artifacts and Logs (`browser-artifacts` + `computer-artifacts` + `logs`)
    yield* markAccounted(config.browserArtifactsDir);
    yield* markAccounted(config.computerArtifactsDir);
    yield* markAccounted(config.logsDir);
    const artifactLogItems: Array<StorageUsageItem> = [];
    let artifactLogPartial = false;
    const browserMeasured = yield* measureDirectory(config.browserArtifactsDir);
    if (browserMeasured.partial) artifactLogPartial = true;
    if (browserMeasured.bytes > 0 || browserMeasured.fileCount > 0) {
      artifactLogItems.push({
        id: "artifacts:browser",
        label: "Browser captures",
        detail: "userdata/browser-artifacts",
        bytes: browserMeasured.bytes,
        fileCount: browserMeasured.fileCount,
        modifiedAt: toIsoOrNull(browserMeasured.latestMtimeMs),
        status: "reclaimable",
        protectedReason: null,
        cleanAction: { kind: "clear-browser-artifacts" },
      });
    }
    const computerMeasured = yield* measureDirectory(config.computerArtifactsDir);
    if (computerMeasured.partial) artifactLogPartial = true;
    if (computerMeasured.bytes > 0 || computerMeasured.fileCount > 0) {
      artifactLogItems.push({
        id: "artifacts:computer",
        label: "Computer Use captures",
        detail: "userdata/computer-artifacts",
        bytes: computerMeasured.bytes,
        fileCount: computerMeasured.fileCount,
        modifiedAt: toIsoOrNull(computerMeasured.latestMtimeMs),
        status: "reclaimable",
        protectedReason: null,
        cleanAction: { kind: "clear-computer-artifacts" },
      });
    }

    let rotatedLogsBytes = 0;
    let rotatedLogsFiles = 0;
    let rotatedLogsMtimeMs: number | null = null;
    let currentLogsBytes = 0;
    let currentLogsFiles = 0;
    let currentLogsMtimeMs: number | null = null;
    const logsDirReal = yield* realPathOption(config.logsDir);
    if (Option.isSome(logsDirReal)) {
      const pendingLogs = [logsDirReal.value];
      while (pendingLogs.length > 0) {
        const currentDir = pendingLogs.pop()!;
        const names = yield* fs
          .readDirectory(currentDir)
          .pipe(Effect.orElseSucceed((): Array<string> => []));
        for (const name of names) {
          const verified = yield* resolveContainedChild(currentDir, path.join(currentDir, name));
          if (Option.isNone(verified)) continue;
          const stat = yield* fs.lstat(verified.value).pipe(Effect.option);
          if (Option.isNone(stat)) continue;
          if (stat.value.type === "Directory") {
            pendingLogs.push(verified.value);
          } else if (stat.value.type === "File") {
            const bytes = Option.match(stat.value.blocks, {
              onNone: () => Number(stat.value.size),
              onSome: (blocks) => Number(blocks * 512n),
            });
            const mtimeMs = Option.match(stat.value.mtime, {
              onNone: () => null,
              onSome: (d) => d.getTime(),
            });
            if (ROTATED_LOG_PATTERN.test(name)) {
              rotatedLogsBytes += bytes;
              rotatedLogsFiles += 1;
              if (
                mtimeMs !== null &&
                (rotatedLogsMtimeMs === null || mtimeMs > rotatedLogsMtimeMs)
              ) {
                rotatedLogsMtimeMs = mtimeMs;
              }
            } else {
              currentLogsBytes += bytes;
              currentLogsFiles += 1;
              if (
                mtimeMs !== null &&
                (currentLogsMtimeMs === null || mtimeMs > currentLogsMtimeMs)
              ) {
                currentLogsMtimeMs = mtimeMs;
              }
            }
          }
        }
      }
    }
    if (rotatedLogsBytes > 0 || rotatedLogsFiles > 0) {
      artifactLogItems.push({
        id: "logs:rotated",
        label: "Archived logs",
        detail: "Older log files no longer being written to",
        bytes: rotatedLogsBytes,
        fileCount: rotatedLogsFiles,
        modifiedAt: toIsoOrNull(rotatedLogsMtimeMs),
        status: "reclaimable",
        protectedReason: null,
        cleanAction: { kind: "clear-rotated-logs" },
      });
    }
    if (currentLogsBytes > 0 || currentLogsFiles > 0) {
      artifactLogItems.push({
        id: "logs:current",
        label: "Current logs",
        detail: "Active server, provider, and terminal logs",
        bytes: currentLogsBytes,
        fileCount: currentLogsFiles,
        modifiedAt: toIsoOrNull(currentLogsMtimeMs),
        status: "protected",
        protectedReason: "Active log files",
        cleanAction: null,
      });
    }

    // 9. Chat attachments (`userdata/attachments`) -> Chat data
    yield* markAccounted(config.attachmentsDir);
    const attachmentsDirReal = yield* realPathOption(config.attachmentsDir);
    let activeAttachmentBytes = 0;
    let activeAttachmentFiles = 0;
    let activeAttachmentMtimeMs: number | null = null;
    let stalePendingBytes = 0;
    let stalePendingFiles = 0;
    let stalePendingMtimeMs: number | null = null;
    if (Option.isSome(attachmentsDirReal)) {
      const names = yield* fs
        .readDirectory(attachmentsDirReal.value)
        .pipe(Effect.orElseSucceed((): Array<string> => []));
      for (const name of names) {
        const verified = yield* resolveContainedChild(
          attachmentsDirReal.value,
          path.join(attachmentsDirReal.value, name),
        );
        if (Option.isNone(verified)) continue;
        const file = yield* measureFile(verified.value);
        if (file === null) continue;
        if (isStalePendingAttachmentEntry(name, file.mtimeMs, nowMs)) {
          stalePendingBytes += file.bytes;
          stalePendingFiles += 1;
          if (
            file.mtimeMs !== null &&
            (stalePendingMtimeMs === null || file.mtimeMs > stalePendingMtimeMs)
          ) {
            stalePendingMtimeMs = file.mtimeMs;
          }
        } else {
          activeAttachmentBytes += file.bytes;
          activeAttachmentFiles += 1;
          if (
            file.mtimeMs !== null &&
            (activeAttachmentMtimeMs === null || file.mtimeMs > activeAttachmentMtimeMs)
          ) {
            activeAttachmentMtimeMs = file.mtimeMs;
          }
        }
      }
      if (activeAttachmentBytes > 0 || activeAttachmentFiles > 0) {
        chatDataItems.push({
          id: "attachments:active",
          label: "Uploaded attachments",
          detail: "userdata/attachments",
          bytes: activeAttachmentBytes,
          fileCount: activeAttachmentFiles,
          modifiedAt: toIsoOrNull(activeAttachmentMtimeMs),
          status: "active",
          protectedReason: null,
          cleanAction: null,
        });
      }
      if (stalePendingBytes > 0 || stalePendingFiles > 0) {
        chatDataItems.push({
          id: "attachments:stale-pending",
          label: "Expired pending uploads",
          detail: "Incomplete uploads older than retention window",
          bytes: stalePendingBytes,
          fileCount: stalePendingFiles,
          modifiedAt: toIsoOrNull(stalePendingMtimeMs),
          status: "reclaimable",
          protectedReason: null,
          cleanAction: { kind: "clear-stale-attachments" },
        });
      }
    }

    // 10. Remaining files under `baseDir` so category sum equals total AnyWork footprint
    const otherMeasured = yield* measureDirectory(baseDirReal, {
      excludeRealPaths: accountedPaths,
    });
    const otherItems: Array<StorageUsageItem> =
      otherMeasured.bytes > 0
        ? [
            {
              id: "other:app-data",
              label: "Settings, secrets, themes & metadata",
              detail: config.baseDir,
              bytes: otherMeasured.bytes,
              fileCount: otherMeasured.fileCount,
              modifiedAt: toIsoOrNull(otherMeasured.latestMtimeMs),
              status: "protected",
              protectedReason: "Application data",
              cleanAction: null,
            },
          ]
        : [];

    const clearableCacheBytes = cacheItems.reduce(
      (sum, item) => (item.status === "reclaimable" ? sum + item.bytes : sum),
      0,
    );

    const categories: ReadonlyArray<StorageUsageCategory> = [
      buildCategory({
        id: "obsolete-tools",
        items: obsoleteToolItems,
        partial: obsoletePartial,
        cleanAction: obsoleteToolItems.length > 0 ? { kind: "prune-obsolete-tools" } : null,
      }),
      buildCategory({
        id: "worktrees",
        items: worktreeItems,
        partial: worktreesPartial,
        cleanAction: null,
      }),
      buildCategory({
        id: "tools-and-runtimes",
        items: activeToolItems,
        partial: activeToolsPartial,
        cleanAction: null,
      }),
      buildCategory({
        id: "chat-data",
        items: chatDataItems,
        reclaimableBytes: dbReclaimableBytes + stalePendingBytes,
        partial: chatDataPartial,
        cleanAction: stalePendingBytes > 0 ? { kind: "clear-stale-attachments" } : null,
      }),
      buildCategory({
        id: "caches",
        items: cacheItems,
        reclaimableBytes: clearableCacheBytes,
        partial: cachesPartial,
        cleanAction: clearableCacheBytes > 0 ? { kind: "clear-caches" } : null,
      }),
      buildCategory({
        id: "artifacts-and-logs",
        items: artifactLogItems,
        partial: artifactLogPartial,
        cleanAction: rotatedLogsBytes > 0 ? { kind: "clear-rotated-logs" } : null,
      }),
      buildCategory({
        id: "other",
        items: otherItems,
        partial: otherMeasured.partial,
        cleanAction: null,
      }),
    ];

    const finishedMs = yield* Clock.currentTimeMillis;
    return {
      scannedAt: DateTime.formatIso(DateTime.makeUnsafe(finishedMs)),
      durationMs: Math.max(0, finishedMs - startedMs),
      totalBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
      reclaimableBytes: categories.reduce((sum, category) => sum + category.reclaimableBytes, 0),
      volumeTotalBytes: volume?.volumeTotalBytes ?? null,
      volumeAvailableBytes: volume?.volumeAvailableBytes ?? null,
      partial: categories.some((category) => category.partial),
      categories,
    } satisfies StorageUsageSnapshot;
  });

  const inspect: StorageUsage["Service"]["inspect"] = Effect.fn("StorageUsage.inspect")(
    function* (input) {
      const now = yield* Clock.currentTimeMillis;
      if (input?.refresh !== true) {
        const cached = yield* Ref.get(cacheRef);
        if (cached !== null && now < cached.expiresAtMs) {
          return cached.snapshot;
        }
      }

      const existing = yield* Ref.get(inFlightRef);
      if (existing !== null) {
        return yield* Deferred.await(existing);
      }

      const deferred = yield* Deferred.make<StorageUsageSnapshot, StorageUsageError>();
      const claimed = yield* Ref.modify(inFlightRef, (current) =>
        current === null ? ([true, deferred] as const) : ([false, current] as const),
      );
      if (!claimed) {
        const winner = yield* Ref.get(inFlightRef);
        if (winner !== null) return yield* Deferred.await(winner);
      }

      const exit = yield* Effect.exit(scan().pipe(provideFs));
      if (Exit.isSuccess(exit)) {
        const expiresAtMs = (yield* Clock.currentTimeMillis) + CACHE_TTL_MS;
        yield* Ref.set(cacheRef, { snapshot: exit.value, expiresAtMs });
      }
      yield* Ref.set(inFlightRef, null);
      yield* Deferred.done(deferred, exit);
      return yield* exit;
    },
  );

  const removeDirectoryContentsSafely = Effect.fn("StorageUsage.removeDirectoryContentsSafely")(
    function* (rootPath: string) {
      const rootReal = yield* realPathOption(rootPath);
      const parentReal = yield* realPathOption(path.dirname(rootPath));
      if (Option.isNone(rootReal) || Option.isNone(parentReal)) {
        return { removedCount: 0, bytesFreed: 0 };
      }
      if (rootReal.value !== path.join(parentReal.value, path.basename(rootPath))) {
        return { removedCount: 0, bytesFreed: 0 };
      }
      const names = yield* fs
        .readDirectory(rootReal.value)
        .pipe(Effect.orElseSucceed((): Array<string> => []));
      let removedCount = 0;
      let bytesFreed = 0;
      for (const name of names) {
        const verified = yield* resolveContainedChild(
          rootReal.value,
          path.join(rootReal.value, name),
        );
        if (Option.isNone(verified)) continue;
        const measured = yield* measureDirectory(verified.value);
        const result = yield* fs
          .remove(verified.value, { recursive: true, force: true })
          .pipe(Effect.result);
        if (result._tag === "Success") {
          removedCount += Math.max(1, measured.fileCount);
          bytesFreed += measured.bytes;
        }
      }
      return { removedCount, bytesFreed };
    },
  );

  const clean: StorageUsage["Service"]["clean"] = Effect.fn("StorageUsage.clean")(
    function* (input) {
      return yield* cleanGate.withPermits(1)(
        Effect.gen(function* () {
          const { action } = input;
          let bytesFreed = 0;
          let removedCount = 0;
          const skipped: Array<StorageCleanSkippedEntry> = [];

          switch (action.kind) {
            case "prune-obsolete-tools": {
              // 1. Prune ACP Registry obsolete versions when not targeting a specific pinned CLI runtime version.
              if (action.runtimeVersion === undefined) {
                const beforeVersions = yield* acpRegistryCatalog
                  .listInstalledVersions()
                  .pipe(Effect.orElseSucceed(() => []));
                const bytesByPath = new Map<string, number>();
                for (const entry of beforeVersions) {
                  if (entry.status !== "obsolete") continue;
                  if (action.agentId !== undefined && entry.agentId !== action.agentId) continue;
                  if (action.version !== undefined && entry.version !== action.version) continue;
                  const measured = yield* measureDirectory(entry.installPath);
                  bytesByPath.set(entry.installPath, measured.bytes);
                }
                const pruned = yield* acpRegistryCatalog
                  .pruneObsoleteVersions({
                    ...(action.agentId === undefined ? {} : { agentId: action.agentId }),
                    ...(action.version === undefined ? {} : { version: action.version }),
                  })
                  .pipe(
                    Effect.mapError((cause) => new StorageUsageError({ reason: cause.detail })),
                  );
                for (const entry of pruned.removed) {
                  removedCount += 1;
                  bytesFreed += bytesByPath.get(entry.installPath) ?? 0;
                }
                for (const entry of pruned.skipped) {
                  skipped.push({
                    label: `${entry.agentId} ${entry.version}`,
                    reason: entry.reason,
                  });
                }
              }

              // 2. Prune obsolete pinned CLI runtime versions under `<baseDir>/runtime/versions/`
              if (action.agentId === undefined && action.version === undefined) {
                const runtimeVersionsDir = pinnedRuntimeVersionsDir(path, config.baseDir);
                const runtimeVersionsReal = yield* realPathOption(runtimeVersionsDir);
                if (Option.isSome(runtimeVersionsReal)) {
                  const activeVersions = yield* readActivePinnedRuntimeVersions(
                    runtimeVersionsReal.value,
                  );
                  const entries = (yield* fs
                    .readDirectory(runtimeVersionsReal.value)
                    .pipe(Effect.orElseSucceed((): Array<string> => [])))
                    .filter((name) => !name.startsWith("."))
                    .toSorted((left, right) =>
                      right.localeCompare(left, undefined, { numeric: true }),
                    );
                  if (activeVersions.size === 0 && entries.length > 0) {
                    activeVersions.add(entries[0]!);
                  }
                  const targetVersions =
                    action.runtimeVersion === undefined
                      ? entries.filter((name) => !activeVersions.has(name))
                      : entries.filter((name) => name === action.runtimeVersion);
                  for (const versionName of targetVersions) {
                    if (activeVersions.has(versionName)) {
                      skipped.push({
                        label: `AnyWork CLI ${versionName}`,
                        reason: "Currently active runtime version",
                      });
                      continue;
                    }
                    const verified = yield* resolveContainedChild(
                      runtimeVersionsReal.value,
                      path.join(runtimeVersionsReal.value, versionName),
                    );
                    if (Option.isNone(verified)) {
                      skipped.push({
                        label: `AnyWork CLI ${versionName}`,
                        reason: "Outside the managed runtime directory",
                      });
                      continue;
                    }
                    const measured = yield* measureDirectory(verified.value);
                    const removal = yield* fs
                      .remove(verified.value, { recursive: true, force: true })
                      .pipe(Effect.result);
                    if (removal._tag === "Success") {
                      removedCount += 1;
                      bytesFreed += measured.bytes;
                    } else {
                      skipped.push({
                        label: `AnyWork CLI ${versionName}`,
                        reason: "Could not remove runtime version directory",
                      });
                    }
                  }
                }
              }
              break;
            }

            case "clear-caches": {
              const cachesDirReal = yield* realPathOption(config.providerStatusCacheDir);
              if (Option.isSome(cachesDirReal)) {
                const entries =
                  action.cacheKey !== undefined
                    ? [action.cacheKey]
                    : (yield* fs
                        .readDirectory(cachesDirReal.value)
                        .pipe(Effect.orElseSucceed((): Array<string> => []))).filter(
                        (name) => !name.startsWith("."),
                      );
                for (const entryName of entries) {
                  const verified = yield* resolveContainedChild(
                    cachesDirReal.value,
                    path.join(cachesDirReal.value, entryName),
                  );
                  if (Option.isNone(verified)) continue;
                  if (entryName === "acp-registry") {
                    const subEntries = yield* fs
                      .readDirectory(verified.value)
                      .pipe(Effect.orElseSucceed((): Array<string> => []));
                    for (const subName of subEntries) {
                      if (subName === "registry.json" || subName === "package-installs") continue;
                      const subVerified = yield* resolveContainedChild(
                        verified.value,
                        path.join(verified.value, subName),
                      );
                      if (Option.isNone(subVerified)) continue;
                      const measured = yield* measureDirectory(subVerified.value);
                      const removal = yield* fs
                        .remove(subVerified.value, { recursive: true, force: true })
                        .pipe(Effect.result);
                      if (removal._tag === "Success") {
                        removedCount += Math.max(1, measured.fileCount);
                        bytesFreed += measured.bytes;
                      }
                    }
                    continue;
                  }
                  const measured = yield* measureDirectory(verified.value);
                  const removal = yield* fs
                    .remove(verified.value, { recursive: true, force: true })
                    .pipe(Effect.result);
                  if (removal._tag === "Success") {
                    removedCount += Math.max(1, measured.fileCount);
                    bytesFreed += measured.bytes;
                  } else {
                    skipped.push({
                      label: CACHE_LABELS[entryName] ?? entryName,
                      reason: "Could not remove cache directory",
                    });
                  }
                }
              }
              break;
            }

            case "clear-browser-artifacts": {
              const result = yield* removeDirectoryContentsSafely(config.browserArtifactsDir);
              removedCount += result.removedCount;
              bytesFreed += result.bytesFreed;
              break;
            }

            case "clear-computer-artifacts": {
              const result = yield* removeDirectoryContentsSafely(config.computerArtifactsDir);
              removedCount += result.removedCount;
              bytesFreed += result.bytesFreed;
              break;
            }

            case "clear-rotated-logs": {
              const logsDirReal = yield* realPathOption(config.logsDir);
              if (Option.isSome(logsDirReal)) {
                const pending = [logsDirReal.value];
                while (pending.length > 0) {
                  const currentDir = pending.pop()!;
                  const names = yield* fs
                    .readDirectory(currentDir)
                    .pipe(Effect.orElseSucceed((): Array<string> => []));
                  for (const name of names) {
                    const verified = yield* resolveContainedChild(
                      currentDir,
                      path.join(currentDir, name),
                    );
                    if (Option.isNone(verified)) continue;
                    const stat = yield* fs.lstat(verified.value).pipe(Effect.option);
                    if (Option.isNone(stat)) continue;
                    if (stat.value.type === "Directory") {
                      pending.push(verified.value);
                    } else if (stat.value.type === "File" && ROTATED_LOG_PATTERN.test(name)) {
                      const bytes = Option.match(stat.value.blocks, {
                        onNone: () => Number(stat.value.size),
                        onSome: (blocks) => Number(blocks * 512n),
                      });
                      const removal = yield* fs
                        .remove(verified.value, { force: true })
                        .pipe(Effect.result);
                      if (removal._tag === "Success") {
                        removedCount += 1;
                        bytesFreed += bytes;
                      } else {
                        skipped.push({ label: name, reason: "Could not remove rotated log file" });
                      }
                    }
                  }
                }
              }
              break;
            }

            case "clear-stale-attachments": {
              const nowMs = yield* Clock.currentTimeMillis;
              const attachmentsDirReal = yield* realPathOption(config.attachmentsDir);
              let beforeBytes = 0;
              if (Option.isSome(attachmentsDirReal)) {
                const names = yield* fs
                  .readDirectory(attachmentsDirReal.value)
                  .pipe(Effect.orElseSucceed((): Array<string> => []));
                for (const name of names) {
                  const verified = yield* resolveContainedChild(
                    attachmentsDirReal.value,
                    path.join(attachmentsDirReal.value, name),
                  );
                  if (Option.isNone(verified)) continue;
                  const file = yield* measureFile(verified.value);
                  if (file && isStalePendingAttachmentEntry(name, file.mtimeMs, nowMs)) {
                    beforeBytes += file.bytes;
                  }
                }
              }
              const swept = sweepStalePendingAttachments({
                attachmentsDir: config.attachmentsDir,
                nowMs,
              });
              removedCount += swept.deleted;
              if (swept.deleted > 0) bytesFreed += beforeBytes;
              break;
            }

            case "remove-worktree": {
              const removal = yield* managedWorktrees.removeWorktreeNow(action.worktreePath).pipe(
                Effect.mapError(
                  (cause) =>
                    new StorageUsageError({
                      reason:
                        cause.message || "Could not inspect settings while removing worktree.",
                    }),
                ),
              );
              if (removal.removed) {
                removedCount += 1;
                bytesFreed += removal.bytes;
              } else {
                skipped.push({
                  label: path.basename(action.worktreePath),
                  reason: removal.reason,
                });
              }
              break;
            }
          }

          yield* invalidate;
          const snapshot = yield* inspect({ refresh: true });
          return {
            bytesFreed,
            removedCount,
            skipped,
            snapshot,
          } satisfies StorageCleanResult;
        }).pipe(provideFs),
      );
    },
  );

  return StorageUsage.of({
    inspect,
    clean,
    invalidate,
  });
});

export const layer = Layer.effect(StorageUsage, make);
