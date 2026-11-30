import type { EnvironmentId } from "@t3tools/contracts";

export interface OutputThreadMeta {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly title: string;
  readonly updatedAt: string;
}

export interface GroupableOutputItem {
  readonly projectKey: string;
  readonly projectDisplayName: string;
  readonly environmentId: EnvironmentId;
  readonly updatedAt?: string | undefined;
  readonly latestThreadId?: string | null | undefined;
  readonly latestThreadTitle?: string | null | undefined;
  readonly threadIds?: ReadonlyArray<string> | undefined;
}

export interface ResolvedOutputThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly title: string;
  readonly updatedAt: string | null;
}

export interface OutputThreadGroup<TItem extends GroupableOutputItem> {
  readonly key: string;
  readonly projectKey: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly threadTitle: string | null;
  readonly latestUpdatedAt: string | null;
  readonly items: ReadonlyArray<TItem>;
}

export interface OutputProjectGroup<TItem extends GroupableOutputItem> {
  readonly projectKey: string;
  readonly projectDisplayName: string;
  readonly environmentId: EnvironmentId;
  readonly totalCount: number;
  readonly threadGroupCount: number;
  readonly latestUpdatedAt: string | null;
  readonly sections: ReadonlyArray<OutputThreadGroup<TItem>>;
}

const UNASSIGNED_SECTION_SUFFIX = "__project_files__";

function compareIsoTimestampsDesc(left: string, right: string): number {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return rightMs - leftMs;
  }
  return right.localeCompare(left);
}

function newerIsoTimestamp(left: string | null, right: string | null | undefined): string | null {
  if (!right) return left;
  if (!left) return right;
  return compareIsoTimestampsDesc(right, left) < 0 ? right : left;
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

export function outputThreadLookupKey(environmentId: EnvironmentId, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export function buildOutputThreadMetaMap(
  threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly title: string;
    readonly updatedAt: string;
    readonly deletedAt?: string | null | undefined;
  }>,
): Map<string, OutputThreadMeta> {
  const map = new Map<string, OutputThreadMeta>();
  for (const thread of threads) {
    if (thread.deletedAt != null) continue;
    map.set(outputThreadLookupKey(thread.environmentId, thread.id), {
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title.trim(),
      updatedAt: thread.updatedAt,
    });
  }
  return map;
}

export function resolveOutputPrimaryThread(
  item: Pick<
    GroupableOutputItem,
    "environmentId" | "latestThreadId" | "latestThreadTitle" | "threadIds" | "updatedAt"
  >,
  threadsByKey?: ReadonlyMap<string, OutputThreadMeta> | undefined,
): ResolvedOutputThread | null {
  const candidates: Array<string> = [];
  const pushCandidate = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  pushCandidate(item.latestThreadId);
  for (const threadId of item.threadIds ?? []) {
    pushCandidate(threadId);
  }

  if (threadsByKey) {
    for (const threadId of candidates) {
      const meta = threadsByKey.get(outputThreadLookupKey(item.environmentId, threadId));
      if (meta) {
        return {
          environmentId: meta.environmentId,
          threadId: meta.threadId,
          title: meta.title,
          updatedAt: meta.updatedAt,
        };
      }
    }
  }

  const fallbackThreadId = item.latestThreadId?.trim();
  const fallbackTitle = item.latestThreadTitle?.trim();
  if (fallbackThreadId && fallbackTitle) {
    return {
      environmentId: item.environmentId,
      threadId: fallbackThreadId,
      title: fallbackTitle,
      updatedAt: item.updatedAt ?? null,
    };
  }

  return null;
}

/**
 * Group already-filtered/sorted output items into a 2-level hierarchy:
 * Project -> Session (Thread) -> Files, with unlinked workspace files placed
 * in a trailing project-level section (`threadId === null`).
 */
export function groupOutputsByProjectAndThread<TItem extends GroupableOutputItem>(
  items: ReadonlyArray<TItem>,
  threadsByKey?: ReadonlyMap<string, OutputThreadMeta> | undefined,
): ReadonlyArray<OutputProjectGroup<TItem>> {
  if (items.length === 0) return [];

  interface MutableThreadBucket {
    readonly key: string;
    readonly projectKey: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: string;
    readonly threadTitle: string;
    latestUpdatedAt: string | null;
    readonly items: Array<TItem>;
  }

  interface MutableProjectBucket {
    readonly projectKey: string;
    readonly projectDisplayName: string;
    readonly environmentId: EnvironmentId;
    totalCount: number;
    latestUpdatedAt: string | null;
    readonly threadBuckets: Map<string, MutableThreadBucket>;
    readonly unlinkedItems: Array<TItem>;
    unlinkedLatestUpdatedAt: string | null;
  }

  const projectBuckets = new Map<string, MutableProjectBucket>();

  for (const item of items) {
    let projectBucket = projectBuckets.get(item.projectKey);
    if (!projectBucket) {
      projectBucket = {
        projectKey: item.projectKey,
        projectDisplayName: item.projectDisplayName,
        environmentId: item.environmentId,
        totalCount: 0,
        latestUpdatedAt: null,
        threadBuckets: new Map(),
        unlinkedItems: [],
        unlinkedLatestUpdatedAt: null,
      };
      projectBuckets.set(item.projectKey, projectBucket);
    }

    projectBucket.totalCount += 1;
    projectBucket.latestUpdatedAt = newerIsoTimestamp(
      projectBucket.latestUpdatedAt,
      item.updatedAt,
    );

    const resolvedThread = resolveOutputPrimaryThread(item, threadsByKey);
    if (resolvedThread) {
      projectBucket.latestUpdatedAt = newerIsoTimestamp(
        projectBucket.latestUpdatedAt,
        resolvedThread.updatedAt,
      );
      let threadBucket = projectBucket.threadBuckets.get(resolvedThread.threadId);
      if (!threadBucket) {
        threadBucket = {
          key: `${item.projectKey}:thread:${resolvedThread.threadId}`,
          projectKey: item.projectKey,
          environmentId: resolvedThread.environmentId,
          threadId: resolvedThread.threadId,
          threadTitle: resolvedThread.title,
          latestUpdatedAt: item.updatedAt ?? resolvedThread.updatedAt,
          items: [],
        };
        projectBucket.threadBuckets.set(resolvedThread.threadId, threadBucket);
      } else {
        threadBucket.latestUpdatedAt = newerIsoTimestamp(
          threadBucket.latestUpdatedAt,
          item.updatedAt,
        );
      }
      threadBucket.items.push(item);
    } else {
      projectBucket.unlinkedItems.push(item);
      projectBucket.unlinkedLatestUpdatedAt = newerIsoTimestamp(
        projectBucket.unlinkedLatestUpdatedAt,
        item.updatedAt,
      );
    }
  }

  const projectGroups: Array<OutputProjectGroup<TItem>> = [];

  for (const projectBucket of projectBuckets.values()) {
    const threadSections: Array<OutputThreadGroup<TItem>> = Array.from(
      projectBucket.threadBuckets.values(),
      (bucket) => ({
        key: bucket.key,
        projectKey: bucket.projectKey,
        environmentId: bucket.environmentId,
        threadId: bucket.threadId,
        threadTitle: bucket.threadTitle,
        latestUpdatedAt: bucket.latestUpdatedAt,
        items: bucket.items,
      }),
    );

    threadSections.sort((left, right) => {
      if (left.latestUpdatedAt && right.latestUpdatedAt) {
        const cmp = compareIsoTimestampsDesc(left.latestUpdatedAt, right.latestUpdatedAt);
        if (cmp !== 0) return cmp;
      } else if (Boolean(left.latestUpdatedAt) !== Boolean(right.latestUpdatedAt)) {
        return left.latestUpdatedAt ? -1 : 1;
      }
      return compareText(left.threadTitle ?? "", right.threadTitle ?? "");
    });

    const sections: Array<OutputThreadGroup<TItem>> = [...threadSections];
    if (projectBucket.unlinkedItems.length > 0) {
      sections.push({
        key: `${projectBucket.projectKey}:${UNASSIGNED_SECTION_SUFFIX}`,
        projectKey: projectBucket.projectKey,
        environmentId: projectBucket.environmentId,
        threadId: null,
        threadTitle: null,
        latestUpdatedAt: projectBucket.unlinkedLatestUpdatedAt,
        items: projectBucket.unlinkedItems,
      });
    }

    projectGroups.push({
      projectKey: projectBucket.projectKey,
      projectDisplayName: projectBucket.projectDisplayName,
      environmentId: projectBucket.environmentId,
      totalCount: projectBucket.totalCount,
      threadGroupCount: threadSections.length,
      latestUpdatedAt: projectBucket.latestUpdatedAt,
      sections,
    });
  }

  projectGroups.sort((left, right) => {
    if (left.latestUpdatedAt && right.latestUpdatedAt) {
      const cmp = compareIsoTimestampsDesc(left.latestUpdatedAt, right.latestUpdatedAt);
      if (cmp !== 0) return cmp;
    } else if (Boolean(left.latestUpdatedAt) !== Boolean(right.latestUpdatedAt)) {
      return left.latestUpdatedAt ? -1 : 1;
    }
    const leftHasThreads = left.threadGroupCount > 0;
    const rightHasThreads = right.threadGroupCount > 0;
    if (leftHasThreads !== rightHasThreads) {
      return leftHasThreads ? -1 : 1;
    }
    return compareText(left.projectDisplayName, right.projectDisplayName);
  });

  return projectGroups;
}
