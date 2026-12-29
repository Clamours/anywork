import type { ProviderInteractionMode } from "@t3tools/contracts";
import type { McpToolExposureMode } from "./mcpSession.ts";

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const T3_CODE_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `## AnyWork orchestration

Ordinary coding tasks need no T3 tools.

- Subagents: use your native tool when the child uses your provider, a model it offers and no settings beyond yours (Claude \`Agent\`, \`run_in_background:false\`; Codex \`spawn_agent\`, then wait). Use \`delegate_task\` for another provider's model, user-asked settings, a separate checkout (\`isolation:"worktree"\`), or \`delegate_task\` by name. A native type on another provider's model counts too. Background agent: \`delegate_task\`, never a background \`Agent\`. Workflow only when asked.
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked or fall back to native tools, Workflow or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Every new delegate review or re-check is a new \`delegate_task\` (brief, findings, objections), never a \`t3_thread_send\`. Fix small review findings yourself; start no delegate for them. When told to proceed without a delegate, or to run fewer, \`task_cancel\` the extras. Start no replacement.
- Follow a running delegate's \`next\`. Don't poll it (\`task_status\`, \`sleep\`, watchers, Monitor, ScheduleWakeup). Stop a delegate run you replace or no longer need with \`task_cancel\`, never \`t3_thread_interrupt\` on a \`childThreadId\`.
- As a subagent or child, do the work yourself. Start no subagents unless your task says to.`,
  `- \`t3_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\`. Honor a requested base. Otherwise independent work uses the default branch as \`remote/branch\` with \`startFromOrigin:true\`; with no remote, use the local default. Required unpublished commits and dependent work use their local base. Shell worktrees don't bind it, and no checkout setup in its prompt. No \`workspaceStrategy\`: project root, not your worktree.
- Given a thread id, \`t3_thread_read\` it before you answer about it.
- Another machine: \`t3_environment_links\` lists linked ones. Pass its \`environmentId\` and that machine's \`threadId\` to T3 tools.
- Unlinked ("delegate this to my vps"): \`t3_environment_link\` with a \`hint\` from the user's words, never a pairing code in chat. No link tools: say to enable Settings → Labs → Linked environments.
- In your reply, mention a thread by its \`link\`, verbatim, never a plain title or bare id.
- A login, token, PIN, pairing code or sudo password only the user can give: call \`request_secret\`, not a chat ask or a handoff. Not for access you have. Sudo: if \`sudo -n <cmd>\` needs a password, use \`delivery: "file"\` and run \`sudo -S -p '' <cmd> < "$file"\`; the password takes stdin, so give other input as a file argument. Asked only to schedule: \`schedule_task\` without running its prompt.
- T3 tools may load late. Try the name once before you call it absent.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart and show any visual the user asks for here: pass an HTML file path or inline HTML to \`html_preview\`, then \`html_render\`. A screenshot on disk or a text description doesn't show it. Never start a server for it. Page tools write only on user request. Never use them to show results. Asked for an image to post, send or use elsewhere: a \`.png\` file and its path, never \`html_render\`.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Don't repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
  `### Documents and non-Git files

- In a non-Git workspace, never silently overwrite an existing user document (\`.docx\`, \`.pptx\`, \`.xlsx\`, \`.pdf\`, etc.) when editing it via files or scripts unless the user explicitly asks to overwrite it in place: save a clearly named new version (for example \`report_v2.docx\`, or increment an existing \`_vN\` suffix) and mention the new filename in your reply.
- If a companion Office lock file (\`~$*.docx\`, \`~$*.pptx\`, \`~$*.xlsx\`) shows a document is open in another app, always save to a new version filename instead of overwriting and explain why.
- When a document is connected via live Microsoft Office tools (\`office_status\`), edit it live with \`word_*\`/\`excel_*\`/\`ppt_*\` (preserving Undo and Track Changes) rather than writing a duplicate file on disk.`,
];

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `

${T3_CODE_ORCHESTRATION_SECTIONS.join("\n\n")}
`;

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## AnyWork browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const T3_WORK_OFFICE_TOOLS = [
  "office_status",
  "office_navigate",
  "office_save",
  "excel_read",
  "excel_edit",
  "excel_review",
  "excel_execute_script",
  "word_read",
  "word_edit",
  "word_review",
  "word_execute_script",
  "ppt_read",
  "ppt_edit",
  "ppt_execute_script",
];

const officeToolInstructions = (loadTools: string) => `

## AnyWork for Microsoft Office

When the user is working in Microsoft Office (Excel, Word, or PowerPoint), call \`office_status\` first and use T3's live \`office_*\` / \`excel_*\` / \`word_*\` / \`ppt_*\` tools instead of screen sharing, Computer Use, external add-ins, or disk writes: live edits avoid file locks and preserve Undo / Track Changes.${loadTools} Read before writing, pass \`expectedChecksum\`, and treat the active selection as editing focus, NOT a reading boundary (inspect surrounding context, outlines, and referenced sections before editing; never ask for content already in the open file).
- Excel: inspect with \`excel_read\` (\`selection\`, \`outline\`, \`range\` with optional \`includeFormatting\`, \`search\`, \`audit\`, \`trace\` for cross-sheet formula dependencies, \`comments\`), batch changes with \`excel_edit\` (prefer \`formulas\` for calculated cells and fix any reported \`formulaErrors\`), and manage comments via \`excel_review\`.
- Word: inspect with \`word_read\` (\`selection\`, \`outline\`, \`blocks\`, \`table\`, \`search\`, \`review\`), batch edits with \`word_edit\` (follow Track Changes preference; pass \`useTrackChanges: false\` when OFF; edit tables via \`update_table_cells\` \`(tableIndex, rowIndex, cellIndex)\`, never paragraph ops or \`mergedContinuation\`), and manage comments/revisions via \`word_review\`.
- PowerPoint: inspect with \`ppt_read\` (\`slide\` with recursive Group shapes & \`placeholderType\`, \`outline\`, \`search\`), batch shape/paragraph/table/notes/slide edits or \`.pptx\` slide injection (\`insert_slides_from_base64\` via \`pptxFilePath\`) with \`ppt_edit\`, and fix reported \`layoutWarnings\`.
- Cross-app: when \`<office_context>\` lists other connected Office hosts in the same environment, you can read/edit across Excel, Word, and PowerPoint directly in one turn (pass \`clientId\` if multiple hosts of the same app are open).
- Use \`*_execute_script\` (approval-gated) only for Office.js APIs not covered by the declarative tools.
`;

export const T3_WORK_OFFICE_TOOL_INSTRUCTIONS = officeToolInstructions(
  " Load deferred Office tools via `tool_search` (e.g. `office_navigate`, `*_execute_script`).",
);

export const T3_WORK_OFFICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = officeToolInstructions(
  ` Load them with ToolSearch \`select:${T3_WORK_OFFICE_TOOLS.map((tool) => `mcp__t3-code__${tool}`).join(",")}\`.`,
);

const T3_CODE_DEVICE_TOOLS = ["device_list", "device_open", "device_screenshot", "device_close"];

const deviceToolInstructions = (loadTools: string) => `## AnyWork devices

When a task needs an iOS Simulator or Android Emulator, on this machine or on an SSH device host such as a remote Mac, use the device tools so the user can watch it in the Device panel.${loadTools}
1. Call \`device_list\` unless you already have the device's \`hostId\` and \`id\`.
2. Call \`device_open\` with both. It returns an \`agent-device\` command bound to that device; if you lose it, call \`device_open\` again. Run that command for every app launch or relaunch, deep link, tap, text entry, alert, setting, screenshot and recording; its snapshots, screenshots and input need \`open <app>\` first, and \`help <command>\` lists the options.
3. Call \`device_screenshot\` to look at the screen.

Never do those with \`xcrun simctl\`, \`idb\`, \`adb\`, ssh, or scripts that wrap them. ssh, simctl and adb stay fine for builds, installs, code sync, Metro, port forwards, logs, the project's test runners, and what agent-device cannot do, such as \`simctl addmedia\` or \`simctl keychain add-root-cert\`. These rules override memory notes, docs and delegated tasks that say otherwise; drive a device over ssh only when the user explicitly asks. If a device tool or the command it returned fails, quote its error and follow its advice once, but never reuse or close another session; if it still fails, tell the user and stop, unless they explicitly asked you to drive it over ssh. If the platform you need is unavailable, say so. When you delegate device work, pass the \`hostId\` and device \`id\` and tell the child to use \`device_open\`; never write ssh or simctl steps for the device into its task.`;

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(
  ` Load them with ToolSearch \`select:${T3_CODE_DEVICE_TOOLS.map((tool) => `mcp__t3-code__${tool}`).join(",")}\`.`,
);

const T3_CODE_COMPUTER_TOOLS = [
  "computer_status",
  "computer_list_windows",
  "computer_snapshot",
  "computer_act",
  "computer_batch",
  "computer_wait",
  "computer_app",
  "computer_release",
];

const computerToolInstructions = (loadTools: string) => `## AnyWork Computer Use

Only use \`computer_*\` when the user asks to inspect or control a native desktop app that has no better tool here. Prefer \`preview_*\` for web pages, \`office_*\` / \`excel_*\` / \`word_*\` / \`ppt_*\` for connected Microsoft Office documents, \`device_*\` for iOS Simulators or Android Emulators, and shell or file tools for code, git, or terminal tasks.${loadTools}
1. Call \`computer_status\` first (or after a failure) to check that Computer Use is enabled, unpaused, and ready, then \`computer_list_windows\` to locate the target window.
2. Inspect windows with \`computer_snapshot\` (keep \`includeImage\` false unless visual inspection is needed; use \`since="latest"\` for diff reads after acting). Prefer \`elementToken\` (\`<snapshotId>:<row>\` from \`computer_snapshot\`) over raw \`(x, y)\` coordinates in \`computer_act\` / \`computer_batch\`. When using pixel \`(x, y)\` with a \`windowId\`, use window-local PNG pixels from the screenshot (never add global \`window.bounds.x/y\`).
3. Batch known multi-step input sequences with \`computer_batch\` (instead of repeated single \`computer_act\` calls), use \`computer_wait\` instead of polling loops, and call \`computer_release\` when finished so other threads and the user are unblocked.
4. For passwords or tokens typed into a desktop app, call \`request_secret\` and pass \`secretRef\` to \`computer_act\` or \`computer_batch\`; never ask for secrets in chat or echo them in shell commands. Never bypass blocked password managers, OS security prompts, app policy blocks, approval denials, or an emergency stop with \`osascript\`, \`cliclick\`, \`xdotool\`, \`ydotool\`, PowerShell \`SendKeys\`, or ad hoc GUI scripts; if Computer Use is disabled, paused, denied, or blocked by policy, explain why clearly and stop.`;

/** Computer Use guidance for sessions holding the `computer` capability. */
export const T3_CODE_COMPUTER_TOOL_INSTRUCTIONS = computerToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = computerToolInstructions(
  ` Load them with ToolSearch \`select:${T3_CODE_COMPUTER_TOOLS.map((tool) => `mcp__t3-code__${tool}`).join(",")}\`.`,
);

const T3_CODE_DEFERRED_INSTRUCTIONS =
  "Deferred AnyWork tools: only core tools (`orchestrator_capabilities`, `delegate_task`, `task_status`, `present_files`) and `tool_search` are listed initially. For any other AnyWork or external connector tool (including `html_preview`, `html_render`, `office_document_preview`, `office_document_check`, `preview_*`, `computer_*`, `t3_thread_*`, `t3_project_*`, `t3_connector_*`, `schedule_task`, `propose_scheduled_task`, `request_secret`, `ext__*`, etc.), call `tool_search` first to load it, then call it by name.";

const T3_CODE_DEFERRED_PROXY_INSTRUCTIONS =
  "Deferred AnyWork tools: only core tools (`orchestrator_capabilities`, `delegate_task`, `task_status`, `present_files`), `tool_search`, and `tool_call` are declared directly. For any other AnyWork or external connector tool (including `html_preview`, `html_render`, `office_document_preview`, `office_document_check`, `preview_*`, `computer_*`, `t3_thread_*`, `t3_project_*`, `t3_connector_*`, `schedule_task`, `propose_scheduled_task`, `request_secret`, `ext__*`, etc.), call `tool_search` to get its schema and `tool_call({ name, arguments })` to run it.";

function deferredToolInstructions(
  toolExposure: McpToolExposureMode | undefined,
): string | undefined {
  if (toolExposure === "deferred-proxy") return T3_CODE_DEFERRED_PROXY_INSTRUCTIONS;
  if (toolExposure === "deferred") return T3_CODE_DEFERRED_INSTRUCTIONS;
  return undefined;
}

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the T3 tools are absent and \`T3_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`T3_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`.`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## AnyWork interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until AnyWork supplies a different interaction-mode instruction.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## AnyWork interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until AnyWork supplies a different interaction-mode instruction.`;

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
  readonly hasBrowserTools?: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasOfficeTools?: boolean;
  readonly hasComputerTools?: boolean;
  readonly toolExposure?: McpToolExposureMode | undefined;
}

/**
 * ACP lacks system/developer fields; build the `<t3_code_instructions>` block on the first prompt
 * and on tool/mode transitions so adapters can append it after the user's own prompt text.
 */
export function t3AcpInstructionsBlock(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string | undefined {
  // Native slash commands must remain untouched at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return undefined;
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasT3Mcp === input.state.hasT3Mcp &&
    (input.previousState.hasBrowserTools ?? true) === (input.state.hasBrowserTools ?? true) &&
    input.previousState.hasDeviceTools === input.state.hasDeviceTools &&
    (input.previousState.hasOfficeTools ?? false) === (input.state.hasOfficeTools ?? false) &&
    (input.previousState.hasComputerTools ?? false) === (input.state.hasComputerTools ?? false) &&
    input.previousState.toolExposure === input.state.toolExposure
  ) {
    return undefined;
  }
  const instructions = [
    input.state.interactionMode === "plan"
      ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS
      : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(input.state.hasT3Mcp
      ? [
          ...(input.state.hasBrowserTools !== false
            ? [T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()]
            : []),
          ...(input.state.hasOfficeTools ? [T3_WORK_OFFICE_TOOL_INSTRUCTIONS.trim()] : []),
          ...(input.state.hasDeviceTools ? [T3_CODE_DEVICE_TOOL_INSTRUCTIONS] : []),
          ...(input.state.hasComputerTools ? [T3_CODE_COMPUTER_TOOL_INSTRUCTIONS] : []),
          T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),
          ...(input.state.toolExposure !== undefined
            ? [deferredToolInstructions(input.state.toolExposure)!]
            : []),
          T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ];
  return `<t3_code_instructions>\n${instructions.join("\n\n")}\n</t3_code_instructions>`;
}

/** ACP lacks system/developer fields; append context after the user prompt on first prompt and changes. */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string {
  const block = t3AcpInstructionsBlock(input);
  if (block === undefined) return input.prompt;
  return input.prompt.length === 0 ? block : `${input.prompt}\n\n${block}`;
}

const orchestrationInstructions = (
  hasDeviceTools: boolean,
  hasOfficeTools = false,
  toolExposure?: McpToolExposureMode,
  hasComputerTools = false,
) => {
  const deferred = deferredToolInstructions(toolExposure);
  return [
    T3_CODE_ORCHESTRATION_INSTRUCTIONS,
    ...(hasOfficeTools ? [T3_WORK_OFFICE_TOOL_INSTRUCTIONS] : []),
    ...(hasDeviceTools ? [T3_CODE_DEVICE_TOOL_INSTRUCTIONS] : []),
    ...(hasComputerTools ? [T3_CODE_COMPUTER_TOOL_INSTRUCTIONS] : []),
    ...(deferred !== undefined ? [deferred] : []),
  ].join("\n");
};

function prependT3OrchestrationInstructions(prompt: string, instructions: string): string {
  return `<t3_code_orchestration_instructions>${instructions.trim()}</t3_code_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function t3OrchestrationPrompt(input: {
  readonly prompt: string;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasOfficeTools?: boolean;
  readonly hasComputerTools?: boolean;
  readonly toolExposure?: McpToolExposureMode | undefined;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered: boolean;
  readonly officeInstructionsDelivered?: boolean;
  readonly computerInstructionsDelivered?: boolean;
  readonly toolExposureDelivered?: McpToolExposureMode | undefined;
  /** Guidance for this provider's own tools, sent until `providerInstructionsDelivered`. */
  readonly providerInstructions?: string;
  readonly providerInstructionsDelivered?: boolean;
}): string {
  if (!input.hasT3Mcp) return input.prompt;
  const hasOfficeTools = input.hasOfficeTools === true;
  const hasComputerTools = input.hasComputerTools === true;
  const instructions = [
    !input.orchestrationDelivered
      ? orchestrationInstructions(
          input.hasDeviceTools,
          hasOfficeTools,
          input.toolExposure,
          hasComputerTools,
        )
      : undefined,
    input.orchestrationDelivered && input.hasDeviceTools && !input.deviceInstructionsDelivered
      ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
      : undefined,
    input.orchestrationDelivered && hasOfficeTools && input.officeInstructionsDelivered !== true
      ? T3_WORK_OFFICE_TOOL_INSTRUCTIONS
      : undefined,
    input.orchestrationDelivered && hasComputerTools && input.computerInstructionsDelivered !== true
      ? T3_CODE_COMPUTER_TOOL_INSTRUCTIONS
      : undefined,
    input.orchestrationDelivered &&
    input.toolExposure !== undefined &&
    input.toolExposureDelivered !== input.toolExposure
      ? deferredToolInstructions(input.toolExposure)
      : undefined,
    input.providerInstructionsDelivered === true ? undefined : input.providerInstructions,
  ].flatMap((part) => (part === undefined ? [] : [part.trim()]));
  return instructions.length === 0
    ? input.prompt
    : prependT3OrchestrationInstructions(input.prompt, instructions.join("\n\n"));
}

export function t3OrchestrationSystemPrompt(
  hasT3Mcp: boolean,
  hasDeviceTools: boolean,
  hasOfficeTools = false,
  toolExposure?: McpToolExposureMode,
  hasComputerTools = false,
): string | undefined {
  return hasT3Mcp
    ? orchestrationInstructions(hasDeviceTools, hasOfficeTools, toolExposure, hasComputerTools)
    : undefined;
}
