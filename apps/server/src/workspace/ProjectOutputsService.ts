import {
  IsoDateTime,
  NonNegativeInt,
  ProjectTrackedOutputsError,
  type OfficeHostApp,
  type ProjectListTrackedOutputsInput,
  type ProjectListTrackedOutputsResult,
  type ProjectTrackedOutputEntry,
  type ProjectTrackedOutputHostApp,
  type ProjectTrackedOutputSource,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import {
  classifyDeliverableCategory,
  deliverableFileNameOf,
  isLikelyDeliverablePath,
} from "@t3tools/shared/deliverables";
import {
  deriveThreadOfficeChanges,
  extractDocumentTitleFromUrl,
  isGenericOfficeDocumentTitle,
  isHttpDocumentUrl,
  matchWorkspaceEntryForOfficeDocument,
  normalizeDocumentIdentityKey,
  normalizeLocalDocumentPath,
  officeDocumentsMatch,
  officeOperationFromToolName,
  resolveOfficeToolSummary,
  type OfficeToolChangeItemInput,
} from "@t3tools/shared/officeToolSummary";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as OfficeAutomationBroker from "../mcp/OfficeAutomationBroker.ts";
import { resolveWorkspaceRelativeOfficeDocumentPath } from "../mcp/OfficeThreadBinding.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";

const MAX_PROJECT_THREADS_SCAN = 200;
const MAX_PROJECT_CHECKPOINTS_SCAN = 1_000;
const MAX_PROJECT_FILE_CHANGE_ITEMS_SCAN = 2_000;
const MAX_PROJECT_OFFICE_ITEMS_SCAN = 1_500;
const MAX_WORKSPACE_DELIVERABLE_SCAN = 160;
const MAX_OUTPUTS_RETURNED = 200;
const MAX_THREAD_IDS_PER_OUTPUT = 24;

export class ProjectOutputsService extends Context.Service<
  ProjectOutputsService,
  {
    readonly listTrackedOutputs: (
      input: ProjectListTrackedOutputsInput,
    ) => Effect.Effect<
      ProjectListTrackedOutputsResult,
      ProjectTrackedOutputsError | KnownWorkspaces.UnknownWorkspaceError
    >;
  }
>()("t3/workspace/ProjectOutputsService") {}

interface ThreadRow {
  readonly thread_id: string;
  readonly title: string;
  readonly updated_at: string;
  readonly payload_json: string;
}

interface CheckpointRow {
  readonly thread_id: string;
  readonly checkpoint_id: string;
  readonly run_id: string | null;
  readonly status: string;
  readonly captured_at: string;
  readonly payload_json: string;
}

interface FileChangeTurnItemRow {
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly turn_item_id: string;
  readonly updated_at: string;
  readonly payload_json: string;
}

interface OfficeTurnItemRow {
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly turn_item_id: string;
  readonly status: string;
  readonly updated_at: string;
  readonly payload_json: string;
}

interface RunTerminalEntryRow {
  readonly run_id: string;
  readonly turn_item_id: string;
  readonly message_id: string | null;
}

interface WorkspaceFileStat {
  readonly relativePath: string;
  readonly sizeBytes: number;
  readonly updatedAt: string | null;
}

interface ThreadOutputLocation {
  updatedAt: string;
  runId: string | null;
  entryId: string | null;
}

interface MutableOutputRecord {
  id: string;
  relativePath: string;
  updatedAt: string;
  sizeBytes: number;
  hasAiEdit: boolean;
  threadIds: Array<string>;
  latestLocationByThreadId: Map<string, ThreadOutputLocation>;
  source: ProjectTrackedOutputSource;
  title?: string;
  hostApp?: ProjectTrackedOutputHostApp;
  documentUrl: string | null;
  isWorkspaceFile: boolean;
  editCount: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJsonRecord(raw: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function normalizePosixRelative(rawPath: string): string | null {
  const cleaned = rawPath.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleaned || cleaned.includes("\0")) return null;
  const parts = cleaned.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  return cleaned;
}

function parseOfficeHostApp(value: unknown): OfficeHostApp | null {
  return value === "word" || value === "excel" || value === "powerpoint" ? value : null;
}

function parseThreadOfficeDocuments(
  payload: Record<string, unknown> | undefined,
): ReadonlyArray<ThreadOfficeDocument> {
  const raw = payload?.officeDocuments;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const docs: Array<ThreadOfficeDocument> = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const hostApp = parseOfficeHostApp(rec.hostApp);
    const documentTitle = typeof rec.documentTitle === "string" ? rec.documentTitle.trim() : "";
    const lastActiveAt = typeof rec.lastActiveAt === "string" ? rec.lastActiveAt.trim() : "";
    if (!hostApp || !documentTitle || !lastActiveAt) continue;
    docs.push({
      hostApp,
      documentTitle,
      documentUrl:
        typeof rec.documentUrl === "string" && rec.documentUrl.trim()
          ? rec.documentUrl.trim()
          : null,
      workspaceRelativePath:
        typeof rec.workspaceRelativePath === "string" && rec.workspaceRelativePath.trim()
          ? rec.workspaceRelativePath.trim()
          : null,
      lastActiveAt: IsoDateTime.make(lastActiveAt),
    });
  }
  return docs;
}

function compareIsoDesc(left: string, right: string): number {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return rightMs - leftMs;
  }
  return right.localeCompare(left);
}

function recordThreadId(
  target: MutableOutputRecord,
  threadId: string | null | undefined,
  newer: boolean,
) {
  const trimmed = threadId?.trim();
  if (!trimmed) return;
  const existingIndex = target.threadIds.indexOf(trimmed);
  if (existingIndex === -1) {
    if (newer) {
      target.threadIds.unshift(trimmed);
    } else {
      target.threadIds.push(trimmed);
    }
    if (target.threadIds.length > MAX_THREAD_IDS_PER_OUTPUT) {
      target.threadIds.length = MAX_THREAD_IDS_PER_OUTPUT;
    }
  } else if (newer && existingIndex > 0) {
    target.threadIds.splice(existingIndex, 1);
    target.threadIds.unshift(trimmed);
  }
}

function recordThreadLocation(
  target: MutableOutputRecord,
  threadId: string | null | undefined,
  location: {
    readonly updatedAt: string;
    readonly runId: string | null | undefined;
    readonly entryId: string | null | undefined;
  },
) {
  const trimmedThreadId = threadId?.trim();
  if (!trimmedThreadId) return;
  const runId = location.runId?.trim() || null;
  const entryId = location.entryId?.trim() || null;
  if (runId === null && entryId === null) return;
  const existing = target.latestLocationByThreadId.get(trimmedThreadId);
  if (!existing) {
    target.latestLocationByThreadId.set(trimmedThreadId, {
      updatedAt: location.updatedAt,
      runId,
      entryId,
    });
    return;
  }
  const isNewer = compareIsoDesc(location.updatedAt, existing.updatedAt) < 0;
  if (runId !== null && existing.runId === runId) {
    if (isNewer) {
      existing.updatedAt = location.updatedAt;
      if (entryId !== null) existing.entryId = entryId;
    } else if (existing.entryId === null && entryId !== null) {
      existing.entryId = entryId;
    }
    return;
  }
  if (isNewer) {
    target.latestLocationByThreadId.set(trimmedThreadId, {
      updatedAt: location.updatedAt,
      runId,
      entryId,
    });
  }
}

function hasOfficeExtension(name: string | null | undefined): boolean {
  if (!name) return false;
  return /\.(?:docx?|xlsx?|xlsm|csv|pptx?|pptm)$/i.test(name.trim());
}

function extractFileChangePaths(
  payload: Record<string, unknown> | undefined,
): ReadonlyArray<string> {
  if (!payload) return [];
  const paths: Array<string> = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length > 0 && !paths.includes(trimmed)) {
      paths.push(trimmed);
    }
  };
  push(payload.fileName);
  if (Array.isArray(payload.changes)) {
    for (const change of payload.changes) {
      const rec = asRecord(change);
      push(rec?.path);
    }
  }
  return paths;
}

/**
 * Resolves a unified, server-authoritative list of project deliverables across:
 * 1. Orchestration V2 Git checkpoints and `file_change` turn items
 * 2. Thread-bound Office documents, historical Office tool mutations, and live Office hosts
 * 3. Workspace deliverable files on disk (for accurate size and modification times)
 */
export const make = Effect.gen(function* () {
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const projectService = yield* ProjectService.ProjectService;
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const officeBrokerOpt = yield* Effect.serviceOption(
    OfficeAutomationBroker.OfficeAutomationBroker,
  );
  const workspaceEntriesOpt = yield* Effect.serviceOption(WorkspaceEntries.WorkspaceEntries);

  const canonicalizeRoot = Effect.fn("ProjectOutputsService.canonicalizeRoot")(function* (
    rawRoot: string,
  ): Effect.fn.Return<string> {
    const resolved = path.resolve(rawRoot);
    return yield* fileSystem.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
  });

  const statResolvedWorkspaceFile = Effect.fn("ProjectOutputsService.statResolvedWorkspaceFile")(
    function* (
      canonicalCwd: string,
      candidate: string,
    ): Effect.fn.Return<WorkspaceFileStat | null> {
      const realTarget = yield* fileSystem
        .realPath(candidate)
        .pipe(Effect.orElseSucceed(() => null));
      if (realTarget === null) return null;
      const rel = path.relative(canonicalCwd, realTarget);
      if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null;
      const stat = yield* fileSystem.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
      if (stat === null || stat.type !== "File") return null;
      const updatedAt = Option.getOrUndefined(stat.mtime)?.toISOString() ?? null;
      return {
        relativePath: rel.replace(/\\/g, "/"),
        sizeBytes: Math.max(0, Math.trunc(Number(stat.size))),
        updatedAt,
      };
    },
  );

  const statWorkspaceRegularFile = Effect.fn("ProjectOutputsService.statWorkspaceRegularFile")(
    function* (
      canonicalCwd: string,
      relativePath: string,
    ): Effect.fn.Return<WorkspaceFileStat | null> {
      const cleaned = normalizePosixRelative(relativePath);
      if (cleaned === null) return null;
      const candidate = path.resolve(canonicalCwd, ...cleaned.split("/"));
      return yield* statResolvedWorkspaceFile(canonicalCwd, candidate);
    },
  );

  const statWorkspaceCandidatePath = Effect.fn("ProjectOutputsService.statWorkspaceCandidatePath")(
    function* (canonicalCwd: string, rawPath: string): Effect.fn.Return<WorkspaceFileStat | null> {
      const trimmed = rawPath.trim();
      if (!trimmed || trimmed.includes("\0")) return null;
      if (path.isAbsolute(trimmed)) {
        return yield* statResolvedWorkspaceFile(canonicalCwd, trimmed);
      }
      return yield* statWorkspaceRegularFile(canonicalCwd, trimmed);
    },
  );

  const statExternalLocalFile = Effect.fn("ProjectOutputsService.statExternalLocalFile")(function* (
    localPath: string,
  ): Effect.fn.Return<number> {
    if (isNetworkPath(localPath)) return 0;
    const resolved = path.resolve(localPath);
    if (yield* isServerInternalPath(resolved)) return 0;
    const stat = yield* fileSystem.stat(resolved).pipe(Effect.orElseSucceed(() => null));
    if (stat === null || stat.type !== "File") return 0;
    return Math.max(0, Math.trunc(Number(stat.size)));
  });

  const readSessionDeliverableRows = Effect.fn("ProjectOutputsService.readSessionDeliverableRows")(
    function* (projectIds: ReadonlyArray<string>, worktreePathCandidates: ReadonlyArray<string>) {
      const threads =
        projectIds.length > 0
          ? yield* sql<ThreadRow>`
              SELECT thread_id, title, updated_at, payload_json
              FROM orchestration_v2_projection_threads
              WHERE project_id IN ${sql.in(projectIds)}
                AND deleted_at IS NULL
              ORDER BY updated_at DESC
              LIMIT ${MAX_PROJECT_THREADS_SCAN}
            `
          : yield* sql<ThreadRow>`
              SELECT thread_id, title, updated_at, payload_json
              FROM orchestration_v2_projection_threads
              WHERE json_extract(payload_json, '$.worktreePath') IN ${sql.in(worktreePathCandidates)}
                AND deleted_at IS NULL
              ORDER BY updated_at DESC
              LIMIT ${MAX_PROJECT_THREADS_SCAN}
            `;

      if (threads.length === 0) {
        return {
          threads,
          checkpoints: [] as ReadonlyArray<CheckpointRow>,
          fileChangeItems: [] as ReadonlyArray<FileChangeTurnItemRow>,
          officeItems: [] as ReadonlyArray<OfficeTurnItemRow>,
        };
      }

      const threadIds = threads.map((row) => row.thread_id);
      const [checkpoints, fileChangeItems, officeItems] = yield* Effect.all([
        sql<CheckpointRow>`
          SELECT thread_id, checkpoint_id, run_id, status, captured_at, payload_json
          FROM orchestration_v2_projection_checkpoints
          WHERE thread_id IN ${sql.in(threadIds)}
            AND status = 'ready'
          ORDER BY captured_at DESC
          LIMIT ${MAX_PROJECT_CHECKPOINTS_SCAN}
        `,
        sql<FileChangeTurnItemRow>`
          SELECT thread_id, run_id, turn_item_id, updated_at, payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id IN ${sql.in(threadIds)}
            AND type = 'file_change'
            AND status IN ('completed', 'failed', 'interrupted')
          ORDER BY updated_at DESC
          LIMIT ${MAX_PROJECT_FILE_CHANGE_ITEMS_SCAN}
        `,
        sql<OfficeTurnItemRow>`
          SELECT thread_id, run_id, turn_item_id, status, updated_at, payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id IN ${sql.in(threadIds)}
            AND type = 'dynamic_tool'
            AND status IN ('completed', 'failed', 'interrupted')
            AND (
              payload_json LIKE '%word_%'
              OR payload_json LIKE '%excel_%'
              OR payload_json LIKE '%ppt_%'
              OR payload_json LIKE '%office_%'
            )
          ORDER BY updated_at DESC
          LIMIT ${MAX_PROJECT_OFFICE_ITEMS_SCAN}
        `,
      ]);

      return { threads, checkpoints, fileChangeItems, officeItems };
    },
  );

  const listTrackedOutputs: ProjectOutputsService["Service"]["listTrackedOutputs"] = Effect.fn(
    "ProjectOutputsService.listTrackedOutputs",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const canonicalCwd = yield* canonicalizeRoot(input.cwd);

    const byWorkspacePath = new Map<string, MutableOutputRecord>();

    // Locate all non-deleted projects rooted at `canonicalCwd`.
    const projectSnapshot = yield* projectService.snapshot.pipe(Effect.orElseSucceed(() => null));
    const matchedProjectIds: Array<string> = [];
    if (projectSnapshot !== null) {
      for (const project of projectSnapshot.projects) {
        if (project.deletedAt !== null) continue;
        const resolvedRoot = yield* canonicalizeRoot(project.workspaceRoot);
        if (resolvedRoot === canonicalCwd) {
          matchedProjectIds.push(project.id);
        }
      }
    }

    const worktreePathCandidates = [...new Set([path.resolve(input.cwd), canonicalCwd])];

    const sessionRows = yield* readSessionDeliverableRows(
      matchedProjectIds,
      worktreePathCandidates,
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => ({ ...rows, queried: true })),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to query session deliverables for project outputs", {
          cwd: input.cwd,
          cause,
        }).pipe(
          Effect.as({
            threads: [] as ReadonlyArray<ThreadRow>,
            checkpoints: [] as ReadonlyArray<CheckpointRow>,
            fileChangeItems: [] as ReadonlyArray<FileChangeTurnItemRow>,
            officeItems: [] as ReadonlyArray<OfficeTurnItemRow>,
            queried: false,
          }),
        ),
      ),
    );

    const projectThreadIds = new Set(sessionRows.threads.map((row) => row.thread_id));
    const hasCompleteThreadSet =
      sessionRows.queried &&
      matchedProjectIds.length > 0 &&
      sessionRows.threads.length < MAX_PROJECT_THREADS_SCAN;
    const threadTitleById = new Map<string, string>();
    const threadOfficeDocsByThreadId = new Map<string, ReadonlyArray<ThreadOfficeDocument>>();
    const threadUpdatedAtByThreadId = new Map<string, string>();

    for (const row of sessionRows.threads) {
      threadUpdatedAtByThreadId.set(row.thread_id, row.updated_at);
      const trimmedTitle = row.title.trim();
      if (trimmedTitle.length > 0) {
        threadTitleById.set(row.thread_id, trimmedTitle);
      }
      const parsed = parseJsonRecord(row.payload_json);
      const docs = parseThreadOfficeDocuments(parsed);
      if (docs.length > 0) {
        threadOfficeDocsByThreadId.set(row.thread_id, docs);
      }
    }

    const statCache = new Map<string, WorkspaceFileStat | null>();
    const cachedWorkspaceStat = Effect.fn("ProjectOutputsService.cachedWorkspaceStat")(function* (
      rawRelPath: string,
    ) {
      const cleaned = normalizePosixRelative(rawRelPath);
      if (cleaned === null) return null;
      if (statCache.has(cleaned)) return statCache.get(cleaned) ?? null;
      const result = yield* statWorkspaceRegularFile(canonicalCwd, cleaned);
      statCache.set(cleaned, result);
      return result;
    });

    const candidatePathStatCache = new Map<string, WorkspaceFileStat | null>();
    const cachedWorkspaceCandidateStat = Effect.fn(
      "ProjectOutputsService.cachedWorkspaceCandidateStat",
    )(function* (rawPath: string) {
      const trimmed = rawPath.trim();
      if (!trimmed) return null;
      if (candidatePathStatCache.has(trimmed)) {
        return candidatePathStatCache.get(trimmed) ?? null;
      }
      const result = yield* statWorkspaceCandidatePath(canonicalCwd, trimmed);
      candidatePathStatCache.set(trimmed, result);
      return result;
    });

    // 1. Merge ready Git checkpoints for deliverables edited in Git repos.
    for (const row of sessionRows.checkpoints) {
      const payload = parseJsonRecord(row.payload_json);
      const files = Array.isArray(payload?.files) ? payload.files : [];
      if (files.length === 0) continue;

      for (const fileEntry of files) {
        const rec = asRecord(fileEntry);
        const rawPath = typeof rec?.path === "string" ? rec.path : "";
        const cleaned = normalizePosixRelative(rawPath);
        if (cleaned === null) continue;
        if (!isLikelyDeliverablePath(cleaned) || classifyDeliverableCategory(cleaned) === null) {
          continue;
        }

        const disk = yield* cachedWorkspaceStat(cleaned);
        if (disk === null) continue;

        const existing = byWorkspacePath.get(disk.relativePath);
        if (existing) {
          const isNewer = compareIsoDesc(row.captured_at, existing.updatedAt) < 0;
          existing.hasAiEdit = true;
          if (isNewer) {
            existing.updatedAt = row.captured_at;
          }
          recordThreadId(existing, row.thread_id, isNewer || existing.threadIds.length === 0);
          recordThreadLocation(existing, row.thread_id, {
            updatedAt: row.captured_at,
            runId: row.run_id,
            entryId: null,
          });
        } else {
          const record: MutableOutputRecord = {
            id: `ws:${disk.relativePath}`,
            relativePath: disk.relativePath,
            updatedAt: row.captured_at,
            sizeBytes: disk.sizeBytes,
            hasAiEdit: true,
            threadIds: [row.thread_id],
            latestLocationByThreadId: new Map(),
            source: "checkpoint",
            documentUrl: null,
            isWorkspaceFile: true,
            editCount: 0,
          };
          recordThreadLocation(record, row.thread_id, {
            updatedAt: row.captured_at,
            runId: row.run_id,
            entryId: null,
          });
          byWorkspacePath.set(disk.relativePath, record);
        }
      }
    }

    // 1b. Merge `file_change` turn items so deliverables written/edited in both Git and non-Git
    // sessions keep accurate thread attribution.
    for (const row of sessionRows.fileChangeItems) {
      const payload = parseJsonRecord(row.payload_json);
      const rawPaths = extractFileChangePaths(payload);
      if (rawPaths.length === 0) continue;

      for (const rawPath of rawPaths) {
        const disk = yield* cachedWorkspaceCandidateStat(rawPath);
        if (disk === null) continue;

        const existing = byWorkspacePath.get(disk.relativePath);
        const isDeliverable =
          existing !== undefined ||
          (isLikelyDeliverablePath(disk.relativePath) &&
            classifyDeliverableCategory(disk.relativePath) !== null);
        if (!isDeliverable) continue;

        if (existing) {
          const isNewer = compareIsoDesc(row.updated_at, existing.updatedAt) < 0;
          existing.hasAiEdit = true;
          if (isNewer) {
            existing.updatedAt = row.updated_at;
          }
          recordThreadId(existing, row.thread_id, isNewer || existing.threadIds.length === 0);
          recordThreadLocation(existing, row.thread_id, {
            updatedAt: row.updated_at,
            runId: row.run_id,
            entryId: row.turn_item_id,
          });
        } else {
          const record: MutableOutputRecord = {
            id: `ws:${disk.relativePath}`,
            relativePath: disk.relativePath,
            updatedAt: row.updated_at,
            sizeBytes: disk.sizeBytes,
            hasAiEdit: true,
            threadIds: [row.thread_id],
            latestLocationByThreadId: new Map(),
            source: "file_change",
            documentUrl: null,
            isWorkspaceFile: true,
            editCount: 0,
          };
          recordThreadLocation(record, row.thread_id, {
            updatedAt: row.updated_at,
            runId: row.run_id,
            entryId: row.turn_item_id,
          });
          byWorkspacePath.set(disk.relativePath, record);
        }
      }
    }

    // 2. Collect Office deliverables from historical tool items + persisted thread bindings + live hosts.
    const officeItemsByThreadId = new Map<string, Array<OfficeToolChangeItemInput>>();
    const officeItemLocationById = new Map<
      string,
      { readonly runId: string | null; readonly updatedAt: string }
    >();
    const latestOfficeItemAtByThreadId = new Map<string, string>();
    for (const row of sessionRows.officeItems) {
      const payload = parseJsonRecord(row.payload_json);
      const toolName = typeof payload?.toolName === "string" ? payload.toolName : null;
      if (!toolName || officeOperationFromToolName(toolName) === null) continue;

      const list = officeItemsByThreadId.get(row.thread_id) ?? [];
      list.push({
        id: row.turn_item_id,
        runId: row.run_id ?? "__run__",
        toolName,
        origin:
          payload?.origin === "broker" || payload?.origin === "provider"
            ? payload.origin
            : undefined,
        officeRequestId:
          typeof payload?.officeRequestId === "string" ? payload.officeRequestId : undefined,
        input: payload?.input,
        output: payload?.output,
        status: row.status,
      });
      officeItemsByThreadId.set(row.thread_id, list);
      officeItemLocationById.set(row.turn_item_id, {
        runId: row.run_id,
        updatedAt: row.updated_at,
      });

      const prevUpdated = latestOfficeItemAtByThreadId.get(row.thread_id);
      if (!prevUpdated || compareIsoDesc(row.updated_at, prevUpdated) < 0) {
        latestOfficeItemAtByThreadId.set(row.thread_id, row.updated_at);
      }
    }

    interface OfficeCandidate {
      readonly hostApp: ProjectTrackedOutputHostApp;
      readonly title: string;
      readonly documentUrl: string | null;
      readonly workspaceRelativePath: string | null;
      readonly editCount: number;
      readonly updatedAt: string;
      readonly threadId: string | null;
      readonly runId: string | null;
      readonly entryId: string | null;
      readonly hasAiEdit: boolean;
    }

    const officeCandidates: Array<OfficeCandidate> = [];

    for (const threadId of projectThreadIds) {
      const boundDocs = threadOfficeDocsByThreadId.get(threadId) ?? [];
      const threadItems = officeItemsByThreadId.get(threadId) ?? [];
      const threadTimestamp =
        latestOfficeItemAtByThreadId.get(threadId) ??
        threadUpdatedAtByThreadId.get(threadId) ??
        "1970-01-01T00:00:00.000Z";

      const derivedChanges = deriveThreadOfficeChanges(threadItems, boundDocs);
      const coveredByChanges: Array<{
        readonly hostApp: OfficeHostApp;
        readonly documentTitle: string;
        readonly documentUrl: string | null;
      }> = [];

      for (const change of derivedChanges) {
        if (
          isGenericOfficeDocumentTitle(change.documentTitle) &&
          !change.documentUrl &&
          !change.workspaceRelativePath
        ) {
          continue;
        }
        let latestOpUpdatedAt: string | null = null;
        let latestOpRunId: string | null = null;
        let latestOpEntryId: string | null = null;
        for (const op of change.operations) {
          const loc = officeItemLocationById.get(op.id);
          if (!loc) continue;
          if (latestOpUpdatedAt === null || compareIsoDesc(loc.updatedAt, latestOpUpdatedAt) < 0) {
            latestOpUpdatedAt = loc.updatedAt;
            latestOpRunId = loc.runId;
            latestOpEntryId = op.id;
          }
        }
        officeCandidates.push({
          hostApp: change.hostApp,
          title: change.documentTitle,
          documentUrl: change.documentUrl ?? null,
          workspaceRelativePath: change.workspaceRelativePath ?? null,
          editCount: change.editCount,
          updatedAt: latestOpUpdatedAt ?? threadTimestamp,
          threadId,
          runId: latestOpRunId,
          entryId: latestOpEntryId,
          hasAiEdit: true,
        });
        if (
          change.hostApp === "word" ||
          change.hostApp === "excel" ||
          change.hostApp === "powerpoint"
        ) {
          coveredByChanges.push({
            hostApp: change.hostApp,
            documentTitle: change.documentTitle,
            documentUrl: change.documentUrl ?? null,
          });
        }
      }

      // Also include persisted `thread.officeDocuments` (e.g. sessions bound to an Office doc
      // where edits were folded or the user only reviewed/inspected the document).
      const resolvedItemSummaries =
        boundDocs.length > 0 && threadItems.length > 0
          ? threadItems.map((item) => ({
              item,
              summary: resolveOfficeToolSummary({
                toolName: item.toolName,
                input: item.input,
                output: item.output,
                status: item.status,
              }),
            }))
          : [];
      for (const doc of boundDocs) {
        if (
          isGenericOfficeDocumentTitle(doc.documentTitle) &&
          !doc.documentUrl &&
          !doc.workspaceRelativePath
        ) {
          continue;
        }
        const alreadyCovered = coveredByChanges.some((entry) =>
          officeDocumentsMatch(entry, {
            hostApp: doc.hostApp,
            documentTitle: doc.documentTitle,
            documentUrl: doc.documentUrl ?? null,
          }),
        );
        if (alreadyCovered) continue;
        let matchedItemRunId: string | null = null;
        let matchedItemEntryId: string | null = null;
        let matchedItemUpdatedAt: string | null = null;
        for (const { item, summary } of resolvedItemSummaries) {
          if (!summary) continue;
          const summaryHost = parseOfficeHostApp(summary.hostApp);
          if (summaryHost !== null && summaryHost !== doc.hostApp) continue;
          const summaryTitle =
            summary.documentTitle ?? extractDocumentTitleFromUrl(summary.documentUrl) ?? "";
          if (
            summaryHost !== null &&
            (summaryTitle || summary.documentUrl) &&
            !officeDocumentsMatch(
              {
                hostApp: doc.hostApp,
                documentTitle: doc.documentTitle,
                documentUrl: doc.documentUrl ?? null,
              },
              {
                hostApp: summaryHost,
                documentTitle: summaryTitle || doc.documentTitle,
                documentUrl: summary.documentUrl ?? null,
              },
            )
          ) {
            continue;
          }
          const loc = officeItemLocationById.get(item.id);
          if (!loc) continue;
          if (
            matchedItemUpdatedAt === null ||
            compareIsoDesc(loc.updatedAt, matchedItemUpdatedAt) < 0
          ) {
            matchedItemUpdatedAt = loc.updatedAt;
            matchedItemRunId = loc.runId;
            matchedItemEntryId = item.id;
          }
        }
        const urlTitle = extractDocumentTitleFromUrl(doc.documentUrl);
        const title = urlTitle && hasOfficeExtension(urlTitle) ? urlTitle : doc.documentTitle;
        officeCandidates.push({
          hostApp: doc.hostApp,
          title,
          documentUrl: doc.documentUrl ?? null,
          workspaceRelativePath: doc.workspaceRelativePath ?? null,
          editCount: 0,
          updatedAt: doc.lastActiveAt || matchedItemUpdatedAt || threadTimestamp,
          threadId,
          runId: matchedItemRunId,
          entryId: matchedItemEntryId,
          hasAiEdit: false,
        });
      }

      // Harvest Office documents mentioned in `office_status` / `*_read` / `office_save` outputs
      // for legacy threads that predate `thread.officeDocuments` persistence.
      if (boundDocs.length === 0 && derivedChanges.length === 0 && threadItems.length > 0) {
        for (const item of threadItems) {
          const summary = resolveOfficeToolSummary({
            toolName: item.toolName,
            input: item.input,
            output: item.output,
            status: item.status,
          });
          if (!summary) continue;
          const hostApp = parseOfficeHostApp(summary.hostApp);
          const urlTitle = extractDocumentTitleFromUrl(summary.documentUrl);
          const title = urlTitle && hasOfficeExtension(urlTitle) ? urlTitle : summary.documentTitle;
          if (!hostApp || !title || isGenericOfficeDocumentTitle(title)) continue;
          const loc = officeItemLocationById.get(item.id);
          officeCandidates.push({
            hostApp,
            title,
            documentUrl: summary.documentUrl ?? null,
            workspaceRelativePath: null,
            editCount: 0,
            updatedAt: loc?.updatedAt ?? threadTimestamp,
            threadId,
            runId: loc?.runId ?? null,
            entryId: item.id,
            hasAiEdit: false,
          });
          break;
        }
      }
    }

    // Include live connected Office hosts bound to this project or its threads.
    if (Option.isSome(officeBrokerOpt)) {
      const liveHosts = yield* officeBrokerOpt.value
        .listHosts()
        .pipe(Effect.orElseSucceed(() => []));
      const matchedProjectIdSet = new Set(matchedProjectIds);
      for (const host of liveHosts) {
        const belongsToProject =
          (host.boundThreadId !== null && projectThreadIds.has(host.boundThreadId)) ||
          (host.matchedProjectId !== null && matchedProjectIdSet.has(host.matchedProjectId));
        if (!belongsToProject) continue;
        const urlTitle = extractDocumentTitleFromUrl(host.documentUrl);
        const rawTitle = host.documentTitle?.trim() || "";
        const title = urlTitle && hasOfficeExtension(urlTitle) ? urlTitle : rawTitle;
        if (!title || isGenericOfficeDocumentTitle(title)) continue;
        officeCandidates.push({
          hostApp: host.hostApp,
          title,
          documentUrl: host.documentUrl ?? null,
          workspaceRelativePath: null,
          editCount: 0,
          updatedAt: host.connectedAt,
          threadId: host.boundThreadId,
          runId: null,
          entryId: null,
          hasAiEdit: false,
        });
      }
    }

    // 3. Index deliverable workspace files on disk so project files (including newly created
    // documents and Cowork-style `_v2` copies) show real modification time and file size.
    const workspaceFileEntriesForMatch: Array<{ readonly path: string; readonly kind: "file" }> = [
      ...byWorkspacePath.keys(),
    ].map((entryPath) => ({ path: entryPath, kind: "file" as const }));

    if (Option.isSome(workspaceEntriesOpt)) {
      const scanned = yield* workspaceEntriesOpt.value
        .search({
          cwd: input.cwd,
          query: "",
          limit: MAX_WORKSPACE_DELIVERABLE_SCAN,
          kind: "file",
        })
        .pipe(Effect.orElseSucceed(() => null));

      if (scanned !== null) {
        const unattributedPaths: Array<string> = [];
        for (const entry of scanned.entries) {
          if (entry.kind !== "file" || entry.ignored === true) continue;
          if (
            !isLikelyDeliverablePath(entry.path) ||
            classifyDeliverableCategory(entry.path) === null
          ) {
            continue;
          }
          if (!byWorkspacePath.has(entry.path)) {
            unattributedPaths.push(entry.path);
          }
        }

        const diskStats = yield* Effect.forEach(
          unattributedPaths,
          (relPath) => cachedWorkspaceStat(relPath),
          { concurrency: 16 },
        );

        for (const disk of diskStats) {
          if (disk === null || byWorkspacePath.has(disk.relativePath)) continue;
          byWorkspacePath.set(disk.relativePath, {
            id: `ws:${disk.relativePath}`,
            relativePath: disk.relativePath,
            updatedAt: disk.updatedAt ?? "1970-01-01T00:00:00.000Z",
            sizeBytes: disk.sizeBytes,
            hasAiEdit: false,
            threadIds: [],
            latestLocationByThreadId: new Map(),
            source: "workspace",
            documentUrl: null,
            isWorkspaceFile: true,
            editCount: 0,
          });
          workspaceFileEntriesForMatch.push({
            path: disk.relativePath,
            kind: "file",
          });
        }
      }
    }

    const externalOfficeOutputs: Array<MutableOutputRecord> = [];

    for (const candidate of officeCandidates) {
      let resolvedWorkspace: WorkspaceFileStat | null = null;

      if (candidate.workspaceRelativePath) {
        resolvedWorkspace = yield* cachedWorkspaceStat(candidate.workspaceRelativePath);
      }
      if (resolvedWorkspace === null && candidate.documentUrl) {
        const relFromUrl = yield* resolveWorkspaceRelativeOfficeDocumentPath({
          documentUrl: candidate.documentUrl,
          workspaceRoot: canonicalCwd,
          fileSystem,
          path,
        });
        if (relFromUrl !== null) {
          resolvedWorkspace = yield* cachedWorkspaceStat(relFromUrl);
        }
      }
      if (resolvedWorkspace === null && workspaceFileEntriesForMatch.length > 0) {
        const matched = matchWorkspaceEntryForOfficeDocument(workspaceFileEntriesForMatch, {
          title: candidate.title,
          hostApp: candidate.hostApp,
          truncated: false,
        });
        if (matched !== null) {
          resolvedWorkspace = yield* cachedWorkspaceStat(matched);
        }
      }
      if (
        resolvedWorkspace === null &&
        normalizeLocalDocumentPath(candidate.documentUrl) === null &&
        !isHttpDocumentUrl(candidate.documentUrl)
      ) {
        resolvedWorkspace = yield* cachedWorkspaceStat(candidate.title);
      }

      if (resolvedWorkspace !== null) {
        const existing = byWorkspacePath.get(resolvedWorkspace.relativePath);
        if (existing) {
          const isNewer = compareIsoDesc(candidate.updatedAt, existing.updatedAt) < 0;
          if (isNewer) existing.updatedAt = candidate.updatedAt;
          if (candidate.hasAiEdit) existing.hasAiEdit = true;
          if (existing.source === "workspace") existing.source = "office";
          if (!existing.hostApp) existing.hostApp = candidate.hostApp;
          if (!existing.documentUrl && candidate.documentUrl) {
            existing.documentUrl = candidate.documentUrl;
          }
          existing.editCount += candidate.editCount;
          recordThreadId(existing, candidate.threadId, isNewer || existing.threadIds.length === 0);
          recordThreadLocation(existing, candidate.threadId, {
            updatedAt: candidate.updatedAt,
            runId: candidate.runId,
            entryId: candidate.entryId,
          });
        } else {
          const record: MutableOutputRecord = {
            id: `ws:${resolvedWorkspace.relativePath}`,
            relativePath: resolvedWorkspace.relativePath,
            updatedAt: candidate.updatedAt,
            sizeBytes: resolvedWorkspace.sizeBytes,
            hasAiEdit: candidate.hasAiEdit,
            threadIds: candidate.threadId ? [candidate.threadId] : [],
            latestLocationByThreadId: new Map(),
            source: "office",
            title: deliverableFileNameOf(resolvedWorkspace.relativePath),
            hostApp: candidate.hostApp,
            documentUrl: candidate.documentUrl,
            isWorkspaceFile: true,
            editCount: candidate.editCount,
          };
          recordThreadLocation(record, candidate.threadId, {
            updatedAt: candidate.updatedAt,
            runId: candidate.runId,
            entryId: candidate.entryId,
          });
          byWorkspacePath.set(resolvedWorkspace.relativePath, record);
          workspaceFileEntriesForMatch.push({
            path: resolvedWorkspace.relativePath,
            kind: "file",
          });
        }
        continue;
      }

      // External or cloud Office document (outside `workspaceRoot`): deduplicate by Office identity.
      const candidateHost = parseOfficeHostApp(candidate.hostApp);
      const existingExternal = externalOfficeOutputs.find((entry) => {
        const entryHost = parseOfficeHostApp(entry.hostApp);
        if (candidateHost !== null && entryHost !== null) {
          return officeDocumentsMatch(
            {
              hostApp: entryHost,
              documentTitle: entry.title ?? entry.relativePath,
              documentUrl: entry.documentUrl,
            },
            {
              hostApp: candidateHost,
              documentTitle: candidate.title,
              documentUrl: candidate.documentUrl,
            },
          );
        }
        return (
          (entry.title ?? entry.relativePath).normalize("NFC").trim().toLowerCase() ===
          candidate.title.normalize("NFC").trim().toLowerCase()
        );
      });

      const localPath = normalizeLocalDocumentPath(candidate.documentUrl);
      if (existingExternal) {
        const isNewer = compareIsoDesc(candidate.updatedAt, existingExternal.updatedAt) < 0;
        if (isNewer) existingExternal.updatedAt = candidate.updatedAt;
        if (candidate.hasAiEdit) existingExternal.hasAiEdit = true;
        if (!existingExternal.documentUrl && candidate.documentUrl) {
          existingExternal.documentUrl = candidate.documentUrl;
          if (localPath !== null) {
            existingExternal.relativePath = localPath;
            existingExternal.sizeBytes = yield* statExternalLocalFile(localPath);
          }
        }
        if (
          hasOfficeExtension(candidate.title) &&
          !hasOfficeExtension(existingExternal.title ?? existingExternal.relativePath)
        ) {
          existingExternal.title = candidate.title;
        }
        existingExternal.editCount += candidate.editCount;
        recordThreadId(
          existingExternal,
          candidate.threadId,
          isNewer || existingExternal.threadIds.length === 0,
        );
        recordThreadLocation(existingExternal, candidate.threadId, {
          updatedAt: candidate.updatedAt,
          runId: candidate.runId,
          entryId: candidate.entryId,
        });
      } else {
        const sizeBytes = localPath !== null ? yield* statExternalLocalFile(localPath) : 0;
        const identityKey =
          candidateHost !== null
            ? normalizeDocumentIdentityKey({
                hostApp: candidateHost,
                documentTitle: candidate.title,
                documentUrl: candidate.documentUrl,
              })
            : `office:${candidate.title.normalize("NFC").trim().toLowerCase()}`;
        const record: MutableOutputRecord = {
          id: `office:${identityKey}`,
          relativePath: localPath ?? candidate.title,
          updatedAt: candidate.updatedAt,
          sizeBytes,
          hasAiEdit: candidate.hasAiEdit,
          threadIds: candidate.threadId ? [candidate.threadId] : [],
          latestLocationByThreadId: new Map(),
          source: "office",
          title: candidate.title,
          hostApp: candidate.hostApp,
          documentUrl: candidate.documentUrl,
          isWorkspaceFile: false,
          editCount: candidate.editCount,
        };
        recordThreadLocation(record, candidate.threadId, {
          updatedAt: candidate.updatedAt,
          runId: candidate.runId,
          entryId: candidate.entryId,
        });
        externalOfficeOutputs.push(record);
      }
    }

    const preparedRecords = [...byWorkspacePath.values(), ...externalOfficeOutputs].map(
      (record) => {
        const validThreadIds = hasCompleteThreadSet
          ? record.threadIds.filter((threadId) => projectThreadIds.has(threadId))
          : record.threadIds;
        const latestThreadId = validThreadIds[0] ?? null;
        const location =
          latestThreadId !== null
            ? (record.latestLocationByThreadId.get(latestThreadId) ?? null)
            : null;
        return {
          record,
          validThreadIds,
          latestThreadId,
          location,
        };
      },
    );

    const checkpointOnlyRunIds = [
      ...new Set(
        preparedRecords.flatMap((entry) =>
          entry.location?.runId && entry.location.entryId === null ? [entry.location.runId] : [],
        ),
      ),
    ];
    const terminalEntryIdByRunId = new Map<string, string>();
    if (checkpointOnlyRunIds.length > 0) {
      const terminalRows = yield* sql<RunTerminalEntryRow>`
        SELECT
          run_id,
          turn_item_id,
          json_extract(payload_json, '$.messageId') AS message_id
        FROM orchestration_v2_projection_turn_items
        WHERE run_id IN ${sql.in(checkpointOnlyRunIds)}
          AND type = 'assistant_message'
        ORDER BY ordinal DESC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed(() => [] as ReadonlyArray<RunTerminalEntryRow>),
      );
      for (const row of terminalRows) {
        if (terminalEntryIdByRunId.has(row.run_id)) continue;
        const entryId =
          typeof row.message_id === "string" && row.message_id.trim().length > 0
            ? row.message_id.trim()
            : row.turn_item_id.trim();
        if (entryId.length > 0) {
          terminalEntryIdByRunId.set(row.run_id, entryId);
        }
      }
    }

    const merged: Array<ProjectTrackedOutputEntry> = preparedRecords.map(
      ({ record, validThreadIds, latestThreadId, location }) => {
        const latestThreadTitle =
          latestThreadId !== null ? (threadTitleById.get(latestThreadId) ?? null) : null;
        const latestRunId = location?.runId ?? null;
        const latestEntryId =
          location?.entryId ??
          (latestRunId !== null ? (terminalEntryIdByRunId.get(latestRunId) ?? null) : null);
        return {
          id: record.id,
          relativePath: record.relativePath,
          updatedAt: IsoDateTime.make(record.updatedAt),
          sizeBytes: NonNegativeInt.make(Math.max(0, Math.trunc(record.sizeBytes))),
          hasAiEdit: record.hasAiEdit,
          latestThreadId,
          ...(latestThreadTitle !== null ? { latestThreadTitle } : {}),
          ...(latestRunId !== null ? { latestRunId } : {}),
          ...(latestEntryId !== null ? { latestEntryId } : {}),
          source: record.source,
          ...(record.title ? { title: record.title } : {}),
          ...(record.hostApp ? { hostApp: record.hostApp } : {}),
          ...(record.documentUrl !== null ? { documentUrl: record.documentUrl } : {}),
          isWorkspaceFile: record.isWorkspaceFile,
          ...(record.editCount > 0 ? { editCount: NonNegativeInt.make(record.editCount) } : {}),
          ...(validThreadIds.length > 0 ? { threadIds: validThreadIds } : {}),
        };
      },
    );

    merged.sort((left, right) => {
      const timeOrder = compareIsoDesc(left.updatedAt, right.updatedAt);
      if (timeOrder !== 0) return timeOrder;
      return (left.title ?? left.relativePath).localeCompare(right.title ?? right.relativePath);
    });

    return { outputs: merged.slice(0, MAX_OUTPUTS_RETURNED) };
  });

  return {
    listTrackedOutputs,
  };
});

export const layer = Layer.effect(ProjectOutputsService, make);
