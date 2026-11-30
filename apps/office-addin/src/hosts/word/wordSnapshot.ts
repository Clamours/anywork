import type {
  OfficeSelectionContext,
  WordBlock,
  WordHeaderFooterSummary,
  WordTableBlock,
  WordTableCellBlock,
  WordTableRowBlock,
} from "@t3tools/contracts";

import { deriveDocumentTitle } from "../OfficeHostAdapter.ts";
import { computeWordTableChecksum } from "../officeChecksum.logic.ts";
import type {
  WordBody,
  WordParagraph,
  WordRange,
  WordRequestContext,
  WordTable,
} from "../officeGlobal.d.ts";
import {
  computeWordTableEmptyRowIndicesFromBlocks,
  deriveSelectionContextFromIr,
  finalizeWordDocumentIr,
  parseWordHeadingLevel,
  parseWordOoxmlToIr,
  projectSelectionOntoIr,
  type WordDocumentIr,
} from "./wordOoxmlIr.logic.ts";

export interface LoadedWordSnapshot {
  readonly ir: WordDocumentIr;
  readonly documentTitle: string;
  readonly trackChangesSupported: boolean;
  readonly trackChangesMode: string | null;
  readonly selection: OfficeSelectionContext;
  readonly headersFooters?: ReadonlyArray<WordHeaderFooterSummary>;
}

const MAX_NON_CONTIGUOUS_SCAN_PARAGRAPHS = 250;
const MAX_HEADER_FOOTER_CHARS = 300;

function isOverlapLocationRelation(relation: string): boolean {
  return (
    relation === "Equal" ||
    relation === "Inside" ||
    relation === "InsideStart" ||
    relation === "InsideEnd" ||
    relation === "Contains" ||
    relation === "ContainsStart" ||
    relation === "ContainsEnd"
  );
}

/**
 * Locate the exact set of 0-based indices into `body.paragraphs.items` covered by `selection`.
 * Supports both contiguous text selections and non-contiguous multi-row single-column table selections.
 */
async function locateSelectedParagraphIndices(
  body: WordBody,
  selection: WordRange,
  bodyParagraphs: ReadonlyArray<WordParagraph>,
  sync: () => Promise<void>,
): Promise<ReadonlySet<number>> {
  const selectionItems = selection.paragraphs.items;
  if (bodyParagraphs.length === 0 || selectionItems.length === 0) {
    return new Set();
  }

  const firstSelected = selectionItems[0]!;
  const lastSelected = selectionItems[selectionItems.length - 1]!;
  const firstSelectedWhole = firstSelected.getRange("Whole");
  const canCompare = typeof firstSelectedWhole.compareLocationWith === "function";

  // Fast O(1) prefix hint via body.getRange("Start").expandTo(selectionStart).
  let approxStart: number | null = null;
  if (typeof body.getRange === "function") {
    try {
      const bodyStart = body.getRange("Start");
      if (typeof bodyStart.expandTo === "function") {
        const selStart =
          typeof selection.getRange === "function"
            ? selection.getRange("Start")
            : firstSelected.getRange("Start");
        const prefix = bodyStart.expandTo(selStart);
        prefix.paragraphs.load("text");
        await sync();
        if (prefix.paragraphs.items.length > 0) {
          approxStart = Math.min(
            bodyParagraphs.length - 1,
            Math.max(0, prefix.paragraphs.items.length - 1),
          );
        }
      }
    } catch {
      approxStart = null;
    }
  }

  let exactStart: number | null = null;
  if (approxStart !== null && canCompare) {
    try {
      const candidates = [approxStart, approxStart - 1, approxStart + 1].filter(
        (idx, pos, arr) => idx >= 0 && idx < bodyParagraphs.length && arr.indexOf(idx) === pos,
      );
      const checks = candidates.map((idx) => ({
        idx,
        res: firstSelectedWhole.compareLocationWith!(bodyParagraphs[idx]!.getRange("Whole")),
      }));
      await sync();
      const matched = checks.find((entry) => isOverlapLocationRelation(entry.res.value));
      if (matched) exactStart = matched.idx;
    } catch {
      exactStart = null;
    }
  }

  // Binary search fallback when prefix hint wasn't available or missed.
  if (exactStart === null && canCompare) {
    try {
      let lo = 0;
      let hi = bodyParagraphs.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const rel = firstSelectedWhole.compareLocationWith!(bodyParagraphs[mid]!.getRange("Whole"));
        await sync();
        if (isOverlapLocationRelation(rel.value)) {
          exactStart = mid;
          break;
        }
        if (rel.value === "Before" || rel.value === "AdjacentBefore") {
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
    } catch {
      exactStart = null;
    }
  }

  // Exact end index when selection has multiple paragraphs.
  if (exactStart !== null) {
    if (selectionItems.length === 1) {
      return new Set([exactStart]);
    }
    if (!canCompare) {
      const out = new Set<number>();
      for (
        let i = exactStart;
        i < Math.min(bodyParagraphs.length, exactStart + selectionItems.length);
        i += 1
      ) {
        out.add(i);
      }
      return out;
    }

    // Check whether the selection is contiguous (fast O(1) check on expectedEnd).
    const expectedEnd = exactStart + selectionItems.length - 1;
    const lastSelectedWhole = lastSelected.getRange("Whole");
    if (expectedEnd < bodyParagraphs.length) {
      try {
        const endCheck = lastSelectedWhole.compareLocationWith!(
          bodyParagraphs[expectedEnd]!.getRange("Whole"),
        );
        await sync();
        if (isOverlapLocationRelation(endCheck.value)) {
          const out = new Set<number>();
          for (let i = exactStart; i <= expectedEnd; i += 1) {
            out.add(i);
          }
          return out;
        }
      } catch {
        // Fall through to non-contiguous scan.
      }
    }

    // Non-contiguous selection (e.g. single column across multiple rows of a table):
    // binary-search exactEnd, then test intermediate paragraphs against `selection` in one sync.
    let exactEnd = Math.min(bodyParagraphs.length - 1, expectedEnd);
    try {
      let lo = exactStart;
      let hi = bodyParagraphs.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const rel = lastSelectedWhole.compareLocationWith!(bodyParagraphs[mid]!.getRange("Whole"));
        await sync();
        if (isOverlapLocationRelation(rel.value)) {
          exactEnd = mid;
          break;
        }
        if (rel.value === "Before" || rel.value === "AdjacentBefore") {
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
    } catch {
      // Keep expectedEnd.
    }

    const spanLen = exactEnd - exactStart + 1;
    if (spanLen <= MAX_NON_CONTIGUOUS_SCAN_PARAGRAPHS) {
      try {
        const overlapChecks: Array<{
          readonly idx: number;
          readonly res: ReturnType<NonNullable<WordRange["compareLocationWith"]>>;
        }> = [];
        for (let idx = exactStart; idx <= exactEnd; idx += 1) {
          const range = bodyParagraphs[idx]!.getRange("Whole");
          if (typeof range.compareLocationWith === "function") {
            overlapChecks.push({ idx, res: range.compareLocationWith(selection) });
          }
        }
        if (overlapChecks.length > 0) {
          await sync();
          const out = new Set<number>();
          for (const entry of overlapChecks) {
            if (isOverlapLocationRelation(entry.res.value)) {
              out.add(entry.idx);
            }
          }
          if (out.size > 0) return out;
        }
      } catch {
        // Fall through to endpoints.
      }
    }

    const out = new Set<number>();
    out.add(exactStart);
    out.add(exactEnd);
    return out;
  }

  // Fallback for hosts/mocks without compareLocationWith: match text+style subsequence.
  const firstText = firstSelected.text;
  const firstStyle = firstSelected.style ?? "Normal";
  for (let start = 0; start <= bodyParagraphs.length - selectionItems.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < selectionItems.length; offset += 1) {
      const bp = bodyParagraphs[start + offset]!;
      const sp = selectionItems[offset]!;
      if (bp.text !== sp.text || (bp.style ?? "Normal") !== (sp.style ?? "Normal")) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const out = new Set<number>();
      for (let offset = 0; offset < selectionItems.length; offset += 1) {
        out.add(start + offset);
      }
      return out;
    }
  }
  const singleMatch = bodyParagraphs.findIndex(
    (p) => p.text === firstText && (p.style ?? "Normal") === firstStyle,
  );
  if (singleMatch !== -1) {
    return new Set([singleMatch]);
  }
  return approxStart !== null ? new Set([approxStart]) : new Set();
}

/**
 * Fallback IR builder used only when `body.getOoxml()` is unavailable, throws, or exceeds 8 MiB.
 * Emits the exact same `WordDocumentIr` shape using Office.js paragraph & table collections.
 */
async function buildFallbackWordIrFromOfficeJs(
  body: WordBody,
  bodyParagraphs: ReadonlyArray<WordParagraph>,
  bodyTables: ReadonlyArray<WordTable>,
  sync: () => Promise<void>,
): Promise<WordDocumentIr> {
  const tableDataList: Array<{
    readonly tableIndex: number;
    readonly rows: Array<Array<string>>;
    readonly paragraphIndices: Array<number>;
  }> = [];

  if (bodyTables.length > 0) {
    // Load rows & cells (avoiding table.values crash on merged cells when rows.cells is supported).
    for (const table of bodyTables) {
      try {
        table.load(["rowCount", "values"]);
        table.rows?.load("items");
      } catch {
        // Ignore unavailable optional properties.
      }
    }
    try {
      await sync();
    } catch {
      // Retry without `values` if a table has merged cells that make `values` throw.
      for (const table of bodyTables) {
        try {
          table.load("rowCount");
          table.rows?.load("items");
        } catch {
          // Ignore.
        }
      }
      await sync();
    }

    let needCellSync = false;
    for (const table of bodyTables) {
      if (table.rows?.items && table.rows.items.length > 0) {
        for (const row of table.rows.items) {
          if (row.cells) {
            row.cells.load("items");
            needCellSync = true;
          }
        }
      }
    }
    if (needCellSync) {
      await sync();
      let needValueSync = false;
      for (const table of bodyTables) {
        for (const row of table.rows?.items ?? []) {
          for (const cell of row.cells?.items ?? []) {
            cell.load(["value", "rowIndex", "cellIndex"]);
            needValueSync = true;
          }
        }
      }
      if (needValueSync) {
        await sync();
      }
    }

    // Map body paragraphs to tables using compareLocationWith when available.
    const tableRanges = bodyTables.map((tbl) =>
      typeof tbl.getRange === "function" ? tbl.getRange("Whole") : null,
    );
    const paraToTable = new Map<number, number>();
    const canCompare =
      bodyParagraphs.length > 0 &&
      typeof bodyParagraphs[0]!.getRange("Whole").compareLocationWith === "function" &&
      tableRanges.some((r) => r !== null);

    if (canCompare) {
      const checks: Array<{
        readonly pIdx: number;
        readonly tIdx: number;
        readonly res: ReturnType<NonNullable<WordRange["compareLocationWith"]>>;
      }> = [];
      for (let pIdx = 0; pIdx < bodyParagraphs.length; pIdx += 1) {
        const pRange = bodyParagraphs[pIdx]!.getRange("Whole");
        for (let tIdx = 0; tIdx < tableRanges.length; tIdx += 1) {
          const tRange = tableRanges[tIdx];
          if (tRange && typeof pRange.compareLocationWith === "function") {
            checks.push({ pIdx, tIdx, res: pRange.compareLocationWith(tRange) });
          }
        }
      }
      if (checks.length > 0) {
        try {
          await sync();
          for (const check of checks) {
            if (!paraToTable.has(check.pIdx) && isOverlapLocationRelation(check.res.value)) {
              paraToTable.set(check.pIdx, check.tIdx);
            }
          }
        } catch {
          // Ignore comparison errors.
        }
      }
    }

    for (let tIdx = 0; tIdx < bodyTables.length; tIdx += 1) {
      const table = bodyTables[tIdx]!;
      let rows: Array<Array<string>> = [];
      if (table.rows?.items && table.rows.items.length > 0) {
        rows = table.rows.items.map((row) => {
          if (row.cells?.items && row.cells.items.length > 0) {
            return row.cells.items.map((cell) =>
              typeof cell.value === "string" ? cell.value : "",
            );
          }
          if (Array.isArray(row.values)) {
            const firstRow = Array.isArray(row.values[0]) ? row.values[0] : row.values;
            return firstRow.map((v) => (typeof v === "string" ? v : ""));
          }
          return [];
        });
      } else if (Array.isArray(table.values)) {
        rows = table.values.map((row) =>
          Array.isArray(row) ? row.map((v) => (typeof v === "string" ? v : "")) : [],
        );
      }

      const paragraphIndices: Array<number> = [];
      for (const [pIdx, ownerT] of paraToTable) {
        if (ownerT === tIdx) paragraphIndices.push(pIdx);
      }
      paragraphIndices.sort((a, b) => a - b);
      tableDataList.push({ tableIndex: tIdx, rows, paragraphIndices });
    }
  }

  const paraToTableStart = new Map<number, number>();
  const tableOwnedParas = new Set<number>();
  const unmappedTables: Array<number> = [];

  for (const entry of tableDataList) {
    if (entry.paragraphIndices.length > 0) {
      paraToTableStart.set(entry.paragraphIndices[0]!, entry.tableIndex);
      for (const pIdx of entry.paragraphIndices) tableOwnedParas.add(pIdx);
    } else {
      unmappedTables.push(entry.tableIndex);
    }
  }

  const buildTableBlock = (
    blockIndex: number,
    entry: (typeof tableDataList)[number],
  ): WordTableBlock => {
    let cursor = 0;
    const rows: Array<WordTableRowBlock> = entry.rows.map((rowValues, rowIndex) => {
      const cells: Array<WordTableCellBlock> = rowValues.map((text, cellIndex) => {
        const pIdx = entry.paragraphIndices[cursor];
        if (pIdx !== undefined) cursor += 1;
        return {
          cellIndex,
          colIndex: cellIndex,
          paragraphIndices: pIdx !== undefined ? [pIdx] : [],
          text,
        };
      });
      return { rowIndex, cells };
    });
    const columnCount = rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
    const emptyRowIndices = computeWordTableEmptyRowIndicesFromBlocks(rows);
    const startParagraphIndex = entry.paragraphIndices[0] ?? 0;
    const endParagraphIndex =
      entry.paragraphIndices[entry.paragraphIndices.length - 1] ?? startParagraphIndex;
    return {
      kind: "table",
      blockIndex,
      tableIndex: entry.tableIndex,
      startParagraphIndex,
      endParagraphIndex,
      rowCount: rows.length,
      columnCount,
      hasMergedCells: rows.some((row) => row.cells.length !== columnCount),
      ...(emptyRowIndices.length > 0 ? { emptyRowIndices } : {}),
      tableChecksum: computeWordTableChecksum({
        tableIndex: entry.tableIndex,
        rows: entry.rows,
      }),
      rows,
    };
  };

  const blocks: Array<WordBlock> = [];
  for (let pIdx = 0; pIdx < bodyParagraphs.length; pIdx += 1) {
    const startsTable = paraToTableStart.get(pIdx);
    if (startsTable !== undefined) {
      blocks.push(buildTableBlock(blocks.length, tableDataList[startsTable]!));
      continue;
    }
    if (tableOwnedParas.has(pIdx)) continue;
    const p = bodyParagraphs[pIdx]!;
    const style = p.style ?? "Normal";
    const headingLevel = parseWordHeadingLevel(style);
    blocks.push({
      kind: "paragraph",
      blockIndex: blocks.length,
      paragraphIndex: pIdx,
      style,
      ...(headingLevel !== null ? { headingLevel } : {}),
      text: p.text,
    });
  }

  for (const tIdx of unmappedTables) {
    blocks.push(buildTableBlock(blocks.length, tableDataList[tIdx]!));
  }

  return finalizeWordDocumentIr({
    irSource: "office_js_fallback",
    blocks,
    totalParagraphs: bodyParagraphs.length,
    ooxmlTrackedChanges: [],
  });
}

async function loadHeadersFooters(
  context: WordRequestContext,
): Promise<Array<WordHeaderFooterSummary>> {
  const sections = context.document.sections;
  if (!sections) return [];
  try {
    sections.load("items");
    await context.sync();
    const candidates: Array<{
      readonly sectionIndex: number;
      readonly kind: "header" | "footer";
      readonly body: { readonly text?: string };
    }> = [];
    for (let idx = 0; idx < Math.min(sections.items.length, 5); idx += 1) {
      const sec = sections.items[idx]!;
      const header = sec.getHeader?.("Primary");
      if (header) {
        header.load("text");
        candidates.push({ sectionIndex: idx, kind: "header", body: header });
      }
      const footer = sec.getFooter?.("Primary");
      if (footer) {
        footer.load("text");
        candidates.push({ sectionIndex: idx, kind: "footer", body: footer });
      }
    }
    if (candidates.length === 0) return [];
    await context.sync();
    const out: Array<WordHeaderFooterSummary> = [];
    for (const entry of candidates) {
      const text = (entry.body.text ?? "").trim();
      if (text.length === 0) continue;
      out.push({
        sectionIndex: entry.sectionIndex,
        kind: entry.kind,
        text:
          text.length > MAX_HEADER_FOOTER_CHARS
            ? `${text.slice(0, MAX_HEADER_FOOTER_CHARS)}…`
            : text,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function loadWordDocumentSnapshot(
  context: WordRequestContext,
  options?: {
    readonly documentUrl?: string;
    readonly includeHeadersFooters?: boolean;
  },
): Promise<LoadedWordSnapshot> {
  const body = context.document.body;
  const selectionRange = context.document.getSelection();

  body.paragraphs.load(["text", "style"]);
  body.tables.load("items");
  selectionRange.load("text");
  selectionRange.paragraphs.load(["text", "style"]);

  let ooxmlResult: { readonly value: string } | null = null;
  let trackChangesSupported = false;
  let trackChangesMode: string | null = null;
  try {
    ooxmlResult = typeof body.getOoxml === "function" ? body.getOoxml() : null;
    context.document.load("changeTrackingMode");
    context.document.properties?.load("title");
    await context.sync();
    if (typeof context.document.changeTrackingMode === "string") {
      trackChangesSupported = true;
      trackChangesMode = context.document.changeTrackingMode;
    }
  } catch {
    ooxmlResult = null;
    body.paragraphs.load(["text", "style"]);
    body.tables.load("items");
    selectionRange.load("text");
    selectionRange.paragraphs.load(["text", "style"]);
    await context.sync();
  }

  let baseIr: WordDocumentIr | null = null;
  if (
    ooxmlResult !== null &&
    typeof ooxmlResult.value === "string" &&
    ooxmlResult.value.length > 0
  ) {
    try {
      const parsed = parseWordOoxmlToIr(ooxmlResult.value);
      // Accept OOXML IR when it parsed valid structure (matching non-empty body).
      if (parsed !== null && (body.paragraphs.items.length === 0 || parsed.blocks.length > 0)) {
        baseIr = parsed;
      }
    } catch {
      baseIr = null;
    }
  }

  if (baseIr === null) {
    baseIr = await buildFallbackWordIrFromOfficeJs(
      body,
      body.paragraphs.items,
      body.tables.items,
      () => context.sync(),
    );
  }

  const selectedIndices = await locateSelectedParagraphIndices(
    body,
    selectionRange,
    body.paragraphs.items,
    () => context.sync(),
  );
  const ir = projectSelectionOntoIr(baseIr, selectedIndices);

  const selectionText = selectionRange.text || selectionRange.paragraphs.items[0]?.text || "";
  const selection = deriveSelectionContextFromIr(
    ir,
    selectionText,
    selectionRange.paragraphs.items.length,
  );

  const headersFooters =
    options?.includeHeadersFooters === true ? await loadHeadersFooters(context) : undefined;

  const documentTitle =
    deriveDocumentTitle(options?.documentUrl, context.document.properties?.title) ??
    "Untitled Document";

  return {
    ir,
    documentTitle,
    trackChangesSupported,
    trackChangesMode,
    selection,
    ...(headersFooters && headersFooters.length > 0 ? { headersFooters } : {}),
  };
}
