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
  isLikelyDeliverablePath,
  type DeliverableCategory,
} from "@t3tools/shared/deliverables";

export type MobileOutputCategory = "all" | DeliverableCategory;

export interface MobileOutputItem {
  readonly spaceKey: string;
  readonly spaceName: string;
  readonly projectKey: string;
  readonly projectDisplayName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly name: string;
  readonly parentDir: string;
  readonly extension: string;
  readonly category: Exclude<MobileOutputCategory, "all">;
  readonly updatedAt?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly latestThreadId?: string | null | undefined;
  readonly latestThreadTitle?: string | null | undefined;
  readonly latestRunId?: string | null | undefined;
  readonly latestEntryId?: string | null | undefined;
  readonly threadIds?: ReadonlyArray<string> | undefined;
  readonly hostApp?: ProjectTrackedOutputEntry["hostApp"] | undefined;
  readonly documentUrl?: string | null | undefined;
  readonly isWorkspaceFile?: boolean | undefined;
  readonly editCount?: number | undefined;
}

export function isMobileScratchProject(project: {
  readonly isScratch?: boolean;
  readonly workspaceRoot: string;
}): boolean {
  return (
    project.isScratch === true || /[\\/]\.(?:t3|anywork)[\\/]scratch$/i.test(project.workspaceRoot)
  );
}

export function classifyMobileOutputCategory(
  filePath: string,
): Exclude<MobileOutputCategory, "all"> | null {
  return classifyDeliverableCategory(filePath);
}

export function isLikelyMobileDeliverablePath(relativePath: string): boolean {
  return isLikelyDeliverablePath(relativePath);
}

export function buildMobileOutputItems(input: {
  readonly spaceKey: string;
  readonly spaceName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly trackedOutputs?: ReadonlyArray<ProjectTrackedOutputEntry> | undefined;
}): MobileOutputItem[] {
  const trackedWorkspaceByPath = new Map<string, ProjectTrackedOutputEntry>();
  for (const entry of input.trackedOutputs ?? []) {
    if (entry.isWorkspaceFile === false) continue;
    trackedWorkspaceByPath.set(entry.relativePath, entry);
  }
  const seen = new Set<string>();
  const items: MobileOutputItem[] = [];

  const pushWorkspace = (filePath: string, ignored: boolean) => {
    const key = `ws:${filePath}`;
    if (seen.has(key)) return;
    const tracked = trackedWorkspaceByPath.get(filePath);
    if (ignored && !tracked) return;
    if (!tracked && !isLikelyMobileDeliverablePath(filePath)) return;
    const category =
      classifyMobileOutputCategory(filePath) ??
      (tracked?.hostApp ? deliverableCategoryForHostApp(tracked.hostApp) : null);
    if (category === null) return;
    seen.add(key);
    const slash = filePath.lastIndexOf("/");
    items.push({
      spaceKey: input.spaceKey,
      spaceName: input.spaceName,
      projectKey: input.spaceKey,
      projectDisplayName: input.spaceName,
      environmentId: input.environmentId,
      workspaceRoot: input.workspaceRoot,
      path: filePath,
      name: tracked?.title?.trim() || (slash === -1 ? filePath : filePath.slice(slash + 1)),
      parentDir: slash === -1 ? "" : filePath.slice(0, slash),
      extension: deliverableExtensionOf(filePath).toUpperCase(),
      category,
      isWorkspaceFile: true,
      ...(tracked
        ? {
            updatedAt: tracked.updatedAt,
            sizeBytes: tracked.sizeBytes,
            latestThreadId: tracked.latestThreadId,
            ...(tracked.latestThreadTitle !== undefined
              ? { latestThreadTitle: tracked.latestThreadTitle }
              : {}),
            ...(tracked.latestRunId !== undefined ? { latestRunId: tracked.latestRunId } : {}),
            ...(tracked.latestEntryId !== undefined
              ? { latestEntryId: tracked.latestEntryId }
              : {}),
            ...(tracked.threadIds !== undefined ? { threadIds: tracked.threadIds } : {}),
            ...(tracked.hostApp !== undefined ? { hostApp: tracked.hostApp } : {}),
            ...(tracked.documentUrl !== undefined ? { documentUrl: tracked.documentUrl } : {}),
            ...(tracked.editCount !== undefined ? { editCount: tracked.editCount } : {}),
          }
        : {}),
    });
  };

  for (const entry of input.entries) {
    if (entry.kind === "file") pushWorkspace(entry.path, entry.ignored === true);
  }
  for (const tracked of input.trackedOutputs ?? []) {
    if (tracked.isWorkspaceFile !== false) {
      pushWorkspace(tracked.relativePath, false);
      continue;
    }
    const extKey = `ext:${tracked.id || tracked.relativePath}`;
    if (seen.has(extKey)) continue;
    seen.add(extKey);
    const name = tracked.title?.trim() || deliverableFileNameOf(tracked.relativePath);
    const extSource = tracked.title?.trim() || tracked.relativePath;
    const category =
      classifyMobileOutputCategory(extSource) ?? deliverableCategoryForHostApp(tracked.hostApp);
    items.push({
      spaceKey: input.spaceKey,
      spaceName: input.spaceName,
      projectKey: input.spaceKey,
      projectDisplayName: input.spaceName,
      environmentId: input.environmentId,
      workspaceRoot: input.workspaceRoot,
      path: tracked.relativePath,
      name,
      parentDir: "",
      extension: deliverableExtensionOf(extSource).toUpperCase(),
      category,
      updatedAt: tracked.updatedAt,
      sizeBytes: tracked.sizeBytes,
      latestThreadId: tracked.latestThreadId,
      ...(tracked.latestThreadTitle !== undefined
        ? { latestThreadTitle: tracked.latestThreadTitle }
        : {}),
      ...(tracked.latestRunId !== undefined ? { latestRunId: tracked.latestRunId } : {}),
      ...(tracked.latestEntryId !== undefined ? { latestEntryId: tracked.latestEntryId } : {}),
      ...(tracked.threadIds !== undefined ? { threadIds: tracked.threadIds } : {}),
      ...(tracked.hostApp !== undefined ? { hostApp: tracked.hostApp } : {}),
      ...(tracked.documentUrl !== undefined ? { documentUrl: tracked.documentUrl } : {}),
      isWorkspaceFile: false,
      ...(tracked.editCount !== undefined ? { editCount: tracked.editCount } : {}),
    });
  }
  return items;
}

export function filterAndSortMobileOutputs(
  items: ReadonlyArray<MobileOutputItem>,
  options: {
    readonly category: MobileOutputCategory;
    readonly query: string;
    readonly threadsByKey?: ReadonlyMap<string, OutputThreadMeta> | undefined;
  },
): MobileOutputItem[] {
  const q = options.query.trim().toLowerCase();
  return items
    .filter((item) => {
      if (options.category !== "all" && item.category !== options.category) return false;
      if (q.length > 0) {
        const threadTitle =
          resolveOutputPrimaryThread(item, options.threadsByKey)?.title ??
          item.latestThreadTitle ??
          "";
        const haystack =
          `${item.name} ${item.parentDir} ${item.spaceName} ${item.extension} ${threadTitle}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    })
    .sort((left, right) => {
      if (left.updatedAt && right.updatedAt && left.updatedAt !== right.updatedAt) {
        const delta = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
        if (Number.isFinite(delta) && delta !== 0) return delta;
      }
      if (Boolean(left.updatedAt) !== Boolean(right.updatedAt)) {
        return left.updatedAt ? -1 : 1;
      }
      return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" });
    });
}
