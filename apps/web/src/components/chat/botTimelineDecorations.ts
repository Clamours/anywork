import type { BotAvatar, RunId } from "@t3tools/contracts";
import { resolveT3McpSummaryAction } from "@t3tools/shared/t3McpToolPresentation";
import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export interface BotTimelinePresentation {
  readonly name: string;
  readonly avatar: BotAvatar;
  /** Snapshot of the bot's `lastReadAt` before opening the chat, used for the unread divider. */
  readonly unreadBeforeIso?: string | null | undefined;
}

export type BotActionBadgeKind =
  | "memory_updated"
  | "soul_updated"
  | "routine_created"
  | "routine_updated"
  | "routine_deleted"
  | "thread_watched";

export interface BotRowDecoration {
  /** Centered date/time divider shown above this row. */
  readonly timeDividerIso?: string;
  /** Centered unread boundary shown above the first unread bot message. */
  readonly showUnreadDivider?: boolean;
  /** Show the bot avatar beside this row (first row in a contiguous bot cluster). */
  readonly showBotAvatar?: boolean;
  /** Joined tightly with the preceding bot bubble in the same cluster. */
  readonly groupedWithPreviousBot?: boolean;
  /** Joined tightly with the following bot bubble in the same cluster. */
  readonly groupedWithNextBot?: boolean;
  /** Durable bot actions completed during this run (memory, SOUL.md, routines, watches). */
  readonly actionBadges?: ReadonlyArray<BotActionBadgeKind>;
}

const BOT_TIME_DIVIDER_GAP_MS = 20 * 60 * 1000;

function localDayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function actionBadgeForMcpTool(
  toolName: string | null | undefined,
  input: unknown,
): BotActionBadgeKind | null {
  switch (resolveT3McpSummaryAction(toolName, input)) {
    case "bot-memory-update":
    case "bot-memory-delete":
      return "memory_updated";
    case "bot-soul-update":
      return "soul_updated";
    case "schedule-create":
      return "routine_created";
    case "schedule-update":
      return "routine_updated";
    case "schedule-delete":
      return "routine_deleted";
    case "thread-watch":
      return "thread_watched";
    default:
      return null;
  }
}

export function extractBotActionBadgesByRunId(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlyMap<RunId, ReadonlyArray<BotActionBadgeKind>> {
  const badgesByRunId = new Map<RunId, BotActionBadgeKind[]>();
  for (const entry of timelineEntries) {
    if (entry.kind !== "work") continue;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    if (item?.type !== "dynamic_tool") continue;
    if (item.status !== "completed") continue;
    const runId = item.runId ?? entry.entry.runId;
    if (runId == null) continue;
    const badge = actionBadgeForMcpTool(item.toolName, item.input);
    if (badge === null) continue;
    let list = badgesByRunId.get(runId);
    if (list === undefined) {
      list = [];
      badgesByRunId.set(runId, list);
    }
    if (!list.includes(badge)) {
      list.push(badge);
    }
  }
  return badgesByRunId;
}

function isBotBubbleRow(row: MessagesTimelineRow): boolean {
  return (
    (row.kind === "message" && row.message.role === "assistant") ||
    row.kind === "sent-message" ||
    row.kind === "scheduled-task-proposal" ||
    row.kind === "connector-proposal"
  );
}

function isUserConversationalRow(row: MessagesTimelineRow): boolean {
  return row.kind === "message" && row.message.role === "user";
}

function isBotLiveStatusRow(row: MessagesTimelineRow): boolean {
  return row.kind === "working" || row.kind === "thinking" || row.kind === "work-live";
}

export function deriveBotTimelineDecorations(input: {
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly unreadBeforeIso?: string | null | undefined;
}): ReadonlyMap<string, BotRowDecoration> {
  const { rows, timelineEntries, unreadBeforeIso } = input;
  const decorations = new Map<string, BotRowDecoration>();
  if (rows.length === 0) return decorations;

  const badgesByRunId = extractBotActionBadgesByRunId(timelineEntries);
  const sentMessageRunIds = new Map<string, RunId>();
  for (const entry of timelineEntries) {
    if (
      (entry.kind === "sent-message" ||
        entry.kind === "scheduled-task-proposal" ||
        entry.kind === "connector-proposal") &&
      entry.runId !== null
    ) {
      sentMessageRunIds.set(entry.id, entry.runId);
    }
  }

  const unreadCutoffMs = parseIsoMs(unreadBeforeIso);
  let sawReadMessage = false;
  let unreadDividerPlaced = false;
  let lastConversationalMs: number | null = null;
  let lastConversationalDay: string | null = null;

  interface MutableDecoration {
    timeDividerIso?: string;
    showUnreadDivider?: boolean;
    showBotAvatar?: boolean;
    groupedWithPreviousBot?: boolean;
    groupedWithNextBot?: boolean;
    actionBadges?: ReadonlyArray<BotActionBadgeKind>;
  }

  const mutableById = new Map<string, MutableDecoration>();
  const ensure = (rowId: string): MutableDecoration => {
    let entry = mutableById.get(rowId);
    if (!entry) {
      entry = {};
      mutableById.set(rowId, entry);
    }
    return entry;
  };

  let previousBotBubbleId: string | null = null;
  let botClusterOpen = false;
  const attachedBadgeRuns = new Set<RunId>();

  for (const row of rows) {
    if (isUserConversationalRow(row)) {
      botClusterOpen = false;
      previousBotBubbleId = null;
      const tsMs = parseIsoMs(row.createdAt);
      if (tsMs !== null && row.createdAt !== null) {
        const day = localDayKey(tsMs);
        if (
          lastConversationalMs === null ||
          day !== lastConversationalDay ||
          tsMs - lastConversationalMs >= BOT_TIME_DIVIDER_GAP_MS
        ) {
          ensure(row.id).timeDividerIso = row.createdAt;
        }
        if (unreadCutoffMs !== null && tsMs <= unreadCutoffMs) {
          sawReadMessage = true;
        }
        lastConversationalMs = tsMs;
        lastConversationalDay = day;
      }
      continue;
    }

    if (isBotBubbleRow(row)) {
      const tsIso = row.kind === "message" ? row.message.updatedAt : row.createdAt;
      const tsMs = parseIsoMs(row.createdAt) ?? parseIsoMs(tsIso);
      let breaksCluster = false;

      const dividerIso = row.createdAt ?? tsIso;
      if (tsMs !== null) {
        const day = localDayKey(tsMs);
        if (
          dividerIso &&
          (lastConversationalMs === null ||
            day !== lastConversationalDay ||
            tsMs - lastConversationalMs >= BOT_TIME_DIVIDER_GAP_MS)
        ) {
          ensure(row.id).timeDividerIso = dividerIso;
          breaksCluster = true;
        }
        const completionMs = parseIsoMs(tsIso) ?? tsMs;
        if (
          unreadCutoffMs !== null &&
          !unreadDividerPlaced &&
          sawReadMessage &&
          completionMs > unreadCutoffMs
        ) {
          ensure(row.id).showUnreadDivider = true;
          unreadDividerPlaced = true;
          breaksCluster = true;
        }
        if (unreadCutoffMs !== null && completionMs <= unreadCutoffMs) {
          sawReadMessage = true;
        }
        lastConversationalMs = tsMs;
        lastConversationalDay = day;
      }

      if (breaksCluster) {
        botClusterOpen = false;
        previousBotBubbleId = null;
      }

      const target = ensure(row.id);
      if (!botClusterOpen) {
        target.showBotAvatar = true;
        botClusterOpen = true;
      } else if (previousBotBubbleId !== null) {
        target.groupedWithPreviousBot = true;
        ensure(previousBotBubbleId).groupedWithNextBot = true;
      }
      previousBotBubbleId = row.id;

      const runId =
        row.kind === "message" && row.showAssistantMeta
          ? (row.message.runId ?? null)
          : row.kind === "sent-message" ||
              row.kind === "scheduled-task-proposal" ||
              row.kind === "connector-proposal"
            ? (sentMessageRunIds.get(row.id) ?? null)
            : null;
      if (runId !== null && !attachedBadgeRuns.has(runId)) {
        const badges = badgesByRunId.get(runId);
        if (badges !== undefined && badges.length > 0) {
          target.actionBadges = badges;
          attachedBadgeRuns.add(runId);
        }
      }
      continue;
    }

    if (isBotLiveStatusRow(row)) {
      if (!botClusterOpen) {
        ensure(row.id).showBotAvatar = true;
        botClusterOpen = true;
      }
      continue;
    }

    // Expanded work logs or dividers separate visual clusters cleanly.
    if (row.kind === "context-compaction" || row.kind === "attempt-fold") {
      botClusterOpen = false;
      previousBotBubbleId = null;
    }
  }

  for (const [id, value] of mutableById) {
    decorations.set(id, value);
  }
  return decorations;
}
