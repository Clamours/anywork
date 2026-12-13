import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  BOTS_SECTION_KEY,
  buildGroupedThreadListItems,
  PROJECTS_SECTION_KEY,
  RECENTS_SECTION_KEY,
} from "./groupedThreadList";
import type { ThreadListV2ThreadListItem } from "./threadListV2";

const envId = EnvironmentId.make("env-1");

function makeProject(
  id: string,
  title: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId: envId,
    id: ProjectId.make(id),
    title,
    workspaceRoot: `/workspace/${id}`,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    isScratch: false,
    faviconPath: null,
    projectIcon: null,
    ...overrides,
  } as unknown as EnvironmentProject;
}

function makeThreadItem(
  id: string,
  projectId: string,
  updatedAt: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): ThreadListV2ThreadListItem {
  const thread = {
    environmentId: envId,
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    title: `Thread ${id}`,
    createdAt: updatedAt,
    updatedAt,
    archivedAt: null,
    pinnedAt: null,
    lastVisitedAt: updatedAt,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: false,
    runtime: null,
    latestRun: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;

  return {
    type: "v2-thread",
    key: `v2-thread:${envId}:${id}`,
    item: { thread, pinned: thread.pinnedAt != null, isLast: false },
    timeLabel: "1m",
    showTrailingDivider: false,
    hasQueuedMessages: false,
    canMoveUp: false,
    canMoveDown: false,
  };
}

describe("buildGroupedThreadListItems", () => {
  it("groups threads under project folders, separates scratch threads into Recents, and excludes bot workspaces/threads", () => {
    const projectA = makeProject("proj-a", "Alpha", { updatedAt: "2026-06-02T00:00:00.000Z" });
    const projectB = makeProject("proj-b", "Beta", {
      pinnedAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    const scratch = makeProject("proj-scratch", "Scratch", {
      isScratch: true,
      workspaceRoot: "/Users/me/.anywork/scratch",
    });
    const botProject = makeProject("proj-bot", "Bot Workspace");

    const botProjectKey = scopedProjectKey(envId, botProject.id);
    const botThreadKey = scopedThreadKey(envId, ThreadId.make("t-bot"));

    const flatListItems = [
      makeThreadItem("t-a1", "proj-a", "2026-06-05T10:00:00.000Z", {
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThreadItem("t-b1", "proj-b", "2026-06-03T10:00:00.000Z"),
      makeThreadItem("t-scratch", "proj-scratch", "2026-06-04T10:00:00.000Z"),
      makeThreadItem("t-bot", "proj-bot", "2026-06-06T10:00:00.000Z"),
    ];

    const rows = buildGroupedThreadListItems({
      grouped: true,
      flatListItems,
      projects: [projectA, projectB, scratch, botProject],
      selectedEnvironmentId: null,
      hiddenBotWorkspaceProjectKeys: new Set([botProjectKey]),
      botPrimaryThreadKeys: new Set([botThreadKey]),
      activeBots: [],
      collapsedKeys: new Set(),
      expandedMoreKeys: new Set(),
      selectedThreadKey: null,
    });

    expect(rows.map((r) => r.key)).toEqual([
      PROJECTS_SECTION_KEY,
      `work-project:${scopedProjectKey(envId, projectB.id)}`,
      `v2-thread:${envId}:t-b1`,
      `work-project:${scopedProjectKey(envId, projectA.id)}`,
      `v2-thread:${envId}:t-a1`,
      RECENTS_SECTION_KEY,
      `v2-thread:${envId}:t-scratch`,
    ]);

    const alphaFolder = rows.find(
      (r) => r.type === "work-project-folder" && r.project.id === projectA.id,
    );
    expect(alphaFolder?.type === "work-project-folder" ? alphaFolder.statusTone : null).toBe(
      "working",
    );
    const alphaThread = rows.find((r) => r.key === `v2-thread:${envId}:t-a1`);
    expect(alphaThread?.type === "v2-thread" ? alphaThread.indentedInFolder : null).toBe(true);
    const scratchRow = rows.find((r) => r.key === `v2-thread:${envId}:t-scratch`);
    expect(scratchRow?.type === "v2-thread" ? scratchRow.indentedInFolder : null).toBe(false);
  });

  it("respects collapsed folder state and keeps selected thread visible beyond default limit", () => {
    const projectA = makeProject("proj-a", "Alpha");
    const projectB = makeProject("proj-b", "Beta");
    const keyB = scopedProjectKey(envId, projectB.id);
    const keyA = scopedProjectKey(envId, projectA.id);

    const flatListItems = [
      makeThreadItem("t1", "proj-a", "2026-06-05T10:06:00.000Z"),
      makeThreadItem("t2", "proj-a", "2026-06-05T10:05:00.000Z"),
      makeThreadItem("t3", "proj-a", "2026-06-05T10:04:00.000Z"),
      makeThreadItem("t4", "proj-a", "2026-06-05T10:03:00.000Z"),
      makeThreadItem("tb1", "proj-b", "2026-06-05T10:02:00.000Z"),
    ];

    const rows = buildGroupedThreadListItems({
      grouped: true,
      flatListItems,
      projects: [projectA, projectB],
      selectedEnvironmentId: null,
      hiddenBotWorkspaceProjectKeys: new Set(),
      botPrimaryThreadKeys: new Set(),
      activeBots: [],
      collapsedKeys: new Set([keyB]),
      expandedMoreKeys: new Set(),
      selectedThreadKey: scopedThreadKey(envId, ThreadId.make("t4")),
      projectThreadLimit: 2,
    });

    // t1, t2 (limit=2) + t4 (selected) visible; t3 hidden (hiddenCount=1); proj-b collapsed
    expect(rows.map((r) => r.key)).toEqual([
      PROJECTS_SECTION_KEY,
      `work-project:${keyA}`,
      `v2-thread:${envId}:t1`,
      `v2-thread:${envId}:t2`,
      `v2-thread:${envId}:t4`,
      `work-more:${keyA}`,
      `work-project:${keyB}`,
    ]);
    const showMore = rows.find((r) => r.type === "work-show-more");
    expect(showMore?.type === "work-show-more" ? showMore.hiddenCount : null).toBe(1);
  });

  it("keeps flat list when ungrouped (search or single-project filter) while still excluding bot threads", () => {
    const botThreadKey = scopedThreadKey(envId, ThreadId.make("t-bot"));
    const rows = buildGroupedThreadListItems({
      grouped: false,
      flatListItems: [
        makeThreadItem("t-1", "proj-a", "2026-06-05T10:00:00.000Z"),
        makeThreadItem("t-bot", "proj-bot", "2026-06-06T10:00:00.000Z"),
      ],
      projects: [makeProject("proj-a", "Alpha")],
      selectedEnvironmentId: null,
      hiddenBotWorkspaceProjectKeys: new Set(),
      botPrimaryThreadKeys: new Set([botThreadKey]),
      activeBots: [],
      collapsedKeys: new Set([BOTS_SECTION_KEY]),
      expandedMoreKeys: new Set(),
      selectedThreadKey: null,
    });

    expect(rows.map((r) => r.key)).toEqual([`v2-thread:${envId}:t-1`]);
  });
});
