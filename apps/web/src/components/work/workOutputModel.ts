import {
  resolveOutputPrimaryThread,
  type OutputThreadMeta,
} from "@t3tools/client-runtime/outputs-grouping";
import type { EnvironmentId, ProjectEntry, ProjectTrackedOutputEntry } from "@t3tools/contracts";
import {
  classifyDeliverableCategory,
  deliverableCategoryForHostApp,
  deliverableExtensionOf,
  deliverableFileNameOf,
  isLikelyDeliverablePath as isLikelySharedDeliverablePath,
  type DeliverableCategory,
} from "@t3tools/shared/deliverables";
import {
  filePreviewKind,
  officePreviewKind,
  type FilePreviewKind,
} from "@t3tools/shared/filePreview";
import { isHttpDocumentUrl, normalizeLocalDocumentPath } from "@t3tools/shared/officeToolSummary";
import { isHostPath } from "@t3tools/shared/path";

export type OutputCategory = "all" | DeliverableCategory;

export type SpacesSortOrder = "recent" | "name" | "pinned";

export interface OutputFileItem {
  readonly projectKey: string;
  readonly projectDisplayName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly name: string;
  readonly parentDir: string;
  readonly extension: string;
  readonly previewKind: FilePreviewKind;
  readonly category: Exclude<OutputCategory, "all">;
  readonly updatedAt?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly hasAiEdit?: boolean | undefined;
  readonly latestThreadId?: string | null | undefined;
  readonly latestThreadTitle?: string | null | undefined;
  readonly latestRunId?: string | null | undefined;
  readonly latestEntryId?: string | null | undefined;
  readonly source?: ProjectTrackedOutputEntry["source"] | undefined;
  readonly hostApp?: ProjectTrackedOutputEntry["hostApp"] | undefined;
  readonly documentUrl?: string | null | undefined;
  readonly isWorkspaceFile?: boolean | undefined;
  readonly editCount?: number | undefined;
  readonly threadIds?: ReadonlyArray<string> | undefined;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function classifyOutputCategory(
  filePath: string,
  previewKind?: FilePreviewKind,
): Exclude<OutputCategory, "all"> | null {
  return classifyDeliverableCategory(filePath, previewKind);
}

function compareIsoTimestampsDesc(left: string, right: string): number {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return rightMs - leftMs;
  }
  return right.localeCompare(left);
}

export function isScratchSpaceGroup(group: {
  readonly isScratch?: boolean;
  readonly displayName?: string;
  readonly memberProjects: ReadonlyArray<{
    readonly isScratch?: boolean;
    readonly title?: string;
    readonly workspaceRoot: string;
  }>;
}): boolean {
  if (group.isScratch) return true;
  if (group.memberProjects.length === 0) return false;
  return group.memberProjects.every(
    (member) =>
      member.isScratch === true || /[\\/]\.(?:t3|anywork)[\\/]scratch$/i.test(member.workspaceRoot),
  );
}

export function isLikelyDeliverablePath(relativePath: string): boolean {
  return isLikelySharedDeliverablePath(relativePath);
}

function previewKindForTrackedOutput(
  filePath: string,
  hostApp: ProjectTrackedOutputEntry["hostApp"],
): FilePreviewKind {
  const direct = filePreviewKind({ name: filePath });
  if (direct !== "text" && direct !== "unsupported") {
    return direct;
  }
  switch (hostApp) {
    case "word":
      return "docx";
    case "powerpoint":
      return "pptx";
    case "excel":
      return "xlsx";
    default:
      return direct;
  }
}

export function toOutputFileItems(input: {
  readonly projectKey: string;
  readonly projectDisplayName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly trackedOutputs?: ReadonlyArray<ProjectTrackedOutputEntry> | undefined;
}): OutputFileItem[] {
  const trackedWorkspaceByPath = new Map<string, ProjectTrackedOutputEntry>();
  for (const entry of input.trackedOutputs ?? []) {
    if (entry.isWorkspaceFile === false) continue;
    trackedWorkspaceByPath.set(entry.relativePath, entry);
  }
  const seenKeys = new Set<string>();
  const items: OutputFileItem[] = [];

  const pushWorkspaceFile = (filePath: string, ignored: boolean) => {
    const key = `ws:${filePath}`;
    if (seenKeys.has(key)) return;
    const tracked = trackedWorkspaceByPath.get(filePath);
    if (ignored && !tracked) return;
    if (!tracked && !isLikelyDeliverablePath(filePath)) return;
    const previewKind = previewKindForTrackedOutput(filePath, tracked?.hostApp);
    const category =
      classifyOutputCategory(filePath, previewKind) ??
      (tracked?.hostApp ? deliverableCategoryForHostApp(tracked.hostApp) : null);
    if (category === null) return;
    seenKeys.add(key);
    const slash = filePath.lastIndexOf("/");
    const name = tracked?.title?.trim() || (slash === -1 ? filePath : filePath.slice(slash + 1));
    const parentDir = slash === -1 ? "" : filePath.slice(0, slash);
    items.push({
      projectKey: input.projectKey,
      projectDisplayName: input.projectDisplayName,
      environmentId: input.environmentId,
      workspaceRoot: input.workspaceRoot,
      path: filePath,
      name,
      parentDir,
      extension: deliverableExtensionOf(filePath).toUpperCase(),
      previewKind,
      category,
      isWorkspaceFile: true,
      ...(tracked
        ? {
            updatedAt: tracked.updatedAt,
            sizeBytes: tracked.sizeBytes,
            hasAiEdit: tracked.hasAiEdit,
            latestThreadId: tracked.latestThreadId,
            ...(tracked.latestThreadTitle !== undefined
              ? { latestThreadTitle: tracked.latestThreadTitle }
              : {}),
            ...(tracked.latestRunId !== undefined ? { latestRunId: tracked.latestRunId } : {}),
            ...(tracked.latestEntryId !== undefined
              ? { latestEntryId: tracked.latestEntryId }
              : {}),
            ...(tracked.source !== undefined ? { source: tracked.source } : {}),
            ...(tracked.hostApp !== undefined ? { hostApp: tracked.hostApp } : {}),
            ...(tracked.documentUrl !== undefined ? { documentUrl: tracked.documentUrl } : {}),
            ...(tracked.editCount !== undefined ? { editCount: tracked.editCount } : {}),
            ...(tracked.threadIds !== undefined ? { threadIds: tracked.threadIds } : {}),
          }
        : {}),
    });
  };

  for (const entry of input.entries) {
    if (entry.kind !== "file") continue;
    pushWorkspaceFile(entry.path, entry.ignored === true);
  }
  for (const tracked of input.trackedOutputs ?? []) {
    if (tracked.isWorkspaceFile !== false) {
      pushWorkspaceFile(tracked.relativePath, false);
      continue;
    }
    const externalKey = `ext:${tracked.id || tracked.relativePath}`;
    if (seenKeys.has(externalKey)) continue;
    const name = tracked.title?.trim() || deliverableFileNameOf(tracked.relativePath);
    const extSource = tracked.title?.trim() || tracked.relativePath;
    const previewKind = previewKindForTrackedOutput(extSource, tracked.hostApp);
    const category =
      classifyOutputCategory(extSource, previewKind) ??
      deliverableCategoryForHostApp(tracked.hostApp);
    seenKeys.add(externalKey);
    items.push({
      projectKey: input.projectKey,
      projectDisplayName: input.projectDisplayName,
      environmentId: input.environmentId,
      workspaceRoot: input.workspaceRoot,
      path: tracked.relativePath,
      name,
      parentDir: "",
      extension: deliverableExtensionOf(extSource).toUpperCase(),
      previewKind,
      category,
      updatedAt: tracked.updatedAt,
      sizeBytes: tracked.sizeBytes,
      hasAiEdit: tracked.hasAiEdit,
      latestThreadId: tracked.latestThreadId,
      ...(tracked.latestThreadTitle !== undefined
        ? { latestThreadTitle: tracked.latestThreadTitle }
        : {}),
      ...(tracked.latestRunId !== undefined ? { latestRunId: tracked.latestRunId } : {}),
      ...(tracked.latestEntryId !== undefined ? { latestEntryId: tracked.latestEntryId } : {}),
      ...(tracked.source !== undefined ? { source: tracked.source } : {}),
      ...(tracked.hostApp !== undefined ? { hostApp: tracked.hostApp } : {}),
      ...(tracked.documentUrl !== undefined ? { documentUrl: tracked.documentUrl } : {}),
      isWorkspaceFile: false,
      ...(tracked.editCount !== undefined ? { editCount: tracked.editCount } : {}),
      ...(tracked.threadIds !== undefined ? { threadIds: tracked.threadIds } : {}),
    });
  }
  return items;
}

export function filterAndSortOutputItems(
  items: ReadonlyArray<OutputFileItem>,
  options: {
    readonly category: OutputCategory;
    readonly query: string;
    readonly projectKey: string | null;
    readonly threadsByKey?: ReadonlyMap<string, OutputThreadMeta> | undefined;
  },
): OutputFileItem[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (options.projectKey !== null && item.projectKey !== options.projectKey) return false;
    if (options.category !== "all" && item.category !== options.category) return false;
    if (normalizedQuery.length > 0) {
      const threadTitle =
        resolveOutputPrimaryThread(item, options.threadsByKey)?.title ??
        item.latestThreadTitle ??
        "";
      const haystack =
        `${item.name} ${item.parentDir} ${item.projectDisplayName} ${item.extension} ${item.hostApp ?? ""} ${threadTitle}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  return filtered.toSorted((left, right) => {
    if (left.updatedAt && right.updatedAt && left.updatedAt !== right.updatedAt) {
      return compareIsoTimestampsDesc(left.updatedAt, right.updatedAt);
    }
    if (Boolean(left.updatedAt) !== Boolean(right.updatedAt)) {
      return left.updatedAt ? -1 : 1;
    }
    const leftIsImage = left.category === "images";
    const rightIsImage = right.category === "images";
    if (leftIsImage !== rightIsImage) return leftIsImage ? 1 : -1;
    const nameOrder = collator.compare(left.name, right.name);
    if (nameOrder !== 0) return nameOrder;
    return collator.compare(left.projectDisplayName, right.projectDisplayName);
  });
}

export interface OutputRevealTarget {
  readonly path: string;
  readonly name: string;
  readonly documentUrl?: string | null | undefined;
  readonly isWorkspaceFile?: boolean | undefined;
  readonly runId?: string | null | undefined;
  readonly entryId?: string | null | undefined;
}

export type OutputOpenAction =
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: string;
      readonly previewPath: string | null;
      readonly revealTarget: OutputRevealTarget;
    }
  | {
      readonly kind: "project-file";
      readonly projectKey: string;
      readonly filePath: string;
    }
  | {
      readonly kind: "external-url";
      readonly url: string;
    }
  | {
      readonly kind: "project";
      readonly projectKey: string;
    };

export function resolveOutputPreviewPath(
  item: Pick<OutputFileItem, "isWorkspaceFile" | "path" | "documentUrl">,
): string | null {
  if (item.isWorkspaceFile !== false) {
    return item.path;
  }
  const localPath =
    normalizeLocalDocumentPath(item.documentUrl) ?? (isHostPath(item.path) ? item.path : null);
  if (localPath && officePreviewKind({ name: localPath }) !== null) {
    return localPath;
  }
  return null;
}

/**
 * Determines how clicking an item in the Outputs library opens:
 * - Thread-linked files navigate to their conversation at the file's turn and open the right preview pane.
 * - Unlinked workspace files fall back to the project overview with the right preview pane open.
 */
export function resolveOutputOpenAction(
  item: OutputFileItem,
  threadsByKey?: ReadonlyMap<string, OutputThreadMeta> | undefined,
): OutputOpenAction {
  const previewPath = resolveOutputPreviewPath(item);
  const resolvedThread = resolveOutputPrimaryThread(item, threadsByKey);

  if (resolvedThread !== null) {
    if (previewPath === null && isHttpDocumentUrl(item.documentUrl)) {
      return { kind: "external-url", url: item.documentUrl };
    }
    const matchesLatestThread = resolvedThread.threadId === item.latestThreadId;
    return {
      kind: "thread",
      environmentId: resolvedThread.environmentId,
      threadId: resolvedThread.threadId,
      previewPath,
      revealTarget: {
        path: previewPath ?? item.path,
        name: item.name,
        ...(item.documentUrl !== undefined ? { documentUrl: item.documentUrl } : {}),
        ...(item.isWorkspaceFile !== undefined ? { isWorkspaceFile: item.isWorkspaceFile } : {}),
        ...(matchesLatestThread && item.latestRunId ? { runId: item.latestRunId } : {}),
        ...(matchesLatestThread && item.latestEntryId ? { entryId: item.latestEntryId } : {}),
      },
    };
  }

  if (previewPath !== null) {
    return {
      kind: "project-file",
      projectKey: item.projectKey,
      filePath: previewPath,
    };
  }
  if (isHttpDocumentUrl(item.documentUrl)) {
    return { kind: "external-url", url: item.documentUrl };
  }
  return {
    kind: "project",
    projectKey: item.projectKey,
  };
}

export interface SortableSpaceSummary {
  readonly projectKey: string;
  readonly displayName: string;
  readonly pinned: boolean;
  readonly lastActivityAt: string;
}

export function filterAndSortSpaces<T extends SortableSpaceSummary>(
  spaces: ReadonlyArray<T>,
  options: {
    readonly query: string;
    readonly sortOrder: SpacesSortOrder;
  },
): T[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  const filtered =
    normalizedQuery.length === 0
      ? [...spaces]
      : spaces.filter((space) => space.displayName.toLowerCase().includes(normalizedQuery));

  return filtered.toSorted((left, right) => {
    if (options.sortOrder === "pinned" && left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }
    if (options.sortOrder === "name") {
      return collator.compare(left.displayName, right.displayName);
    }
    const activityOrder = compareIsoTimestampsDesc(left.lastActivityAt, right.lastActivityAt);
    if (activityOrder !== 0) return activityOrder;
    return collator.compare(left.displayName, right.displayName);
  });
}
