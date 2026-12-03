import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  deriveBotTimelineDecorations,
  extractBotActionBadgesByRunId,
} from "./botTimelineDecorations";

function makeMessageRow(input: {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly runId?: RunId | null;
  readonly showAssistantMeta?: boolean;
}): Extract<MessagesTimelineRow, { kind: "message" }> {
  return {
    kind: "message",
    id: input.id,
    createdAt: input.createdAt,
    message: {
      id: MessageId.make(input.id),
      role: input.role,
      text: "hello",
      createdAt: input.createdAt,
      updatedAt: input.updatedAt ?? input.createdAt,
      streaming: false,
      runId: input.runId ?? null,
    },
    showAssistantMeta: input.showAssistantMeta ?? input.role === "assistant",
    showAssistantCopyButton: input.role === "assistant",
    assistantCopyStreaming: false,
  };
}

describe("botTimelineDecorations", () => {
  it("extracts deduplicated bot action badges from completed dynamic tool entries", () => {
    const runId = RunId.make("run_1");
    const entries: TimelineEntry[] = [
      {
        kind: "work",
        id: "w1",
        createdAt: "2026-11-30T10:00:01.000Z",
        entry: {
          id: "w1",
          createdAt: "2026-11-30T10:00:01.000Z",
          label: "Save bot memory",
          tone: "tool",
          runId,
          structuredPayload: {
            id: TurnItemId.make("ti_1"),
            threadId: ThreadId.make("thread_1"),
            runId,
            type: "dynamic_tool",
            toolName: "mcp__t3_code__bot_memory_update",
            status: "completed",
            input: { content: "Remember preference" },
            updatedAt: "2026-11-30T10:00:01.000Z",
          } as never,
        },
      },
      {
        kind: "work",
        id: "w2",
        createdAt: "2026-11-30T10:00:02.000Z",
        entry: {
          id: "w2",
          createdAt: "2026-11-30T10:00:02.000Z",
          label: "Update SOUL",
          tone: "tool",
          runId,
          structuredPayload: {
            id: TurnItemId.make("ti_2"),
            threadId: ThreadId.make("thread_1"),
            runId,
            type: "dynamic_tool",
            toolName: "bot_soul_update",
            status: "completed",
            input: { soul: "# Updated" },
            updatedAt: "2026-11-30T10:00:02.000Z",
          } as never,
        },
      },
      {
        kind: "work",
        id: "w3",
        createdAt: "2026-11-30T10:00:03.000Z",
        entry: {
          id: "w3",
          createdAt: "2026-11-30T10:00:03.000Z",
          label: "Schedule task",
          tone: "tool",
          runId,
          structuredPayload: {
            id: TurnItemId.make("ti_3"),
            threadId: ThreadId.make("thread_1"),
            runId,
            type: "dynamic_tool",
            toolName: "schedule_task",
            status: "completed",
            input: { title: "Daily watch" },
            updatedAt: "2026-11-30T10:00:03.000Z",
          } as never,
        },
      },
      {
        kind: "work",
        id: "w4",
        createdAt: "2026-11-30T10:00:04.000Z",
        entry: {
          id: "w4",
          createdAt: "2026-11-30T10:00:04.000Z",
          label: "Failed watch",
          tone: "error",
          runId,
          structuredPayload: {
            id: TurnItemId.make("ti_4"),
            threadId: ThreadId.make("thread_1"),
            runId,
            type: "dynamic_tool",
            toolName: "t3_thread_watch",
            status: "failed",
            input: { threadId: "thread_2" },
            updatedAt: "2026-11-30T10:00:04.000Z",
          } as never,
        },
      },
    ];

    const badges = extractBotActionBadgesByRunId(entries);
    expect(badges.get(runId)).toEqual(["memory_updated", "soul_updated", "routine_created"]);
  });

  it("places date dividers on time gaps, unread boundary before first unread bot reply, and clusters consecutive bot bubbles", () => {
    const run1 = RunId.make("run_1");
    const run2 = RunId.make("run_2");
    const rows: MessagesTimelineRow[] = [
      makeMessageRow({ id: "u1", role: "user", createdAt: "2026-11-30T08:00:00.000Z" }),
      makeMessageRow({
        id: "a1",
        role: "assistant",
        createdAt: "2026-11-30T08:01:00.000Z",
        runId: run1,
        showAssistantMeta: false,
      }),
      {
        kind: "sent-message",
        id: "s1",
        createdAt: "2026-11-30T08:01:20.000Z",
        text: "Follow-up card",
      },
      // 35 minutes later — proactive unread briefing
      {
        kind: "sent-message",
        id: "s2",
        createdAt: "2026-11-30T08:36:00.000Z",
        text: "New release landed",
      },
      makeMessageRow({
        id: "a2",
        role: "assistant",
        createdAt: "2026-11-30T08:36:10.000Z",
        runId: run2,
        showAssistantMeta: true,
      }),
    ];

    const decorations = deriveBotTimelineDecorations({
      rows,
      timelineEntries: [],
      unreadBeforeIso: "2026-11-30T08:10:00.000Z",
    });

    expect(decorations.get("u1")?.timeDividerIso).toBe("2026-11-30T08:00:00.000Z");
    expect(decorations.get("a1")?.showBotAvatar).toBe(true);
    expect(decorations.get("a1")?.groupedWithNextBot).toBe(true);
    expect(decorations.get("s1")?.showBotAvatar).toBeUndefined();
    expect(decorations.get("s1")?.groupedWithPreviousBot).toBe(true);

    // s2 crosses 20m gap AND unread cutoff -> breaks cluster, gets both dividers + fresh avatar
    expect(decorations.get("s2")?.timeDividerIso).toBe("2026-11-30T08:36:00.000Z");
    expect(decorations.get("s2")?.showUnreadDivider).toBe(true);
    expect(decorations.get("s2")?.showBotAvatar).toBe(true);
    expect(decorations.get("s2")?.groupedWithNextBot).toBe(true);

    // a2 clusters under s2 without repeating unread divider or avatar
    expect(decorations.get("a2")?.showUnreadDivider).toBeUndefined();
    expect(decorations.get("a2")?.showBotAvatar).toBeUndefined();
    expect(decorations.get("a2")?.groupedWithPreviousBot).toBe(true);
  });
});
