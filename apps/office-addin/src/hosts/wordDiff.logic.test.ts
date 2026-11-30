import { describe, expect, it } from "@effect/vitest";

import {
  buildWordDiffHunks,
  planSurgicalRangeEdits,
  type SurgicalRangeOp,
} from "./wordDiff.logic.ts";

/**
 * Pure reference simulator of how Word executes planned SurgicalRangeOps right-to-left
 * on a paragraph string — proves mathematical exactness for every plan.
 */
function applySurgicalOpsToString(text: string, ops: ReadonlyArray<SurgicalRangeOp>): string {
  let current = text;
  // Pre-resolve every op's exact character span on the original string, matching our
  // batched Office.js pre-flight search before right-to-left mutation.
  const resolved = ops.map((op) => {
    if (op.kind === "insert_edge") {
      return {
        op,
        start: op.edge === "Start" ? 0 : text.length,
        end: op.edge === "Start" ? 0 : text.length,
      };
    }
    const matches: Array<number> = [];
    let pos = 0;
    while (pos <= text.length - op.searchNeedle.length) {
      const idx = text.indexOf(op.searchNeedle, pos);
      if (idx === -1) break;
      matches.push(idx);
      pos = idx + op.searchNeedle.length;
    }
    expect(matches.length).toBe(op.expectedTotalOccurrences);
    const start = matches[op.occurrenceIndex]!;
    expect(start).toBeDefined();
    return { op, start, end: start + op.searchNeedle.length };
  });

  for (const { op, start, end } of resolved) {
    if (op.kind === "insert_edge") {
      current = op.edge === "Start" ? `${op.insertText}${current}` : `${current}${op.insertText}`;
    } else if (op.kind === "insert_relative") {
      const idx = op.position === "Before" ? start : end;
      current = `${current.slice(0, idx)}${op.insertText}${current.slice(idx)}`;
    } else if (op.kind === "delete_range") {
      current = `${current.slice(0, start)}${current.slice(end)}`;
    } else {
      current = `${current.slice(0, start)}${op.insertText}${current.slice(end)}`;
    }
  }
  return current;
}

describe("wordDiff.logic", () => {
  it("produces minimal word-level surgical ops for English contract redlining", () => {
    const oldText =
      "The Borrower shall repay the Principal Amount within thirty (30) calendar days of the Closing Date.";
    const newText =
      "The Borrower shall repay the Principal Amount within fifteen (15) business days of the Closing Date.";

    const plan = planSurgicalRangeEdits(oldText, newText);
    expect(plan.kind).toBe("surgical");
    if (plan.kind !== "surgical") return;

    expect(plan.ops).toHaveLength(3);
    expect(
      plan.ops.map((op) =>
        op.kind === "replace_range" ? `${op.searchNeedle}->${op.insertText}` : op.kind,
      ),
    ).toEqual(["calendar->business", "30->15", "thirty->fifteen"]);
    expect(applySurgicalOpsToString(oldText, plan.ops)).toBe(newText);
  });

  it("produces character-level surgical redlines for Chinese text without touching unchanged clauses", () => {
    const oldText = "马锡五在陕甘宁边区推行巡回审判、就地调解，深受群众欢迎。";
    const newText = "马锡五在陕甘宁边区推行巡回审理与就地调解，深受边区群众欢迎。";

    const plan = planSurgicalRangeEdits(oldText, newText);
    expect(plan.kind).toBe("surgical");
    if (plan.kind !== "surgical") return;

    expect(plan.ops).toHaveLength(2);
    expect(applySurgicalOpsToString(oldText, plan.ops)).toBe(newText);
  });

  it("handles pure insertions at start, middle, and end without deleting adjacent words", () => {
    const cases: ReadonlyArray<{ readonly oldText: string; readonly newText: string }> = [
      {
        oldText: "Payment is due within 30 days.",
        newText: "Payment is due within 30 business days.",
      },
      {
        oldText: "Section 1 governs disputes.",
        newText: "Subject to Section 2, Section 1 governs disputes.",
      },
      {
        oldText: "All invoices must be paid in USD",
        newText: "All invoices must be paid in USD via wire transfer.",
      },
    ];

    for (const { oldText, newText } of cases) {
      const plan = planSurgicalRangeEdits(oldText, newText);
      expect(plan.kind).toBe("surgical");
      if (plan.kind !== "surgical") continue;
      expect(
        plan.ops.every((op) => op.kind === "insert_edge" || op.kind === "insert_relative"),
      ).toBe(true);
      expect(applySurgicalOpsToString(oldText, plan.ops)).toBe(newText);
    }
  });

  it("disambiguates repeated occurrences and pure deletions accurately", () => {
    const oldText = "the cat saw the dog and the bird near the lake";
    const newText = "the cat saw a dog and the bird";

    const plan = planSurgicalRangeEdits(oldText, newText);
    expect(plan.kind).toBe("surgical");
    if (plan.kind !== "surgical") return;

    const replaceThe = plan.ops.find(
      (op) => op.kind === "replace_range" && op.searchNeedle === "the",
    );
    expect(replaceThe).toMatchObject({
      kind: "replace_range",
      searchNeedle: "the",
      occurrenceIndex: 1,
      expectedTotalOccurrences: 4,
      insertText: "a",
    });
    expect(applySurgicalOpsToString(oldText, plan.ops)).toBe(newText);
  });

  it("merges consecutive whitespace-bridged word replacements into one clean redline hunk", () => {
    const diff = buildWordDiffHunks(
      "The vendor shall pay thirty days after delivery.",
      "The vendor must remit fifteen days after delivery.",
    );
    expect(diff?.hunks).toEqual([
      {
        start: 11,
        end: 27,
        deleteText: "shall pay thirty",
        insertText: "must remit fifteen",
      },
    ]);
  });

  it("falls back cleanly on wholesale rewrites, multiline edits, empty text, or explicit replace mode", () => {
    expect(
      planSurgicalRangeEdits("Completely old sentence.", "Brand new unrelated statement!", "auto"),
    ).toEqual({ kind: "fallback", reason: "low_similarity_or_fragmented" });

    expect(planSurgicalRangeEdits("Same sentence.", "Same sentence.", "auto")).toEqual({
      kind: "noop",
    });

    expect(planSurgicalRangeEdits("Line one", "Line one\nLine two", "auto")).toEqual({
      kind: "fallback",
      reason: "multiline_or_control_chars",
    });

    expect(planSurgicalRangeEdits("", "Inserted into empty paragraph", "auto")).toEqual({
      kind: "fallback",
      reason: "empty_endpoint",
    });

    expect(
      planSurgicalRangeEdits("Payment due in 30 days.", "Payment due in 15 days.", "replace"),
    ).toEqual({ kind: "fallback", reason: "explicit_replace" });
  });
});
