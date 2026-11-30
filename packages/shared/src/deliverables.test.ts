import { describe, expect, it } from "vite-plus/test";

import {
  classifyDeliverableCategory,
  deriveRunDeliverables,
  isLikelyDeliverablePath,
  isRichDocumentDeliverablePath,
} from "./deliverables.ts";
import type { RunOfficeDocumentChange } from "./officeToolSummary.ts";

describe("deliverables classification", () => {
  it("classifies Office, PDF, Markdown, and image files into deliverable categories", () => {
    expect(classifyDeliverableCategory("reports/Q4.docx")).toBe("documents");
    expect(classifyDeliverableCategory("decks/Update.pptx")).toBe("slides");
    expect(classifyDeliverableCategory("models/Budget.xlsx")).toBe("spreadsheets");
    expect(classifyDeliverableCategory("specs/Brief.pdf")).toBe("pdfs");
    expect(classifyDeliverableCategory("charts/Trend.png")).toBe("images");
    expect(classifyDeliverableCategory("src/server.ts")).toBeNull();
  });

  it("filters noise paths while preserving Office/PDF files inside asset directories", () => {
    expect(isLikelyDeliverablePath("node_modules/pkg/README.md")).toBe(false);
    expect(isLikelyDeliverablePath("AGENTS.md")).toBe(false);
    expect(isLikelyDeliverablePath("assets/favicon.png")).toBe(false);
    expect(isLikelyDeliverablePath("assets/Quarterly-Review.pptx")).toBe(true);
    expect(isLikelyDeliverablePath("resources/Contract.pdf")).toBe(true);
    expect(isRichDocumentDeliverablePath("decks/Update.pptx")).toBe(true);
    expect(isRichDocumentDeliverablePath("src/index.ts")).toBe(false);
    expect(isRichDocumentDeliverablePath("notes.md")).toBe(false);
  });
});

describe("deriveRunDeliverables", () => {
  it("deduplicates a live Office edit with its matching workspace checkpoint file", () => {
    const officeChanges: ReadonlyArray<RunOfficeDocumentChange> = [
      {
        key: "title:word:brief.docx",
        hostApp: "word",
        documentTitle: "Brief.docx",
        documentUrl: "file:///workspace/docs/Brief.docx",
        editCount: 12,
        trackChangesApplied: true,
        formulaErrorCount: 0,
        layoutWarningCount: 0,
        operations: [],
      },
    ];
    const files = [
      { path: "docs/Brief.docx", additions: 0, deletions: 0 },
      { path: "src/helper.ts", additions: 5, deletions: 2 },
    ];

    const result = deriveRunDeliverables({
      officeChanges,
      files,
      workspaceRoot: "/workspace",
    });

    expect(result.deliverables).toHaveLength(1);
    expect(result.deliverables[0]).toMatchObject({
      source: "office",
      title: "Brief.docx",
      hostKind: "word",
      workspaceRelativePath: "docs/Brief.docx",
      editCount: 12,
      trackChangesApplied: true,
    });
    expect(result.remainingFiles).toEqual([{ path: "src/helper.ts", additions: 5, deletions: 2 }]);
  });

  it("promotes disk-edited Office and PDF files into unified deliverable cards", () => {
    const result = deriveRunDeliverables({
      files: [
        { path: "NELC26_GS1_Employment-Update-Slide-Deck.pptx", additions: 0, deletions: 0 },
        { path: "summary.pdf", additions: 0, deletions: 0 },
        { path: "scripts/translate.py", additions: 40, deletions: 0 },
      ],
    });

    expect(result.deliverables).toHaveLength(2);
    expect(result.deliverables[0]).toMatchObject({
      source: "workspace",
      title: "NELC26_GS1_Employment-Update-Slide-Deck.pptx",
      extension: "PPTX",
      category: "slides",
      hostKind: "powerpoint",
      workspaceRelativePath: "NELC26_GS1_Employment-Update-Slide-Deck.pptx",
    });
    expect(result.deliverables[1]).toMatchObject({
      source: "workspace",
      title: "summary.pdf",
      extension: "PDF",
      category: "pdfs",
      hostKind: "pdf",
    });
    expect(result.remainingFiles).toEqual([
      { path: "scripts/translate.py", additions: 40, deletions: 0 },
    ]);
  });

  it("matches Office edits without documentUrl against checkpoint files by title stem", () => {
    const officeChanges: ReadonlyArray<RunOfficeDocumentChange> = [
      {
        key: "title:powerpoint:deck",
        hostApp: "powerpoint",
        documentTitle: "Deck",
        editCount: 4,
        trackChangesApplied: false,
        formulaErrorCount: 0,
        layoutWarningCount: 0,
        operations: [],
      },
    ];
    const result = deriveRunDeliverables({
      officeChanges,
      files: [{ path: "slides/Deck.pptx", additions: 0, deletions: 0 }],
    });

    expect(result.deliverables).toHaveLength(1);
    expect(result.deliverables[0]?.workspaceRelativePath).toBe("slides/Deck.pptx");
    expect(result.remainingFiles).toEqual([]);
  });

  it("keeps external host rich documents in documentUrl rather than workspaceRelativePath", () => {
    const result = deriveRunDeliverables({
      files: [
        { path: "/Users/alice/Desktop/Quarterly.pdf", additions: 0, deletions: 0 },
        { path: "/Users/alice/Coding/repo/README.zh-CN.md", additions: 42, deletions: 0 },
      ],
    });

    expect(result.deliverables).toHaveLength(1);
    expect(result.deliverables[0]).toMatchObject({
      title: "Quarterly.pdf",
      hostKind: "pdf",
      documentUrl: "/Users/alice/Desktop/Quarterly.pdf",
    });
    expect(result.deliverables[0]?.workspaceRelativePath).toBeUndefined();
    expect(result.remainingFiles).toEqual([
      { path: "/Users/alice/Coding/repo/README.zh-CN.md", additions: 42, deletions: 0 },
    ]);
  });
});
