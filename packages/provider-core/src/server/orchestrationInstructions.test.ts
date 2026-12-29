import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_COMPUTER_TOOL_INSTRUCTIONS,
  T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  T3_WORK_OFFICE_TOOL_INSTRUCTIONS,
  t3AcpInstructionsBlock,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("route device work through device_open and give Claude the line that loads the tools", () => {
    for (const intent of ["`device_list`", "`device_open`", "`agent-device`", "ssh", "`hostId`"]) {
      assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, intent);
    }
    assert.notInclude(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__t3-code__device_list,mcp__t3-code__device_open,mcp__t3-code__device_screenshot,mcp__t3-code__device_close`.";
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
    );
  });

  it("open the app before the returned command's snapshots, screenshots and input", () => {
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "its snapshots, screenshots and input need `open <app>` first,",
    );
  });

  it("keep the failure rule from taking over or closing a session another thread holds", () => {
    // agent-device's DEVICE_IN_USE advice is to rerun with the owner's --session or close it first.
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "follow its advice once, but never reuse or close another session; if it still fails,",
    );
  });

  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), "## AnyWork devices");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## AnyWork devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");

    assert.include(
      t3OrchestrationSystemPrompt(true, false, false, "deferred-proxy"),
      "tool_call({ name, arguments })",
    );
    assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), "Deferred AnyWork tools:");
    const deferredMidThread = t3OrchestrationPrompt({
      prompt: "Show a chart.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      toolExposure: "deferred-proxy",
      orchestrationDelivered: true,
      deviceInstructionsDelivered: false,
      toolExposureDelivered: undefined,
    });
    assert.include(deferredMidThread, "tool_call({ name, arguments })");
    assert.notInclude(deferredMidThread, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(
      t3OrchestrationPrompt({
        prompt: "Show a chart.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        toolExposure: "deferred-proxy",
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        toolExposureDelivered: "deferred-proxy",
      }),
      "Show a chart.",
    );
  });

  it("reach ACP agents again when device, browser, or office access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasBrowserTools: false,
      hasDeviceTools: false,
      hasOfficeTools: false,
    } as const;
    const initial = t3AcpPromptWithInstructions({ prompt: "Hi.", state });
    assert.isTrue(initial.startsWith("Hi.\n\n<t3_code_instructions>\n"));
    assert.notInclude(initial, "## AnyWork devices");
    assert.notInclude(initial, "## AnyWork browser");
    assert.notInclude(initial, "## AnyWork for Microsoft Office");
    assert.isUndefined(t3AcpInstructionsBlock({ prompt: "  /compact", state }));
    assert.isUndefined(t3AcpInstructionsBlock({ prompt: "Again.", state, previousState: state }));
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );

    const withDevices = t3AcpInstructionsBlock({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.isDefined(withDevices);
    assert.include(withDevices!, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);

    const withBrowser = t3AcpInstructionsBlock({
      prompt: "Open the preview.",
      state: { ...state, hasBrowserTools: true },
      previousState: state,
    });
    assert.isDefined(withBrowser);
    assert.include(withBrowser!, T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim());

    const withOffice = t3AcpInstructionsBlock({
      prompt: "Translate this deck.",
      state: { ...state, hasOfficeTools: true },
      previousState: state,
    });
    assert.isDefined(withOffice);
    assert.include(withOffice!, T3_WORK_OFFICE_TOOL_INSTRUCTIONS.trim());
    assert.include(withOffice!, "useTrackChanges: false");
    assert.include(withOffice!, "never paragraph ops or `mergedContinuation`");

    assert.notInclude(initial, "Deferred AnyWork tools:");

    const withDeferred = t3AcpInstructionsBlock({
      prompt: "Show a chart.",
      state: { ...state, toolExposure: "deferred" },
      previousState: state,
    });
    assert.isDefined(withDeferred);
    assert.include(withDeferred!, "call `tool_search` first to load it");
    assert.include(withDeferred!, "`html_render`");
    assert.include(withDeferred!, "`office_document_preview`");
    assert.notInclude(withDeferred!, "tool_call({ name, arguments })");

    const withDeferredProxy = t3AcpInstructionsBlock({
      prompt: "Show a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
      previousState: { ...state, toolExposure: "deferred" },
    });
    assert.isDefined(withDeferredProxy);
    assert.include(withDeferredProxy!, "tool_call({ name, arguments })");
    assert.include(withDeferredProxy!, "`html_render`");
    assert.include(withDeferredProxy!, "`office_document_preview`");
  });

  it("includes non-Git document copy-on-write and Office lock guidance in orchestration instructions", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "### Documents and non-Git files");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "report_v2.docx");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "~$*.docx");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "preserving Undo and Track Changes");
  });

  it("delivers Computer Use instructions with ToolSearch variant and respects capability gates", () => {
    for (const intent of [
      "`preview_*`",
      "`office_*`",
      "`device_*`",
      "`computer_status`",
      "`computer_list_windows`",
      "`computer_snapshot`",
      "`computer_batch`",
      "`elementToken`",
      "`computer_release`",
      "`request_secret`",
      "`secretRef`",
      "`osascript`",
    ]) {
      assert.include(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS, intent);
    }
    assert.notInclude(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__t3-code__computer_status,mcp__t3-code__computer_list_windows,mcp__t3-code__computer_snapshot,mcp__t3-code__computer_act,mcp__t3-code__computer_batch,mcp__t3-code__computer_wait,mcp__t3-code__computer_app,mcp__t3-code__computer_release`.";
    assert.include(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      T3_CODE_COMPUTER_TOOL_INSTRUCTIONS,
    );

    assert.include(
      t3OrchestrationSystemPrompt(true, false, false, undefined, true),
      T3_CODE_COMPUTER_TOOL_INSTRUCTIONS,
    );
    assert.notInclude(
      t3OrchestrationSystemPrompt(true, false, false, undefined, false),
      "## AnyWork Computer Use",
    );

    const midThread = t3OrchestrationPrompt({
      prompt: "Click Export in Acme Studio.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasComputerTools: true,
      orchestrationDelivered: true,
      deviceInstructionsDelivered: false,
      computerInstructionsDelivered: false,
    });
    assert.include(midThread, T3_CODE_COMPUTER_TOOL_INSTRUCTIONS);
    assert.notInclude(midThread, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(
      t3OrchestrationPrompt({
        prompt: "Click Export in Acme Studio.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasComputerTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        computerInstructionsDelivered: true,
      }),
      "Click Export in Acme Studio.",
    );

    const baseState = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasBrowserTools: false,
      hasDeviceTools: false,
      hasOfficeTools: false,
      hasComputerTools: false,
    } as const;
    const withComputer = t3AcpInstructionsBlock({
      prompt: "Click Export in Acme Studio.",
      state: { ...baseState, hasComputerTools: true },
      previousState: baseState,
    });
    assert.isDefined(withComputer);
    assert.include(withComputer!, T3_CODE_COMPUTER_TOOL_INSTRUCTIONS);
  });
});
