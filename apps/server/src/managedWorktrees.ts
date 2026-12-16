// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import {
  GitCommandError,
  OrchestrationV2ProviderSessionJson,
  type OrchestrationV2ThreadShell,
  type ServerSettings,
  type ServerSettingsError,
  type TerminalSummary,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveWorktreeT3Home } from "@t3tools/shared/devHome";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isNetworkPath, isWslSharePath } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { parse as parseYaml } from "yaml";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import { MAX_OVERDUE_ARM_MS } from "./orchestration-v2/UsageLimitRecoveryWorker.ts";
import { scratchFolderRoot } from "./project/ManagedProjectFolders.ts";
import * as Settings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import { isLinkedWorktree, removeLinkedWorktree } from "./vcs/worktreeRemoval.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "./worktreesDirectory.ts";

const decodeSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);
// pnpm 11 writes this file as JSON, older versions as YAML.
const decodePnpmModulesManifest = Schema.decodeUnknownEffect(
  Schema.Struct({
    storeDir: Schema.String,
    virtualStoreDir: Schema.optional(Schema.String),
  }),
);

class PnpmModulesManifestParseError extends Schema.TaggedError<PnpmModulesManifestParseError>()(
  "PnpmModulesManifestParseError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not parse the pnpm modules manifest.";
  }
}

class WorktreeDirectoryReadError extends Schema.TaggedError<WorktreeDirectoryReadError>()(
  "WorktreeDirectoryReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read a worktree directory.";
  }
}

const QUEUED_TURN_START_GRACE_MS = 2 * 60 * 1_000;

function toEpochMillisOrNull(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

/** Absolute age bounds clock skew in both directions and expires stale pre-adoption data. */
function threadHasQueuedTurnStart(
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "latestUserMessageAt"
    | "latestRunRequestedAt"
    | "latestRunStartedAt"
    | "latestRunCompletedAt"
    | "latestRunId"
    | "status"
  >,
  nowMs: number,
): boolean {
  const messageAtMs = toEpochMillisOrNull(thread.latestUserMessageAt);
  if (messageAtMs === null || thread.status === "failed") return false;
  const age = nowMs - messageAtMs;
  if (Number.isNaN(age) || Math.abs(age) > QUEUED_TURN_START_GRACE_MS) return false;
  if (thread.latestRunId === null) return true;
  return [
    toEpochMillisOrNull(thread.latestRunRequestedAt),
    toEpochMillisOrNull(thread.latestRunStartedAt),
    toEpochMillisOrNull(thread.latestRunCompletedAt),
  ].every((value) => value === null || value < messageAtMs);
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const isGitCommandError = Schema.is(GitCommandError);
const errorCode = (error: PlatformError) =>
  error.cause instanceof Error && "code" in error.cause ? error.cause.code : undefined;

function removalFailureReason(error: { readonly message: string }) {
  return isGitCommandError(error)
    ? `${error.command}: ${error.detail.split(/\r?\n/)[0]}${error.reason ? ` (${error.reason})` : ""}`
    : (error.message.split(/\r?\n/)[0] ?? error.message);
}

type LimitRecoverySettings = Pick<ServerSettings, "autoResumeLimitedThreads">;

// A run held for its usage-limit reset has its work still ahead of it.
function heldForLimitRecovery(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null
  )
    return false;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  const recovery = thread.limitRecovery;
  if (recovery?.runId === thread.latestRunId && recovery.resetAt === thread.usageLimitResetAt)
    return recovery.autoResume;
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt) ||
    now - resetMs > MAX_OVERDUE_ARM_MS
  )
    return false;
  return settings.autoResumeLimitedThreads;
}

export function isThreadIdleForWorktreeRemoval(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  return (
    thread.worktreePath !== null &&
    thread.activeRunId === null &&
    (thread.status === "idle" ||
      thread.status === "completed" ||
      thread.status === "interrupted" ||
      thread.status === "failed" ||
      thread.status === "cancelled" ||
      thread.status === "rolled_back") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now) &&
    !heldForLimitRecovery(thread, now, settings)
  );
}

export interface ManagedWorktreeEntry {
  readonly realPath: string;
  readonly managedRoot: string;
  readonly scratch: boolean;
  readonly linked: boolean;
  readonly referenced: boolean;
}

export interface ManagedWorktreeDiscovery {
  readonly managedRoots: ReadonlyArray<string>;
  readonly scratchRoot: string | null;
  readonly entries: ReadonlyArray<ManagedWorktreeEntry>;
}

export type RemoveWorktreeNowResult =
  | { readonly removed: true; readonly bytes: number }
  | { readonly removed: false; readonly reason: string };

export class ManagedWorktrees extends Context.Service<
  ManagedWorktrees,
  {
    readonly discoverWorktrees: Effect.Effect<ManagedWorktreeDiscovery, ServerSettingsError>;
    readonly removeWorktreeNow: (
      worktreePath: string,
    ) => Effect.Effect<RemoveWorktreeNowResult, ServerSettingsError>;
    readonly listLiveTerminalPaths: Effect.Effect<ReadonlyArray<string>>;
  }
>()("t3/managedWorktrees") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const terminals = yield* TerminalManager.TerminalManager;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const provideFs = Effect.provide(
    Layer.merge(Layer.succeed(FileSystem.FileSystem, fs), Layer.succeed(Path.Path, path)),
  );

  const liveTerminals = new Map<string, Map<string, TerminalSummary>>();
  const noteTerminal = (terminal: TerminalSummary) => {
    const threadTerminals =
      liveTerminals.get(terminal.threadId) ?? new Map<string, TerminalSummary>();
    threadTerminals.set(terminal.terminalId, terminal);
    liveTerminals.set(terminal.threadId, threadTerminals);
  };
  const unsubscribe = yield* terminals.subscribeMetadata((event) =>
    Effect.sync(() => {
      if (event.type === "snapshot") {
        liveTerminals.clear();
        for (const terminal of event.terminals) noteTerminal(terminal);
      } else if (event.type === "upsert") {
        noteTerminal(event.terminal);
      } else {
        const threadTerminals = liveTerminals.get(event.threadId);
        threadTerminals?.delete(event.terminalId);
        if (threadTerminals?.size === 0) liveTerminals.delete(event.threadId);
      }
    }),
  );
  yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

  const isWindows = yield* HostProcess.isWindows;
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  const inside = (root: string, target: string) => {
    const relative = path.relative(pathKey(root), pathKey(target));
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };

  const sharedPnpmVirtualStore = Effect.fnUntraced(
    function* (root: string) {
      const nodeModules = path.join(root, "node_modules");
      const text = yield* fs.readFileString(path.join(nodeModules, ".modules.yaml"));
      const manifest = yield* decodePnpmModulesManifest(
        yield* Effect.try({
          try: () => parseYaml(text),
          catch: (cause) => new PnpmModulesManifestParseError({ cause }),
        }),
      );
      if (isNetworkPath(manifest.storeDir) || isNetworkPath(manifest.virtualStoreDir ?? "")) {
        return null;
      }
      const virtualStore = path.resolve(nodeModules, manifest.virtualStoreDir ?? ".pnpm");
      const [store, virtual] = yield* Effect.all([
        fs.stat(manifest.storeDir),
        fs.stat(virtualStore),
      ]);
      return store.dev === virtual.dev ? virtualStore : null;
    },
    Effect.orElseSucceed(() => null),
  );

  const measureWorktree = Effect.fn("ManagedWorktrees.measureWorktree")(
    function* (worktreePath: string) {
      const root = yield* fs.realPath(worktreePath);
      const skipped = yield* sharedPnpmVirtualStore(root);
      const incomplete = { bytes: null, reason: "worktree could not be fully inspected" };
      const repositories = new Set([pathKey(root)]);
      const moduleStores: string[] = [];
      if (yield* fs.exists(path.join(root, ".gitmodules"))) {
        const submodules = yield* git.execute({
          operation: "ManagedWorktrees.nestedRepositories",
          cwd: root,
          args: [
            "submodule",
            "foreach",
            "--recursive",
            "--quiet",
            'printf "%s\\0" "$toplevel/$sm_path"',
          ],
          maxOutputBytes: 64 * 1024,
        });
        if (submodules.stdoutTruncated || submodules.stderrTruncated) return incomplete;
        for (const submodule of submodules.stdout.split("\0").filter(Boolean)) {
          repositories.add(pathKey(path.resolve(submodule)));
          repositories.add(pathKey(path.resolve(submodule, ".git")));
          moduleStores.push(pathKey(path.resolve(submodule, ".git", "modules")));
        }
      }
      // Git status omits ignored repositories, and worktree remove deletes them.
      const isNestedRepository = (target: string, names: ReadonlyArray<string>) => {
        const key = pathKey(target);
        if (
          repositories.has(key) ||
          moduleStores.some((store) => key === store || inside(store, key))
        )
          return false;
        const markers = new Set(names.map((name) => name.toLowerCase()));
        return (
          markers.has(".git") ||
          (markers.has("head") && markers.has("objects") && markers.has("refs"))
        );
      };
      const pending = [root];
      let entries = 1;
      let bytes = 0;
      while (pending.length > 0) {
        const inspected = yield* Effect.forEach(
          pending.splice(-8),
          Effect.fnUntraced(function* (target) {
            const empty = { target, bytes: 0, names: [], children: [] };
            const inStore = skipped !== null && (target === skipped || inside(skipped, target));
            const stat = yield* fs.lstat(target);
            if (stat.type === "SymbolicLink") return empty;
            if ((yield* fs.realPath(target)) !== target) return null;
            if (stat.type === "Directory") {
              if (!inStore) {
                const names = yield* fs.readDirectory(target);
                return { target, bytes: 0, names, children: names };
              }
              // The store is excluded from reclaimed bytes; only walk its directories for nested repos.
              const dirents = yield* Effect.tryPromise({
                try: () => NodeFSP.readdir(target, { withFileTypes: true }),
                catch: (cause) => new WorktreeDirectoryReadError({ cause }),
              });
              return {
                target,
                bytes: 0,
                names: dirents.map((entry) => entry.name),
                children: dirents.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
              };
            }
            if (inStore) return empty;
            if (stat.type !== "File" || Option.getOrElse(stat.nlink, () => 1n) !== 1n) return empty;
            const fileBytes = Option.match(stat.blocks, {
              onNone: () => Number(stat.size),
              onSome: (blocks) => Number(blocks * 512n),
            });
            return { ...empty, bytes: fileBytes };
          }),
          { concurrency: "unbounded" },
        );
        for (const result of inspected) {
          if (result === null) return incomplete;
          if (isNestedRepository(result.target, result.names))
            return { bytes: null, reason: "contains a nested Git repository" };
          bytes += result.bytes;
          entries += result.names.length;
          if (entries > 2_000_000) return incomplete;
          for (const name of result.children) {
            const child = path.join(result.target, name);
            if (!inside(root, child)) return incomplete;
            pending.push(child);
          }
        }
      }
      return { bytes, reason: null };
    },
    Effect.timeout("30 seconds"),
    Effect.orElseSucceed(() => ({ bytes: null, reason: "worktree could not be fully inspected" })),
  );

  const containsProjectRoot = Effect.fn("ManagedWorktrees.containsProjectRoot")(function* (
    worktreePaths: ReadonlyArray<string>,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
  ) {
    const contains = (projectPath: string) =>
      worktreePaths.some(
        (worktreePath) =>
          pathKey(projectPath) === pathKey(worktreePath) || inside(worktreePath, projectPath),
      );
    for (const project of projects) {
      const projectPath = path.resolve(project.workspaceRoot);
      if (contains(projectPath)) return true;
      const realPath = yield* fs
        .realPath(projectPath)
        .pipe(Effect.orElseSucceed(() => projectPath));
      if (contains(realPath)) return true;
    }
    return false;
  });

  const resolveManagedWorktreeRoots = Effect.fn("ManagedWorktrees.resolveManagedWorktreeRoots")(
    function* (serverSettings: ServerSettings) {
      const roots: Array<string> = [];
      const isWorktreeDevHome =
        (yield* resolveWorktreeT3Home(config.baseDir).pipe(provideFs)) ===
        path.resolve(config.baseDir);
      for (const directory of isWorktreeDevHome
        ? [config.worktreesDir]
        : managedWorktreesDirectories(serverSettings, config.worktreesDir, path, home)) {
        const root = yield* fs.exists(directory).pipe(
          Effect.flatMap((exists) => (exists ? fs.realPath(directory) : Effect.succeed(null))),
          Effect.orElseSucceed(() => null),
        );
        if (root !== null && !isFilesystemRoot(root, path)) roots.push(root);
      }
      const scratchRoot = yield* fs
        .realPath(scratchFolderRoot(config.baseDir, path))
        .pipe(Effect.orElseSucceed(() => null));
      return { roots, scratchRoot };
    },
  );

  const discoverWorktrees: Effect.Effect<ManagedWorktreeDiscovery, ServerSettingsError> =
    Effect.gen(function* () {
      const serverSettings = yield* settingsService.getSettings;
      const { roots, scratchRoot } = yield* resolveManagedWorktreeRoots(serverSettings);
      const projects = yield* projectStore.listShells().pipe(Effect.orElseSucceed(() => []));
      const rows = yield* sql<{ worktreePath: string }>`
        SELECT DISTINCT
          CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
            AS "worktreePath"
        FROM orchestration_v2_projection_threads
        WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
          IS NOT NULL
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed((): ReadonlyArray<{ readonly worktreePath: string }> => []),
      );
      const referenced = new Set<string>();
      const referencedRealPaths: Array<string> = [];
      for (const row of rows) {
        const resolved = path.resolve(row.worktreePath);
        referenced.add(pathKey(resolved));
        if (isWslSharePath(row.worktreePath)) continue;
        const real = yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
        referenced.add(pathKey(real));
        referencedRealPaths.push(real);
      }
      const referencedAncestors = new Set<string>();
      for (let ancestor of referenced) {
        while (roots.some((root) => inside(root, ancestor))) {
          ancestor = pathKey(path.dirname(ancestor));
          referencedAncestors.add(ancestor);
        }
      }
      const resolvedProjects = yield* Effect.forEach(
        yield* Effect.filter(
          projects.filter((project) => !isWslSharePath(project.workspaceRoot)),
          (project) =>
            fs.exists(path.resolve(project.workspaceRoot)).pipe(Effect.orElseSucceed(() => true)),
        ),
        (project) => {
          const resolved = path.resolve(project.workspaceRoot);
          return fs.realPath(resolved).pipe(
            Effect.orElseSucceed(() => resolved),
            Effect.map((realPath) => ({ resolved, realPath })),
          );
        },
      );
      const projectRoots = resolvedProjects.flatMap(({ resolved, realPath }) => [
        resolved,
        realPath,
      ]);
      const inProject = (target: string, managedRoot: string) =>
        projectRoots.some(
          (root) =>
            !inside(root, managedRoot) &&
            (pathKey(root) === pathKey(target) || inside(root, target)),
        );

      const directories = Effect.fnUntraced(function* (parent: string, managedRoot: string | null) {
        const skipped = (target: string) => managedRoot !== null && inProject(target, managedRoot);
        if (skipped(parent)) return [];
        const result: string[] = [];
        for (const name of yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []))) {
          const target = path.join(parent, name);
          if (!inside(parent, target) || skipped(target)) continue;
          const directory = yield* Effect.gen(function* () {
            if (pathKey(yield* fs.realPath(target)) !== pathKey(target)) return false;
            return (yield* fs.stat(target)).type === "Directory";
          }).pipe(Effect.orElseSucceed(() => false));
          if (directory) result.push(target);
        }
        return result;
      });

      const gitRepositoryRoot = Effect.fnUntraced(function* (root: string) {
        let current = path.resolve(root);
        while (true) {
          if (
            yield* fs.exists(path.join(current, ".git")).pipe(Effect.orElseSucceed(() => false))
          ) {
            return current;
          }
          const parent = path.dirname(current);
          if (parent === current) return null;
          current = parent;
        }
      });

      let registered: ReadonlyArray<string> | undefined;
      const nestedWorktrees = Effect.fnUntraced(function* (folder: string, managedRoot: string) {
        if (yield* fs.exists(path.join(folder, ".git")).pipe(Effect.orElseSucceed(() => false))) {
          return [];
        }
        if (registered === undefined) {
          const gitRoots = new Map<string, string>();
          for (const { realPath } of resolvedProjects) {
            const gitRoot = yield* gitRepositoryRoot(realPath);
            if (gitRoot === null) continue;
            const key = pathKey(gitRoot);
            if (!gitRoots.has(key)) gitRoots.set(key, realPath);
          }
          registered = (yield* Effect.forEach(gitRoots.values(), (root) =>
            git.listWorktreePaths(root).pipe(Effect.orElseSucceed((): string[] => [])),
          )).flat();
        }
        const gitNested = yield* Effect.filter(
          registered.filter(
            (worktree) => inside(folder, worktree) && !inProject(worktree, managedRoot),
          ),
          (worktree) =>
            Effect.gen(function* () {
              if (pathKey(yield* fs.realPath(worktree)) !== pathKey(worktree)) return false;
              return yield* isLinkedWorktree(worktree).pipe(provideFs);
            }).pipe(Effect.orElseSucceed(() => false)),
        );
        const combined = new Map<string, string>(
          gitNested.map((worktree) => [pathKey(worktree), worktree] as const),
        );
        for (const candidate of referencedRealPaths) {
          const key = pathKey(candidate);
          if (
            combined.has(key) ||
            !inside(folder, candidate) ||
            inProject(candidate, managedRoot)
          ) {
            continue;
          }
          const valid = yield* Effect.gen(function* () {
            if (pathKey(yield* fs.realPath(candidate)) !== key) return false;
            return (yield* fs.stat(candidate)).type === "Directory";
          }).pipe(Effect.orElseSucceed(() => false));
          if (valid) combined.set(key, candidate);
        }
        return [...combined.values()];
      });

      const discovered = new Map<string, ManagedWorktreeEntry>();
      const record = Effect.fnUntraced(
        function* (
          worktreePath: string,
          managedRoot: string,
          scratch: boolean,
          knownLinked?: boolean,
        ) {
          const key = pathKey(worktreePath);
          const isReferenced = referenced.has(key);
          if (
            discovered.has(key) ||
            (!isReferenced && referencedAncestors.has(key)) ||
            projectRoots.some((root) => pathKey(root) === key || inside(worktreePath, root))
          ) {
            return;
          }
          const linked =
            knownLinked ??
            ((yield* fs
              .exists(path.join(worktreePath, ".git"))
              .pipe(Effect.orElseSucceed(() => false))) &&
              (yield* isLinkedWorktree(worktreePath).pipe(
                provideFs,
                Effect.orElseSucceed(() => false),
              )));
          discovered.set(key, {
            realPath: worktreePath,
            managedRoot,
            scratch,
            linked,
            referenced: isReferenced,
          });
        },
        Effect.orElseSucceed(() => undefined),
      );

      for (const root of roots) {
        for (const projectDirectory of yield* directories(root, root)) {
          yield* Effect.gen(function* () {
            const dirKey = pathKey(projectDirectory);
            const gitPath = path.join(projectDirectory, ".git");
            if (yield* fs.exists(gitPath).pipe(Effect.orElseSucceed(() => false))) {
              const linked = yield* isLinkedWorktree(projectDirectory).pipe(
                provideFs,
                Effect.orElseSucceed(() => false),
              );
              yield* record(projectDirectory, root, false, linked);
              return;
            }
            if (referenced.has(dirKey)) {
              yield* record(projectDirectory, root, false, false);
              return;
            }
            for (const worktreePath of yield* directories(projectDirectory, root)) {
              const nested = yield* nestedWorktrees(worktreePath, root);
              for (const target of nested.length > 0 ? nested : [worktreePath]) {
                yield* record(target, root, false);
              }
            }
          }).pipe(Effect.orElseSucceed(() => undefined));
        }
      }
      if (scratchRoot !== null) {
        for (const folder of yield* directories(scratchRoot, null)) {
          yield* record(folder, scratchRoot, true, false);
        }
      }

      return {
        managedRoots: roots,
        scratchRoot,
        entries: [...discovered.values()],
      } satisfies ManagedWorktreeDiscovery;
    }).pipe(Effect.withSpan("ManagedWorktrees.discoverWorktrees"));

  const hiddenTrackedChange = Effect.fn("ManagedWorktrees.hiddenTrackedChange")(function* (
    cwd: string,
  ) {
    const inspect = (args: string[], stdin?: string) =>
      git.execute({
        operation: "ManagedWorktrees.hiddenTrackedChanges",
        cwd,
        args,
        ...(stdin === undefined ? {} : { stdin }),
        maxOutputBytes: 1024 * 1024,
      });
    const sparse = yield* inspect([
      "config",
      "--type=bool",
      "--default=false",
      "core.sparseCheckout",
    ]);
    const hiddenTag = sparse.stdout.trim() === "true" ? /^[a-z]$/ : /^(?:S|[a-z])$/;
    const flagged: Array<{ readonly mode: string; readonly id: string; readonly file: string }> =
      [];
    let overflow = false;
    yield* git.execute({
      operation: "ManagedWorktrees.hiddenTrackedChanges",
      cwd,
      args: ["-c", "core.quotePath=false", "ls-files", "-s", "-v"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
      keepLineCallbacksAfterTruncation: true,
      progress: {
        onStdoutLine: (line) =>
          Effect.sync(() => {
            const match = /^(\S) (\d+) ([0-9a-f]+) \d\t(.*)$/s.exec(line);
            if (match === null || !hiddenTag.test(match[1]!) || match[2] === "160000") return;
            if (flagged.length < 10_000)
              flagged.push({ mode: match[2]!, id: match[3]!, file: match[4]! });
            else overflow = true;
          }),
      },
    });
    if (overflow) return "hidden tracked files exceed the inspection limit";
    const reason = (file: string) => `has uncommitted changes hidden from git status (${file})`;
    const unreadable = flagged.find(({ file }) => file.startsWith('"') || file.includes("\uFFFD"));
    if (unreadable !== undefined) return reason(unreadable.file);
    const onDisk = yield* Effect.forEach(
      flagged,
      (entry) => {
        const file = path.join(cwd, entry.file);
        return fs.readLink(file).pipe(
          Effect.map((target) => ({ ...entry, type: "SymbolicLink", target })),
          Effect.catchIf(
            (error) => errorCode(error) === "EINVAL",
            () => fs.stat(file).pipe(Effect.map((info) => ({ ...entry, type: info.type }))),
          ),
          Effect.catchIf(
            (error) => errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR",
            () => Effect.succeed(null),
          ),
        );
      },
      { concurrency: 16 },
    );
    const files: Array<{ readonly id: string; readonly file: string }> = [];
    const linkFiles: typeof files = [];
    for (const entry of onDisk) {
      if (entry === null) continue;
      if (entry.type === "File") (entry.mode === "120000" ? linkFiles : files).push(entry);
      else if (!("target" in entry) || entry.mode !== "120000") return reason(entry.file);
      else if (
        (yield* inspect(["hash-object", "--stdin"], entry.target)).stdout.trim() !== entry.id
      )
        return reason(entry.file);
    }
    const hashPaths = (entries: ReadonlyArray<{ readonly file: string }>, flags: string[]) =>
      entries.length === 0
        ? Effect.succeed([])
        : inspect(
            ["hash-object", ...flags, "--stdin-paths"],
            entries.map(({ file }) => `${file}\n`).join(""),
          ).pipe(Effect.map((result) => result.stdout.split("\n")));
    const worktreeIds = yield* hashPaths(files, []);
    const linkIds = yield* hashPaths(linkFiles, ["--no-filters"]);
    const changed =
      files.find(({ id }, i) => worktreeIds[i] !== id) ??
      linkFiles.find(({ id }, i) => linkIds[i] !== id);
    return changed === undefined ? null : reason(changed.file);
  });

  const worktreeRepository = Effect.fn("ManagedWorktrees.worktreeRepository")(function* (
    worktreePath: string,
  ) {
    const commonDir = yield* git.execute({
      operation: "ManagedWorktrees.worktreeRepository",
      cwd: worktreePath,
      args: ["rev-parse", "--git-common-dir"],
    });
    const resolved = path.resolve(worktreePath, commonDir.stdout.trim());
    return path.basename(resolved) === ".git" ? path.dirname(resolved) : resolved;
  });

  const localChangesReason = Effect.fn("ManagedWorktrees.localChangesReason")(function* (
    cwd: string,
  ) {
    const status = yield* git.execute({
      operation: "ManagedWorktrees.localChanges",
      cwd,
      args: ["status", "--porcelain=v1", "-z", "--ignore-submodules=none", "--untracked-files=all"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
    });
    if (status.stdoutTruncated) return "local changes exceed the inspection limit";
    const records = status.stdout.split("\0").filter(Boolean);
    let count = 0;
    for (let i = 0; i < records.length; i++) {
      count++;
      if (/^[RC]|^.[RC]/.test(records[i]!)) i++;
    }
    if (count > 0) return `has uncommitted changes (${count} ${count === 1 ? "file" : "files"})`;
    return yield* hiddenTrackedChange(cwd);
  });

  const submoduleRemoval = Effect.fn("ManagedWorktrees.submoduleRemoval")(
    function* (cwd: string) {
      const inspect = (args: string[], maxOutputBytes = 64 * 1024) =>
        git.execute({
          operation: "ManagedWorktrees.submodules",
          cwd,
          args,
          maxOutputBytes,
        });
      const admin = yield* inspect(["rev-parse", "--absolute-git-dir"]);
      if (admin.stdoutTruncated || admin.stderrTruncated)
        return { force: false, reason: "submodule inspection exceeded the limit" };
      const modules = path.join(admin.stdout.replace(/\n$/, ""), "modules");
      const stored = yield* fs.exists(modules);
      if (!stored && !(yield* fs.exists(path.join(cwd, ".gitmodules"))))
        return { force: false, reason: null };
      const populated = yield* inspect([
        "submodule",
        "foreach",
        "--recursive",
        "--quiet",
        'printf "%s\\0" "$toplevel/$sm_path"',
      ]);
      if (populated.stdoutTruncated || populated.stderrTruncated)
        return { force: false, reason: "submodule inspection exceeded the limit" };
      const paths = populated.stdout.split("\0").filter(Boolean);
      const pending = [modules];
      for (const submodule of paths) {
        const directory = yield* inspect(["-C", submodule, "rev-parse", "--absolute-git-dir"]);
        if (directory.stdoutTruncated || directory.stderrTruncated)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        pending.push(directory.stdout.replace(/\n$/, ""));
      }
      const visited = new Set<string>();
      while (pending.length > 0) {
        const directory = pending.pop()!;
        if (!(yield* fs.exists(directory))) continue;
        const canonical = yield* fs.realPath(directory);
        if (visited.has(canonical)) continue;
        visited.add(canonical);
        if (visited.size > 10_000)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        if ((yield* fs.stat(directory)).type !== "Directory")
          return { force: false, reason: "submodule repository could not be inspected" };
        if (yield* fs.exists(path.join(directory, "HEAD"))) {
          const unpushed = yield* inspect([
            "--git-dir",
            directory,
            "--work-tree",
            cwd,
            "rev-list",
            "--max-count=1",
            "HEAD",
            "--exclude=refs/t3/*",
            "--all",
            "--reflog",
            "--not",
            "--remotes",
          ]);
          if (unpushed.stdoutTruncated || unpushed.stderrTruncated)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          if (unpushed.stdout.trim() !== "")
            return { force: false, reason: "submodule has commits not on a remote-tracking ref" };
          pending.push(path.join(directory, "modules"));
        } else {
          for (const name of yield* fs.readDirectory(directory))
            pending.push(path.join(directory, name));
        }
      }
      for (const submodule of paths) {
        const changes = yield* localChangesReason(submodule);
        if (changes !== null) return { force: false, reason: `submodule ${changes}` };
      }
      const force = stored || paths.length > 0;
      if (force) {
        const root = yield* fs.realPath(cwd);
        const populatedPaths = new Set(paths.map(pathKey));
        const unchecked: string[] = [];
        for (const repository of [root, ...paths]) {
          const index = yield* inspect(
            ["-C", repository, "ls-files", "--stage", "-z"],
            16 * 1024 * 1024,
          );
          if (index.stdoutTruncated || index.stderrTruncated)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          for (const entry of index.stdout.split("\0")) {
            if (!entry.startsWith("160000 ")) continue;
            const submodule = path.resolve(repository, entry.slice(entry.indexOf("\t") + 1));
            if (!inside(root, submodule))
              return { force: false, reason: "submodules could not be inspected" };
            if (!populatedPaths.has(pathKey(submodule)) && (yield* fs.exists(submodule)))
              unchecked.push(submodule);
          }
        }
        let inspected = unchecked.length;
        while (unchecked.length > 0) {
          if (inspected > 10_000)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          const target = unchecked.pop()!;
          if (
            (yield* fs.realPath(target)) !== path.resolve(target) ||
            (yield* fs.stat(target)).type !== "Directory"
          )
            return { force: false, reason: "submodule has local files" };
          if (path.basename(target) === "node_modules") continue;
          const names = yield* fs.readDirectory(target);
          inspected += names.length;
          for (const name of names) unchecked.push(path.join(target, name));
        }
      }
      return { force, reason: null };
    },
    Effect.orElseSucceed(() => ({ force: false, reason: "submodules could not be inspected" })),
  );

  const runGitRemoval = Effect.fn("ManagedWorktrees.runGitRemoval")(function* (
    cwd: string,
    args: string[],
    command: string,
  ) {
    const result = yield* git.execute({
      operation: "ManagedWorktrees.removeWorktreeNow",
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs: 300_000,
    });
    if (result.exitCode !== 0)
      return yield* new GitCommandError({
        operation: "ManagedWorktrees.removeWorktreeNow",
        command,
        cwd,
        detail: result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
      });
  });

  const removeWorktreeNow = Effect.fn("ManagedWorktrees.removeWorktreeNow")(function* (
    requestedPath: string,
  ): Effect.fn.Return<RemoveWorktreeNowResult, ServerSettingsError> {
    if (!path.isAbsolute(requestedPath) || path.resolve(requestedPath) !== requestedPath) {
      return { removed: false, reason: "Worktree path must be an absolute normalized path." };
    }
    const exists = yield* fs.exists(requestedPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return { removed: false, reason: "Worktree directory no longer exists." };
    }
    const stat = yield* fs.lstat(requestedPath).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type !== "Directory") {
      return { removed: false, reason: "Worktree path is not a regular directory." };
    }
    const serverSettings = yield* settingsService.getSettings;
    const { roots: managedRoots } = yield* resolveManagedWorktreeRoots(serverSettings);
    const realPathOption = yield* fs.realPath(requestedPath).pipe(Effect.option);
    const realParentOption = yield* fs.realPath(path.dirname(requestedPath)).pipe(Effect.option);
    if (Option.isNone(realPathOption) || Option.isNone(realParentOption)) {
      return { removed: false, reason: "Could not resolve worktree directory." };
    }
    const realPath = realPathOption.value;
    if (realPath !== path.join(realParentOption.value, path.basename(requestedPath))) {
      return { removed: false, reason: "Worktree is a symbolic link." };
    }
    if (!managedRoots.some((root) => inside(root, realPath))) {
      return { removed: false, reason: "Outside the managed worktree folder." };
    }
    const linked = yield* isLinkedWorktree(realPath).pipe(
      provideFs,
      Effect.orElseSucceed(() => false),
    );
    if (!linked) {
      return { removed: false, reason: "Directory is not a linked Git worktree." };
    }

    const now = yield* Clock.currentTimeMillis;
    const projects = yield* projectStore.listShells().pipe(Effect.orElseSucceed(() => []));
    const targetKey = pathKey(realPath);
    const worktreePaths = [requestedPath, realPath];

    const checkOccupied = Effect.fnUntraced(function* (candidate: string) {
      const resolved = path.resolve(candidate);
      const candidateReal = yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
      return worktreePaths.some((worktree) =>
        [resolved, candidateReal].some(
          (cwd) => pathKey(cwd) === pathKey(worktree) || inside(worktree, cwd),
        ),
      );
    });

    const checkRuntimeBlockers = Effect.fnUntraced(function* () {
      const latestProjects = yield* projectStore.listShells();
      if (yield* containsProjectRoot(worktreePaths, latestProjects)) {
        return "Contains a project checkout.";
      }
      for (const terminal of [...liveTerminals.values()].flatMap((entries) => [
        ...entries.values(),
      ])) {
        if (terminal.status !== "starting" && terminal.status !== "running") continue;
        if (
          (terminal.worktreePath !== null && (yield* checkOccupied(terminal.worktreePath))) ||
          (yield* checkOccupied(terminal.cwd))
        ) {
          return "An open terminal is using this worktree.";
        }
      }
      const bindings = yield* projections.getThreadWorktreePaths({ includeArchived: true });
      for (const binding of bindings) {
        const bindingReal = yield* fs
          .realPath(path.resolve(binding.worktreePath))
          .pipe(Effect.orElseSucceed(() => path.resolve(binding.worktreePath)));
        if (pathKey(bindingReal) !== targetKey) continue;
        const shell = yield* projections.getThreadShell(binding.threadId);
        if (shell !== null && !isThreadIdleForWorktreeRemoval(shell, now, serverSettings)) {
          return "A thread using this worktree is still running or has pending work.";
        }
      }
      const sessionRows = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_provider_sessions
        WHERE status != 'stopped'
      `.pipe(NodeSqliteClient.readOnly);
      const sessions = yield* Effect.forEach(sessionRows, (row) =>
        decodeSession(row.payload_json).pipe(Effect.option),
      );
      for (const sessionOption of sessions) {
        if (Option.isNone(sessionOption)) continue;
        const session = sessionOption.value;
        if ((yield* checkOccupied(session.cwd)) && (yield* providerSessions.isLive(session.id))) {
          return "An active provider session is using this worktree.";
        }
      }
      return null;
    });

    const initialBlocker = yield* checkRuntimeBlockers().pipe(
      Effect.orElseSucceed(() => "Could not verify worktree activity."),
    );
    if (initialBlocker !== null) return { removed: false, reason: initialBlocker };

    const inspection = yield* measureWorktree(realPath);
    if (inspection.reason !== null) return { removed: false, reason: inspection.reason };
    const measuredBytes = inspection.bytes ?? 0;

    return yield* withWorkspaceLease(
      realPath,
      Effect.gen(function* () {
        const leasedBlocker = yield* checkRuntimeBlockers();
        if (leasedBlocker !== null) return { removed: false as const, reason: leasedBlocker };

        const localChanges = yield* localChangesReason(realPath);
        if (localChanges !== null) {
          return { removed: false as const, reason: sentence(localChanges) };
        }
        const submodules = yield* submoduleRemoval(realPath);
        if (submodules.reason !== null) {
          return { removed: false as const, reason: sentence(submodules.reason) };
        }
        if (submodules.force) {
          const finalChanges = yield* localChangesReason(realPath);
          if (finalChanges !== null) {
            return { removed: false as const, reason: sentence(finalChanges) };
          }
        }
        const repository = yield* worktreeRepository(realPath);
        yield* removeLinkedWorktree({
          operation: "ManagedWorktrees.removeWorktreeNow",
          cwd: repository,
          worktreePath: realPath,
          force: submodules.force,
          execute: git.execute,
          run: (args) => runGitRemoval(repository, [...args], "git worktree remove"),
        }).pipe(provideFs);

        for (const project of projects) {
          const projectReal = yield* fs
            .realPath(project.workspaceRoot)
            .pipe(Effect.orElseSucceed(() => project.workspaceRoot));
          if (pathKey(projectReal) === pathKey(repository)) {
            yield* gitManager.invalidateStatus(project.workspaceRoot);
          }
        }
        yield* Effect.logInfo("storage usage removed managed worktree", { worktreePath: realPath });
        return { removed: true as const, bytes: measuredBytes };
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          removed: false as const,
          reason: removalFailureReason(error),
        }),
      ),
    );
  });

  const listLiveTerminalPaths = Effect.sync(() => {
    const paths = new Set<string>();
    for (const terminal of [...liveTerminals.values()].flatMap((entries) => [
      ...entries.values(),
    ])) {
      if (terminal.status !== "starting" && terminal.status !== "running") continue;
      if (terminal.worktreePath !== null) paths.add(terminal.worktreePath);
      paths.add(terminal.cwd);
    }
    return [...paths];
  });

  return ManagedWorktrees.of({
    discoverWorktrees,
    removeWorktreeNow,
    listLiveTerminalPaths,
  });
});

export const layer = Layer.effect(ManagedWorktrees, make);
