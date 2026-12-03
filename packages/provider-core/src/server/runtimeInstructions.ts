/** Env var injected in non-Git workspaces pointing to the hidden scratchpad directory. */
export const ANYWORK_SCRATCH_TMP_DIR_ENV = "ANYWORK_SCRATCH_TMP_DIR";

/** Workspace-relative hidden scratchpad directory ignored by file lists, search, and outputs. */
export const ANYWORK_SCRATCH_TMP_RELATIVE_PATH = ".anywork/tmp";

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, not gh or cafe, to read, list, open, edit, review, reply on, close, or merge PRs, and ci_logs and ci_rerun for their checks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

/** Guidance for explicitly reporting finished user-facing deliverables across all workspaces. */
export const DELIVERABLE_PRESENTATION_INSTRUCTIONS = `<deliverables>
When you finish creating or updating user-facing deliverable files (documents, reports, slide decks, spreadsheets, PDFs, images, etc., inside or outside the workspace), call \`present_files\` with their paths so AnyWork records them in Outputs; skip ordinary source code edits and temporary files.
</deliverables>`;

/** Guidance for non-Git document folders to keep intermediate files out of the workspace root. */
export const NON_GIT_WORKSPACE_INSTRUCTIONS = `<workspace_scratchpad>
This workspace is a non-Git document folder. Keep the workspace root clean for final deliverables: put temporary scripts, unpacked archives (such as extracted OOXML), and intermediate preview renders under \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\` (also set in \`$${ANYWORK_SCRATCH_TMP_DIR_ENV}\`). Files inside \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\` stay hidden from the user's file list and outputs.
</workspace_scratchpad>`;

export function nonGitScratchTmpEnvironment(runtimePolicy: {
  readonly cwd: string | null;
  readonly isGitRepository?: boolean | undefined;
}): Record<string, string> {
  if (runtimePolicy.isGitRepository !== false || runtimePolicy.cwd === null) {
    return {};
  }
  const trimmed = runtimePolicy.cwd.trim();
  if (trimmed.length === 0) {
    return {};
  }
  const separator = trimmed.includes("\\") ? "\\" : "/";
  const base = trimmed.replace(/[\\/]+$/, "");
  return {
    [ANYWORK_SCRATCH_TMP_DIR_ENV]: `${base}${separator}.anywork${separator}tmp`,
  };
}

/** Combines non-Git scratchpad env and managed Office runtime env for provider subprocesses. */
export function workspaceRuntimeEnvironment(runtimePolicy: {
  readonly cwd: string | null;
  readonly isGitRepository?: boolean | undefined;
  readonly officeRuntimeEnv?: Readonly<Record<string, string>> | undefined;
}): Record<string, string> {
  const scratch = nonGitScratchTmpEnvironment(runtimePolicy);
  const office = runtimePolicy.officeRuntimeEnv;
  if (!office) {
    return scratch;
  }
  return {
    ...office,
    ...scratch,
  };
}

/** Omit model and effort when the harness manages them dynamically. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** True when the workspace is confirmed not to be inside a Git repository. */
  readonly nonGitWorkspace?: boolean;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && model !== "auto" && model !== "default" ? `, as ${modelLabel}` : "";
  const effortInfo = effort ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in AnyWork through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in AnyWork's files viewer.</runtime_info>`;
  return [
    runtimeInfo,
    DELIVERABLE_PRESENTATION_INSTRUCTIONS,
    ...(runtime.pullRequestLinking === false ? [] : [PULL_REQUEST_LINKING_INSTRUCTIONS]),
    ...(runtime.nonGitWorkspace === true ? [NON_GIT_WORKSPACE_INSTRUCTIONS] : []),
  ].join("\n\n");
}

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}
