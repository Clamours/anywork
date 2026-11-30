import { describe, expect, it } from "@effect/vitest";
import type { PptShapeInfo, PptSlideDetail } from "@t3tools/contracts";

import {
  computeRichSlideChecksum,
  detectSlideLayoutWarnings,
  extractSlideTitle,
  inferPlaceholderType,
  replaceTextOccurrences,
  searchSlideDetails,
} from "./pptIr.logic.ts";

describe("pptIr.logic", () => {
  it("detects out-of-bounds shapes and overlapping content shapes while ignoring full-bleed backgrounds", () => {
    const shapes: ReadonlyArray<PptShapeInfo> = [
      {
        id: "bg",
        name: "Background",
        type: "GeometricShape",
        text: " ",
        left: 0,
        top: 0,
        width: 960,
        height: 540,
      },
      {
        id: "sh-title",
        name: "Title 1",
        type: "TextBox",
        text: "Q4 Financial Review",
        left: 40,
        top: 30,
        width: 600,
        height: 80,
      },
      {
        id: "sh-body",
        name: "Body Copy",
        type: "TextBox",
        text: "Revenue grew 24% YoY",
        left: 60,
        top: 60, // heavily overlaps Title 1 (50px out of 80px height)
        width: 500,
        height: 120,
      },
      {
        id: "sh-overflow",
        name: "Right Callout",
        type: "TextBox",
        text: "Footnote pushed off slide",
        left: 720,
        top: 460,
        width: 300, // right = 1020 > 960
        height: 100, // bottom = 560 > 540
      },
    ];

    const warnings = detectSlideLayoutWarnings(shapes, 960, 540);
    expect(warnings.some((w) => w.kind === "out_of_bounds" && w.shapeId === "sh-overflow")).toBe(
      true,
    );
    expect(
      warnings.some(
        (w) => w.kind === "overlap" && w.shapeId === "sh-title" && w.otherShapeId === "sh-body",
      ),
    ).toBe(true);
    // Full-bleed background must not generate false overlap warnings.
    expect(warnings.some((w) => w.shapeId === "bg" || w.otherShapeId === "bg")).toBe(false);
  });

  it("extracts slide titles, invalidates checksum on table cell edits, searches slides/tables/notes, and replaces text", () => {
    const baseShapes: Array<PptShapeInfo> = [
      {
        id: "sh-sub",
        name: "Subtitle 2",
        type: "TextBox",
        text: "Confidential",
        left: 40,
        top: 10,
        width: 300,
        height: 30,
      },
      {
        id: "sh-title",
        name: "Title 1",
        type: "TextBox",
        text: "2026 Roadmap",
        left: 40,
        top: 50,
        width: 600,
        height: 70,
      },
      {
        id: "sh-table",
        name: "KPI Table",
        type: "Table",
        text: null,
        left: 40,
        top: 160,
        width: 600,
        height: 200,
        table: {
          rowCount: 2,
          columnCount: 2,
          rows: [
            ["Metric", "Value"],
            ["ARR", "$12M"],
          ],
        },
      },
    ];

    expect(extractSlideTitle(baseShapes)).toBe("2026 Roadmap");

    const checksum1 = computeRichSlideChecksum({
      slideId: "slide-1",
      shapes: baseShapes,
      notes: "Highlight ARR momentum.",
    });
    const updatedShapes: Array<PptShapeInfo> = [
      baseShapes[0]!,
      baseShapes[1]!,
      {
        ...baseShapes[2]!,
        table: {
          rowCount: 2,
          columnCount: 2,
          rows: [
            ["Metric", "Value"],
            ["ARR", "$15M"],
          ],
        },
      },
    ];
    const checksum2 = computeRichSlideChecksum({
      slideId: "slide-1",
      shapes: updatedShapes,
      notes: "Highlight ARR momentum.",
    });
    expect(checksum1).not.toBe(checksum2);

    const slides: ReadonlyArray<PptSlideDetail> = [
      {
        slideIndex: 0,
        slideId: "slide-1",
        slideChecksum: checksum1,
        shapes: baseShapes,
        notes: "Highlight ARR momentum.",
      },
    ];

    const searchAll = searchSlideDetails(slides, { query: "arr", matchCase: false });
    expect(searchAll.totalMatches).toBe(2); // table cell + speaker notes
    expect(searchAll.matches.some((m) => m.shapeId === "sh-table" && !m.inNotes)).toBe(true);
    expect(searchAll.matches.some((m) => m.inNotes)).toBe(true);

    const searchNoNotes = searchSlideDetails(slides, {
      query: "arr",
      matchCase: false,
      includeNotes: false,
    });
    expect(searchNoNotes.totalMatches).toBe(1);

    expect(replaceTextOccurrences("Q3 ARR and q3 margin", "q3", "Q4", false)).toEqual({
      nextText: "Q4 ARR and Q4 margin",
      count: 2,
    });
    expect(replaceTextOccurrences("Q3 ARR and q3 margin", "q3", "Q4", true)).toEqual({
      nextText: "Q3 ARR and Q4 margin",
      count: 1,
    });
  });

  it("infers placeholder types and suppresses false intra-group overlap warnings while keeping cross-group warnings", () => {
    expect(inferPlaceholderType("Title", "Shape 1")).toBe("Title");
    expect(inferPlaceholderType("Unsupported", "Subtitle 2")).toBe("Subtitle");
    expect(inferPlaceholderType(undefined, "Content Placeholder 3")).toBe("Body");
    expect(inferPlaceholderType(undefined, "标题 1")).toBe("Title");
    expect(inferPlaceholderType(undefined, "Rectangle 5")).toBeUndefined();

    const shapes: ReadonlyArray<PptShapeInfo> = [
      {
        id: "grp-1",
        name: "KPI Card",
        type: "Group",
        isGroup: true,
        childShapeCount: 2,
        text: null,
        left: 40,
        top: 120,
        width: 260,
        height: 120,
      },
      {
        id: "grp-bg",
        name: "Card Box",
        type: "GeometricShape",
        parentGroupId: "grp-1",
        groupPath: ["KPI Card"],
        text: "ARR",
        left: 40,
        top: 120,
        width: 260,
        height: 120,
      },
      {
        id: "grp-val",
        name: "Card Value",
        type: "TextBox",
        parentGroupId: "grp-1",
        groupPath: ["KPI Card"],
        text: "$18.5M",
        left: 60,
        top: 150,
        width: 200,
        height: 60,
      },
      {
        id: "external-collision",
        name: "Stray Box",
        type: "TextBox",
        text: "Collides with Card",
        left: 100,
        top: 160,
        width: 200,
        height: 80,
      },
    ];

    const warnings = detectSlideLayoutWarnings(shapes, 960, 540);
    // No false warning between siblings inside grp-1
    expect(
      warnings.some(
        (w) =>
          w.kind === "overlap" &&
          ((w.shapeId === "grp-bg" && w.otherShapeId === "grp-val") ||
            (w.shapeId === "grp-val" && w.otherShapeId === "grp-bg")),
      ),
    ).toBe(false);
    // Real collision between external box and grouped shape IS flagged
    expect(
      warnings.some(
        (w) =>
          w.kind === "overlap" &&
          (w.shapeId === "external-collision" || w.otherShapeId === "external-collision"),
      ),
    ).toBe(true);
  });
});
