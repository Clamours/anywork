import {
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  findAutoResumeThread,
  matchProjectForDocument,
  projectThreadHistoryToTaskPane,
} from "./officeThreadSync.logic.ts";

describe("officeThreadSync.logic", () => {
  it("matches projects by serverMatchedProjectId first, then local POSIX/Windows/file URL containment", () => {
    const projects = [
      { id: ProjectId.make("p-short"), title: "App", workspaceRoot: "/Users/alice/app" },
      { id: ProjectId.make("p-nested"), title: "Docs", workspaceRoot: "/Users/alice/app/docs" },
      { id: ProjectId.make("p-sibling"), title: "App 2", workspaceRoot: "/Users/alice/app-2" },
    ];

    expect(
      matchProjectForDocument(
        "https://contoso.sharepoint.com/Report.docx",
        projects,
        null,
        ProjectId.make("p-nested"),
      )?.id,
    ).toBe("p-nested");

    expect(
      matchProjectForDocument("file:///Users/alice/app/docs/Brief.docx", projects, null, null)?.id,
    ).toBe("p-nested");

    expect(matchProjectForDocument("/Users/alice/app-2/Other.docx", projects, null, null)?.id).toBe(
      "p-sibling",
    );

    expect(
      matchProjectForDocument(
        "https://contoso.sharepoint.com/Unmatched.docx",
        projects,
        ProjectId.make("p-sibling"),
        null,
      )?.id,
    ).toBe("p-sibling");
  });

  it("hydrates persisted Office tool summaries and reconciles live operations without duplicates", () => {
    const threadId = ThreadId.make("thread-1");
    const runId = RunId.make("run-1");
    const t0 = DateTime.makeUnsafe("2026-11-27T01:00:00.000Z");
    const t1 = DateTime.makeUnsafe("2026-11-27T01:00:05.000Z");
    const t2 = DateTime.makeUnsafe("2026-11-27T01:00:10.000Z");
    const t3 = DateTime.makeUnsafe("2026-11-27T01:00:40.000Z");
    const t4 = DateTime.makeUnsafe("2026-11-27T01:01:00.000Z");

    const messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
      {
        id: MessageId.make("u-1"),
        threadId,
        nodeId: null,
        role: "user",
        text: "请帮我把word文档中所有空白都补写全",
        attachments: [],
        runId,
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: MessageId.make("a-commentary"),
        threadId,
        nodeId: null,
        role: "assistant",
        text: "我会按整份研习册逐段检查可填写空白。",
        attachments: [],
        runId,
        streaming: false,
        createdBy: "agent",
        creationSource: "provider",
        createdAt: t1,
        updatedAt: t1,
      },
      {
        id: MessageId.make("a-final"),
        threadId,
        nodeId: null,
        role: "assistant",
        text: "已在当前 Word 文档中补全共 51 项。",
        attachments: [],
        runId,
        streaming: false,
        createdBy: "agent",
        creationSource: "provider",
        createdAt: t4,
        updatedAt: t4,
      },
    ];

    const baseItem = {
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
    };

    const visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [
      {
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("item-u-1"),
        position: 0,
        item: {
          ...baseItem,
          id: TurnItemId.make("item-u-1"),
          type: "user_message",
          messageId: MessageId.make("u-1"),
          title: null,
          text: "请帮我把word文档中所有空白都补写全",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          ordinal: 0,
          status: "completed",
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
        },
      },
      {
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("item-commentary"),
        position: 1,
        item: {
          ...baseItem,
          id: TurnItemId.make("item-commentary"),
          type: "assistant_message",
          messageId: MessageId.make("a-commentary"),
          title: null,
          text: "我会按整份研习册逐段检查可填写空白。",
          streaming: false,
          phase: "commentary",
          ordinal: 1,
          status: "completed",
          startedAt: t1,
          completedAt: t1,
          updatedAt: t1,
        },
      },
      {
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("item-word-edit"),
        position: 2,
        item: {
          ...baseItem,
          id: TurnItemId.make("item-word-edit"),
          type: "dynamic_tool",
          ordinal: 2,
          status: "completed",
          title: "Word edit",
          toolName: "t3-code-direct.word_edit",
          input: { truncated: true, summary: "{...}" },
          output: {
            officeSummary: {
              operation: "word_edit",
              hostApp: "word",
              kind: "edit",
              documentTitle: "研习册.docx",
              targetLabel: "Table 1",
              appliedOperations: 51,
              trackChangesApplied: true,
              detail: "51 edits · Track Changes",
              steps: [
                { op: "update_table_cells", summary: "Updated 4 cells", targetLabel: "Table 1" },
              ],
              totalSteps: 51,
            },
          },
          startedAt: t2,
          completedAt: t3,
          updatedAt: t3,
        },
      },
      {
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("item-final"),
        position: 3,
        item: {
          ...baseItem,
          id: TurnItemId.make("item-final"),
          type: "assistant_message",
          messageId: MessageId.make("a-final"),
          title: null,
          text: "已在当前 Word 文档中补全共 51 项。",
          streaming: false,
          phase: "final_answer",
          ordinal: 3,
          status: "completed",
          startedAt: t4,
          completedAt: t4,
          updatedAt: t4,
        },
      },
    ];

    const projected = projectThreadHistoryToTaskPane({
      messages,
      turnItems: [],
      visibleTurnItems,
      liveOperations: [
        {
          id: "live-req-1",
          operation: "word_edit",
          status: "done",
          targetLabel: "Table 1",
          detail: "51 edits · Track Changes",
          anchorMessageId: "a-commentary",
        },
      ],
    });

    expect(projected.messages.map((m) => ({ id: m.id, phase: m.phase }))).toEqual([
      { id: "u-1", phase: undefined },
      { id: "a-commentary", phase: "commentary" },
      { id: "a-final", phase: "final_answer" },
    ]);

    expect(projected.operations).toHaveLength(1);
    expect(projected.operations[0]).toMatchObject({
      operation: "word_edit",
      anchorMessageId: "a-commentary",
      totalSteps: 51,
    });
    expect(projected.operations[0]?.steps).toHaveLength(1);
  });

  it("auto-resumes matching or unbound stored thread, falls back to bound document thread, and skips unrelated docs", () => {
    const projectId = ProjectId.make("p-1");
    const threads = [
      {
        id: ThreadId.make("t-other"),
        projectId,
        title: "Other chat",
        updatedAt: "2026-11-27T03:00:00.000Z",
        officeDocuments: [
          {
            hostApp: "word" as const,
            documentTitle: "Other.docx",
            documentUrl: "file:///workspace/Other.docx",
            lastActiveAt: "2026-11-27T03:00:00.000Z" as ThreadOfficeDocument["lastActiveAt"],
          },
        ],
      },
      {
        id: ThreadId.make("t-unbound"),
        projectId,
        title: "Unbound chat",
        updatedAt: "2026-11-27T01:00:00.000Z",
      },
      {
        id: ThreadId.make("t-bound"),
        projectId,
        title: "Bound chat",
        updatedAt: "2026-11-27T02:00:00.000Z",
        officeDocuments: [
          {
            hostApp: "word" as const,
            documentTitle: "Brief.docx",
            documentUrl: "file:///workspace/Brief.docx",
            lastActiveAt: "2026-11-27T02:00:00.000Z" as ThreadOfficeDocument["lastActiveAt"],
          },
        ],
      },
    ];

    // Stored thread bound to a different document is skipped in favor of the document's own bound thread.
    expect(
      findAutoResumeThread({
        threads,
        storedThreadId: "t-other",
        hostApp: "word",
        documentTitle: "Brief.docx",
        documentUrl: "file:///workspace/Brief.docx",
      })?.id,
    ).toBe("t-bound");

    // Stored unbound thread is respected when still present.
    expect(
      findAutoResumeThread({
        threads,
        storedThreadId: "t-unbound",
        hostApp: "word",
        documentTitle: "Brief.docx",
        documentUrl: "file:///workspace/Brief.docx",
      })?.id,
    ).toBe("t-unbound");

    // Missing stored thread falls back to bound document thread.
    expect(
      findAutoResumeThread({
        threads,
        storedThreadId: "deleted-thread",
        hostApp: "word",
        documentTitle: "Brief.docx",
        documentUrl: "file:///workspace/Brief.docx",
      })?.id,
    ).toBe("t-bound");

    // Unrelated brand-new document does not hijack another document's thread.
    expect(
      findAutoResumeThread({
        threads,
        storedThreadId: null,
        hostApp: "word",
        documentTitle: "BrandNew.docx",
        documentUrl: "file:///workspace/BrandNew.docx",
      }),
    ).toBeNull();
  });

  it("reconciles live operations by exact officeRequestId, suppresses duplicate provider items, and applies expanded steps", () => {
    const threadId = ThreadId.make("thread-broker-exact");
    const runId = RunId.make("run-broker-1");
    const nodeId = NodeId.make("node-broker-1");
    const t1 = DateTime.makeUnsafe("2026-11-27T04:00:00.000Z");
    const t2 = DateTime.makeUnsafe("2026-11-27T04:00:01.000Z");
    const t3 = DateTime.makeUnsafe("2026-11-27T04:00:02.000Z");

    const baseItem = {
      threadId,
      runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
    };

    const userItem: OrchestrationV2TurnItem = {
      ...baseItem,
      id: TurnItemId.make("item-u"),
      type: "user_message",
      messageId: MessageId.make("msg-u"),
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      title: null,
      text: "执行两次编辑",
      attachments: [],
      ordinal: 0,
      status: "completed",
      startedAt: t1,
      completedAt: t1,
      updatedAt: t1,
    };

    const brokerEdit1: OrchestrationV2TurnItem = {
      ...baseItem,
      id: TurnItemId.make("turn-item:office:office-req-1"),
      type: "dynamic_tool",
      origin: "broker",
      officeRequestId: "office-req-1",
      toolName: "t3-work.word_edit",
      title: "Brief.docx",
      input: {},
      output: {
        officeSummary: {
          operation: "word_edit",
          hostApp: "word",
          kind: "edit",
          documentTitle: "Brief.docx",
          appliedOperations: 20,
          totalSteps: 20,
          steps: [{ op: "replace_paragraph", summary: 'Replaced text: "A"', textPreview: "A" }],
        },
      },
      ordinal: 1,
      status: "completed",
      startedAt: t2,
      completedAt: t2,
      updatedAt: t2,
    };

    const brokerEdit2: OrchestrationV2TurnItem = {
      ...baseItem,
      id: TurnItemId.make("turn-item:office:office-req-2"),
      type: "dynamic_tool",
      origin: "broker",
      officeRequestId: "office-req-2",
      toolName: "t3-work.word_edit",
      title: "Brief.docx",
      input: {},
      output: {
        officeSummary: {
          operation: "word_edit",
          hostApp: "word",
          kind: "edit",
          documentTitle: "Brief.docx",
          appliedOperations: 5,
          totalSteps: 5,
          steps: [{ op: "replace_paragraph", summary: 'Replaced text: "B"', textPreview: "B" }],
        },
      },
      ordinal: 2,
      status: "completed",
      startedAt: t3,
      completedAt: t3,
      updatedAt: t3,
    };

    const providerDup: OrchestrationV2TurnItem = {
      ...baseItem,
      id: TurnItemId.make("provider-dup-edit"),
      type: "dynamic_tool",
      toolName: "t3-code-direct.word_edit",
      title: "word_edit",
      input: {},
      output: { appliedOperations: 20 },
      ordinal: 3,
      status: "completed",
      startedAt: t3,
      completedAt: t3,
      updatedAt: t3,
    };

    const expanded20 = Array.from({ length: 20 }, (_, i) => ({
      op: "replace_paragraph",
      summary: `Replaced text: "Step ${i + 1}"`,
      textPreview: `Step ${i + 1}`,
      targetLabel: `P${i + 1}`,
    }));

    const projected = projectThreadHistoryToTaskPane({
      messages: [
        {
          id: MessageId.make("msg-u"),
          threadId,
          runId,
          nodeId,
          createdBy: "user",
          creationSource: "web",
          role: "user",
          text: "执行两次编辑",
          attachments: [],
          streaming: false,
          createdAt: t1,
          updatedAt: t1,
        },
      ],
      turnItems: [userItem, brokerEdit1, brokerEdit2, providerDup],
      // Exact ID matching reconciles live metadata onto brokerEdit2 (NOT brokerEdit1!).
      liveOperations: [
        {
          id: "office-req-2",
          operation: "word_edit",
          status: "done",
          targetLabel: "Paragraph 2",
        },
      ],
      expandedStepsByItemId: new Map([[brokerEdit1.id, expanded20]]),
    });

    // Provider duplicate suppressed -> exactly 2 broker ops remain.
    expect(projected.operations).toHaveLength(2);
    expect(projected.operations[0]).toMatchObject({
      id: brokerEdit1.id,
      officeRequestId: "office-req-1",
      allStepsLoaded: true,
      totalSteps: 20,
    });
    expect(projected.operations[0]?.targetLabel).toBeUndefined();
    expect(projected.operations[0]?.steps).toHaveLength(20);
    expect(projected.operations[1]).toMatchObject({
      id: brokerEdit2.id,
      officeRequestId: "office-req-2",
      targetLabel: "Paragraph 2",
    });
  });
});
