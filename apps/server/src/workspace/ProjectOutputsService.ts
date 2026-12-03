import {
  IsoDateTime,
  NonNegativeInt,
  ProjectTrackedOutputsError,
  type OfficeHostApp,
  type ProjectListTrackedOutputsInput,
  type ProjectListTrackedOutputsResult,
  type ProjectTrackedOutputCategory,
  type ProjectTrackedOutputEntry,
  type ProjectTrackedOutputHostApp,
  type ProjectTrackedOutputSource,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  deliverableFileNameOf,
  extractPresentedDeliverablesFromToolOutput,
  isPresentFilesToolName,
  PRESENT_FILES_TOOL_NAME,
} from "@t3tools/shared/deliverables";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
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
  officeWorkspaceLookupQuery,
  resolveOfficeToolSummary,
  type OfficeToolChangeItemInput,
} from "@t3tools/shared/officeToolSummary";
import { isHostPath, isNetworkPath } from "@t3tools/shared/path";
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
const MAX_PROJECT_PRESENTED_ITEMS_SCAN = 500;
const MAX_PROJECT_OFFICE_ITEMS_SCAN = 1_500;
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

interface PresentedTurnItemRow {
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

interface WorkspaceFileStat {
  readonly relativePath: string;
  readonly sizeBytes: number;
  readonly updatedAt: string | null;
}

interface ExternalFileStat {
  readonly canonicalPath: string;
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
  category?: ProjectTrackedOutputCategory;
  title?: string;
  description?: string;
  hostApp?: ProjectTrackedOutputHostApp;
  documentUrl: string | null;
  isWorkspaceFile: boolean;
  editCount: number;
}

const PROTECTED_WORKSPACE_SEGMENTS = new Set([".anywork", ".git", ".t3"]);

function hasProtectedWorkspaceSegment(posixRelativePath: string): boolean {
  return posixRelativePath
    .split("/")
    .some((segment) => PROTECTED_WORKSPACE_SEGMENTS.has(segment.toLowerCase()));
}

function normalizeCanonicalPathKey(filePath: string): string {
  return filePath.normalize("NFC").replace(/\\/g, "/").toLowerCase();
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

/**
 * Resolves a unified, server-authoritative list of project deliverables across:
 * 1. Deliverables explicitly presented by agents via `present_files` (workspace and local host files)
 * 2. Thread-bound Office documents, historical Office tool mutations, and live Office hosts
 */
const make = Effect.gen(function* () {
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
      if (yield* isServerInternalPath(realTarget)) return null;
      const posixRel = rel.replace(/\\/g, "/");
      if (hasProtectedWorkspaceSegment(posixRel)) return null;
      const stat = yield* fileSystem.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
      if (stat === null || stat.type !== "File") return null;
      const updatedAt = Option.getOrUndefined(stat.mtime)?.toISOString() ?? null;
      return {
        relativePath: posixRel,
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

  const statExternalLocalFileInfo = Effect.fn("ProjectOutputsService.statExternalLocalFileInfo")(
    function* (rawPath: string): Effect.fn.Return<ExternalFileStat | null> {
      const trimmed = rawPath.trim();
      if (!trimmed || trimmed.includes("\0")) return null;
      const expanded =
        trimmed.startsWith("~/") || trimmed.startsWith("~\\")
          ? expandHomePath(trimmed, yield* HostProcess.HomeDirectory)
          : trimmed;
      if (!path.isAbsolute(expanded) || isNetworkPath(expanded)) return null;
      const realTarget = yield* fileSystem
        .realPath(expanded)
        .pipe(Effect.orElseSucceed(() => null));
      if (realTarget === null) return null;
      if (yield* isServerInternalPath(realTarget)) return null;
      const stat = yield* fileSystem.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
      if (stat === null || stat.type !== "File") return null;
      const updatedAt = Option.getOrUndefined(stat.mtime)?.toISOString() ?? null;
      return {
        canonicalPath: realTarget,
        sizeBytes: Math.max(0, Math.trunc(Number(stat.size))),
        updatedAt,
      };
    },
  );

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
          presentedItems: [] as ReadonlyArray<PresentedTurnItemRow>,
          officeItems: [] as ReadonlyArray<OfficeTurnItemRow>,
        };
      }

      const threadIds = threads.map((row) => row.thread_id);
      const presentFilesPattern = `%${PRESENT_FILES_TOOL_NAME}%`;
      const [presentedItems, officeItems] = yield* Effect.all([
        sql<PresentedTurnItemRow>`
          SELECT ti.thread_id, ti.run_id, ti.turn_item_id, ti.updated_at, ti.payload_json
          FROM orchestration_v2_projection_turn_items ti
          LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ti.run_id
          WHERE ti.thread_id IN ${sql.in(threadIds)}
            AND ti.type = 'dynamic_tool'
            AND ti.status = 'completed'
            AND ti.payload_json LIKE ${presentFilesPattern}
            AND (ti.run_id IS NULL OR r.status IS NOT 'rolled_back')
          ORDER BY ti.updated_at DESC
          LIMIT ${MAX_PROJECT_PRESENTED_ITEMS_SCAN}
        `,
        sql<OfficeTurnItemRow>`
          SELECT ti.thread_id, ti.run_id, ti.turn_item_id, ti.status, ti.updated_at, ti.payload_json
          FROM orchestration_v2_projection_turn_items ti
          LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ti.run_id
          WHERE ti.thread_id IN ${sql.in(threadIds)}
            AND ti.type = 'dynamic_tool'
            AND ti.status IN ('completed', 'failed', 'interrupted')
            AND (
              ti.payload_json LIKE '%word_%'
              OR ti.payload_json LIKE '%excel_%'
              OR ti.payload_json LIKE '%ppt_%'
              OR ti.payload_json LIKE '%office_%'
            )
            AND (ti.run_id IS NULL OR r.status IS NOT 'rolled_back')
          ORDER BY ti.updated_at DESC
          LIMIT ${MAX_PROJECT_OFFICE_ITEMS_SCAN}
        `,
      ]);

      return { threads, presentedItems, officeItems };
    },
  );

  const listTrackedOutputs: ProjectOutputsService["Service"]["listTrackedOutputs"] = Effect.fn(
    "ProjectOutputsService.listTrackedOutputs",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const canonicalCwd = yield* canonicalizeRoot(input.cwd);

    const byWorkspacePath = new Map<string, MutableOutputRecord>();
    const byExternalLocalPath = new Map<string, MutableOutputRecord>();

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
            presentedItems: [] as ReadonlyArray<PresentedTurnItemRow>,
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

    const externalStatCache = new Map<string, ExternalFileStat | null>();
    const cachedExternalStat = Effect.fn("ProjectOutputsService.cachedExternalStat")(function* (
      rawPath: string,
    ) {
      const trimmed = rawPath.trim();
      if (!trimmed) return null;
      if (externalStatCache.has(trimmed)) {
        return externalStatCache.get(trimmed) ?? null;
      }
      const result = yield* statExternalLocalFileInfo(trimmed);
      externalStatCache.set(trimmed, result);
      return result;
    });

    // 1. Collect deliverables explicitly presented via `present_files` (both workspace and
    //    external local host files that still exist on disk).
    for (const row of sessionRows.presentedItems) {
      const payload = parseJsonRecord(row.payload_json);
      const toolName = typeof payload?.toolName === "string" ? payload.toolName : null;
      if (!isPresentFilesToolName(toolName)) continue;
      const presentedFiles = extractPresentedDeliverablesFromToolOutput(payload?.output);
      if (presentedFiles.length === 0) continue;

      for (const presented of presentedFiles) {
        const disk =
          presented.isWorkspaceFile === false
            ? yield* cachedWorkspaceCandidateStat(presented.path)
            : ((yield* cachedWorkspaceStat(presented.relativePath)) ??
              (yield* cachedWorkspaceCandidateStat(presented.path)));

        if (disk !== null) {
          const existing = byWorkspacePath.get(disk.relativePath);
          if (existing) {
            const isNewer = compareIsoDesc(row.updated_at, existing.updatedAt) < 0;
            existing.hasAiEdit = true;
            if (isNewer) {
              existing.updatedAt = row.updated_at;
              existing.category = presented.category;
              if (presented.title) existing.title = presented.title;
              if (presented.description) existing.description = presented.description;
            } else {
              if (!existing.category) existing.category = presented.category;
              if (!existing.title && presented.title) existing.title = presented.title;
              if (!existing.description && presented.description) {
                existing.description = presented.description;
              }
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
              source: "presented",
              category: presented.category,
              ...(presented.title ? { title: presented.title } : {}),
              ...(presented.description ? { description: presented.description } : {}),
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
          continue;
        }

        const externalStat =
          (yield* cachedExternalStat(presented.path)) ??
          (isHostPath(presented.relativePath)
            ? yield* cachedExternalStat(presented.relativePath)
            : null);
        if (externalStat === null) continue;

        const extKey = normalizeCanonicalPathKey(externalStat.canonicalPath);
        const existingExternal = byExternalLocalPath.get(extKey);
        if (existingExternal) {
          const isNewer = compareIsoDesc(row.updated_at, existingExternal.updatedAt) < 0;
          existingExternal.hasAiEdit = true;
          if (isNewer) {
            existingExternal.updatedAt = row.updated_at;
            existingExternal.category = presented.category;
            if (presented.title) existingExternal.title = presented.title;
            if (presented.description) existingExternal.description = presented.description;
          } else {
            if (!existingExternal.category) existingExternal.category = presented.category;
            if (!existingExternal.title && presented.title) {
              existingExternal.title = presented.title;
            }
            if (!existingExternal.description && presented.description) {
              existingExternal.description = presented.description;
            }
          }
          recordThreadId(
            existingExternal,
            row.thread_id,
            isNewer || existingExternal.threadIds.length === 0,
          );
          recordThreadLocation(existingExternal, row.thread_id, {
            updatedAt: row.updated_at,
            runId: row.run_id,
            entryId: row.turn_item_id,
          });
        } else {
          const record: MutableOutputRecord = {
            id: `ext:${externalStat.canonicalPath}`,
            relativePath: externalStat.canonicalPath,
            updatedAt: row.updated_at,
            sizeBytes: externalStat.sizeBytes,
            hasAiEdit: true,
            threadIds: [row.thread_id],
            latestLocationByThreadId: new Map(),
            source: "presented",
            category: presented.category,
            ...(presented.title ? { title: presented.title } : {}),
            ...(presented.description ? { description: presented.description } : {}),
            documentUrl: null,
            isWorkspaceFile: false,
            editCount: 0,
          };
          recordThreadLocation(record, row.thread_id, {
            updatedAt: row.updated_at,
            runId: row.run_id,
            entryId: row.turn_item_id,
          });
          byExternalLocalPath.set(extKey, record);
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

    const workspaceFileEntriesForMatch: Array<{ readonly path: string; readonly kind: "file" }> = [
      ...byWorkspacePath.keys(),
    ].map((entryPath) => ({ path: entryPath, kind: "file" as const }));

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
      if (
        resolvedWorkspace === null &&
        Option.isSome(workspaceEntriesOpt) &&
        normalizeLocalDocumentPath(candidate.documentUrl) === null &&
        !isHttpDocumentUrl(candidate.documentUrl)
      ) {
        const lookupQuery = officeWorkspaceLookupQuery({
          title: candidate.title,
          hostApp: candidate.hostApp,
        });
        if (lookupQuery) {
          const scanned = yield* workspaceEntriesOpt.value
            .search({
              cwd: input.cwd,
              query: lookupQuery,
              limit: 20,
              kind: "file",
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (scanned !== null) {
            const matched = matchWorkspaceEntryForOfficeDocument(scanned.entries, {
              title: candidate.title,
              hostApp: candidate.hostApp,
              truncated: scanned.truncated,
            });
            if (matched !== null) {
              resolvedWorkspace = yield* cachedWorkspaceStat(matched);
            }
          }
        }
      }

      if (resolvedWorkspace !== null) {
        const existing = byWorkspacePath.get(resolvedWorkspace.relativePath);
        if (existing) {
          const isNewer = compareIsoDesc(candidate.updatedAt, existing.updatedAt) < 0;
          if (isNewer) existing.updatedAt = candidate.updatedAt;
          if (candidate.hasAiEdit) existing.hasAiEdit = true;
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

      // External or cloud Office document (outside `workspaceRoot`): first merge into any
      // matching `present_files` external local file, else deduplicate by Office identity.
      const localPath = normalizeLocalDocumentPath(candidate.documentUrl);
      const externalLocalStat = localPath !== null ? yield* cachedExternalStat(localPath) : null;
      if (externalLocalStat !== null) {
        const presentedExternal = byExternalLocalPath.get(
          normalizeCanonicalPathKey(externalLocalStat.canonicalPath),
        );
        if (presentedExternal) {
          const isNewer = compareIsoDesc(candidate.updatedAt, presentedExternal.updatedAt) < 0;
          if (isNewer) presentedExternal.updatedAt = candidate.updatedAt;
          if (candidate.hasAiEdit) presentedExternal.hasAiEdit = true;
          if (!presentedExternal.hostApp) presentedExternal.hostApp = candidate.hostApp;
          if (!presentedExternal.documentUrl && candidate.documentUrl) {
            presentedExternal.documentUrl = candidate.documentUrl;
          }
          presentedExternal.editCount += candidate.editCount;
          recordThreadId(
            presentedExternal,
            candidate.threadId,
            isNewer || presentedExternal.threadIds.length === 0,
          );
          recordThreadLocation(presentedExternal, candidate.threadId, {
            updatedAt: candidate.updatedAt,
            runId: candidate.runId,
            entryId: candidate.entryId,
          });
          continue;
        }
      }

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

      if (existingExternal) {
        const isNewer = compareIsoDesc(candidate.updatedAt, existingExternal.updatedAt) < 0;
        if (isNewer) existingExternal.updatedAt = candidate.updatedAt;
        if (candidate.hasAiEdit) existingExternal.hasAiEdit = true;
        if (!existingExternal.documentUrl && candidate.documentUrl) {
          existingExternal.documentUrl = candidate.documentUrl;
          if (localPath !== null) {
            existingExternal.relativePath = externalLocalStat?.canonicalPath ?? localPath;
            existingExternal.sizeBytes = externalLocalStat?.sizeBytes ?? 0;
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
        const sizeBytes = externalLocalStat?.sizeBytes ?? 0;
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
          relativePath: externalLocalStat?.canonicalPath ?? localPath ?? candidate.title,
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

    const preparedRecords = [
      ...byWorkspacePath.values(),
      ...byExternalLocalPath.values(),
      ...externalOfficeOutputs,
    ].map((record) => {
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
    });

    const merged: Array<ProjectTrackedOutputEntry> = preparedRecords.map(
      ({ record, validThreadIds, latestThreadId, location }) => {
        const latestThreadTitle =
          latestThreadId !== null ? (threadTitleById.get(latestThreadId) ?? null) : null;
        const latestRunId = location?.runId ?? null;
        const latestEntryId = location?.entryId ?? null;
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
          ...(record.category ? { category: record.category } : {}),
          ...(record.title ? { title: record.title } : {}),
          ...(record.description ? { description: record.description } : {}),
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
