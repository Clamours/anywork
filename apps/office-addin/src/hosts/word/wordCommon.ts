import type { WordEditDiffMode, WordRichContentFormat } from "@t3tools/contracts";

import { OfficeAdapterError } from "../OfficeHostAdapter.ts";
import type { WordBody, WordDocument, WordRange } from "../officeGlobal.d.ts";
import { planSurgicalRangeEdits, type SurgicalRangeOp } from "../wordDiff.logic.ts";

export async function withOptionalTrackChanges<T>(
  document: WordDocument,
  sync: () => Promise<void>,
  useTrackChanges: boolean,
  run: () => Promise<T>,
): Promise<{ readonly result: T; readonly trackChangesApplied: boolean }> {
  if (!useTrackChanges) {
    return { result: await run(), trackChangesApplied: false };
  }
  let previousMode: string | undefined;
  let trackChangesApplied = false;
  try {
    document.load("changeTrackingMode");
    await sync();
    previousMode = document.changeTrackingMode;
    if (previousMode !== "TrackAll") {
      document.changeTrackingMode = "TrackAll";
      await sync();
    }
    trackChangesApplied = true;
  } catch {
    trackChangesApplied = false;
  }

  try {
    const result = await run();
    return { result, trackChangesApplied };
  } finally {
    if (trackChangesApplied && previousMode !== undefined && previousMode !== "TrackAll") {
      try {
        document.changeTrackingMode = previousMode;
        await sync();
      } catch {
        // Leave host tracking state untouched if restoring fails.
      }
    }
  }
}

export function insertFormattedIntoTarget<
  Loc extends "Replace" | "Before" | "After" | "Start" | "End",
>(
  target: {
    readonly insertText: (text: string, insertLocation: Loc) => WordRange;
    readonly insertHtml?: (html: string, insertLocation: Loc) => WordRange;
    readonly insertOoxml?: (ooxml: string, insertLocation: Loc) => WordRange;
  },
  format: WordRichContentFormat,
  content: string,
  location: Loc,
): void {
  if (format === "html") {
    if (typeof target.insertHtml !== "function") {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationUnsupportedOperationError",
        message: "This version of Microsoft Word does not support insertHtml() via Office.js.",
      });
    }
    target.insertHtml(content, location);
    return;
  }
  if (format === "ooxml") {
    if (typeof target.insertOoxml !== "function") {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationUnsupportedOperationError",
        message: "This version of Microsoft Word does not support insertOoxml() via Office.js.",
      });
    }
    target.insertOoxml(content, location);
    return;
  }
  target.insertText(content, location);
}

export function insertFormattedIntoBody(
  body: WordBody,
  format: WordRichContentFormat,
  content: string,
  location: "Start" | "End" | "Replace",
): number {
  if (format === "html") {
    if (typeof body.insertHtml !== "function") {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationUnsupportedOperationError",
        message: "This version of Microsoft Word does not support body.insertHtml() via Office.js.",
      });
    }
    body.insertHtml(content, location);
    return 1;
  }
  if (format === "ooxml") {
    if (typeof body.insertOoxml !== "function") {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationUnsupportedOperationError",
        message:
          "This version of Microsoft Word does not support body.insertOoxml() via Office.js.",
      });
    }
    body.insertOoxml(content, location);
    return 1;
  }
  const lines = content.split("\n");
  if (location === "End") {
    for (const line of lines) {
      body.insertParagraph(line, "End");
    }
    return lines.length;
  }
  if (location === "Start") {
    for (let idx = lines.length - 1; idx >= 0; idx -= 1) {
      body.insertParagraph(lines[idx]!, "Start");
    }
    return lines.length;
  }
  if (typeof body.insertText === "function") {
    body.insertText(content, "Replace");
    return lines.length;
  }
  if (typeof body.clear === "function") {
    body.clear();
    for (const line of lines) {
      body.insertParagraph(line, "End");
    }
    return lines.length;
  }
  throw new OfficeAdapterError({
    errorTag: "OfficeAutomationUnsupportedOperationError",
    message:
      "This version of Microsoft Word does not support replacing the full document body via Office.js.",
  });
}

export async function readRichContentFromTarget(
  target: Pick<WordRange, "getHtml" | "getOoxml">,
  format: "html" | "ooxml",
  sync: () => Promise<void>,
  maxContentChars: number,
): Promise<{
  readonly contentFormat: "html" | "ooxml";
  readonly content: string;
  readonly contentTruncated: boolean;
}> {
  const getter = format === "html" ? target.getHtml : target.getOoxml;
  if (typeof getter !== "function") {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationUnsupportedOperationError",
      message: `This version of Microsoft Word does not support ${format === "html" ? "getHtml" : "getOoxml"}() via Office.js.`,
    });
  }
  const result = getter.call(target);
  await sync();
  const raw = result.value ?? "";
  if (raw.length <= maxContentChars) {
    return { contentFormat: format, content: raw, contentTruncated: false };
  }
  return {
    contentFormat: format,
    content: raw.slice(0, maxContentChars),
    contentTruncated: true,
  };
}

export interface SurgicalDiffTarget {
  readonly insertText: (text: string, insertLocation: "Replace" | "Start" | "End") => WordRange;
  readonly search: WordRange["search"];
}

export async function tryApplySurgicalDiffToRange(
  targetRange: SurgicalDiffTarget,
  oldText: string,
  newText: string,
  diffMode: WordEditDiffMode,
  sync: () => Promise<void>,
): Promise<
  | { readonly outcome: "noop" }
  | { readonly outcome: "surgical"; readonly opCount: number }
  | { readonly outcome: "fallback" }
> {
  const plan = planSurgicalRangeEdits(oldText, newText, diffMode);
  if (plan.kind === "noop") return { outcome: "noop" };
  if (plan.kind === "fallback") return { outcome: "fallback" };
  if (typeof targetRange.search !== "function") return { outcome: "fallback" };

  const searchEntries = plan.ops.map((op) => {
    if (op.kind === "insert_edge") {
      return { op, collection: null };
    }
    const collection = targetRange.search(op.searchNeedle, { matchCase: true });
    collection.load("text");
    return { op, collection };
  });

  if (searchEntries.some((entry) => entry.collection !== null)) {
    try {
      await sync();
    } catch {
      return { outcome: "fallback" };
    }
  }

  const verifiedOps: Array<
    | {
        readonly kind: "edge";
        readonly op: Extract<SurgicalRangeOp, { readonly kind: "insert_edge" }>;
      }
    | {
        readonly kind: "anchored";
        readonly op: Exclude<SurgicalRangeOp, { readonly kind: "insert_edge" }>;
        readonly range: WordRange;
      }
  > = [];

  for (const entry of searchEntries) {
    if (entry.op.kind === "insert_edge") {
      verifiedOps.push({ kind: "edge", op: entry.op });
      continue;
    }
    const items = entry.collection?.items ?? [];
    if (items.length !== entry.op.expectedTotalOccurrences) {
      return { outcome: "fallback" };
    }
    const matchRange = items[entry.op.occurrenceIndex];
    if (!matchRange || matchRange.text !== entry.op.searchNeedle) {
      return { outcome: "fallback" };
    }
    if (
      entry.op.kind === "delete_range" &&
      typeof matchRange.delete !== "function" &&
      typeof matchRange.insertText !== "function"
    ) {
      return { outcome: "fallback" };
    }
    verifiedOps.push({ kind: "anchored", op: entry.op, range: matchRange });
  }

  for (const item of verifiedOps) {
    if (item.kind === "edge") {
      targetRange.insertText(item.op.insertText, item.op.edge);
    } else if (item.op.kind === "insert_relative") {
      item.range.insertText(item.op.insertText, item.op.position);
    } else if (item.op.kind === "delete_range") {
      if (typeof item.range.delete === "function") {
        item.range.delete();
      } else {
        item.range.insertText("", "Replace");
      }
    } else {
      item.range.insertText(item.op.insertText, "Replace");
    }
  }
  await sync();

  return { outcome: "surgical", opCount: verifiedOps.length };
}
