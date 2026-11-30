import { CheckpointRef, MessageId, RunId, type TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { resolveThreadOutputRevealMatch } from "./threadOutputReveal.logic";

const CREATED_AT = "2026-11-28T07:00:00.000Z";

function assistantRow(
  id: string,
  runId: string,
  options?: {
    text?: string;
    files?: ReadonlyArray<{ path: string; kind?: string; additions: number; deletions: number }>;
    officeChanges?: Extract<MessagesTimelineRow, { kind: "message" }>["assistantOfficeChanges"];
  },
): Extract<MessagesTimelineRow, { kind: "message" }> {
  const typedRunId = RunId.make(runId);
  return {
    kind: "message",
    id,
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "assistant",
      text: options?.text ?? "Done.",
      runId: typedRunId,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
    showAssistantMeta: true,
    showAssistantCopyButton: true,
    assistantCopyStreaming: false,
    ...(options?.files
      ? {
          assistantTurnDiffSummary: {
            runId: typedRunId,
            checkpointTurnCount: 1,
            checkpointRef: CheckpointRef.make(`refs/t3/checkpoints/${runId}`),
            status: "ready",
            completedAt: CREATED_AT,
            assistantMessageId: MessageId.make(id),
            files: options.files.map((file) => ({ kind: "modified", ...file })),
          },
        }
      : {}),
    ...(options?.officeChanges ? { assistantOfficeChanges: options.officeChanges } : {}),
  };
}

function messageEntry(row: Extract<MessagesTimelineRow, { kind: "message" }>): TimelineEntry {
  return {
    kind: "message",
    id: row.id,
    createdAt: row.createdAt,
    message: row.message,
  };
}

describe("resolveThreadOutputRevealMatch", () => {
  it("locates the deliverable card in the preferred run when a file was edited across multiple turns", () => {
    const firstTurn = assistantRow("msg-1", "run-1", {
      files: [{ path: "outputs/ppt_expanded.pptx", additions: 0, deletions: 0 }],
    });
    const secondTurn = assistantRow("msg-2", "run-2", {
      files: [{ path: "outputs/ppt_expanded.pptx", additions: 0, deletions: 0 }],
    });
    const messageRows = [firstTurn, secondTurn];
    const rows: MessagesTimelineRow[] = messageRows;
    const timelineEntries = messageRows.map(messageEntry);

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "outputs/ppt_expanded.pptx",
          name: "ppt_expanded.pptx",
          isWorkspaceFile: true,
          runId: "run-1",
        },
        rows,
        timelineEntries,
        workspaceRoot: "/work/test2",
        hasMoreHistory: false,
      }),
    ).toEqual({
      _tag: "matched",
      match: {
        rowId: "msg-1",
        deliverableKey: "workspace:outputs/ppt_expanded.pptx",
      },
    });
  });

  it("matches external Office deliverables and non-rich changed files in ChangedFilesCard", () => {
    const officeRow = assistantRow("msg-word", "run-word", {
      officeChanges: [
        {
          key: "url:/users/alice/desktop/法槌与时代.docx",
          hostApp: "word",
          documentTitle: "法槌与时代.docx",
          documentUrl:
            "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
          editCount: 12,
          trackChangesApplied: false,
          formulaErrorCount: 0,
          layoutWarningCount: 0,
          operations: [
            {
              id: "item-word-1",
              operation: "word_edit",
              toolName: "t3-work.word_edit",
            },
          ],
        },
      ],
    });
    const markdownRow = assistantRow("msg-md", "run-md", {
      files: [{ path: "docs/design.md", additions: 42, deletions: 3 }],
    });
    const messageRows = [officeRow, markdownRow];
    const rows: MessagesTimelineRow[] = messageRows;
    const timelineEntries = messageRows.map(messageEntry);

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "/Users/alice/Desktop/法槌与时代.docx",
          name: "法槌与时代.docx",
          documentUrl:
            "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
          isWorkspaceFile: false,
          runId: "run-word",
          entryId: "item-word-1",
        },
        rows,
        timelineEntries,
        workspaceRoot: "/work/test2",
        hasMoreHistory: false,
      }),
    ).toEqual({
      _tag: "matched",
      match: {
        rowId: "msg-word",
        deliverableKey: "url:/users/alice/desktop/法槌与时代.docx",
      },
    });

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "docs/design.md",
          name: "design.md",
          isWorkspaceFile: true,
        },
        rows,
        timelineEntries,
        workspaceRoot: "/work/test2",
        hasMoreHistory: false,
      }),
    ).toEqual({
      _tag: "matched",
      match: {
        rowId: "msg-md",
        changedFilePath: "docs/design.md",
        changedFilesRunId: RunId.make("run-md"),
      },
    });
  });

  it("requests earlier history when the attributed run is not loaded yet", () => {
    const recentRow = assistantRow("msg-recent", "run-recent", {
      files: [{ path: "outputs/ppt_expanded.pptx", additions: 0, deletions: 0 }],
    });
    const rows: MessagesTimelineRow[] = [recentRow];

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "outputs/ppt_expanded.pptx",
          name: "ppt_expanded.pptx",
          isWorkspaceFile: true,
          runId: "run-older",
          entryId: "msg-older",
        },
        rows,
        timelineEntries: [messageEntry(recentRow)],
        workspaceRoot: "/work/test2",
        hasMoreHistory: true,
      }),
    ).toEqual({ _tag: "needs-history" });
  });

  it("matches non-Git file_change work items via their run's assistant message", () => {
    const answerRow = assistantRow("msg-design", "run-design", {
      text: "Updated docs/design_v2.md with the new schema.",
    });
    const workEntry: TimelineEntry = {
      kind: "work",
      id: "fc-design",
      createdAt: CREATED_AT,
      entry: {
        id: "fc-design",
        createdAt: CREATED_AT,
        runId: RunId.make("run-design"),
        label: "Edit file",
        tone: "tool",
        changedFiles: ["docs/design_v2.md"],
        itemType: "file_change",
        structuredPayload: {
          id: "fc-design" as TurnItemId,
          runId: RunId.make("run-design"),
          type: "file_change",
          status: "completed",
          fileName: "/work/test2/docs/design_v2.md",
        } as never,
      },
    };
    const rows: MessagesTimelineRow[] = [
      {
        kind: "turn-fold",
        id: "turn-fold:run-design",
        createdAt: CREATED_AT,
        runId: RunId.make("run-design"),
        label: "1 step",
        expanded: false,
      },
      answerRow,
    ];

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "docs/design_v2.md",
          name: "design_v2.md",
          isWorkspaceFile: true,
        },
        rows,
        timelineEntries: [workEntry, messageEntry(answerRow)],
        workspaceRoot: "/work/test2",
        hasMoreHistory: false,
      }),
    ).toEqual({
      _tag: "matched",
      match: { rowId: "msg-design" },
    });
  });

  it("falls back to text mentions and returns not-found once history is exhausted", () => {
    const mentionedRow = assistantRow("msg-mention", "run-1", {
      text: "See outputs/report.pdf for the full summary.",
    });
    const rows: MessagesTimelineRow[] = [mentionedRow];
    const timelineEntries = [messageEntry(mentionedRow)];

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "outputs/report.pdf",
          name: "report.pdf",
          isWorkspaceFile: true,
        },
        rows,
        timelineEntries,
        workspaceRoot: "/work/test2",
        hasMoreHistory: false,
      }),
    ).toEqual({
      _tag: "matched",
      match: { rowId: "msg-mention" },
    });

    expect(
      resolveThreadOutputRevealMatch({
        target: {
          path: "outputs/missing.pdf",
          name: "missing.pdf",
          isWorkspaceFile: true,
        },
        rows,
        timelineEntries,
        workspaceRoot: "/work/test2",
        hasMoreHistory: false,
      }),
    ).toEqual({ _tag: "not-found" });
  });
});
