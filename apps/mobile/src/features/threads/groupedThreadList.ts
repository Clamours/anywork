import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadActivityTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import type { MobileActiveBotItem } from "../../state/bots";
import { isMobileScratchProject } from "../work/mobileWorkModel";
import {
  resolveThreadListV2RowStatus,
  threadHasUnseenCompletion,
  threadListV2ListItemsAreEqual,
  type ThreadListV2ListItem,
  type ThreadListV2PendingListItem,
  type ThreadListV2ThreadListItem,
  type ThreadListV2WorkingShelfListItem,
} from "./threadListV2";

export const DEFAULT_PROJECT_FOLDER_THREAD_LIMIT = 5;
export const DEFAULT_RECENTS_THREAD_LIMIT = 15;
export const BOTS_SECTION_KEY = "section:bots";
export const PROJECTS_SECTION_KEY = "section:projects";
export const RECENTS_SECTION_KEY = "section:recents";

export type ProjectFolderStatusTone = "attention" | "working" | "unread" | null;

export interface GroupedThreadListThreadItem extends ThreadListV2ThreadListItem {
  readonly indentedInFolder?: boolean;
}

export interface WorkSectionHeaderListItem {
  readonly type: "work-section-header";
  readonly key: typeof BOTS_SECTION_KEY | typeof PROJECTS_SECTION_KEY | typeof RECENTS_SECTION_KEY;
  readonly section: "bots" | "projects" | "recents";
  readonly count: number;
  readonly collapsed: boolean;
  readonly collapsible: boolean;
}

export interface WorkBotListItem {
  readonly type: "work-bot";
  readonly key: string;
  readonly entry: MobileActiveBotItem;
  readonly showTrailingDivider: boolean;
}

export interface WorkProjectFolderListItem {
  readonly type: "work-project-folder";
  readonly key: string;
  readonly projectKey: string;
  readonly project: EnvironmentProject;
  readonly threadCount: number;
  readonly collapsed: boolean;
  readonly pinned: boolean;
  readonly statusTone: ProjectFolderStatusTone;
}

export interface WorkShowMoreListItem {
  readonly type: "work-show-more";
  readonly key: string;
  readonly targetKey: string;
  readonly expanded: boolean;
  readonly hiddenCount: number;
  readonly indentedInFolder: boolean;
}

export type GroupedThreadListItem =
  | GroupedThreadListThreadItem
  | ThreadListV2PendingListItem
  | ThreadListV2WorkingShelfListItem
  | WorkSectionHeaderListItem
  | WorkBotListItem
  | WorkProjectFolderListItem
  | WorkShowMoreListItem;

export function groupedThreadListItemsAreEqual(
  previous: GroupedThreadListItem,
  next: GroupedThreadListItem,
): boolean {
  if (previous.type !== next.type) return false;
  switch (next.type) {
    case "v2-thread":
      return (
        previous.type === "v2-thread" &&
        previous.indentedInFolder === next.indentedInFolder &&
        threadListV2ListItemsAreEqual(previous, next)
      );
    case "v2-pending":
    case "v2-working-shelf":
      return threadListV2ListItemsAreEqual(previous as ThreadListV2ListItem, next);
    case "work-section-header":
      return (
        previous.type === "work-section-header" &&
        previous.key === next.key &&
        previous.count === next.count &&
        previous.collapsed === next.collapsed &&
        previous.collapsible === next.collapsible
      );
    case "work-bot":
      return (
        previous.type === "work-bot" &&
        previous.key === next.key &&
        previous.entry.bot === next.entry.bot &&
        previous.entry.statusDot === next.entry.statusDot &&
        previous.entry.triage.needsAttention === next.entry.triage.needsAttention &&
        previous.entry.triage.isRunning === next.entry.triage.isRunning &&
        previous.entry.triage.isUnread === next.entry.triage.isUnread &&
        previous.showTrailingDivider === next.showTrailingDivider
      );
    case "work-project-folder":
      return (
        previous.type === "work-project-folder" &&
        previous.key === next.key &&
        previous.project === next.project &&
        previous.threadCount === next.threadCount &&
        previous.collapsed === next.collapsed &&
        previous.pinned === next.pinned &&
        previous.statusTone === next.statusTone
      );
    case "work-show-more":
      return (
        previous.type === "work-show-more" &&
        previous.key === next.key &&
        previous.expanded === next.expanded &&
        previous.hiddenCount === next.hiddenCount &&
        previous.indentedInFolder === next.indentedInFolder
      );
  }
}

function threadStatusTone(thread: EnvironmentThreadShell): ProjectFolderStatusTone {
  const status = resolveThreadListV2RowStatus(thread);
  if (
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited"
  ) {
    return "attention";
  }
  if (status === "working" || status === "waiting") {
    return "working";
  }
  if (status === "ready" && threadHasUnseenCompletion(thread)) {
    return "unread";
  }
  return null;
}

function aggregateFolderStatusTone(
  items: ReadonlyArray<ThreadListV2ThreadListItem>,
): ProjectFolderStatusTone {
  let best: ProjectFolderStatusTone = null;
  for (const item of items) {
    const tone = threadStatusTone(item.item.thread);
    if (tone === "attention") return "attention";
    if (tone === "working") best = "working";
    else if (tone === "unread" && best === null) best = "unread";
  }
  return best;
}

function projectActivityTimestamp(
  project: EnvironmentProject,
  threads: ReadonlyArray<ThreadListV2ThreadListItem>,
): number {
  let latest =
    toSortableTimestamp(project.updatedAt ?? undefined) ??
    toSortableTimestamp(project.createdAt) ??
    Number.NEGATIVE_INFINITY;
  for (const item of threads) {
    const ts =
      toSortableTimestamp(resolveThreadActivityTimestamp(item.item.thread) ?? undefined) ??
      toSortableTimestamp(item.item.thread.createdAt) ??
      Number.NEGATIVE_INFINITY;
    if (ts > latest) latest = ts;
  }
  return latest;
}

function sliceWithSelectedVisible(
  items: ReadonlyArray<ThreadListV2ThreadListItem>,
  limit: number,
  expanded: boolean,
  selectedThreadKey: string | null,
): {
  readonly visible: ReadonlyArray<ThreadListV2ThreadListItem>;
  readonly hiddenCount: number;
} {
  if (expanded || items.length <= limit) {
    return { visible: items, hiddenCount: 0 };
  }
  const head = items.slice(0, limit);
  if (selectedThreadKey !== null) {
    const selectedIdx = items.findIndex(
      (entry) =>
        scopedThreadKey(entry.item.thread.environmentId, entry.item.thread.id) ===
        selectedThreadKey,
    );
    if (selectedIdx >= limit) {
      const selectedItem = items[selectedIdx]!;
      return {
        visible: [...head, selectedItem],
        hiddenCount: Math.max(0, items.length - (limit + 1)),
      };
    }
  }
  return {
    visible: head,
    hiddenCount: items.length - limit,
  };
}

function applyTrailingDividers(
  rows: ReadonlyArray<GroupedThreadListItem>,
): GroupedThreadListItem[] {
  return rows.map((entry, index) => {
    const next = rows[index + 1];
    if (entry.type === "v2-thread") {
      const showTrailingDivider =
        next?.type === "v2-thread" && next.indentedInFolder === entry.indentedInFolder;
      return entry.showTrailingDivider === showTrailingDivider
        ? entry
        : { ...entry, showTrailingDivider };
    }
    if (entry.type === "v2-pending") {
      const showTrailingDivider = next?.type === "v2-pending" && !next.showPendingDivider;
      return entry.showTrailingDivider === showTrailingDivider
        ? entry
        : { ...entry, showTrailingDivider };
    }
    if (entry.type === "work-bot") {
      const showTrailingDivider = next?.type === "work-bot";
      return entry.showTrailingDivider === showTrailingDivider
        ? entry
        : { ...entry, showTrailingDivider };
    }
    return entry;
  });
}

export function buildGroupedThreadListItems(input: {
  readonly grouped: boolean;
  readonly flatListItems: ReadonlyArray<ThreadListV2ListItem>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly hiddenBotWorkspaceProjectKeys: ReadonlySet<string>;
  readonly botPrimaryThreadKeys: ReadonlySet<string>;
  readonly activeBots: ReadonlyArray<MobileActiveBotItem>;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly expandedMoreKeys: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
  readonly projectThreadLimit?: number;
  readonly recentsThreadLimit?: number;
}): GroupedThreadListItem[] {
  const isBotThread = (item: ThreadListV2ThreadListItem): boolean =>
    input.botPrimaryThreadKeys.has(
      scopedThreadKey(item.item.thread.environmentId, item.item.thread.id),
    );

  // In search or single-project filter mode, keep flat ranked/scoped items while hiding bot threads.
  if (!input.grouped) {
    const filtered: GroupedThreadListItem[] = [];
    for (const item of input.flatListItems) {
      if (item.type === "v2-thread" && isBotThread(item)) continue;
      filtered.push(item);
    }
    return applyTrailingDividers(filtered);
  }

  const projectLimit = input.projectThreadLimit ?? DEFAULT_PROJECT_FOLDER_THREAD_LIMIT;
  const recentsLimit = input.recentsThreadLimit ?? DEFAULT_RECENTS_THREAD_LIMIT;

  const pendingItems: ThreadListV2PendingListItem[] = [];
  const threadItems: ThreadListV2ThreadListItem[] = [];
  for (const item of input.flatListItems) {
    if (item.type === "v2-pending") {
      pendingItems.push(item);
    } else if (item.type === "v2-thread" && !isBotThread(item)) {
      threadItems.push(item);
    }
  }

  // Visible real projects: non-archived, non-scratch, non-bot-managed, matching environment filter.
  const visibleProjects: EnvironmentProject[] = [];
  const visibleProjectKeys = new Set<string>();
  for (const project of input.projects) {
    if (project.archivedAt !== null) continue;
    if (isMobileScratchProject(project)) continue;
    if (
      input.selectedEnvironmentId !== null &&
      project.environmentId !== input.selectedEnvironmentId
    ) {
      continue;
    }
    const key = scopedProjectKey(project.environmentId, project.id);
    if (input.hiddenBotWorkspaceProjectKeys.has(key)) continue;
    if (visibleProjectKeys.has(key)) continue;
    visibleProjectKeys.add(key);
    visibleProjects.push(project);
  }

  // Partition threads into project buckets vs standalone Recents.
  const threadsByProjectKey = new Map<string, ThreadListV2ThreadListItem[]>();
  const recentThreads: ThreadListV2ThreadListItem[] = [];
  for (const item of threadItems) {
    const pKey = scopedProjectKey(item.item.thread.environmentId, item.item.thread.projectId);
    if (visibleProjectKeys.has(pKey)) {
      let bucket = threadsByProjectKey.get(pKey);
      if (!bucket) {
        bucket = [];
        threadsByProjectKey.set(pKey, bucket);
      }
      bucket.push(item);
    } else {
      recentThreads.push(item);
    }
  }

  // Sort projects: pinned first, then most recent thread/project activity, then title.
  const sortedProjects = [...visibleProjects].sort((left, right) => {
    const leftPinned = left.pinnedAt != null;
    const rightPinned = right.pinnedAt != null;
    if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
    const leftKey = scopedProjectKey(left.environmentId, left.id);
    const rightKey = scopedProjectKey(right.environmentId, right.id);
    const leftTs = projectActivityTimestamp(left, threadsByProjectKey.get(leftKey) ?? []);
    const rightTs = projectActivityTimestamp(right, threadsByProjectKey.get(rightKey) ?? []);
    if (leftTs !== rightTs) return rightTs - leftTs;
    return left.title.localeCompare(right.title, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });

  const rows: GroupedThreadListItem[] = [...pendingItems];

  // 1. Bots section (if any active bots exist)
  if (input.activeBots.length > 0) {
    const botsCollapsed = input.collapsedKeys.has(BOTS_SECTION_KEY);
    rows.push({
      type: "work-section-header",
      key: BOTS_SECTION_KEY,
      section: "bots",
      count: input.activeBots.length,
      collapsed: botsCollapsed,
      collapsible: true,
    });
    if (!botsCollapsed) {
      for (const entry of input.activeBots) {
        rows.push({
          type: "work-bot",
          key: `work-bot:${entry.environmentId}:${entry.bot.id}`,
          entry,
          showTrailingDivider: false,
        });
      }
    }
  }

  // 2. Projects section (grouped by project folder)
  if (sortedProjects.length > 0) {
    const projectsCollapsed = input.collapsedKeys.has(PROJECTS_SECTION_KEY);
    rows.push({
      type: "work-section-header",
      key: PROJECTS_SECTION_KEY,
      section: "projects",
      count: sortedProjects.length,
      collapsed: projectsCollapsed,
      collapsible: true,
    });

    if (!projectsCollapsed) {
      for (const project of sortedProjects) {
        const pKey = scopedProjectKey(project.environmentId, project.id);
        const bucket = threadsByProjectKey.get(pKey) ?? [];
        const folderCollapsed = input.collapsedKeys.has(pKey);
        const statusTone = aggregateFolderStatusTone(bucket);

        rows.push({
          type: "work-project-folder",
          key: `work-project:${pKey}`,
          projectKey: pKey,
          project,
          threadCount: bucket.length,
          collapsed: folderCollapsed,
          pinned: project.pinnedAt != null,
          statusTone,
        });

        if (!folderCollapsed && bucket.length > 0) {
          const isExpandedMore = input.expandedMoreKeys.has(pKey);
          const { visible, hiddenCount } = sliceWithSelectedVisible(
            bucket,
            projectLimit,
            isExpandedMore,
            input.selectedThreadKey,
          );
          for (const threadItem of visible) {
            rows.push({
              ...threadItem,
              indentedInFolder: true,
            });
          }
          if (hiddenCount > 0 || (isExpandedMore && bucket.length > projectLimit)) {
            rows.push({
              type: "work-show-more",
              key: `work-more:${pKey}`,
              targetKey: pKey,
              expanded: isExpandedMore,
              hiddenCount,
              indentedInFolder: true,
            });
          }
        }
      }
    }
  }

  // 3. Recents section (standalone / scratch chats)
  if (recentThreads.length > 0) {
    const recentsExpanded = input.expandedMoreKeys.has(RECENTS_SECTION_KEY);
    rows.push({
      type: "work-section-header",
      key: RECENTS_SECTION_KEY,
      section: "recents",
      count: recentThreads.length,
      collapsed: false,
      collapsible: false,
    });
    const { visible, hiddenCount } = sliceWithSelectedVisible(
      recentThreads,
      recentsLimit,
      recentsExpanded,
      input.selectedThreadKey,
    );
    for (const threadItem of visible) {
      rows.push({
        ...threadItem,
        indentedInFolder: false,
      });
    }
    if (hiddenCount > 0 || (recentsExpanded && recentThreads.length > recentsLimit)) {
      rows.push({
        type: "work-show-more",
        key: `work-more:${RECENTS_SECTION_KEY}`,
        targetKey: RECENTS_SECTION_KEY,
        expanded: recentsExpanded,
        hiddenCount,
        indentedInFolder: false,
      });
    }
  }

  return applyTrailingDividers(rows);
}
