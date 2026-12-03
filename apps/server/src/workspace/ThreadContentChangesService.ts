import {
  IsoDateTime,
  NonNegativeInt,
  OrchestrationV2GetThreadContentChangesError,
  RunId,
  ThreadId,
  type OrchestrationV2GetThreadContentChangesInput,
  type OrchestrationV2GetThreadContentChangesResult,
  type OrchestrationV2ThreadContentChangeEntry,
  type OrchestrationV2ThreadContentChangeScope,
  type OrchestrationV2ThreadContentChangeSource,
} from "@t3tools/contracts";
import {
  extractPresentedDeliverablesFromToolOutput,
  isPresentFilesToolName,
  PRESENT_FILES_TOOL_NAME,
} from "@t3tools/shared/deliverables";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  fileBasename,
  isHostPath,
  isNetworkPath,
  isWindowsAbsolutePath,
} from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import { scratchFolderRoot } from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";

const MAX_THREAD_CONTENT_CHANGES = 1_000;
const MAX_FAMILY_DEPTH = 4;
const MAX_FAMILY_THREADS = 100;
const MAX_PRIVATE_SCRATCH_DISK_SCAN = 200;

export class ThreadContentChangesService extends Context.Service<
  ThreadContentChangesService,
  {
    readonly listForThread: (
      input: OrchestrationV2GetThreadContentChangesInput,
    ) => Effect.Effect<
      OrchestrationV2GetThreadContentChangesResult,
      OrchestrationV2GetThreadContentChangesError
    >;
  }
>()("t3/workspace/ThreadContentChangesService") {}

interface ThreadLookupRow {
  readonly thread_id: string;
  readonly project_id: string;
  readonly worktree_path: string | null;
}

interface ChildThreadIdRow {
  readonly thread_id: string;
  readonly parent_thread_id?: string | null;
  readonly parent_run_id?: string | null;
}

interface ThreadFileChangeProjectionRow {
  readonly thread_id: string;
  readonly source_kind: string;
  readonly source_id: string;
  readonly run_id: string | null;
  readonly raw_path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly updated_at: string;
}

interface PresentedToolTurnItemRow {
  readonly thread_id: string;
  readonly turn_item_id: string;
  readonly run_id: string | null;
  readonly updated_at: string;
  readonly payload_json: string;
}

interface ResolvedDiskFile {
  readonly scope: OrchestrationV2ThreadContentChangeScope;
  readonly key: string;
  readonly workspaceRelativePath: string | null;
  readonly localPath: string;
  readonly sizeBytes: number;
  readonly updatedAt: string | null;
}

interface RunStatAccumulator {
  additions: number;
  deletions: number;
}

interface MutableFileAggregate {
  readonly id: string;
  readonly scope: OrchestrationV2ThreadContentChangeScope;
  source: OrchestrationV2ThreadContentChangeSource;
  readonly title: string;
  readonly workspaceRelativePath: string | null;
  readonly localPath: string;
  readonly sizeBytes: number;
  updatedAt: string;
  latestRunId: string | null;
  latestEntryId: string | null;
  sourceThreadId: string;
  readonly runIds: Array<string>;
  readonly statsByRunKey: Map<string, RunStatAccumulator>;
}

const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function parseJsonRecord(raw: string): Record<string, unknown> | undefined {
  const decoded = Option.getOrUndefined(decodeJsonUnknown(raw));
  return decoded !== null && typeof decoded === "object" && !Array.isArray(decoded)
    ? (decoded as Record<string, unknown>)
    : undefined;
}

function isWorkspaceInternalPath(posixRelativePath: string): boolean {
  return posixRelativePath.split("/").some((segment) => {
    const normalized = segment.toLowerCase();
    return normalized === ".anywork" || normalized === ".git" || normalized === ".t3";
  });
}

function normalizePosixRelative(rawPath: string): string | null {
  const cleaned = rawPath.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleaned || cleaned.includes("\0")) return null;
  const parts = cleaned.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  return cleaned;
}

function normalizeCanonicalPathKey(filePath: string): string {
  const normalized = filePath.normalize("NFC").replace(/\\/g, "/");
  return isWindowsAbsolutePath(filePath) ? normalized.toLowerCase() : normalized;
}

function compareIsoDesc(left: string, right: string): number {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return rightMs - leftMs;
  }
  return right.localeCompare(left);
}

/**
 * Resolves thread-scoped file changes strictly from `file_change` turn items
 * (including descendant subagent threads and external host paths), `present_files`
 * deliverables, and single-owner scratch workspace disk files.
 */
const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const projectService = yield* ProjectService.ProjectService;
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const workspaceEntriesOpt = yield* Effect.serviceOption(WorkspaceEntries.WorkspaceEntries);

  const canonicalizeRoot = Effect.fn("ThreadContentChangesService.canonicalizeRoot")(function* (
    rawRoot: string,
  ): Effect.fn.Return<string> {
    const resolved = path.resolve(rawRoot);
    return yield* fileSystem.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
  });

  const statInsideWorkspace = Effect.fn("ThreadContentChangesService.statInsideWorkspace")(
    function* (canonicalCwd: string, candidate: string): Effect.fn.Return<ResolvedDiskFile | null> {
      const realTarget = yield* fileSystem
        .realPath(candidate)
        .pipe(Effect.orElseSucceed(() => null));
      if (realTarget === null) return null;
      const rel = path.relative(canonicalCwd, realTarget);
      if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null;
      if (yield* isServerInternalPath(realTarget)) return null;
      const stat = yield* fileSystem.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
      if (stat === null || stat.type !== "File") return null;
      const posixRel = rel.replace(/\\/g, "/");
      if (isWorkspaceInternalPath(posixRel)) return null;
      return {
        scope: "workspace",
        key: `ws:${normalizeCanonicalPathKey(realTarget)}`,
        workspaceRelativePath: posixRel,
        localPath: realTarget,
        sizeBytes: Math.max(0, Math.trunc(Number(stat.size))),
        updatedAt: Option.getOrUndefined(stat.mtime)?.toISOString() ?? null,
      };
    },
  );

  const resolveCandidateFile = Effect.fn("ThreadContentChangesService.resolveCandidateFile")(
    function* (
      canonicalCwd: string | null,
      rawPath: string,
    ): Effect.fn.Return<ResolvedDiskFile | null> {
      const trimmed = rawPath.trim();
      if (!trimmed || trimmed.includes("\0")) return null;

      if (isHostPath(trimmed)) {
        const homeDirectory = yield* HostProcess.HomeDirectory;
        const expanded = expandHomePath(trimmed, homeDirectory);
        if (!path.isAbsolute(expanded) || isNetworkPath(expanded)) return null;
        if (canonicalCwd !== null) {
          const inside = yield* statInsideWorkspace(canonicalCwd, expanded);
          if (inside !== null) return inside;
        }
        const realTarget = yield* fileSystem
          .realPath(expanded)
          .pipe(Effect.orElseSucceed(() => null));
        if (realTarget === null) return null;
        if (yield* isServerInternalPath(realTarget)) return null;
        const stat = yield* fileSystem.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
        if (stat === null || stat.type !== "File") return null;
        return {
          scope: "external",
          key: `ext:${normalizeCanonicalPathKey(realTarget)}`,
          workspaceRelativePath: null,
          localPath: realTarget,
          sizeBytes: Math.max(0, Math.trunc(Number(stat.size))),
          updatedAt: Option.getOrUndefined(stat.mtime)?.toISOString() ?? null,
        };
      }

      if (canonicalCwd === null) return null;
      const cleaned = normalizePosixRelative(trimmed);
      if (cleaned === null) return null;
      const candidate = path.resolve(canonicalCwd, ...cleaned.split("/"));
      return yield* statInsideWorkspace(canonicalCwd, candidate);
    },
  );

  const readThreadAndFamily = Effect.fn("ThreadContentChangesService.readThreadAndFamily")(
    function* (threadId: ThreadId) {
      const threadRows = yield* sql<ThreadLookupRow>`
        SELECT
          thread_id,
          project_id,
          json_extract(payload_json, '$.worktreePath') AS worktree_path
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}
          AND deleted_at IS NULL
        LIMIT 1
      `;
      const thread = threadRows[0] ?? null;
      if (thread === null) {
        return {
          thread: null as ThreadLookupRow | null,
          familyThreadIds: [] as ReadonlyArray<string>,
          rootParentRunIdByThreadId: new Map<string, string>(),
          rows: [] as ReadonlyArray<ThreadFileChangeProjectionRow>,
          worktreeShareCount: 0,
        };
      }

      const familyThreadIds: Array<string> = [thread.thread_id];
      const visited = new Set<string>(familyThreadIds);
      const rootParentRunIdByThreadId = new Map<string, string>();
      let frontier: Array<string> = [thread.thread_id];

      for (let depth = 0; depth < MAX_FAMILY_DEPTH && frontier.length > 0; depth += 1) {
        if (familyThreadIds.length >= MAX_FAMILY_THREADS) break;
        const remaining = MAX_FAMILY_THREADS - familyThreadIds.length;
        const subagentLinks = yield* sql<ChildThreadIdRow>`
          SELECT
            s.child_thread_id AS thread_id,
            s.thread_id AS parent_thread_id,
            s.run_id AS parent_run_id
          FROM orchestration_v2_projection_subagents s
          JOIN orchestration_v2_projection_threads child ON child.thread_id = s.child_thread_id
          LEFT JOIN orchestration_v2_projection_runs parent_run ON parent_run.run_id = s.run_id
          WHERE s.thread_id IN ${sql.in(frontier)}
            AND s.child_thread_id IS NOT NULL
            AND child.deleted_at IS NULL
            AND (s.run_id IS NULL OR parent_run.status IS NOT 'rolled_back')
          LIMIT ${remaining}
        `;
        const lineageChildren = yield* sql<ChildThreadIdRow>`
          SELECT
            thread_id,
            json_extract(payload_json, '$.lineage.parentThreadId') AS parent_thread_id
          FROM orchestration_v2_projection_threads
          WHERE json_extract(payload_json, '$.lineage.parentThreadId') IN ${sql.in(frontier)}
            AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
            AND deleted_at IS NULL
          LIMIT ${remaining}
        `;
        const nextFrontier: Array<string> = [];
        for (const child of [...subagentLinks, ...lineageChildren]) {
          if (visited.has(child.thread_id)) continue;
          visited.add(child.thread_id);
          familyThreadIds.push(child.thread_id);
          nextFrontier.push(child.thread_id);
          const inheritedRunId =
            child.parent_thread_id === thread.thread_id
              ? (child.parent_run_id ?? null)
              : child.parent_thread_id
                ? (rootParentRunIdByThreadId.get(child.parent_thread_id) ?? null)
                : null;
          if (inheritedRunId) {
            rootParentRunIdByThreadId.set(child.thread_id, inheritedRunId);
          }
          if (familyThreadIds.length >= MAX_FAMILY_THREADS) break;
        }
        frontier = nextFrontier;
      }

      const rows = yield* sql<ThreadFileChangeProjectionRow>`
        SELECT
          fc.thread_id,
          fc.source_kind,
          fc.source_id,
          fc.run_id,
          fc.raw_path,
          fc.additions,
          fc.deletions,
          fc.updated_at
        FROM orchestration_v2_projection_thread_file_changes fc
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = fc.run_id
        WHERE fc.thread_id IN ${sql.in(familyThreadIds)}
          AND fc.source_kind = 'file_change'
          AND (fc.run_id IS NULL OR r.status IS NOT 'rolled_back')
        ORDER BY fc.updated_at DESC
      `;

      const presentFilesPattern = `%${PRESENT_FILES_TOOL_NAME}%`;
      const presentedToolRows = yield* sql<PresentedToolTurnItemRow>`
        SELECT
          ti.thread_id,
          ti.turn_item_id,
          ti.run_id,
          ti.updated_at,
          ti.payload_json
        FROM orchestration_v2_projection_turn_items ti
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ti.run_id
        WHERE ti.thread_id IN ${sql.in(familyThreadIds)}
          AND ti.type = 'dynamic_tool'
          AND ti.status = 'completed'
          AND ti.payload_json LIKE ${presentFilesPattern}
          AND (ti.run_id IS NULL OR r.status IS NOT 'rolled_back')
        ORDER BY ti.updated_at DESC
      `;

      const presentedRows: Array<ThreadFileChangeProjectionRow> = [];
      for (const item of presentedToolRows) {
        const parsed = parseJsonRecord(item.payload_json);
        const toolName = typeof parsed?.toolName === "string" ? parsed.toolName : null;
        if (!isPresentFilesToolName(toolName)) continue;
        for (const presented of extractPresentedDeliverablesFromToolOutput(parsed?.output)) {
          presentedRows.push({
            thread_id: item.thread_id,
            source_kind: "file_change",
            source_id: item.turn_item_id,
            run_id: item.run_id,
            raw_path: presented.isWorkspaceFile === false ? presented.path : presented.relativePath,
            additions: 0,
            deletions: 0,
            updated_at: item.updated_at,
          });
        }
      }

      const combinedRows = presentedRows.length === 0 ? rows : [...rows, ...presentedRows];

      let worktreeShareCount = 0;
      if (thread.worktree_path) {
        const countRows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM orchestration_v2_projection_threads
          WHERE json_extract(payload_json, '$.worktreePath') = ${thread.worktree_path}
            AND deleted_at IS NULL
        `;
        worktreeShareCount = Number(countRows[0]?.count ?? 0);
      }

      return {
        thread,
        familyThreadIds,
        rootParentRunIdByThreadId,
        rows: combinedRows,
        worktreeShareCount,
      };
    },
  );

  const listForThread: ThreadContentChangesService["Service"]["listForThread"] = Effect.fn(
    "ThreadContentChangesService.listForThread",
  )(function* (input) {
    const dbState = yield* readThreadAndFamily(input.threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetThreadContentChangesError({
            threadId: input.threadId,
            message: "Failed to read thread content changes.",
            cause,
          }),
      ),
    );

    if (dbState.thread === null) {
      return { files: [], truncated: false };
    }

    const projectSnapshot = yield* projectService.snapshot.pipe(Effect.orElseSucceed(() => null));
    const project =
      projectSnapshot?.projects.find(
        (candidate) => candidate.id === dbState.thread!.project_id && candidate.deletedAt === null,
      ) ?? null;

    const rawCwd = dbState.thread.worktree_path ?? project?.workspaceRoot ?? null;
    const canonicalCwd = rawCwd ? yield* canonicalizeRoot(rawCwd) : null;

    const uniqueRawPaths = [...new Set(dbState.rows.map((row) => row.raw_path))];
    const resolvedEntries = yield* Effect.forEach(
      uniqueRawPaths,
      (rawPath) => resolveCandidateFile(canonicalCwd, rawPath),
      { concurrency: 16 },
    );
    const resolvedByRawPath = new Map<string, ResolvedDiskFile | null>();
    for (let index = 0; index < uniqueRawPaths.length; index += 1) {
      resolvedByRawPath.set(uniqueRawPaths[index]!, resolvedEntries[index] ?? null);
    }

    const byFileKey = new Map<string, MutableFileAggregate>();

    for (const row of dbState.rows) {
      const resolved = resolvedByRawPath.get(row.raw_path) ?? null;
      if (resolved === null) continue;

      const sourceKind: OrchestrationV2ThreadContentChangeSource = "file_change";
      const attributedRunId =
        row.thread_id === dbState.thread.thread_id
          ? row.run_id
          : (dbState.rootParentRunIdByThreadId.get(row.thread_id) ?? row.run_id);
      const runKey = `${row.thread_id}:${row.run_id ?? "__runless__"}`;
      const additions = Math.max(0, Math.trunc(Number(row.additions) || 0));
      const deletions = Math.max(0, Math.trunc(Number(row.deletions) || 0));

      let aggregate = byFileKey.get(resolved.key);
      if (!aggregate) {
        aggregate = {
          id: resolved.key,
          scope: resolved.scope,
          source: sourceKind,
          title: fileBasename(resolved.workspaceRelativePath ?? resolved.localPath),
          workspaceRelativePath: resolved.workspaceRelativePath,
          localPath: resolved.localPath,
          sizeBytes: resolved.sizeBytes,
          updatedAt: row.updated_at,
          latestRunId: attributedRunId,
          latestEntryId: row.source_id,
          sourceThreadId: row.thread_id,
          runIds: attributedRunId ? [attributedRunId] : [],
          statsByRunKey: new Map(),
        };
        byFileKey.set(resolved.key, aggregate);
      } else {
        const isNewer = compareIsoDesc(row.updated_at, aggregate.updatedAt) < 0;
        if (isNewer) {
          aggregate.updatedAt = row.updated_at;
          aggregate.latestRunId = attributedRunId;
          aggregate.latestEntryId = row.source_id;
          aggregate.sourceThreadId = row.thread_id;
        } else if (aggregate.latestEntryId === null && aggregate.latestRunId === attributedRunId) {
          aggregate.latestEntryId = row.source_id;
        }
        if (attributedRunId && !aggregate.runIds.includes(attributedRunId)) {
          if (isNewer) {
            aggregate.runIds.unshift(attributedRunId);
          } else {
            aggregate.runIds.push(attributedRunId);
          }
        }
      }

      let runStats = aggregate.statsByRunKey.get(runKey);
      if (!runStats) {
        runStats = {
          additions: 0,
          deletions: 0,
        };
        aggregate.statsByRunKey.set(runKey, runStats);
      }
      runStats.additions += additions;
      runStats.deletions += deletions;
    }

    // For a private single-thread scratch folder, also pick up shell-created files on disk.
    if (
      canonicalCwd !== null &&
      dbState.thread.worktree_path !== null &&
      dbState.worktreeShareCount === 1 &&
      Option.isSome(workspaceEntriesOpt)
    ) {
      const scratchRoot = yield* canonicalizeRoot(scratchFolderRoot(serverConfig.baseDir, path));
      const isPrivateScratchDir =
        canonicalCwd !== scratchRoot &&
        KnownWorkspaces.isWithinRoot(path, canonicalCwd, scratchRoot);
      if (isPrivateScratchDir) {
        const scanned = yield* workspaceEntriesOpt.value
          .search({
            cwd: canonicalCwd,
            query: "",
            limit: MAX_PRIVATE_SCRATCH_DISK_SCAN,
            kind: "file",
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (scanned !== null) {
          const candidateRelPaths = scanned.entries
            .filter((entry) => entry.kind === "file" && entry.ignored !== true)
            .map((entry) => entry.path);
          const diskFiles = yield* Effect.forEach(
            candidateRelPaths,
            (relPath) => resolveCandidateFile(canonicalCwd, relPath),
            { concurrency: 16 },
          );
          for (const disk of diskFiles) {
            if (disk === null || byFileKey.has(disk.key)) continue;
            byFileKey.set(disk.key, {
              id: disk.key,
              scope: "workspace",
              source: "workspace",
              title: fileBasename(disk.workspaceRelativePath ?? disk.localPath),
              workspaceRelativePath: disk.workspaceRelativePath,
              localPath: disk.localPath,
              sizeBytes: disk.sizeBytes,
              updatedAt: disk.updatedAt ?? "1970-01-01T00:00:00.000Z",
              latestRunId: null,
              latestEntryId: null,
              sourceThreadId: dbState.thread.thread_id,
              runIds: [],
              statsByRunKey: new Map(),
            });
          }
        }
      }
    }

    const entries: Array<OrchestrationV2ThreadContentChangeEntry> = [...byFileKey.values()].map(
      (record) => {
        let additions = 0;
        let deletions = 0;
        for (const runStats of record.statsByRunKey.values()) {
          additions += runStats.additions;
          deletions += runStats.deletions;
        }
        return {
          id: record.id,
          scope: record.scope,
          source: record.source,
          title: record.title,
          workspaceRelativePath: record.workspaceRelativePath,
          localPath: record.localPath,
          additions: NonNegativeInt.make(additions),
          deletions: NonNegativeInt.make(deletions),
          sizeBytes: NonNegativeInt.make(record.sizeBytes),
          updatedAt: IsoDateTime.make(record.updatedAt),
          latestRunId: record.latestRunId ? RunId.make(record.latestRunId) : null,
          latestEntryId: record.latestEntryId,
          sourceThreadId: ThreadId.make(record.sourceThreadId),
          runIds: record.runIds.map((id) => RunId.make(id)),
        };
      },
    );

    entries.sort((left, right) => {
      const timeOrder = compareIsoDesc(left.updatedAt, right.updatedAt);
      if (timeOrder !== 0) return timeOrder;
      return (left.localPath ?? left.title).localeCompare(right.localPath ?? right.title);
    });

    const truncated = entries.length > MAX_THREAD_CONTENT_CHANGES;
    return {
      files: truncated ? entries.slice(0, MAX_THREAD_CONTENT_CHANGES) : entries,
      truncated,
    };
  });

  return {
    listForThread,
  };
});

export const layer = Layer.effect(ThreadContentChangesService, make);
