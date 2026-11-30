import {
  NodeId,
  type OrchestrationV2ServerCommand,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  enrichOfficeOutputWithHostMetadata,
  officeToolNameForOperation,
  officeTurnItemIdForRequest,
  recordOfficeOperation,
  sanitizeOfficePayloadForStorage,
} from "./OfficeOperationRecorder.ts";

describe("OfficeOperationRecorder", () => {
  it("strips multi-megabyte binary fields while retaining all 51 structured operation steps", () => {
    const operations = Array.from({ length: 51 }, (_, index) => ({
      op: "replace_paragraph",
      paragraphIndex: index,
      text: `Step ${index + 1}`,
    }));
    const payload = {
      operations,
      base64File: "A".repeat(100_000),
      nested: { imageBase64: "B".repeat(12_000), keep: "short" },
    };

    const sanitized = sanitizeOfficePayloadForStorage(payload) as {
      operations: Array<{ text: string }>;
      base64File: string;
      nested: { imageBase64: string; keep: string };
    };

    assert.equal(sanitized.operations.length, 51);
    assert.equal(sanitized.operations[50]?.text, "Step 51");
    assert.include(sanitized.base64File, "omitted binary payload");
    assert.include(sanitized.nested.imageBase64, "omitted binary payload");
    assert.equal(sanitized.nested.keep, "short");
  });

  it("enriches output with host document metadata without overwriting existing fields", () => {
    const enriched = enrichOfficeOutputWithHostMetadata(
      { appliedOperations: 5 },
      { documentTitle: "Memo.docx", documentUrl: "file:///workspace/Memo.docx" },
    ) as Record<string, unknown>;
    assert.equal(enriched.documentTitle, "Memo.docx");
    assert.equal(enriched.documentUrl, "file:///workspace/Memo.docx");

    const preserved = enrichOfficeOutputWithHostMetadata(
      { documentTitle: "Explicit.docx", documentUrl: "file:///explicit.docx" },
      { documentTitle: "Other.docx", documentUrl: "file:///other.docx" },
    ) as Record<string, unknown>;
    assert.equal(preserved.documentTitle, "Explicit.docx");
    assert.equal(preserved.documentUrl, "file:///explicit.docx");
  });

  it.effect(
    "dispatches office_operation.record bound to the active run and skips deleted threads",
    () =>
      Effect.gen(function* () {
        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const threadId = ThreadId.make("thread-office-1");
        const runId = RunId.make("run-active-1");
        const rootNodeId = NodeId.make("node-root-1");
        const providerInstanceId = ProviderInstanceId.make("codex");

        const ok = yield* recordOfficeOperation(
          {
            threadId,
            providerInstanceId,
            requestId: "office-req-boot1-7",
            operation: "word_edit",
            status: "completed",
            input: { operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Hello" }] },
            output: { appliedOperations: 1 },
            host: {
              documentTitle: "Brief.docx",
              documentUrl: "file:///workspace/Brief.docx",
            },
          },
          {
            threads: {
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { deletedAt: null },
                  runs: [
                    {
                      id: runId,
                      rootNodeId,
                      providerInstanceId,
                      status: "running",
                    },
                  ],
                } as never),
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatched.push(command);
                }) as never,
            },
          },
        );

        assert.isTrue(ok);
        assert.equal(dispatched.length, 1);
        const cmd = dispatched[0];
        assert.equal(cmd?.type, "office_operation.record");
        if (cmd?.type === "office_operation.record") {
          assert.equal(cmd.threadId, threadId);
          assert.equal(cmd.runId, runId);
          assert.equal(cmd.nodeId, rootNodeId);
          assert.equal(cmd.turnItemId, officeTurnItemIdForRequest("office-req-boot1-7"));
          assert.equal(cmd.officeRequestId, "office-req-boot1-7");
          assert.equal(cmd.toolName, officeToolNameForOperation("word_edit"));
          assert.equal(cmd.status, "completed");
          assert.equal((cmd.output as Record<string, unknown>).documentTitle, "Brief.docx");
        }

        const skipped = yield* recordOfficeOperation(
          {
            threadId,
            requestId: "office-req-boot1-8",
            operation: "word_read",
            status: "running",
            input: {},
          },
          {
            threads: {
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { deletedAt: "2026-11-27T00:00:00.000Z" },
                  runs: [],
                } as never),
              dispatch: () => Effect.die("should not dispatch on deleted thread") as never,
            },
          },
        );
        assert.isFalse(skipped);
      }),
  );
});
