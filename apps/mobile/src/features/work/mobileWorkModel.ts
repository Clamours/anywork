import {
  resolveOutputPrimaryThread,
  type OutputThreadMeta,
} from "@t3tools/client-runtime/outputs-grouping";
import type { EnvironmentId, ProjectTrackedOutputEntry } from "@t3tools/contracts";
import {
  classifyDeliverableCategory,
  deliverableCategoryForHostApp,
  deliverableExtensionOf,
  deliverableFileNameOf,
  type DeliverableCategory,
} from "@t3tools/shared/deliverables";
import { isHostPath } from "@t3tools/shared/path";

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
  readonly description?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly latestThreadId?: string | null | undefined;
  readonly latestThreadTitle?: string | null | undefined;
  readonly latestRunId?: string | null | undefined;
  readonly latestEntryId?: string | null | undefined;
  readonly threadIds?: ReadonlyArray<string> | undefined;
  readonly source?: ProjectTrackedOutputEntry["source"] | undefined;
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

function parentDirOfMobilePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash <= 0) return "";
  return normalized.slice(0, slash);
}

export function buildMobileOutputItems(input: {
  readonly spaceKey: string;
  readonly spaceName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly trackedOutputs?: ReadonlyArray<ProjectTrackedOutputEntry> | undefined;
}): MobileOutputItem[] {
  const seen = new Set<string>();
  const items: MobileOutputItem[] = [];

  for (const tracked of input.trackedOutputs ?? []) {
    const isWorkspaceFile = tracked.isWorkspaceFile !== false;
    const key = isWorkspaceFile
      ? `ws:${tracked.relativePath}`
      : `ext:${tracked.id || tracked.relativePath}`;
    if (seen.has(key)) continue;

    const extSource = isWorkspaceFile
      ? tracked.relativePath
      : tracked.title?.trim() || tracked.relativePath;
    const category =
      tracked.category ??
      classifyMobileOutputCategory(extSource) ??
      (tracked.hostApp ? deliverableCategoryForHostApp(tracked.hostApp) : null) ??
      (tracked.source === "presented" ? "documents" : null);
    if (category === null) continue;

    seen.add(key);
    const name = tracked.title?.trim() || deliverableFileNameOf(tracked.relativePath);
    const parentDir =
      isWorkspaceFile || isHostPath(tracked.relativePath)
        ? parentDirOfMobilePath(tracked.relativePath)
        : "";

    items.push({
      spaceKey: input.spaceKey,
      spaceName: input.spaceName,
      projectKey: input.spaceKey,
      projectDisplayName: input.spaceName,
      environmentId: input.environmentId,
      workspaceRoot: input.workspaceRoot,
      path: tracked.relativePath,
      name,
      parentDir,
      extension: deliverableExtensionOf(extSource).toUpperCase(),
      category,
      ...(tracked.description !== undefined ? { description: tracked.description } : {}),
      updatedAt: tracked.updatedAt,
      sizeBytes: tracked.sizeBytes,
      latestThreadId: tracked.latestThreadId,
      ...(tracked.latestThreadTitle !== undefined
        ? { latestThreadTitle: tracked.latestThreadTitle }
        : {}),
      ...(tracked.latestRunId !== undefined ? { latestRunId: tracked.latestRunId } : {}),
      ...(tracked.latestEntryId !== undefined ? { latestEntryId: tracked.latestEntryId } : {}),
      ...(tracked.threadIds !== undefined ? { threadIds: tracked.threadIds } : {}),
      ...(tracked.source !== undefined ? { source: tracked.source } : {}),
      ...(tracked.hostApp !== undefined ? { hostApp: tracked.hostApp } : {}),
      ...(tracked.documentUrl !== undefined ? { documentUrl: tracked.documentUrl } : {}),
      isWorkspaceFile,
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
