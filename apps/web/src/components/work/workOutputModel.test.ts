import { buildOutputThreadMetaMap } from "@t3tools/client-runtime/outputs-grouping";
import { EnvironmentId, IsoDateTime, NonNegativeInt, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolvePrimaryProjectGroupMember } from "../../sidebarProjectGrouping";
import {
  classifyOutputCategory,
  filterAndSortOutputItems,
  filterAndSortSpaces,
  isScratchSpaceGroup,
  resolveOutputOpenAction,
  toOutputFileItems,
} from "./workOutputModel";

describe("workOutputModel", () => {
  it("classifies office and document extensions into output categories and detects scratch spaces", () => {
    expect(classifyOutputCategory("reports/q4-review.docx")).toBe("documents");
    expect(classifyOutputCategory("notes/outline.md")).toBe("documents");
    expect(classifyOutputCategory("decks/pitch.pptx")).toBe("slides");
    expect(classifyOutputCategory("finance/budget.xlsx")).toBe("spreadsheets");
    expect(classifyOutputCategory("finance/export.csv")).toBe("spreadsheets");
    expect(classifyOutputCategory("papers/thesis.pdf")).toBe("pdfs");
    expect(classifyOutputCategory("assets/diagram.png")).toBe("images");
    expect(classifyOutputCategory("src/index.ts")).toBeNull();

    expect(
      isScratchSpaceGroup({
        memberProjects: [{ title: "No project", workspaceRoot: "/work/no-project" }],
      }),
    ).toBe(false);
    expect(
      isScratchSpaceGroup({
        memberProjects: [{ workspaceRoot: "/Users/me/.anywork/scratch" }],
      }),
    ).toBe(true);
    expect(
      isScratchSpaceGroup({
        memberProjects: [{ workspaceRoot: "/Users/me/.t3/scratch" }],
      }),
    ).toBe(true);
  });

  it("maps presented deliverables (including arbitrary file types and external paths) and Office outputs", () => {
    const items = toOutputFileItems({
      projectKey: "space-1",
      projectDisplayName: "Q4 Planning",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/q4",
      trackedOutputs: [
        {
          id: "ws:reports/summary.html",
          relativePath: "reports/summary.html",
          updatedAt: IsoDateTime.make("2026-11-28T09:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(2048),
          hasAiEdit: true,
          latestThreadId: "thread-1",
          source: "presented",
          category: "documents",
          title: "Interactive Summary",
          description: "HTML report",
          isWorkspaceFile: true,
          threadIds: ["thread-1"],
        },
        {
          id: "ext:/Users/alice/Desktop/Budget.xlsx",
          relativePath: "/Users/alice/Desktop/Budget.xlsx",
          updatedAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(4096),
          hasAiEdit: true,
          latestThreadId: "thread-1",
          source: "presented",
          category: "spreadsheets",
          title: "Budget.xlsx",
          isWorkspaceFile: false,
          threadIds: ["thread-1"],
        },
        {
          id: "office:url:/users/alice/desktop/法槌与时代.docx",
          relativePath: "/Users/alice/Desktop/法槌与时代.docx",
          updatedAt: IsoDateTime.make("2026-11-28T07:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(8192),
          hasAiEdit: true,
          latestThreadId: "thread-word",
          source: "office",
          title: "法槌与时代.docx",
          hostApp: "word",
          documentUrl:
            "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
          isWorkspaceFile: false,
          editCount: NonNegativeInt.make(51),
          threadIds: ["thread-word"],
        },
      ],
    });

    const sorted = filterAndSortOutputItems(items, {
      category: "all",
      query: "",
      projectKey: null,
    });
    expect(sorted.map((item) => item.name)).toEqual([
      "Interactive Summary",
      "Budget.xlsx",
      "法槌与时代.docx",
    ]);
    expect(sorted[0]).toMatchObject({
      category: "documents",
      extension: "HTML",
      parentDir: "reports",
      description: "HTML report",
      isWorkspaceFile: true,
      source: "presented",
    });
    expect(sorted[1]).toMatchObject({
      category: "spreadsheets",
      parentDir: "/Users/alice/Desktop",
      isWorkspaceFile: false,
      source: "presented",
    });
    expect(sorted[2]).toMatchObject({
      isWorkspaceFile: false,
      source: "office",
      hostApp: "word",
      editCount: 51,
      parentDir: "/Users/alice/Desktop",
      threadIds: ["thread-word"],
    });

    expect(
      filterAndSortOutputItems(items, {
        category: "spreadsheets",
        query: "bud",
        projectKey: "space-1",
      }).map((item) => item.name),
    ).toEqual(["Budget.xlsx"]);

    const threadsByKey = buildOutputThreadMetaMap([
      {
        environmentId: EnvironmentId.make("local"),
        id: "thread-word",
        title: "Translate legal essay",
        updatedAt: "2026-11-28T07:00:00.000Z",
      },
    ]);
    const matchedByThreadTitle = filterAndSortOutputItems(items, {
      category: "all",
      query: "legal essay",
      projectKey: null,
      threadsByKey,
    });
    expect(matchedByThreadTitle.map((item) => item.name)).toEqual(["法槌与时代.docx"]);
  });

  it("filters and sorts spaces by recent, name, and pinned", () => {
    const spaces = [
      {
        projectKey: "b",
        displayName: "Budget",
        pinned: false,
        lastActivityAt: "2026-11-20T00:00:00.000Z",
      },
      {
        projectKey: "a",
        displayName: "Annual Report",
        pinned: true,
        lastActivityAt: "2026-11-18T00:00:00.000Z",
      },
    ];

    expect(
      filterAndSortSpaces(spaces, { query: "", sortOrder: "recent" }).map((s) => s.projectKey),
    ).toEqual(["b", "a"]);
    expect(
      filterAndSortSpaces(spaces, { query: "", sortOrder: "pinned" }).map((s) => s.projectKey),
    ).toEqual(["a", "b"]);
    expect(
      filterAndSortSpaces(spaces, { query: "bud", sortOrder: "name" }).map((s) => s.projectKey),
    ).toEqual(["b"]);
  });

  it("resolves the group representative member instead of blindly taking memberProjects[0]", () => {
    const envId = EnvironmentId.make("local");
    const nested = {
      environmentId: envId,
      id: ProjectId.make("server"),
      workspaceRoot: "/work/t3code/apps/server",
      archivedAt: null,
    };
    const root = {
      environmentId: envId,
      id: ProjectId.make("t3code"),
      workspaceRoot: "/work/t3code",
      archivedAt: null,
    };

    const resolved = resolvePrimaryProjectGroupMember({
      environmentId: envId,
      id: ProjectId.make("t3code"),
      memberProjects: [nested, root] as never,
    });
    expect(resolved?.id).toBe("t3code");
    expect(resolved?.workspaceRoot).toBe("/work/t3code");
  });

  it("opens thread-linked outputs (workspace and external local host files) with preview and reveal targets", () => {
    const envId = EnvironmentId.make("local");
    const items = toOutputFileItems({
      projectKey: "space-test2",
      projectDisplayName: "test2",
      environmentId: envId,
      workspaceRoot: "/work/test2",
      trackedOutputs: [
        {
          id: "ws:outputs/ppt_expanded.pptx",
          relativePath: "outputs/ppt_expanded.pptx",
          updatedAt: IsoDateTime.make("2026-11-28T07:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(8192),
          hasAiEdit: true,
          latestThreadId: "thread-slides",
          latestThreadTitle: "按现有风格扩写幻灯片",
          latestRunId: "run-slides-2",
          latestEntryId: "item-present-slides",
          source: "presented",
          category: "slides",
          isWorkspaceFile: true,
          threadIds: ["thread-slides"],
        },
        {
          id: "ext:/Users/alice/Desktop/Report.pdf",
          relativePath: "/Users/alice/Desktop/Report.pdf",
          updatedAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(4096),
          hasAiEdit: true,
          latestThreadId: "thread-slides",
          latestThreadTitle: "按现有风格扩写幻灯片",
          latestRunId: "run-pdf-1",
          latestEntryId: "item-present-pdf",
          source: "presented",
          category: "pdfs",
          title: "Report.pdf",
          isWorkspaceFile: false,
          threadIds: ["thread-slides"],
        },
        {
          id: "office:cloud:deck",
          relativePath: "CloudDeck.pptx",
          updatedAt: IsoDateTime.make("2026-11-28T09:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(0),
          hasAiEdit: true,
          latestThreadId: "thread-slides",
          latestThreadTitle: "按现有风格扩写幻灯片",
          source: "office",
          title: "CloudDeck.pptx",
          hostApp: "powerpoint",
          documentUrl: "https://contoso.sharepoint.com/sites/team/CloudDeck.pptx",
          isWorkspaceFile: false,
          threadIds: ["thread-slides"],
        },
        {
          id: "ws:outputs/fallback.md",
          relativePath: "outputs/fallback.md",
          updatedAt: IsoDateTime.make("2026-11-28T06:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(1024),
          hasAiEdit: true,
          latestThreadId: "thread-missing",
          latestRunId: "run-missing",
          latestEntryId: "entry-missing",
          source: "presented",
          category: "documents",
          isWorkspaceFile: true,
          threadIds: ["thread-missing", "thread-older"],
        },
      ],
    });

    const threadsByKey = buildOutputThreadMetaMap([
      {
        environmentId: envId,
        id: "thread-slides",
        title: "按现有风格扩写幻灯片",
        updatedAt: "2026-11-28T08:00:00.000Z",
      },
      {
        environmentId: envId,
        id: "thread-older",
        title: "Older session",
        updatedAt: "2026-11-28T05:00:00.000Z",
      },
    ]);

    const workspaceOutput = items.find((item) => item.path === "outputs/ppt_expanded.pptx")!;
    expect(resolveOutputOpenAction(workspaceOutput, threadsByKey)).toEqual({
      kind: "thread",
      environmentId: envId,
      threadId: "thread-slides",
      previewPath: "outputs/ppt_expanded.pptx",
      revealTarget: {
        path: "outputs/ppt_expanded.pptx",
        name: "ppt_expanded.pptx",
        isWorkspaceFile: true,
        runId: "run-slides-2",
        entryId: "item-present-slides",
      },
    });

    const externalPdfOutput = items.find((item) => item.name === "Report.pdf")!;
    expect(resolveOutputOpenAction(externalPdfOutput, threadsByKey)).toEqual({
      kind: "thread",
      environmentId: envId,
      threadId: "thread-slides",
      previewPath: "/Users/alice/Desktop/Report.pdf",
      revealTarget: {
        path: "/Users/alice/Desktop/Report.pdf",
        name: "Report.pdf",
        isWorkspaceFile: false,
        runId: "run-pdf-1",
        entryId: "item-present-pdf",
      },
    });

    const cloudDoc = items.find((item) => item.name === "CloudDeck.pptx")!;
    expect(resolveOutputOpenAction(cloudDoc, threadsByKey)).toEqual({
      kind: "external-url",
      url: "https://contoso.sharepoint.com/sites/team/CloudDeck.pptx",
    });

    // When a secondary live thread is chosen over `latestThreadId`, do not attach the stale run/entry IDs.
    const fallbackOutput = items.find((item) => item.path === "outputs/fallback.md")!;
    expect(resolveOutputOpenAction(fallbackOutput, threadsByKey)).toEqual({
      kind: "thread",
      environmentId: envId,
      threadId: "thread-older",
      previewPath: "outputs/fallback.md",
      revealTarget: {
        path: "outputs/fallback.md",
        name: "fallback.md",
        isWorkspaceFile: true,
      },
    });
  });
});
