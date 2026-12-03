import { buildOutputThreadMetaMap } from "@t3tools/client-runtime/outputs-grouping";
import { EnvironmentId, IsoDateTime, NonNegativeInt } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMobileOutputItems,
  classifyMobileOutputCategory,
  filterAndSortMobileOutputs,
  isMobileScratchProject,
} from "./mobileWorkModel";

describe("mobileWorkModel", () => {
  it("identifies scratch workspaces for both .t3 and .anywork", () => {
    expect(isMobileScratchProject({ workspaceRoot: "/Users/me/.anywork/scratch" })).toBe(true);
    expect(isMobileScratchProject({ workspaceRoot: "/Users/me/.t3/scratch" })).toBe(true);
    expect(isMobileScratchProject({ workspaceRoot: "/Users/me/Work/No project" })).toBe(false);
  });

  it("classifies standard deliverable extensions", () => {
    expect(classifyMobileOutputCategory("plan.docx")).toBe("documents");
    expect(classifyMobileOutputCategory("deck.pptx")).toBe("slides");
    expect(classifyMobileOutputCategory("budget.xlsx")).toBe("spreadsheets");
    expect(classifyMobileOutputCategory("report.pdf")).toBe("pdfs");
    expect(classifyMobileOutputCategory("src/main.ts")).toBeNull();
  });

  it("builds mobile outputs from presented deliverables (workspace and external) and Office docs", () => {
    const items = buildMobileOutputItems({
      spaceKey: "q4",
      spaceName: "Q4 Planning",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/q4",
      trackedOutputs: [
        {
          id: "ws:reports/summary.html",
          relativePath: "reports/summary.html",
          updatedAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(2048),
          hasAiEdit: true,
          latestThreadId: "thread-1",
          source: "presented",
          category: "documents",
          title: "Summary Report",
          isWorkspaceFile: true,
        },
        {
          id: "office:study",
          relativePath: "/Users/me/Desktop/Study.docx",
          updatedAt: IsoDateTime.make("2026-11-25T12:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(4096),
          hasAiEdit: true,
          latestThreadId: "thread-2",
          source: "office",
          title: "Study.docx",
          hostApp: "word",
          documentUrl: "file:///Users/me/Desktop/Study.docx",
          isWorkspaceFile: false,
          editCount: NonNegativeInt.make(12),
        },
      ],
    });

    expect(
      filterAndSortMobileOutputs(items, { category: "all", query: "" }).map((i) => i.name),
    ).toEqual(["Study.docx", "Summary Report"]);
    expect(items.find((item) => item.name === "Summary Report")).toMatchObject({
      category: "documents",
      extension: "HTML",
      parentDir: "reports",
      isWorkspaceFile: true,
    });
    expect(items.find((item) => item.name === "Study.docx")).toMatchObject({
      isWorkspaceFile: false,
      parentDir: "/Users/me/Desktop",
      editCount: 12,
      latestThreadId: "thread-2",
    });
    expect(
      filterAndSortMobileOutputs(items, { category: "documents", query: "summary" }).map(
        (i) => i.name,
      ),
    ).toEqual(["Summary Report"]);

    const threadsByKey = buildOutputThreadMetaMap([
      {
        environmentId: EnvironmentId.make("local"),
        id: "thread-2",
        title: "Case study editing",
        updatedAt: "2026-11-25T12:00:00.000Z",
      },
    ]);
    expect(
      filterAndSortMobileOutputs(items, {
        category: "all",
        query: "case study",
        threadsByKey,
      }).map((i) => i.name),
    ).toEqual(["Study.docx"]);
  });
});
