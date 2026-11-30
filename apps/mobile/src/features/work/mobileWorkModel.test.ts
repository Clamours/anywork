import { buildOutputThreadMetaMap } from "@t3tools/client-runtime/outputs-grouping";
import { EnvironmentId, IsoDateTime, NonNegativeInt } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMobileOutputItems,
  classifyMobileOutputCategory,
  filterAndSortMobileOutputs,
  isLikelyMobileDeliverablePath,
  isMobileScratchProject,
} from "./mobileWorkModel";

describe("mobileWorkModel", () => {
  it("identifies scratch workspaces for both .t3 and .anywork", () => {
    expect(isMobileScratchProject({ workspaceRoot: "/Users/me/.anywork/scratch" })).toBe(true);
    expect(isMobileScratchProject({ workspaceRoot: "/Users/me/.t3/scratch" })).toBe(true);
    expect(isMobileScratchProject({ workspaceRoot: "/Users/me/Work/No project" })).toBe(false);
  });

  it("classifies deliverables and keeps Office/PDF docs inside assets or resources", () => {
    expect(classifyMobileOutputCategory("plan.docx")).toBe("documents");
    expect(classifyMobileOutputCategory("deck.pptx")).toBe("slides");
    expect(classifyMobileOutputCategory("budget.xlsx")).toBe("spreadsheets");
    expect(classifyMobileOutputCategory("report.pdf")).toBe("pdfs");
    expect(classifyMobileOutputCategory("src/main.ts")).toBeNull();
    expect(isLikelyMobileDeliverablePath("assets/Deck.pptx")).toBe(true);
    expect(isLikelyMobileDeliverablePath("assets/favicon-32x32.png")).toBe(false);
    expect(isLikelyMobileDeliverablePath("README.md")).toBe(false);
  });

  it("merges tracked outputs and sorts recent items first", () => {
    const items = buildMobileOutputItems({
      spaceKey: "q4",
      spaceName: "Q4 Planning",
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/work/q4",
      entries: [
        { path: "notes.md", kind: "file" },
        { path: "proposal.docx", kind: "file" },
      ],
      trackedOutputs: [
        {
          id: "checkpoint:proposal.docx",
          relativePath: "proposal.docx",
          updatedAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
          sizeBytes: NonNegativeInt.make(2048),
          hasAiEdit: true,
          latestThreadId: "thread-1",
          source: "checkpoint",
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
    ).toEqual(["Study.docx", "proposal.docx", "notes.md"]);
    expect(items.find((item) => item.name === "Study.docx")).toMatchObject({
      isWorkspaceFile: false,
      parentDir: "",
      editCount: 12,
      latestThreadId: "thread-2",
    });
    expect(
      filterAndSortMobileOutputs(items, { category: "documents", query: "proposal" }).map(
        (i) => i.name,
      ),
    ).toEqual(["proposal.docx"]);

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
