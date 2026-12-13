import {
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  applyDomainEventToAccumulator,
  buildThreadViewState,
  createAccumulatorFromSnapshot,
} from "./threadProjection.logic.ts";

const NOW = DateTime.makeUnsafe("2026-12-12T06:00:00.000Z");

function makeSnapshot(): OrchestrationV2ThreadProjection {
  const threadId = ThreadId.make("thread-1");
  const projectId = ProjectId.make("proj-1");
  const runId = RunId.make("run-1");
  const nodeId = NodeId.make("node-1");
  const providerThreadId = ProviderThreadId.make("pt-1");
  const providerTurnId = ProviderTurnId.make("turn-1");
  const planId = PlanId.make("plan-1");
  const reqId = RuntimeRequestId.make("req-1");
  const msgUserId = MessageId.make("msg-u1");
  const msgAsstId = MessageId.make("msg-a1");

  return {
    thread: {
      id: threadId,
      projectId,
      title: "Derivation Logic Review",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-4-6",
      },
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      branch: "main",
      worktreePath: null,
      lineage: {
        rootThreadId: threadId,
        parentThreadId: null,
        relationshipToParent: null,
        sideChat: false,
      },
      forkedFrom: null,
      activeProviderThreadId: providerThreadId,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      lastVisitedAt: NOW,
      archivedAt: null,
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        status: "running",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId,
        userMessageId: msgUserId,
        rootNodeId: nodeId,
        activeAttemptId: RunAttemptId.make("att-1"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [
      {
        id: providerTurnId,
        providerThreadId,
        runAttemptId: RunAttemptId.make("att-1"),
        nodeId,
        ordinal: 1,
        nativeTurnRef: null,
        status: "running",
        tokenUsage: {
          usedTokens: 45_000,
          maxTokens: 200_000,
          updatedAt: "2026-12-12T06:00:05.000Z",
        },
        startedAt: NOW,
        completedAt: null,
      },
    ],
    runtimeRequests: [
      {
        id: reqId,
        nodeId,
        providerTurnId,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("ps-1"),
        },
        createdAt: NOW,
        resolvedAt: null,
      },
    ],
    messages: [
      {
        id: msgUserId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Review variance derivation",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: msgAsstId,
        threadId,
        runId,
        nodeId,
        role: "assistant",
        text: "Looking into $\\text{Var}(Y - \\hat{d}_t)$ now.",
        attachments: [],
        streaming: true,
        createdBy: "agent",
        creationSource: "provider",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    plans: [
      {
        id: planId,
        threadId,
        runId,
        nodeId,
        status: "active",
        kind: "todo_list",
        steps: [
          { id: "s1", text: "Inspect core_istar", status: "completed" },
          { id: "s2", text: "Implement Direction A", status: "running" },
          { id: "s3", text: "Verify with unit tests", status: "pending" },
        ],
      },
    ],
    turnItems: [
      {
        id: TurnItemId.make("item-1"),
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId: msgUserId,
        inputIntent: "turn_start",
        text: "Review variance derivation",
        attachments: [],
      },
      {
        id: TurnItemId.make("item-2"),
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "completed",
        title: "Edited trainer.py",
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
        type: "file_change",
        fileName: "src/trainer.py",
        additions: 12,
        deletions: 3,
      },
      {
        id: TurnItemId.make("item-3"),
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 3,
        status: "running",
        title: null,
        startedAt: NOW,
        completedAt: null,
        updatedAt: NOW,
        type: "assistant_message",
        messageId: msgAsstId,
        text: "Looking into $\\text{Var}(Y - \\hat{d}_t)$ now.",
        streaming: true,
      },
      {
        id: TurnItemId.make("item-4"),
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 4,
        status: "waiting",
        title: "Run pytest",
        startedAt: NOW,
        completedAt: null,
        updatedAt: NOW,
        type: "approval_request",
        requestId: reqId,
        requestKind: "command",
        prompt: "Run `pytest tests/test_trainer.py`?",
      },
    ],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: NOW,
  };
}

describe("threadProjection.logic", () => {
  it("projects messages, attached activities, todo plan, token usage, and live approvals", () => {
    const acc = createAccumulatorFromSnapshot(makeSnapshot());
    const view = buildThreadViewState({ accumulator: acc });

    expect(view.title).toBe("Derivation Logic Review");
    expect(view.isRunning).toBe(true);
    expect(view.messages).toHaveLength(2);
    expect(view.messages[1]?.activities).toHaveLength(1);
    expect(view.messages[1]?.activities[0]?.type).toBe("file_change");
    expect(view.messages[1]?.activities[0]?.filePath).toBe("src/trainer.py");

    expect(view.activePlan?.todoList?.steps).toHaveLength(3);
    expect(view.activePlan?.todoList?.steps[1]?.status).toBe("running");

    expect(view.liveActivity?.label).toBe("Implement Direction A");
    expect(view.tokenUsage).toEqual({ usedTokens: 45_000, maxTokens: 200_000, percent: 23 });
    expect(view.pendingApprovals).toHaveLength(1);
    expect(view.pendingApprovals[0]?.prompt).toBe("Run `pytest tests/test_trainer.py`?");
  });

  it("clears pending approvals when runtime-request.updated resolves them", () => {
    const snapshot = makeSnapshot();
    const acc = createAccumulatorFromSnapshot(snapshot);
    const updated = applyDomainEventToAccumulator(acc, {
      id: "ev-1" as never,
      threadId: snapshot.thread.id,
      occurredAt: NOW,
      type: "runtime-request.updated",
      payload: {
        ...snapshot.runtimeRequests[0]!,
        status: "resolved",
        resolvedAt: NOW,
      },
    });
    const view = buildThreadViewState({ accumulator: updated });
    expect(view.pendingApprovals).toHaveLength(0);
  });

  it("projects side chats, user input questions, and lazily expanded command output", () => {
    const snapshot = makeSnapshot();
    const sideThreadId = ThreadId.make("side-1");
    const cmdItemId = TurnItemId.make("item-cmd-1");
    const qReqId = RuntimeRequestId.make("req-q1");

    let acc = createAccumulatorFromSnapshot({
      ...snapshot,
      thread: {
        ...snapshot.thread,
        id: sideThreadId,
        title: "Optimal Scaling Explanation",
        lineage: {
          rootThreadId: snapshot.thread.id,
          parentThreadId: snapshot.thread.id,
          relationshipToParent: "fork",
          sideChat: true,
        },
      },
      turnItems: [
        ...snapshot.turnItems,
        {
          id: cmdItemId,
          threadId: sideThreadId,
          runId: snapshot.runs[0]!.id,
          nodeId: NodeId.make("node-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 5,
          status: "completed",
          title: "Run tests",
          startedAt: NOW,
          completedAt: NOW,
          updatedAt: NOW,
          type: "command_execution",
          input: "pytest -q",
          outputOmitted: true,
          exitCode: 0,
        },
        {
          id: TurnItemId.make("item-q1"),
          threadId: sideThreadId,
          runId: snapshot.runs[0]!.id,
          nodeId: NodeId.make("node-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 6,
          status: "waiting",
          title: "Choose config",
          startedAt: NOW,
          completedAt: null,
          updatedAt: NOW,
          type: "user_input_request",
          requestId: qReqId,
          questions: [
            {
              id: "cfg",
              header: "Config",
              question: "Which ablation should run first?",
              options: [
                { label: "Direction A", description: "Turn-aligned LOO" },
                { label: "Direction B", description: "Adaptive Soft-Min MIL" },
              ],
            },
          ],
        },
      ],
    });

    acc = applyDomainEventToAccumulator(acc, {
      id: "ev-title" as never,
      threadId: sideThreadId,
      occurredAt: NOW,
      type: "thread.metadata-updated",
      payload: { ...snapshot.thread, id: sideThreadId, title: "最优缩放的概念解析" },
    });

    const view = buildThreadViewState({
      accumulator: acc,
      expandedOutputs: new Map([[cmdItemId, "12 passed in 0.8s"]]),
      allThreads: [
        {
          id: snapshot.thread.id,
          projectId: snapshot.thread.projectId,
          title: "Derivation Logic Review",
          status: "running",
          updatedAt: "2026-12-12T06:00:00.000Z",
          isSideChat: false,
          parentThreadId: null,
          hasPendingRequest: false,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
        {
          id: sideThreadId,
          projectId: snapshot.thread.projectId,
          title: "最优缩放的概念解析",
          status: "idle",
          updatedAt: "2026-12-12T06:01:00.000Z",
          isSideChat: true,
          parentThreadId: snapshot.thread.id,
          hasPendingRequest: false,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
      ],
    });

    expect(view.isSideChat).toBe(true);
    expect(view.title).toBe("最优缩放的概念解析");
    expect(view.parentThreadTitle).toBe("Derivation Logic Review");
    expect(view.sideChats).toHaveLength(1);
    expect(view.pendingQuestions).toHaveLength(1);
    const cmdActivity = view.trailingActivities.find((a) => a.id === cmdItemId);
    expect(cmdActivity?.output).toBe("12 passed in 0.8s");
    expect(cmdActivity?.outputOmitted).toBeUndefined();
  });

  it("treats preparing runs as active and preserves tokenUsage across partial provider-turn updates", () => {
    const snapshot = makeSnapshot();
    let acc = createAccumulatorFromSnapshot({
      ...snapshot,
      runs: [{ ...snapshot.runs[0]!, status: "preparing" }],
    });
    expect(buildThreadViewState({ accumulator: acc }).isRunning).toBe(true);

    // Follow-up provider-turn.updated omitting tokenUsage must not wipe existing context gauge data.
    const { tokenUsage: _omitted, ...turnWithoutUsage } = snapshot.providerTurns[0]!;
    acc = applyDomainEventToAccumulator(acc, {
      id: "ev-turn-complete" as never,
      threadId: snapshot.thread.id,
      occurredAt: NOW,
      type: "provider-turn.updated",
      payload: { ...turnWithoutUsage, status: "completed", completedAt: NOW },
    });
    expect(buildThreadViewState({ accumulator: acc }).tokenUsage).toEqual({
      usedTokens: 45_000,
      maxTokens: 200_000,
      percent: 23,
    });

    // Completed/superseded proposed_plan artifact must prevent its turnItem from re-activating the card.
    const proposedId = PlanId.make("plan-proposed-1");
    acc = createAccumulatorFromSnapshot({
      ...snapshot,
      plans: [
        ...snapshot.plans,
        {
          id: proposedId,
          threadId: snapshot.thread.id,
          runId: snapshot.runs[0]!.id,
          nodeId: NodeId.make("node-1"),
          status: "superseded",
          kind: "proposed_plan",
          markdown: "## Old Plan",
        },
      ],
      turnItems: [
        ...snapshot.turnItems,
        {
          id: TurnItemId.make("item-plan-1"),
          threadId: snapshot.thread.id,
          runId: snapshot.runs[0]!.id,
          nodeId: NodeId.make("node-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 9,
          status: "completed",
          title: null,
          startedAt: NOW,
          completedAt: NOW,
          updatedAt: NOW,
          type: "proposed_plan",
          planId: proposedId,
          markdown: "## Old Plan",
          streaming: false,
        },
      ],
    });
    expect(buildThreadViewState({ accumulator: acc }).activePlan?.proposedPlan).toBeUndefined();
  });
});
