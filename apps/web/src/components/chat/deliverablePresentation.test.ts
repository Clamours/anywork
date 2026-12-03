import { describe, expect, it } from "vite-plus/test";

import {
  deliverableIconPath,
  deliverableParentDirectory,
  formatDeliverableSubtitle,
} from "./deliverablePresentation";

describe("deliverableIconPath", () => {
  it("prefers a path or title with an explicit file extension", () => {
    expect(
      deliverableIconPath({
        path: "reports/开题报告.docx",
        title: "开题报告",
        hostKind: "word",
      }),
    ).toBe("reports/开题报告.docx");
    expect(
      deliverableIconPath({
        path: null,
        title: "Summary.pdf",
        hostKind: "pdf",
      }),
    ).toBe("Summary.pdf");
  });

  it("falls back to a synthetic filename for generic Office titles without an extension", () => {
    expect(deliverableIconPath({ title: "Document1", hostKind: "word" })).toBe("document.docx");
    expect(deliverableIconPath({ title: "Book1", hostKind: "excel" })).toBe("workbook.xlsx");
    expect(deliverableIconPath({ title: "Presentation1", hostKind: "powerpoint" })).toBe(
      "presentation.pptx",
    );
    expect(deliverableIconPath({ title: "Untitled", hostKind: "pdf" })).toBe("document.pdf");
    expect(deliverableIconPath({ title: "Untitled", hostKind: "document" })).toBe("document.txt");
  });
});

describe("deliverableParentDirectory", () => {
  it("extracts nested parent folders and omits root-level paths", () => {
    expect(deliverableParentDirectory("report.docx")).toBeNull();
    expect(deliverableParentDirectory("/report.docx")).toBeNull();
    expect(deliverableParentDirectory("outputs/q4/report.docx")).toBe("outputs/q4");
    expect(deliverableParentDirectory("outputs\\q4\\report.docx")).toBe("outputs/q4");
  });
});

describe("formatDeliverableSubtitle", () => {
  it("keeps root workspace deliverables minimal without filler location text", () => {
    expect(
      formatDeliverableSubtitle({
        source: "workspace",
        hostLabel: "Word",
        parentDirectory: null,
      }),
    ).toBe("Word");

    expect(
      formatDeliverableSubtitle({
        source: "workspace",
        hostLabel: "Word",
        parentDirectory: null,
        sizeLabel: "412 KB",
      }),
    ).toBe("Word · 412 KB");
  });

  it("prefers explicit descriptions over parent directory and includes Office edit metadata", () => {
    expect(
      formatDeliverableSubtitle({
        source: "workspace",
        hostLabel: "Word",
        description: "Editable layout",
        parentDirectory: "outputs",
        sizeLabel: "180 KB",
      }),
    ).toBe("Word · Editable layout · 180 KB");

    expect(
      formatDeliverableSubtitle({
        source: "workspace",
        hostLabel: "PDF",
        parentDirectory: "exports/final",
      }),
    ).toBe("PDF · exports/final");

    expect(
      formatDeliverableSubtitle({
        source: "office",
        hostLabel: "Word",
        trackChangesLabel: "Track Changes",
        editCountLabel: "3 edits",
      }),
    ).toBe("Word · Track Changes · 3 edits");
  });
});
