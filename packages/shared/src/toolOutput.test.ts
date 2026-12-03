import {
  BotId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  type ScheduledTaskProposal,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  PROPOSE_SCHEDULED_TASK_TOOL_NAME,
  SCHEDULED_TASK_PROPOSAL_PROMPT_MAX_LENGTH,
  scheduledTaskIdForProposal,
  scheduledTaskProposalToUpsertInput,
} from "./scheduledTaskProposal.ts";
import {
  compactDynamicToolOutput,
  MAX_TOOL_OUTPUT_IMAGES,
  mcpToolResultOutput,
  scheduledTaskProposalFromToolItem,
  SEND_TO_USER_MAX_LENGTH,
  sentMessageFromToolItem,
  toolOutputImages,
  toolOutputIndicatesFailure,
} from "./toolOutput.ts";

describe("compactDynamicToolOutput", () => {
  it("extracts IDs through the MCP result envelopes used by T3 summaries", () => {
    const metadata = { threadId: "thread-1", messageId: "message-1" };
    const json = JSON.stringify({ ...metadata, response: "Private response body" });
    for (const value of [
      { ...metadata, response: "Private response body" },
      { structuredContent: JSON.parse(json), content: "Ignored alternative body" },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
    ]) {
      expect(compactDynamicToolOutput(value)).toEqual(metadata);
    }
  });

  it("keeps a send_to_user message up to its limit, even in 3-byte characters", () => {
    const longest = "界".repeat(SEND_TO_USER_MAX_LENGTH);
    for (const sentMessage of ["Draft:\n\n> Hi Sam,", longest]) {
      const json = JSON.stringify({ sentMessage, message: "Shown to the user." });
      expect(compactDynamicToolOutput([{ type: "text", text: json }])).toEqual({ sentMessage });
    }
    expect(compactDynamicToolOutput({ sentMessage: `${longest}界` })).toBeUndefined();
    // OpenCode 2 Code Mode reports a script's nested send_to_user call as one `execute` item.
    const output = JSON.stringify({ sentMessage: "Draft", message: "Shown to the user." });
    expect(sentMessageFromToolItem({ toolName: "execute", output })).toBe("Draft");
  });

  it("extracts scheduled task proposals across tool envelopes, CJK payloads, and OpenCode execute", () => {
    const proposal: ScheduledTaskProposal = {
      proposalId: "proposal:track-upstream",
      title: "Track upstream T3 Code releases",
      prompt: "每日检查 pingdotgg/t3code 的新 release 与关键 PR，若有变化调用 send_to_user 汇报。",
      rationale: "Keeps your fork synced without manual checking.",
      schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2, 3, 4, 5] },
      projectId: ProjectId.make("project-1"),
      projectName: "t3code",
      threadId: null,
      threadMode: "new_thread",
      botId: BotId.make("bot-1"),
      botName: "Upstream Tracker",
      silentUnlessSent: true,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("claude-1"), model: "claude-sonnet" },
      runtimeMode: "auto",
      interactionMode: "default",
    };
    const json = JSON.stringify({ scheduledTaskProposal: proposal, message: "Card shown." });
    expect(compactDynamicToolOutput([{ type: "text", text: json }])).toEqual({
      scheduledTaskProposal: proposal,
    });
    expect(
      scheduledTaskProposalFromToolItem({
        toolName: `mcp__t3-code__${PROPOSE_SCHEDULED_TASK_TOOL_NAME}`,
        output: { structuredContent: { scheduledTaskProposal: proposal }, content: [] },
      }),
    ).toEqual(proposal);
    expect(
      scheduledTaskProposalFromToolItem({
        toolName: "execute",
        output: json,
      }),
    ).toEqual(proposal);
    expect(
      scheduledTaskProposalFromToolItem({
        toolName: PROPOSE_SCHEDULED_TASK_TOOL_NAME,
        output: { isError: true, scheduledTaskProposal: proposal },
      }),
    ).toBeUndefined();
    expect(
      scheduledTaskProposalFromToolItem({
        toolName: PROPOSE_SCHEDULED_TASK_TOOL_NAME,
        output: {
          scheduledTaskProposal: {
            ...proposal,
            prompt: "界".repeat(SCHEDULED_TASK_PROPOSAL_PROMPT_MAX_LENGTH + 1),
          },
        },
      }),
    ).toBeUndefined();
    expect(scheduledTaskIdForProposal(proposal.proposalId)).toBe(
      "scheduled-task:proposal:track-upstream",
    );
    expect(
      scheduledTaskProposalToUpsertInput(proposal, { enabled: true, creationSource: "web" }),
    ).toMatchObject({
      commandId: CommandId.make("proposal:track-upstream"),
      title: proposal.title,
      prompt: proposal.prompt,
      enabled: true,
      projectId: proposal.projectId,
      botId: proposal.botId,
      silentUnlessSent: true,
      createdBy: "user",
      creationSource: "web",
    });
  });

  it("keeps nested thread identity and scalar task IDs without result bodies", () => {
    const output = {
      thread: { threadId: "thread-1", messages: ["Private message"] },
      taskId: "task-1",
      scheduledTaskId: "scheduled-1",
      status: "failed",
      summary: "A child failed; the tool itself succeeded.",
      unlinked: [{ repository: "acme/app", state: "merged", numbers: [1] }],
      unlinkedCount: 1,
      linkedCount: 2,
    };
    expect(compactDynamicToolOutput(output)).toEqual({
      thread: { threadId: "thread-1" },
      taskId: "task-1",
      scheduledTaskId: "scheduled-1",
      linkedCount: 2,
      unlinkedCount: 1,
    });
    expect(output.thread.messages).toEqual(["Private message"]);
  });

  it("keeps explicit envelope failure while dropping error text and arbitrary output", () => {
    for (const failure of [
      { isError: true },
      { is_error: true },
      { _tag: "OrchestratorMcpFailure" },
      { error: { message: "Private error" } },
    ]) {
      expect(
        compactDynamicToolOutput({
          ...failure,
          structuredContent: { threadId: "thread-1", error: "Private details" },
        }),
      ).toEqual({ isError: true, threadId: "thread-1" });
    }
    expect(compactDynamicToolOutput("Private plain text")).toBeUndefined();
    expect(compactDynamicToolOutput({ result: { body: "Private result" } })).toBeUndefined();
  });

  it("uses the first result data but combines explicit failure flags across content blocks", () => {
    expect(
      compactDynamicToolOutput([
        { text: JSON.stringify({ threadId: "first" }) },
        { text: JSON.stringify({ threadId: "second", isError: true, error: "Private error" }) },
      ]),
    ).toEqual({ threadId: "first", isError: true });
    expect(
      compactDynamicToolOutput([{ text: "{}" }, { text: JSON.stringify({ threadId: "second" }) }]),
    ).toBeUndefined();
  });

  it("keeps complete thread creation batches and rollback markers without row bodies", () => {
    expect(
      compactDynamicToolOutput({
        threads: [
          { threadId: "created", status: "running", messages: ["Private message"] },
          { threadId: "reverted", status: "rolled_back", error: "Private error" },
          { status: "rolled_back" },
        ],
      }),
    ).toEqual({
      threads: [
        { threadId: "created" },
        { threadId: "reverted", status: "rolled_back" },
        { status: "rolled_back" },
      ],
    });
    expect(compactDynamicToolOutput({ threadId: "reverted", status: "rolled_back" })).toEqual({
      threadId: "reverted",
      status: "rolled_back",
    });
    expect(compactDynamicToolOutput({ threads: [] })).toEqual({ threads: [] });
  });

  it("omits incomplete or oversized creation evidence instead of returning a partial count", () => {
    for (const threads of [
      [{ threadId: "known" }, { title: "No confirmed ID" }],
      Array.from({ length: 101 }, (_, index) => ({ threadId: `thread-${index}` })),
      Array.from({ length: 100 }, (_, index) => ({ threadId: `${index}`.padEnd(256, "x") })),
      [{ threadId: "x".repeat(257) }],
    ]) {
      expect(
        compactDynamicToolOutput({
          threadId: "must-not-be-counted-as-one",
          status: "rolled_back",
          taskId: "task-1",
          threads,
        }),
      ).toEqual({ taskId: "task-1" });
    }
    const normalBatch = {
      threads: Array.from({ length: 100 }, (_, index) => ({
        threadId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      })),
    };
    expect(compactDynamicToolOutput(normalBatch)).toEqual(normalBatch);
    expect(
      new TextEncoder().encode(JSON.stringify(compactDynamicToolOutput(normalBatch))).byteLength,
    ).toBeLessThanOrEqual(8_192);
  });

  it("bounds parsing and envelope scanning while preserving an outer failure marker", () => {
    const oversizedJson = JSON.stringify({ threadId: "hidden", body: "😄".repeat(5_000) });
    for (const content of [
      "x".repeat(1_000_000),
      oversizedJson,
      Array.from({ length: 33 }, () => ({ text: JSON.stringify({ threadId: "hidden" }) })),
      { content: { content: { content: { content: { threadId: "too-deep" } } } } },
    ]) {
      expect(compactDynamicToolOutput({ isError: true, content })).toEqual({ isError: true });
    }
    expect(compactDynamicToolOutput({ threadId: "known", body: "x".repeat(1_000_000) })).toEqual({
      threadId: "known",
    });
  });

  it("preserves compact officeSummary even when raw Office tool payloads exceed 16 KB", () => {
    const operations = Array.from({ length: 51 }, (_, index) => ({
      op: "replace_paragraph",
      paragraphIndex: index,
      text: `Answer ${index}: ${"内容".repeat(180)}`,
    }));
    const rawOutput = {
      documentTitle: "研习册.docx",
      appliedOperations: 51,
      trackChangesApplied: true,
      results: operations.map((op, index) => ({
        op: op.op,
        paragraphIndex: index,
        applied: true,
        echoedText: op.text,
      })),
    };
    expect(JSON.stringify(rawOutput).length).toBeGreaterThan(20_000);

    const compacted = compactDynamicToolOutput(rawOutput, {
      toolName: "t3-code-direct.word_edit",
      input: { operations },
      status: "completed",
    });

    expect(compacted?.officeSummary).toMatchObject({
      operation: "word_edit",
      hostApp: "word",
      documentTitle: "研习册.docx",
      appliedOperations: 51,
      trackChangesApplied: true,
      totalSteps: 51,
    });
    expect(compacted?.officeSummary?.steps?.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(JSON.stringify(compacted)).byteLength).toBeLessThanOrEqual(
      8_192,
    );
  });
});

describe("toolOutputIndicatesFailure", () => {
  it("preserves the command failure phrases across shells without copying the output", () => {
    for (const text of [
      "FILE NOT FOUND",
      "No files found",
      "ENOENT",
      "No such file or directory",
      "CommandNotFoundException",
      "command not found",
      "Cannot find path 'a' because it does not exist",
      "The term 'example' is not recognized",
      "is not recognized as the name of a cmdlet",
      "A parameter cannot be found that matches parameter name",
      "<exited with exit code 2>",
      "Exited with exit code 1",
      "exit code: 127",
      "clean exit first, then ExIt CoDe: 3",
    ])
      expect(toolOutputIndicatesFailure(text)).toBe(true);
  });

  it("does not mark successful exit codes or incomplete failure phrases", () => {
    for (const text of [
      "Done",
      "exit code: 0",
      "Exited with exit code 0",
      "cannot find path",
      "is not recognized",
      "exit",
      "not found",
      "the path cannot be found",
    ]) {
      expect(toolOutputIndicatesFailure(text)).toBe(false);
    }
  });
});

describe("toolOutputImages", () => {
  const mcpImage = { type: "image", data: "AAAA", mimeType: "image/png" };
  const claudeImage = {
    type: "image",
    source: { type: "base64", media_type: "image/JPEG", data: "BBBB" },
  };
  const text = { type: "text", text: "{}" };

  it("finds images in each place providers store them, in order", () => {
    expect(toolOutputImages({ content: [text, claudeImage, mcpImage] })).toEqual([
      { mimeType: "image/jpeg", data: "BBBB" },
      { mimeType: "image/png", data: "AAAA" },
    ]);
    expect(toolOutputImages([mcpImage])).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(toolOutputImages(mcpImage)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    const structuredContent = { screenshot: { mimeType: "image/png", width: 728, height: 354 } };
    const content = [text, mcpImage];
    const output = mcpToolResultOutput({ content, structuredContent });
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(output).toEqual({ content, structuredContent });
    expect(mcpToolResultOutput({ content: [text], structuredContent })).toBe(structuredContent);
    expect(mcpToolResultOutput({ content })).toBe(content);
    expect(mcpToolResultOutput({ content: [text], structuredContent: {} })).toEqual([text]);
    expect(mcpToolResultOutput({ content: [text], structuredContent: [] })).toEqual([text]);
  });

  it("skips types the server must not serve inline", () => {
    expect(
      toolOutputImages([
        { ...mcpImage, mimeType: "image/svg+xml" },
        { ...mcpImage, mimeType: "text/html" },
        { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      ]),
    ).toEqual([]);
  });

  it("stops after the first few images", () => {
    const images = toolOutputImages(Array.from({ length: 10_000 }, () => mcpImage));
    expect(images).toHaveLength(MAX_TOOL_OUTPUT_IMAGES);
  });
});
