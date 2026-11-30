import { buildOutputThreadMetaMap } from "@t3tools/client-runtime/outputs-grouping";
import { EnvironmentId, IsoDateTime, NonNegativeInt, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolvePrimaryProjectGroupMember } from "../../sidebarProjectGrouping";
import {
  classifyOutputCategory,
  filterAndSortOutputItems,
  filterAndSortSpaces,
  isLikelyDeliverablePath,
  isScratchSpaceGroup,
  resolveOutputOpenAction,
  toOutputFileItems,
} from "./workOutputModel";

describe("workOutputModel", () => {
  it("classifies office and document extensions into output categories", () => {
    expect(classifyOutputCategory("reports/q4-review.docx")).toBe("documents");
    expect(classifyOutputCategory("notes/outline.md")).toBe("documents");
    expect(classifyOutputCategory("decks/pitch.pptx")).toBe("slides");
    expect(classifyOutputCategory("finance/budget.xlsx")).toBe("spreadsheets");
    expect(classifyOutputCategory("finance/export.csv")).toBe("spreadsheets");
    expect(classifyOutputCategory("papers/thesis.pdf")).toBe("pdfs");
    expect(classifyOutputCategory("assets/diagram.png")).toBe("images");
    expect(classifyOutputCategory("src/index.ts")).toBeNull();
  });

  it("filters noise directories and repo icon/boilerplate assets unless tracked", () => {
    expect(isLikelyDeliverablePath("docs/report.docx")).toBe(true);
    expect(isLikelyDeliverablePath("assets/Q4-Deck.pptx")).toBe(true);
    expect(isLikelyDeliverablePath("resources/handbook.pdf")).toBe(true);
    expect(isLikelyDeliverablePath(".hidden/notes.md")).toBe(false);
    expect(isLikelyDeliverablePath("node_modules/pkg/README.md")).toBe(false);
    expect(isLikelyDeliverablePath("assets/android-icon-background-dev.png")).toBe(false);
    expect(isLikelyDeliverablePath("public/favicon-32x32.png")).toBe(false);
    expect(isLikelyDeliverablePath("16.png")).toBe(false);
    expect(isLikelyDeliverablePath("128.png")).toBe(false);
    expect(isLikelyDeliverablePath("README.md")).toBe(false);
    expect(isLikelyDeliverablePath("AGENTS.md")).toBe(false);
    expect(isLikelyDeliverablePath("CLAUDE.md")).toBe(false);
    expect(isLikelyDeliverablePath("GEMINI.md")).toBe(false);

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

    const items = toOutputFileItems({
      projectKey: "space-1",
      projectDisplayName: "Thesis",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/thesis",
      entries: [
        { path: "draft.docx", kind: "file" },
        { path: ".internal/template.docx", kind: "file" },
        { path: "node_modules/a/README.md", kind: "file" },
        { path: "icons/32.png", kind: "file" },
        { path: "favicon-16x16.png", kind: "file" },
        { path: "README.md", kind: "file" },
        { path: "src/app.ts", kind: "file" },
        { path: "slides", kind: "directory" },
        { path: "ignored.pdf", kind: "file", ignored: true },
      ],
    });

    expect(items.map((item) => item.path)).toEqual(["draft.docx"]);
  });

  it("filters and sorts outputs by name and category", () => {
    const items = toOutputFileItems({
      projectKey: "space-1",
      projectDisplayName: "Q4 Planning",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/q4",
      entries: [
        { path: "brief.md", kind: "file" },
        { path: "slides/deck.pptx", kind: "file" },
        { path: "budget.xlsx", kind: "file" },
      ],
    });

    expect(
      filterAndSortOutputItems(items, { category: "all", query: "", projectKey: null }).map(
        (item) => item.name,
      ),
    ).toEqual(["brief.md", "budget.xlsx", "deck.pptx"]);

    expect(
      filterAndSortOutputItems(items, {
        category: "spreadsheets",
        query: "bud",
        projectKey: "space-1",
      }).map((item) => item.name),
    ).toEqual(["budget.xlsx"]);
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

  it("enriches output items with tracked metadata and sorts recently updated deliverables first", () => {
    const items = toOutputFileItems({
      projectKey: "space-1",
      projectDisplayName: "Thesis",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/thesis",
      entries: [
        { path: "notes.md", kind: "file" },
        { path: "thesis.docx", kind: "file" },
      ],
      trackedOutputs: [
        {
          id: "ws:thesis.docx",
          relativePath: "thesis.docx",
          updatedAt: IsoDateTime.make("2026-11-23T10:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(4096),
          hasAiEdit: true,
          latestThreadId: "thread-1",
          source: "file_change",
        },
      ],
    });

    const sorted = filterAndSortOutputItems(items, {
      category: "all",
      query: "",
      projectKey: null,
    });
    expect(sorted.map((item) => item.name)).toEqual(["thesis.docx", "notes.md"]);
    expect(sorted[0]?.hasAiEdit).toBe(true);
    expect(sorted[0]?.sizeBytes).toBe(4096);
  });

  it("preserves external Office outputs and checkpoint outputs alongside workspace entries", () => {
    const items = toOutputFileItems({
      projectKey: "space-1",
      projectDisplayName: "Server",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/server",
      entries: [
        { path: "未命名文档.docx", kind: "file" },
        { path: "decks/Q4.pptx", kind: "file" },
      ],
      trackedOutputs: [
        {
          id: "ws:未命名文档.docx",
          relativePath: "未命名文档.docx",
          updatedAt: IsoDateTime.make("2026-11-28T06:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(2048),
          hasAiEdit: false,
          latestThreadId: null,
          source: "workspace",
          isWorkspaceFile: true,
        },
        {
          id: "ws:decks/Q4.pptx",
          relativePath: "decks/Q4.pptx",
          updatedAt: IsoDateTime.make("2026-11-28T07:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(8192),
          hasAiEdit: true,
          latestThreadId: "thread-ppt",
          source: "checkpoint",
          isWorkspaceFile: true,
          threadIds: ["thread-ppt"],
        },
        {
          id: "office:url:/users/alice/desktop/法槌与时代.docx",
          relativePath: "/Users/alice/Desktop/法槌与时代.docx",
          updatedAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(4096),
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
      "法槌与时代.docx",
      "Q4.pptx",
      "未命名文档.docx",
    ]);
    expect(sorted[0]).toMatchObject({
      isWorkspaceFile: false,
      source: "office",
      hostApp: "word",
      editCount: 51,
      parentDir: "",
      threadIds: ["thread-word"],
    });
    expect(sorted[1]).toMatchObject({
      isWorkspaceFile: true,
      source: "checkpoint",
      threadIds: ["thread-ppt"],
    });

    const threadsByKey = buildOutputThreadMetaMap([
      {
        environmentId: EnvironmentId.make("local"),
        id: "thread-ppt",
        title: "Translate Q4 presentation",
        updatedAt: "2026-11-28T07:00:00.000Z",
      },
    ]);
    const matchedByThreadTitle = filterAndSortOutputItems(items, {
      category: "all",
      query: "translate q4",
      projectKey: null,
      threadsByKey,
    });
    expect(matchedByThreadTitle.map((item) => item.name)).toEqual(["Q4.pptx"]);
    expect(matchedByThreadTitle[0]?.sizeBytes).toBe(8192);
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

  it("opens thread-linked outputs in their thread with right preview and reveal target, falling back to project overview only for unlinked files", () => {
    const envId = EnvironmentId.make("local");
    const items = toOutputFileItems({
      projectKey: "space-test2",
      projectDisplayName: "test2",
      environmentId: envId,
      workspaceRoot: "/work/test2",
      entries: [
        { path: "outputs/ppt_expanded.pptx", kind: "file" },
        { path: "ppt_source.pptx", kind: "file" },
      ],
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
          latestEntryId: "msg-slides-2",
          source: "checkpoint",
          isWorkspaceFile: true,
          threadIds: ["thread-slides"],
        },
        {
          id: "office:url:/users/alice/desktop/法槌与时代.docx",
          relativePath: "/Users/alice/Desktop/法槌与时代.docx",
          updatedAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(4096),
          hasAiEdit: true,
          latestThreadId: "thread-slides",
          latestThreadTitle: "按现有风格扩写幻灯片",
          latestRunId: "run-word-1",
          latestEntryId: "item-word-1",
          source: "office",
          title: "法槌与时代.docx",
          hostApp: "word",
          documentUrl:
            "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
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
          source: "file_change",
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
        entryId: "msg-slides-2",
      },
    });

    const externalWordOutput = items.find((item) => item.name === "法槌与时代.docx")!;
    expect(resolveOutputOpenAction(externalWordOutput, threadsByKey)).toEqual({
      kind: "thread",
      environmentId: envId,
      threadId: "thread-slides",
      previewPath: "/Users/alice/Desktop/法槌与时代.docx",
      revealTarget: {
        path: "/Users/alice/Desktop/法槌与时代.docx",
        name: "法槌与时代.docx",
        documentUrl:
          "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
        isWorkspaceFile: false,
        runId: "run-word-1",
        entryId: "item-word-1",
      },
    });

    const unlinkedProjectFile = items.find((item) => item.path === "ppt_source.pptx")!;
    expect(resolveOutputOpenAction(unlinkedProjectFile, threadsByKey)).toEqual({
      kind: "project-file",
      projectKey: "space-test2",
      filePath: "ppt_source.pptx",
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
