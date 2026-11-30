import { describe, expect, it, vi } from "@effect/vitest";
import {
  OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as Schema from "effect/Schema";

import {
  buildOfficeBridgeSocketUrl,
  createOfficeApprovalManager,
  extractPendingRuntimeApprovals,
  handleOfficeAutomationRequest,
  makeScopedOfficeRpcClient,
  resolveOfficeServerBaseOrigin,
} from "./officeBridge.ts";
import {
  OfficeAdapterError,
  type OfficeApprovalPrompt,
  type OfficeHostAdapter,
} from "./OfficeHostAdapter.ts";
import {
  groupOperationsByMessage,
  resolveOperationAnchor,
  type OfficeOperationRecord,
} from "../components/OperationTimeline.tsx";

function makeStubAdapter(
  executeOperation: OfficeHostAdapter["executeOperation"],
): OfficeHostAdapter {
  return {
    hostApp: "excel",
    hostPlatform: "macos",
    supportedOperations: [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS],
    isLiveHost: true,
    async getDocumentInfo() {
      return { documentTitle: "Budget.xlsx" };
    },
    async getSelection() {
      return null;
    },
    async navigate() {
      return { navigated: true, selection: null };
    },
    async subscribeSelectionChanged() {
      return () => {};
    },
    executeOperation,
  };
}

describe("officeBridge", () => {
  it("builds WSS/WS URLs with orchestrationProtocol=2 and optional wsTicket", () => {
    expect(
      buildOfficeBridgeSocketUrl({
        serverOrigin: "https://macbook.tail123.ts.net",
        wsTicket: "ticket-abc",
      }),
    ).toBe(
      "wss://macbook.tail123.ts.net/ws?orchestrationProtocol=2&clientSurface=web&clientDeviceType=desktop&wsTicket=ticket-abc",
    );
    expect(
      buildOfficeBridgeSocketUrl({
        serverOrigin: "http://127.0.0.1:3773",
      }),
    ).toBe(
      "ws://127.0.0.1:3773/ws?orchestrationProtocol=2&clientSurface=web&clientDeviceType=desktop",
    );
  });

  it("maps successful results, typed OfficeAdapterErrors, and unexpected errors into wire responses", async () => {
    const request = {
      requestId: "req-1",
      threadId: ThreadId.make("thread-1"),
      operation: "excel_edit" as const,
      input: { operations: [{ op: "write_range", address: "A1", values: [[1]] }] },
      requiresApproval: true,
      timeoutMs: 15_000,
    };

    const okAdapter = makeStubAdapter(
      vi.fn(async () => ({ appliedOperations: 1, rangeChecksum: "xl_1" })),
    );
    const okRes = await handleOfficeAutomationRequest(okAdapter, request, async () => true);
    expect(okRes).toEqual({
      requestId: "req-1",
      ok: true,
      result: { appliedOperations: 1, rangeChecksum: "xl_1" },
    });

    const conflictAdapter = makeStubAdapter(
      vi.fn(async () => {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationConflictError",
          message: "Stale checksum",
          detail: { expectedChecksum: "a", actualChecksum: "b" },
        });
      }),
    );
    const conflictRes = await handleOfficeAutomationRequest(
      conflictAdapter,
      request,
      async () => true,
    );
    expect(conflictRes).toEqual({
      requestId: "req-1",
      ok: false,
      error: {
        _tag: "OfficeAutomationConflictError",
        message: "Stale checksum",
        detail: { expectedChecksum: "a", actualChecksum: "b" },
      },
    });

    const rejectAdapter = makeStubAdapter(
      vi.fn(async () => {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationApprovalRejectedError",
          message: "User rejected write.",
        });
      }),
    );
    const rejectRes = await handleOfficeAutomationRequest(
      rejectAdapter,
      request,
      async () => false,
    );
    expect(rejectRes).toEqual({
      requestId: "req-1",
      ok: false,
      error: {
        _tag: "OfficeAutomationApprovalRejectedError",
        message: "User rejected write.",
      },
    });

    const richApiAdapter = makeStubAdapter(
      vi.fn(async () => {
        const err = Object.assign(new Error("GeneralException"), {
          code: "GeneralException",
          debugInfo: {
            code: "GeneralException",
            errorLocation: "Shape.placeholderFormat",
            statement: "var v = shape.placeholderFormat;",
            surroundingStatements: ["shape.load();", "var v = shape.placeholderFormat;"],
          },
        });
        throw err;
      }),
    );
    const richApiRes = await handleOfficeAutomationRequest(
      richApiAdapter,
      request,
      async () => true,
    );
    expect(richApiRes.ok).toBe(false);
    expect(richApiRes.error?._tag).toBe("OfficeAutomationExecutionError");
    expect(richApiRes.error?.message).toContain("GeneralException");
    expect(richApiRes.error?.message).toContain("Shape.placeholderFormat");
    expect(richApiRes.error?.detail).toMatchObject({
      officeErrorCode: "GeneralException",
      errorLocation: "Shape.placeholderFormat",
    });
  });

  it("cancels pending approvals on abort or timeout without letting stale clicks execute or blocking concurrent reads", async () => {
    const visiblePrompts: Array<OfficeApprovalPrompt | null> = [];
    const manager = createOfficeApprovalManager((prompt) => {
      visiblePrompts.push(prompt);
    });

    const firstController = new AbortController();
    const scriptMutated = vi.fn();

    const adapter = makeStubAdapter(async (op, _input, opts) => {
      if (op === "ppt_read") {
        return { mode: "slide", slideCount: 1 };
      }
      const approved = await opts.requestApproval(
        {
          operation: "ppt_execute_script",
          summary: "Mutate slide",
          target: "PowerPoint.run script",
          reason: "Confirm script",
        },
        opts.signal ? { signal: opts.signal } : undefined,
      );
      if (approved) {
        scriptMutated();
      }
      return { result: approved };
    });

    const slowScriptPromise = handleOfficeAutomationRequest(
      adapter,
      {
        requestId: "req-script-1",
        threadId: ThreadId.make("thread-1"),
        operation: "ppt_execute_script",
        input: { summary: "Mutate slide", script: "return 1;" },
        timeoutMs: 120_000,
      },
      (prompt, opts) => manager.request("req-script-1", prompt, opts?.signal),
      { signal: firstController.signal, enforceTimeout: false },
    );

    // Wait for the script to enqueue its approval card.
    await vi.waitFor(() => {
      expect(manager.size()).toBe(1);
    });
    expect(visiblePrompts.at(-1)?.summary).toBe("Mutate slide");

    // A concurrent read must complete immediately while the approval prompt is still pending.
    const readRes = await handleOfficeAutomationRequest(
      adapter,
      {
        requestId: "req-read-2",
        threadId: ThreadId.make("thread-1"),
        operation: "ppt_read",
        input: { mode: "slide" },
        timeoutMs: 15_000,
      },
      (prompt, opts) => manager.request("req-read-2", prompt, opts?.signal),
      { enforceTimeout: false },
    );
    expect(readRes).toEqual({
      requestId: "req-read-2",
      ok: true,
      result: { mode: "slide", slideCount: 1 },
    });

    // Server cancellation clears the approval card and aborts the pending request.
    firstController.abort("timeout");
    const cancelledRes = await slowScriptPromise;
    expect(cancelledRes.ok).toBe(false);
    expect(cancelledRes.error?._tag).toBe("OfficeAutomationTimeoutError");
    expect(manager.size()).toBe(0);
    expect(visiblePrompts.at(-1)).toBeNull();

    // A late user click on Approve after cancellation must NOT trigger the stale mutation.
    manager.resolveCurrent(true);
    expect(scriptMutated).not.toHaveBeenCalled();

    // Local timeoutMs enforcement also aborts a stalled approval cleanly via fake timers.
    vi.useFakeTimers();
    try {
      const localTimeoutPromise = handleOfficeAutomationRequest(
        adapter,
        {
          requestId: "req-timeout-3",
          threadId: ThreadId.make("thread-1"),
          operation: "ppt_execute_script",
          input: { summary: "Stalled script", script: "return 1;" },
          timeoutMs: 1_500,
        },
        (prompt, opts) => manager.request("req-timeout-3", prompt, opts?.signal),
      );
      await vi.advanceTimersByTimeAsync(1_600);
      const localTimeoutRes = await localTimeoutPromise;
      expect(localTimeoutRes.ok).toBe(false);
      expect(localTimeoutRes.error?._tag).toBe("OfficeAutomationTimeoutError");
      expect(manager.size()).toBe(0);
      expect(scriptMutated).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.effect("keeps the RPC protocol layer alive for the entire outer Effect.scoped lifetime", () =>
    Effect.gen(function* () {
      let released = false;
      const protocolLayer = Layer.effect(
        RpcClient.Protocol,
        Effect.acquireRelease(
          Effect.succeed(
            RpcClient.Protocol.of({
              send: () => Effect.void,
              supportsAck: false,
              supportsTransferables: false,
              run: () => Effect.never,
              codecFor: Schema.toCodecJson,
            }),
          ),
          () =>
            Effect.sync(() => {
              released = true;
            }),
        ),
      );

      const releasedInsideScope = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* makeScopedOfficeRpcClient(protocolLayer);
          return released;
        }),
      );

      expect(releasedInsideScope).toBe(false);
      expect(released).toBe(true);
    }),
  );

  it("extracts live waiting runtime approval requests from thread snapshots while ignoring resolved ones", () => {
    const liveReqId = RuntimeRequestId.make("req-live-1");
    const resolvedReqId = RuntimeRequestId.make("req-resolved-2");
    const turnItems = [
      {
        type: "approval_request",
        status: "waiting",
        requestId: liveReqId,
        requestKind: "mcp-elicitation",
        prompt: 'Allow the t3-code MCP server to run tool "word_edit"?',
        appName: "t3-code",
        options: [
          { decision: "accept", label: "Approve" },
          { decision: "decline", label: "Decline" },
        ],
      },
      {
        type: "approval_request",
        status: "waiting",
        requestId: resolvedReqId,
        requestKind: "mcp-elicitation",
        prompt: "Already resolved",
      },
    ] as unknown as ReadonlyArray<OrchestrationV2TurnItem>;
    const runtimeRequests = [
      {
        id: liveReqId,
        status: "pending",
        responseCapability: { type: "live" },
      },
      {
        id: resolvedReqId,
        status: "resolved",
        responseCapability: { type: "live" },
      },
    ] as unknown as ReadonlyArray<OrchestrationV2RuntimeRequest>;

    const pending = extractPendingRuntimeApprovals(turnItems, runtimeRequests);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.requestId).toBe(liveReqId);
    expect(pending[0]?.appName).toBe("t3-code");
    expect(pending[0]?.options.map((o) => o.decision)).toEqual(["accept", "decline"]);
  });

  it("interleaves live Office operations chronologically after their preceding user or assistant message and skips empty streaming placeholders", () => {
    const messages = [
      { id: "u1", role: "user" as const, text: "Expand the workbook by 10 pages" },
      { id: "a1", role: "assistant" as const, text: "I will read the document structure first." },
      { id: "a2", role: "assistant" as const, text: "Structure inspected; writing now." },
      { id: "a3", role: "assistant" as const, text: "   " },
      { id: "u2", role: "user" as const, text: "Check table 1" },
    ];

    expect(resolveOperationAnchor(messages.slice(0, 1))).toEqual({
      anchorMessageId: "u1",
      anchorUserMessageId: "u1",
    });
    expect(resolveOperationAnchor(messages.slice(0, 2))).toEqual({
      anchorMessageId: "a1",
      anchorUserMessageId: "u1",
    });
    // Empty/whitespace assistant placeholder must be skipped so operations stay above later text.
    expect(resolveOperationAnchor(messages.slice(0, 4))).toEqual({
      anchorMessageId: "a2",
      anchorUserMessageId: "u1",
    });

    const operations: ReadonlyArray<OfficeOperationRecord> = [
      {
        id: "op1",
        operation: "word_read",
        status: "done",
        anchorMessageId: "a1",
        anchorUserMessageId: "u1",
      },
      {
        id: "op2",
        operation: "word_edit",
        status: "done",
        anchorMessageId: "a2",
        anchorUserMessageId: "u1",
      },
      {
        id: "op3",
        operation: "word_read",
        status: "done",
        // Legacy record with only anchorUserMessageId falls back cleanly.
        anchorUserMessageId: "u2",
      },
      {
        id: "op4",
        operation: "excel_read",
        status: "done",
      },
    ];

    const grouped = groupOperationsByMessage(messages, operations);
    expect(grouped.byMessageId.get("u1")).toBeUndefined();
    expect(grouped.byMessageId.get("a1")?.map((o) => o.id)).toEqual(["op1"]);
    expect(grouped.byMessageId.get("a2")?.map((o) => o.id)).toEqual(["op2"]);
    expect(grouped.byMessageId.get("u2")?.map((o) => o.id)).toEqual(["op3"]);
    expect(grouped.unanchored.map((o) => o.id)).toEqual(["op4"]);
  });

  it("forwards defaultTrackChanges to host adapters and resolves attachment upload origins cleanly", async () => {
    const seenDefaultTrack: Array<boolean | undefined> = [];
    const adapter = makeStubAdapter(async (_op, _input, options) => {
      seenDefaultTrack.push(options.defaultTrackChanges);
      return { ok: true };
    });
    const req = {
      requestId: "req-tc",
      threadId: ThreadId.make("thread-1"),
      operation: "word_edit" as const,
      input: {
        operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Next" }],
      },
      timeoutMs: 15_000,
    };

    await handleOfficeAutomationRequest(adapter, req, async () => true, {
      defaultTrackChanges: false,
    });
    await handleOfficeAutomationRequest(adapter, req, async () => true, {
      defaultTrackChanges: true,
    });
    expect(seenDefaultTrack).toEqual([false, true]);
    expect(resolveOfficeServerBaseOrigin("https://mac.tail.ts.net///")).toBe(
      "https://mac.tail.ts.net",
    );
  });
});
