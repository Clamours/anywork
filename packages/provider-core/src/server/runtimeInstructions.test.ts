import { assert, describe, it } from "@effect/vitest";

import {
  ANYWORK_SCRATCH_TMP_DIR_ENV,
  buildRuntimeInstructions,
  nonGitScratchTmpEnvironment,
  workspaceRuntimeEnvironment,
} from "./runtimeInstructions.ts";

describe("buildRuntimeInstructions", () => {
  it("leaves PR linking to a session that already carries it, and keeps runtime identity", () => {
    const instructions = buildRuntimeInstructions({
      harness: "Antigravity",
      model: "gemini-3.8-flash",
      pullRequestLinking: false,
    });

    assert.include(instructions, "through the Antigravity harness, as gemini-3.8-flash.");
    assert.include(instructions, "<deliverables>");
    assert.include(instructions, "present_files");
    assert.notInclude(instructions, "<pull_request_linking>");
    assert.notInclude(instructions, "<workspace_scratchpad>");
  });

  it("includes non-Git workspace scratchpad guidance only for non-Git folders", () => {
    const nonGit = buildRuntimeInstructions({
      harness: "Devin",
      pullRequestLinking: false,
      nonGitWorkspace: true,
    });
    assert.include(nonGit, "<deliverables>");
    assert.include(nonGit, "<workspace_scratchpad>");
    assert.include(nonGit, ".anywork/tmp");
    assert.include(nonGit, "$ANYWORK_SCRATCH_TMP_DIR");
    assert.include(nonGit, "present_files");
    assert.notInclude(nonGit, "<pull_request_linking>");

    assert.deepEqual(
      nonGitScratchTmpEnvironment({ cwd: "/Users/me/deck", isGitRepository: false }),
      { [ANYWORK_SCRATCH_TMP_DIR_ENV]: "/Users/me/deck/.anywork/tmp" },
    );
    assert.deepEqual(
      nonGitScratchTmpEnvironment({ cwd: "C:\\Users\\me\\deck\\", isGitRepository: false }),
      { [ANYWORK_SCRATCH_TMP_DIR_ENV]: "C:\\Users\\me\\deck\\.anywork\\tmp" },
    );
    assert.deepEqual(
      nonGitScratchTmpEnvironment({ cwd: "/Users/me/repo", isGitRepository: true }),
      {},
    );
    assert.deepEqual(nonGitScratchTmpEnvironment({ cwd: null, isGitRepository: false }), {});

    assert.deepEqual(
      workspaceRuntimeEnvironment({
        cwd: "/Users/me/deck",
        isGitRepository: false,
        officeRuntimeEnv: {
          ANYWORK_OFFICE_PYTHON: "/Users/me/.t3/runtimes/office/venv/bin/python",
          ANYWORK_OFFICE_SCRIPTS_DIR: "/Users/me/.t3/runtimes/office/scripts",
        },
      }),
      {
        ANYWORK_OFFICE_PYTHON: "/Users/me/.t3/runtimes/office/venv/bin/python",
        ANYWORK_OFFICE_SCRIPTS_DIR: "/Users/me/.t3/runtimes/office/scripts",
        [ANYWORK_SCRATCH_TMP_DIR_ENV]: "/Users/me/deck/.anywork/tmp",
      },
    );
    assert.deepEqual(
      workspaceRuntimeEnvironment({
        cwd: "/Users/me/repo",
        isGitRepository: true,
        officeRuntimeEnv: {
          ANYWORK_OFFICE_SOFFICE: "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        },
      }),
      {
        ANYWORK_OFFICE_SOFFICE: "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      },
    );
  });

  it("links PRs the agent creates, takes over, or pushes to, and no others", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });

    assert.include(instructions, "Link each PR you create, take over, or push to");
    assert.include(instructions, "every stack layer");
    assert.include(instructions, "link_issue");
    assert.include(instructions, "Skip PRs you only read or review");
    assert.include(instructions, "If linking fails, say so.");
    assert.notInclude(instructions, "git log -1");
    assert.notInclude(instructions, "work on");
    // Listing linked PRs as an end-of-work check found nothing to add in audited threads.
    assert.notInclude(instructions, "list_thread_pull_requests");
  });

  it("waits on a PR only with the watch, never with a poll loop", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });

    assert.notInclude(instructions, "Creation, pending checks, or a merge ask alone is not enough");
    assert.include(instructions, "Links and watches persist across pushes.");
    // The wake message itself carries the do-not-re-watch rule.
    assert.notInclude(instructions, "On a wake");
    assert.include(
      instructions,
      "Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch",
    );
    assert.notInclude(instructions, "merge it now");
    assert.include(instructions, "Otherwise act now or hand back.");
    assert.include(instructions, "then watch and end your turn");
    assert.include(instructions, "never watch, even if the brief says babysit");
    assert.include(
      instructions,
      "After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>.",
    );
    assert.include(
      instructions,
      "For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup.",
    );
    assert.include(instructions, "call unwatch_pull_request");
  });
});
