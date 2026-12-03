import type {
  BotId,
  BotRecord,
  OrchestrationV2ThreadShell,
  ProjectId,
  ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export type BotTriageGroup = "needs_attention" | "in_progress" | "unread" | "read";

export type BotSidebarBadgeTone = "attention" | "running" | "unread" | null;

export type BotAttentionReason =
  | "pending_request"
  | "proposed_plan"
  | "failed_run"
  | "routine_failed"
  | null;

export interface BotTriageEntry {
  readonly bot: BotRecord;
  readonly group: BotTriageGroup;
  readonly needsAttention: boolean;
  readonly attentionReason: BotAttentionReason;
  readonly isRunning: boolean;
  readonly isUnread: boolean;
  readonly lastActivityAtMs: number;
  readonly lastActivityAtIso: string;
  readonly latestPreviewText: string | null;
  readonly latestPreviewRole: "user" | "assistant" | "system" | null;
  readonly routinesCount: number;
  readonly runningRoutineTitle: string | null;
  readonly failedRoutineTitle: string | null;
}

export interface BotTriageBuckets {
  readonly needsAttention: ReadonlyArray<BotTriageEntry>;
  readonly inProgress: ReadonlyArray<BotTriageEntry>;
  readonly unread: ReadonlyArray<BotTriageEntry>;
  readonly read: ReadonlyArray<BotTriageEntry>;
  readonly paused: ReadonlyArray<BotTriageEntry>;
  readonly archived: ReadonlyArray<BotTriageEntry>;
  readonly allActive: ReadonlyArray<BotTriageEntry>;
  readonly sidebarBadgeTone: BotSidebarBadgeTone;
  readonly attentionCount: number;
  readonly runningCount: number;
  readonly unreadCount: number;
}

const RUNNING_THREAD_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function summarizePreviewText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  return collapsed.length > 140 ? `${collapsed.slice(0, 139)}…` : collapsed;
}

function compareEntries(left: BotTriageEntry, right: BotTriageEntry): number {
  if (right.lastActivityAtMs !== left.lastActivityAtMs) {
    return right.lastActivityAtMs - left.lastActivityAtMs;
  }
  return left.bot.name.localeCompare(right.bot.name);
}

/**
 * Returns the set of auto-provisioned private workspace project IDs owned by Bots.
 * These internal folders should stay hidden from user-facing Projects trees and pickers
 * so Bots feel like coworkers rather than fake repositories.
 */
export function collectHiddenBotWorkspaceProjectIds(
  bots: ReadonlyArray<BotRecord>,
): ReadonlySet<ProjectId> {
  const hidden = new Set<ProjectId>();
  for (const bot of bots) {
    if (bot.managedWorkspaceProjectId !== null) {
      hidden.add(bot.managedWorkspaceProjectId);
    }
  }
  return hidden;
}

export function classifyBotTriage(input: {
  readonly bots: ReadonlyArray<BotRecord>;
  readonly threadsById: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
  readonly tasks?: ReadonlyArray<ScheduledTask>;
}): BotTriageBuckets {
  const tasksByBotId = new Map<BotId, ScheduledTask[]>();
  for (const task of input.tasks ?? []) {
    if (!task.botId) continue;
    const list = tasksByBotId.get(task.botId);
    if (list) {
      list.push(task);
    } else {
      tasksByBotId.set(task.botId, [task]);
    }
  }

  const needsAttention: BotTriageEntry[] = [];
  const inProgress: BotTriageEntry[] = [];
  const unread: BotTriageEntry[] = [];
  const read: BotTriageEntry[] = [];
  const paused: BotTriageEntry[] = [];
  const archived: BotTriageEntry[] = [];

  for (const bot of input.bots) {
    const thread =
      bot.primaryThreadId !== null ? (input.threadsById.get(bot.primaryThreadId) ?? null) : null;
    const botTasks = tasksByBotId.get(bot.id) ?? [];
    const lastReadAtMs = parseIsoMs(bot.lastReadAt);

    let runningRoutineTitle: string | null = null;
    let failedRoutineTitle: string | null = null;
    let failedRoutineAtMs = 0;
    let latestRoutineActivityMs = 0;

    for (const task of botTasks) {
      const taskRunMs = parseIsoMs(task.lastRunAt);
      if (taskRunMs > latestRoutineActivityMs) {
        latestRoutineActivityMs = taskRunMs;
      }
      if (task.lastRunStatus === "running" && runningRoutineTitle === null) {
        runningRoutineTitle = task.title;
      }
      if (
        task.enabled &&
        task.lastRunStatus === "failed" &&
        taskRunMs > lastReadAtMs &&
        taskRunMs >= failedRoutineAtMs
      ) {
        failedRoutineAtMs = taskRunMs;
        failedRoutineTitle = task.title;
      }
    }

    const threadUpdatedAtMs = thread !== null ? DateTime.toEpochMillis(thread.updatedAt) : 0;
    const latestMessage = thread?.latestVisibleMessage ?? null;
    const latestMessageAtMs =
      latestMessage !== null ? DateTime.toEpochMillis(latestMessage.updatedAt) : 0;
    const botUpdatedAtMs = parseIsoMs(bot.updatedAt);

    const lastActivityAtMs = Math.max(
      threadUpdatedAtMs,
      latestMessageAtMs,
      latestRoutineActivityMs,
      botUpdatedAtMs,
    );
    const lastActivityAtIso =
      lastActivityAtMs > 0
        ? DateTime.formatIso(DateTime.makeUnsafe(lastActivityAtMs))
        : bot.updatedAt;

    const isThreadRunning =
      thread !== null &&
      (RUNNING_THREAD_STATUSES.has(thread.status) || thread.activeRunId !== null);
    const isRunning = isThreadRunning || runningRoutineTitle !== null;

    let attentionReason: BotAttentionReason = null;
    if (thread?.pendingRuntimeRequest !== null && thread?.pendingRuntimeRequest !== undefined) {
      attentionReason = "pending_request";
    } else if (thread?.hasActionableProposedPlan === true) {
      attentionReason = "proposed_plan";
    } else if (thread !== null && thread.status === "failed" && threadUpdatedAtMs > lastReadAtMs) {
      attentionReason = "failed_run";
    } else if (failedRoutineTitle !== null) {
      attentionReason = "routine_failed";
    }
    const needsAttentionFlag = attentionReason !== null;

    const isUnread =
      bot.status === "active" &&
      thread !== null &&
      latestMessage !== null &&
      latestMessage.role === "assistant" &&
      (bot.lastReadAt === null || latestMessageAtMs > lastReadAtMs);

    const group: BotTriageGroup = needsAttentionFlag
      ? "needs_attention"
      : isRunning
        ? "in_progress"
        : isUnread
          ? "unread"
          : "read";

    const entry: BotTriageEntry = {
      bot,
      group,
      needsAttention: needsAttentionFlag,
      attentionReason,
      isRunning,
      isUnread,
      lastActivityAtMs,
      lastActivityAtIso,
      latestPreviewText: summarizePreviewText(latestMessage?.text),
      latestPreviewRole: latestMessage?.role ?? null,
      routinesCount: botTasks.length,
      runningRoutineTitle,
      failedRoutineTitle,
    };

    if (bot.status === "archived") {
      archived.push(entry);
    } else if (bot.status === "paused") {
      paused.push(entry);
    } else if (group === "needs_attention") {
      needsAttention.push(entry);
    } else if (group === "in_progress") {
      inProgress.push(entry);
    } else if (group === "unread") {
      unread.push(entry);
    } else {
      read.push(entry);
    }
  }

  needsAttention.sort(compareEntries);
  inProgress.sort(compareEntries);
  unread.sort(compareEntries);
  read.sort(compareEntries);
  paused.sort(compareEntries);
  archived.sort(compareEntries);

  const sidebarBadgeTone: BotSidebarBadgeTone =
    needsAttention.length > 0
      ? "attention"
      : inProgress.length > 0
        ? "running"
        : unread.length > 0
          ? "unread"
          : null;

  return {
    needsAttention,
    inProgress,
    unread,
    read,
    paused,
    archived,
    allActive: [...needsAttention, ...inProgress, ...unread, ...read],
    sidebarBadgeTone,
    attentionCount: needsAttention.length,
    runningCount: inProgress.length,
    unreadCount: unread.length,
  };
}
