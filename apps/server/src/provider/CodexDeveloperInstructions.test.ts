import * as NodeAssert from "node:assert/strict";

import {
  T3_CODE_COMPUTER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_WORK_OFFICE_TOOL_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([
      undefined,
      { browser: true, device: true, office: true },
      { browser: true, device: true, office: true, computer: true },
    ])("keeps every entry within Codex's per-entry cap with tools %j", (availability) => {
      const context = buildCodexAdditionalContext(runtime, availability);

      for (const [key, entry] of Object.entries(context)) {
        // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
        const bytes = Buffer.byteLength(entry.value, "utf8");
        const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
        NodeAssert.ok(
          bytes <= limit,
          `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
        );
      }
    });
  });
});

describe("Codex runtime context", () => {
  it("flattens multiline metadata into single-line runtime info", () => {
    const instructions = runtimeInstructions({
      model: "gpt\n5.3\ncodex",
      reasoningEffort: " high\neffort ",
    });

    NodeAssert.match(instructions, /as gpt 5\.3 codex with high effort reasoning effort/);
    NodeAssert.doesNotMatch(instructions, /<runtime_info>[^<]*\n/);
  });
});

describe("Codex orchestration context", () => {
  it("routes subagents native first, delegate_task for the rest", () => {
    const orchestration = Object.entries(buildCodexAdditionalContext({ model: "gpt-6.1-sol" }))
      .filter(([key]) => key.startsWith("t3_code_orchestration_"))
      .map(([, entry]) => entry.value)
      .join("\n");

    NodeAssert.ok(orchestration.includes("use your native tool when the child uses your provider"));
    NodeAssert.ok(orchestration.includes("`run_in_background:false`"));
    NodeAssert.ok(orchestration.includes("A native type on another provider's model"));
    NodeAssert.ok(
      orchestration.includes("Background agent: `delegate_task`, never a background `Agent`."),
    );
    NodeAssert.ok(
      orchestration.includes("Every new delegate review or re-check is a new `delegate_task`"),
    );
    NodeAssert.ok(orchestration.includes("never a `t3_thread_send`"));
    NodeAssert.ok(!orchestration.includes("inheritedOptions"));
    NodeAssert.ok(!orchestration.includes("Prefer native"));
    // The ACP terminal fallback is ACP-only; Codex agents never need it.
    NodeAssert.ok(!orchestration.includes("acp-mcp-call"));
  });
});

describe("Codex device context", () => {
  it("adds the shared device block only when the session holds device access", () => {
    const tools = (device: boolean) =>
      buildCodexAdditionalContext({ model: "gpt-6.1-sol" }, { browser: true, device }).t3_code_tools
        ?.value ?? "";

    NodeAssert.ok(tools(true).includes(T3_CODE_DEVICE_TOOL_INSTRUCTIONS));
    NodeAssert.ok(!tools(true).includes("ToolSearch"));
    NodeAssert.ok(!tools(false).includes("## AnyWork devices"));
  });

  it("adds the Office instruction block only when the session holds office access", () => {
    const tools = (office: boolean) =>
      buildCodexAdditionalContext(
        { model: "gpt-6.1-sol" },
        { browser: true, device: false, office },
      ).t3_code_tools?.value ?? "";

    NodeAssert.ok(tools(true).includes(T3_WORK_OFFICE_TOOL_INSTRUCTIONS));
    NodeAssert.ok(!tools(false).includes("## AnyWork for Microsoft Office"));
  });

  it("adds a dedicated Computer Use context entry only when computer access is enabled", () => {
    const enabled = buildCodexAdditionalContext(
      { model: "gpt-6.1-sol" },
      { browser: true, device: true, office: true, computer: true },
    );
    const disabled = buildCodexAdditionalContext(
      { model: "gpt-6.1-sol" },
      { browser: true, device: true, office: true, computer: false },
    );

    NodeAssert.equal(enabled.t3_code_computer?.value, T3_CODE_COMPUTER_TOOL_INSTRUCTIONS);
    NodeAssert.equal(disabled.t3_code_computer, undefined);
    NodeAssert.ok(
      Buffer.byteLength(enabled.t3_code_computer!.value, "utf8") <=
        CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );
  });

  it("omits PR linking and adds scratchpad guidance for non-Git workspaces", () => {
    const nonGit = runtimeInstructions({
      model: "gpt-6.1-sol",
      pullRequestLinking: false,
      nonGitWorkspace: true,
    });
    NodeAssert.ok(nonGit.includes("<runtime_info>"));
    NodeAssert.ok(!nonGit.includes("<pull_request_linking>"));
    NodeAssert.ok(nonGit.includes("<workspace_scratchpad>"));
    NodeAssert.ok(nonGit.includes(".anywork/tmp"));
    NodeAssert.ok(nonGit.includes("present_files"));
    NodeAssert.ok(Buffer.byteLength(nonGit, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
  });
});

function runtimeInstructions(runtime: Parameters<typeof buildCodexAdditionalContext>[0]) {
  return buildCodexAdditionalContext(runtime).t3_code_runtime!.value;
}
