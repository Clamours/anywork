import type {
  ExcelCellStyleEntry,
  ExcelFormulaAuditFinding,
  ExcelSearchMatch,
  ExcelTraceRef,
  ExcelTraceSummary,
  OfficeCellScalar,
} from "@t3tools/contracts";

import {
  auditSheetMatrix,
  computeRangeChecksum,
  formatSheetPrefix,
  indexToColumnLetters,
  normalizeExcelMatrix,
  parseA1RangeDimensions,
  type ParsedA1Range,
} from "../officeChecksum.logic.ts";

export interface RecordedExcelReadRange {
  readonly sheetName: string;
  readonly rangeAddress: string;
  readonly parsedRange: ParsedA1Range;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
}

export interface ExcelReadCache {
  readonly record: (input: {
    readonly checksum: string;
    readonly sheetName: string;
    readonly rangeAddress: string;
    readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
    readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  }) => void;
  readonly get: (checksum: string) => RecordedExcelReadRange | undefined;
  readonly matchesSubRange: (input: {
    readonly checksum: string;
    readonly sheetName: string;
    readonly rangeAddress: string;
    readonly currentChecksum: string;
  }) => boolean;
}

const MAX_RECENT_READ_RANGES = 48;

export function createExcelReadCache(): ExcelReadCache {
  const store = new Map<string, RecordedExcelReadRange>();
  return {
    record(input) {
      const parsedRange = parseA1RangeDimensions(input.rangeAddress);
      if (!parsedRange) return;
      store.delete(input.checksum);
      store.set(input.checksum, {
        sheetName: input.sheetName,
        rangeAddress: input.rangeAddress,
        parsedRange,
        values: input.values,
        formulas: input.formulas,
      });
      while (store.size > MAX_RECENT_READ_RANGES) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
      }
    },
    get(checksum) {
      return store.get(checksum);
    },
    matchesSubRange(input) {
      const recorded = store.get(input.checksum);
      if (!recorded || recorded.sheetName !== input.sheetName) return false;
      const target = parseA1RangeDimensions(input.rangeAddress);
      if (!target) return false;
      const { parsedRange } = recorded;
      if (
        target.startRow < parsedRange.startRow ||
        target.endRow > parsedRange.endRow ||
        target.startCol < parsedRange.startCol ||
        target.endCol > parsedRange.endCol
      ) {
        return false;
      }
      const rowOffset = target.startRow - parsedRange.startRow;
      const colOffset = target.startCol - parsedRange.startCol;
      const subValues = recorded.values
        .slice(rowOffset, rowOffset + target.rows)
        .map((row) => row.slice(colOffset, colOffset + target.columns));
      const subFormulas = recorded.formulas
        .slice(rowOffset, rowOffset + target.rows)
        .map((row) => row.slice(colOffset, colOffset + target.columns));
      const expectedSubChecksum = computeRangeChecksum({
        sheetName: input.sheetName,
        address: input.rangeAddress,
        values: subValues,
        formulas: subFormulas,
      });
      return expectedSubChecksum === input.currentChecksum;
    },
  };
}

export function extractFormulaMatrix(
  rawFormulas: ReadonlyArray<ReadonlyArray<string | number | boolean>>,
): Array<Array<OfficeCellScalar>> {
  return rawFormulas.map((row) =>
    row.map((cell) => (typeof cell === "string" && cell.startsWith("=") ? cell : null)),
  );
}

export function extractDisplayTextMatrix(
  rawText: ReadonlyArray<ReadonlyArray<string>> | undefined,
  fallbackValues: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>,
): Array<Array<string>> {
  if (Array.isArray(rawText) && rawText.length === fallbackValues.length) {
    return rawText.map((row: ReadonlyArray<string>) =>
      row.map((cell: string) => (typeof cell === "string" ? cell : "")),
    );
  }
  return fallbackValues.map((row) =>
    row.map((cell) => (cell === null || cell === undefined ? "" : String(cell))),
  );
}

/**
 * Normalize relative row references in a formula against its 1-based row number
 * so vertically dragged formulas in the same column share a canonical signature.
 */
export function normalizeColumnFormulaPattern(formula: string, oneBasedRow: number): string {
  // Replace cell references outside quoted strings while preserving absolute $row anchors.
  let out = "";
  let inQuotes = false;
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      out += ch;
      i += 1;
      continue;
    }
    if (!inQuotes) {
      const rest = formula.slice(i);
      const refMatch = /^(\$?[A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/.exec(rest);
      const prevChar = i > 0 ? formula[i - 1]! : "";
      if (refMatch && !/[A-Za-z0-9_.]/.test(prevChar)) {
        const colPart = refMatch[1]!.toUpperCase();
        const rowDollar = refMatch[2]!;
        const refRow = Number.parseInt(refMatch[3]!, 10);
        if (rowDollar === "$") {
          out += `${colPart}$${refRow}`;
        } else {
          const delta = refRow - oneBasedRow;
          out += `${colPart}[${delta >= 0 ? `+${delta}` : delta}]`;
        }
        i += refMatch[0].length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out.replace(/\s+/g, "").toUpperCase();
}

export function auditExcelSheetDeep(input: {
  readonly startRow: number;
  readonly startCol: number;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly includeHardcodedInFormulaColumns?: boolean;
  readonly includeInconsistentFormulas?: boolean;
}): {
  readonly findings: Array<ExcelFormulaAuditFinding>;
  readonly formulaCount: number;
} {
  const base = auditSheetMatrix(input);
  const findings = [...base.findings];

  if (input.includeInconsistentFormulas !== false) {
    const rowCount = input.formulas.length;
    const colCount = Math.max(0, ...input.formulas.map((row) => row.length));
    for (let c = 0; c < colCount; c += 1) {
      const rowPatterns: Array<{
        readonly r: number;
        readonly formula: string;
        readonly pattern: string;
      }> = [];
      for (let r = 0; r < rowCount; r += 1) {
        const f = input.formulas[r]?.[c];
        if (typeof f === "string" && f.startsWith("=")) {
          const pattern = normalizeColumnFormulaPattern(f, input.startRow + r + 1);
          rowPatterns.push({ r, formula: f, pattern });
        }
      }
      if (rowPatterns.length < 3) continue;
      // Exclude likely summary/total row at the very bottom before finding the body pattern.
      const lastEntry = rowPatterns[rowPatterns.length - 1]!;
      const hasBottomSummary = /^=\s*(?:SUM|AVERAGE|SUBTOTAL|COUNT|COUNTA)\s*\(/i.test(
        lastEntry.formula,
      );
      const bodyPatterns = hasBottomSummary ? rowPatterns.slice(0, -1) : rowPatterns;
      if (bodyPatterns.length < 3) continue;

      const patternCounts = new Map<string, number>();
      for (const entry of bodyPatterns) {
        patternCounts.set(entry.pattern, (patternCounts.get(entry.pattern) ?? 0) + 1);
      }
      if (patternCounts.size <= 1) continue;

      let dominantPattern = "";
      let dominantCount = 0;
      let secondCount = 0;
      for (const [pat, count] of patternCounts) {
        if (count > dominantCount) {
          secondCount = dominantCount;
          dominantPattern = pat;
          dominantCount = count;
        } else if (count > secondCount) {
          secondCount = count;
        }
      }
      if (
        dominantCount < 2 ||
        dominantCount <= secondCount ||
        dominantCount / bodyPatterns.length < 0.5
      ) {
        continue;
      }
      for (const entry of bodyPatterns) {
        if (entry.pattern === dominantPattern) continue;
        // Skip cells already flagged as formula errors (#DIV/0!, #REF!, etc.).
        const cellVal = input.values[entry.r]?.[c];
        if (typeof cellVal === "string" && cellVal.startsWith("#")) continue;
        const cellRef = `${indexToColumnLetters(input.startCol + c)}${input.startRow + entry.r + 1}`;
        findings.push({
          address: cellRef,
          kind: "inconsistent_formula",
          value: cellVal ?? null,
          formula: entry.formula,
          detail: `Formula ${entry.formula} differs from the column pattern used by ${dominantCount}/${bodyPatterns.length} formula cells.`,
        });
      }
    }
  }

  return { findings, formulaCount: base.formulaCount };
}

export function findPostWriteFormulaErrors(input: {
  readonly startRow: number;
  readonly startCol: number;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
}): Array<ExcelFormulaAuditFinding> {
  return auditSheetMatrix({
    ...input,
    includeHardcodedInFormulaColumns: false,
  }).findings.filter((f) => f.kind === "error_value");
}

export function validateExcelWriteTargetDimensions(input: {
  readonly address: string;
  readonly targetRows: number;
  readonly targetCols: number;
  readonly matrixRows: number;
  readonly matrixCols: number;
}):
  | { readonly ok: true; readonly needsResize: boolean }
  | { readonly ok: false; readonly message: string } {
  if (input.targetRows === input.matrixRows && input.targetCols === input.matrixCols) {
    return { ok: true, needsResize: false };
  }
  // Allow single-cell top-left anchor (e.g. "B2") to expand to the matrix dimensions.
  if (input.targetRows === 1 && input.targetCols === 1) {
    return { ok: true, needsResize: true };
  }
  return {
    ok: false,
    message: `Target range ${input.address} is ${input.targetRows}×${input.targetCols}, but the provided matrix is ${input.matrixRows}×${input.matrixCols}. Pass a single top-left anchor cell or matching range bounds.`,
  };
}

export function searchExcelSheetMatrix(input: {
  readonly sheetName: string;
  readonly startRow: number;
  readonly startCol: number;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly displayTexts: ReadonlyArray<ReadonlyArray<string>>;
  readonly query: string;
  readonly matchCase: boolean;
  readonly searchFormulas: boolean;
  readonly maxMatches: number;
}): { readonly matches: Array<ExcelSearchMatch>; readonly truncated: boolean } {
  const needle = input.matchCase ? input.query : input.query.toLowerCase();
  const matches: Array<ExcelSearchMatch> = [];
  const headerRow = input.displayTexts[0] ?? [];
  let truncated = false;

  for (let r = 0; r < input.values.length; r += 1) {
    const valRow = input.values[r] ?? [];
    const formRow = input.formulas[r] ?? [];
    const textRow = input.displayTexts[r] ?? [];
    for (let c = 0; c < valRow.length; c += 1) {
      const val = valRow[c] ?? null;
      const formula = formRow[c] ?? null;
      const display = textRow[c] ?? (val === null ? "" : String(val));
      const candidates: Array<string> = [display];
      if (val !== null) candidates.push(String(val));
      if (input.searchFormulas && typeof formula === "string") {
        candidates.push(formula);
      }
      const matched = candidates.some((cand) =>
        (input.matchCase ? cand : cand.toLowerCase()).includes(needle),
      );
      if (!matched) continue;
      if (matches.length >= input.maxMatches) {
        truncated = true;
        return { matches, truncated };
      }
      const cellAddress = `${indexToColumnLetters(input.startCol + c)}${input.startRow + r + 1}`;
      const header = r > 0 ? headerRow[c]?.trim() : undefined;
      matches.push({
        sheetName: input.sheetName,
        address: cellAddress,
        value: val,
        formula,
        ...(display.length > 0 ? { displayText: display } : {}),
        ...(header && header.length > 0 ? { headerContext: header.slice(0, 60) } : {}),
      });
    }
  }

  return { matches, truncated };
}

export function summarizeExcelSelectionPreview(input: {
  readonly rawValues: ReadonlyArray<ReadonlyArray<unknown>>;
  readonly rawText?: ReadonlyArray<ReadonlyArray<string>>;
  readonly rawFormulas?: ReadonlyArray<ReadonlyArray<string | number | boolean>>;
}): {
  readonly preview?: string;
  readonly headerPreview?: string;
  readonly hasFormulas: boolean;
  readonly formulaCount: number;
} {
  const values = normalizeExcelMatrix(input.rawValues);
  const display = extractDisplayTextMatrix(input.rawText, values);
  const formulas = input.rawFormulas ? extractFormulaMatrix(input.rawFormulas) : [];

  let formulaCount = 0;
  for (const row of formulas) {
    for (const cell of row) {
      if (typeof cell === "string" && cell.startsWith("=")) formulaCount += 1;
    }
  }

  const previewRows: Array<string> = [];
  for (let r = 0; r < Math.min(display.length, 3); r += 1) {
    const cells = (display[r] ?? [])
      .slice(0, 5)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (cells.length > 0) {
      previewRows.push(cells.join(" | "));
    }
  }
  const preview = previewRows.join(" ; ").slice(0, 180);

  const firstRowHeaders = (display[0] ?? [])
    .slice(0, 6)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const headerPreview =
    display.length > 1 && firstRowHeaders.length > 0
      ? firstRowHeaders.join(" | ").slice(0, 120)
      : undefined;

  return {
    ...(preview.length > 0 ? { preview } : {}),
    ...(headerPreview ? { headerPreview } : {}),
    hasFormulas: formulaCount > 0,
    formulaCount,
  };
}

export interface ParsedFormulaReference {
  readonly sheetName: string;
  readonly address: string;
  readonly startRow: number;
  readonly startCol: number;
  readonly endRow: number;
  readonly endCol: number;
}

/**
 * Extract normalized cell and range references from an Excel formula string,
 * handling cross-sheet references (`Assumptions!B8`, `'Q4 Forecast'!$A$1:$C$5`)
 * while ignoring double-quoted string literals and function names.
 */
export function extractFormulaReferences(
  formula: string,
  defaultSheetName: string,
): Array<ParsedFormulaReference> {
  if (!formula.startsWith("=")) return [];
  const refs: Array<ParsedFormulaReference> = [];
  const seen = new Set<string>();
  let inQuotes = false;
  let i = 1;

  while (i < formula.length) {
    const ch = formula[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      i += 1;
      continue;
    }
    if (inQuotes) {
      i += 1;
      continue;
    }

    const prevChar = i > 0 ? formula[i - 1]! : "";
    if (/[A-Za-z0-9_.]/.test(prevChar)) {
      i += 1;
      continue;
    }

    const rest = formula.slice(i);
    const match =
      /^(?:(?:'((?:[^']|'')+)'|([A-Za-z\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*))!)?(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?)(?![A-Za-z0-9_(!])/.exec(
        rest,
      );
    if (!match) {
      i += 1;
      continue;
    }

    const quotedSheet = match[1]?.replace(/''/g, "'");
    const bareSheet = match[2];
    const rawAddr = match[3]!;
    const sheetName = (quotedSheet ?? bareSheet ?? defaultSheetName).trim();
    const parsed = parseA1RangeDimensions(rawAddr);
    if (parsed) {
      const cleanAddr = rawAddr.replace(/\$/g, "").toUpperCase();
      const dedupeKey = `${sheetName.toLowerCase()}!${cleanAddr}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        refs.push({
          sheetName,
          address: cleanAddr,
          startRow: parsed.startRow,
          startCol: parsed.startCol,
          endRow: parsed.endRow,
          endCol: parsed.endCol,
        });
      }
    }
    i += match[0].length;
  }

  return refs;
}

export interface LoadedExcelSheetMatrix {
  readonly sheetName: string;
  readonly startRow: number;
  readonly startCol: number;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
}

const MAX_EXPANDED_RANGE_CELLS = 64;
const MAX_TARGET_SEED_CELLS = 20;

function formatFullCellId(sheetName: string, address: string): string {
  return `${formatSheetPrefix(sheetName)}!${address}`;
}

export function traceWorkbookDependencies(input: {
  readonly sheets: ReadonlyArray<LoadedExcelSheetMatrix>;
  readonly targetSheet: string;
  readonly targetAddress: string;
  readonly direction: "precedents" | "dependents" | "both";
  readonly maxDepth: number;
  readonly maxNodes: number;
}): ExcelTraceSummary {
  const sheetByLower = new Map<string, LoadedExcelSheetMatrix>();
  for (const sheet of input.sheets) {
    sheetByLower.set(sheet.sheetName.toLowerCase(), sheet);
  }

  const lookupCell = (
    sheetName: string,
    row: number,
    col: number,
  ): { readonly value: OfficeCellScalar; readonly formula: OfficeCellScalar } => {
    const sheet = sheetByLower.get(sheetName.toLowerCase());
    if (!sheet) return { value: null, formula: null };
    const localR = row - sheet.startRow;
    const localC = col - sheet.startCol;
    if (localR < 0 || localC < 0 || localR >= sheet.values.length) {
      return { value: null, formula: null };
    }
    return {
      value: sheet.values[localR]?.[localC] ?? null,
      formula: sheet.formulas[localR]?.[localC] ?? null,
    };
  };

  const parsedTarget = parseA1RangeDimensions(input.targetAddress);
  const seedCells: Array<{
    readonly sheetName: string;
    readonly row: number;
    readonly col: number;
    readonly address: string;
  }> = [];

  if (parsedTarget) {
    for (
      let r = parsedTarget.startRow;
      r <= parsedTarget.endRow && seedCells.length < MAX_TARGET_SEED_CELLS;
      r += 1
    ) {
      for (
        let c = parsedTarget.startCol;
        c <= parsedTarget.endCol && seedCells.length < MAX_TARGET_SEED_CELLS;
        c += 1
      ) {
        seedCells.push({
          sheetName: input.targetSheet,
          row: r,
          col: c,
          address: `${indexToColumnLetters(c)}${r + 1}`,
        });
      }
    }
  }

  const firstSeed = seedCells[0];
  const targetCell = firstSeed
    ? lookupCell(firstSeed.sheetName, firstSeed.row, firstSeed.col)
    : { value: null, formula: null };

  const precedents: Array<ExcelTraceRef> = [];
  const dependents: Array<ExcelTraceRef> = [];
  const circularSet = new Set<string>();
  let truncated = false;

  // 1. Upstream precedents trace (DFS with ancestor cycle detection)
  if (input.direction === "precedents" || input.direction === "both") {
    const emittedPrecedents = new Set<string>();

    const walkPrecedents = (
      sheetName: string,
      row: number,
      col: number,
      depth: number,
      ancestors: ReadonlySet<string>,
    ) => {
      if (depth > input.maxDepth || truncated) return;
      const cellAddr = `${indexToColumnLetters(col)}${row + 1}`;
      const via = formatFullCellId(sheetName, cellAddr);
      const { formula } = lookupCell(sheetName, row, col);
      if (typeof formula !== "string" || !formula.startsWith("=")) return;

      const refs = extractFormulaReferences(formula, sheetName);
      for (const ref of refs) {
        const refCanonicalSheet =
          sheetByLower.get(ref.sheetName.toLowerCase())?.sheetName ?? ref.sheetName;
        const cellCount = (ref.endRow - ref.startRow + 1) * (ref.endCol - ref.startCol + 1);

        if (cellCount === 1) {
          const singleKey = `${refCanonicalSheet.toLowerCase()}!${ref.address}`;
          if (ancestors.has(singleKey)) {
            circularSet.add(`${via} -> ${formatFullCellId(refCanonicalSheet, ref.address)}`);
            continue;
          }
          if (!emittedPrecedents.has(singleKey)) {
            if (precedents.length >= input.maxNodes) {
              truncated = true;
              return;
            }
            emittedPrecedents.add(singleKey);
            const resolved = lookupCell(refCanonicalSheet, ref.startRow, ref.startCol);
            precedents.push({
              sheetName: refCanonicalSheet,
              address: ref.address,
              value: resolved.value,
              formula: resolved.formula,
              depth,
              via,
            });
          }
          if (depth < input.maxDepth) {
            const nextAncestors = new Set(ancestors);
            nextAncestors.add(singleKey);
            walkPrecedents(refCanonicalSheet, ref.startRow, ref.startCol, depth + 1, nextAncestors);
          }
        } else {
          const rangeKey = `${refCanonicalSheet.toLowerCase()}!${ref.address}`;
          if (!emittedPrecedents.has(rangeKey)) {
            if (precedents.length >= input.maxNodes) {
              truncated = true;
              return;
            }
            emittedPrecedents.add(rangeKey);
            precedents.push({
              sheetName: refCanonicalSheet,
              address: ref.address,
              depth,
              via,
            });
          }
          if (depth < input.maxDepth && cellCount <= MAX_EXPANDED_RANGE_CELLS) {
            for (let r = ref.startRow; r <= ref.endRow; r += 1) {
              for (let c = ref.startCol; c <= ref.endCol; c += 1) {
                const subAddr = `${indexToColumnLetters(c)}${r + 1}`;
                const subKey = `${refCanonicalSheet.toLowerCase()}!${subAddr}`;
                if (ancestors.has(subKey)) {
                  circularSet.add(`${via} -> ${formatFullCellId(refCanonicalSheet, subAddr)}`);
                  continue;
                }
                const nextAncestors = new Set(ancestors);
                nextAncestors.add(subKey);
                walkPrecedents(refCanonicalSheet, r, c, depth + 1, nextAncestors);
                if (truncated) return;
              }
            }
          }
        }
      }
    };

    for (const seed of seedCells) {
      const seedKey = `${seed.sheetName.toLowerCase()}!${seed.address}`;
      walkPrecedents(seed.sheetName, seed.row, seed.col, 1, new Set([seedKey]));
    }
  }

  // 2. Downstream dependents trace (reverse index across all loaded workbook sheets)
  if (input.direction === "dependents" || input.direction === "both") {
    const formulaEntries: Array<{
      readonly sheetName: string;
      readonly row: number;
      readonly col: number;
      readonly address: string;
      readonly value: OfficeCellScalar;
      readonly formula: string;
      readonly refs: ReadonlyArray<ParsedFormulaReference>;
    }> = [];

    for (const sheet of input.sheets) {
      for (let r = 0; r < sheet.formulas.length; r += 1) {
        const fRow = sheet.formulas[r] ?? [];
        const vRow = sheet.values[r] ?? [];
        for (let c = 0; c < fRow.length; c += 1) {
          const f = fRow[c];
          if (typeof f !== "string" || !f.startsWith("=")) continue;
          const refs = extractFormulaReferences(f, sheet.sheetName);
          if (refs.length === 0) continue;
          const absRow = sheet.startRow + r;
          const absCol = sheet.startCol + c;
          formulaEntries.push({
            sheetName: sheet.sheetName,
            row: absRow,
            col: absCol,
            address: `${indexToColumnLetters(absCol)}${absRow + 1}`,
            value: vRow[c] ?? null,
            formula: f,
            refs,
          });
        }
      }
    }

    const emittedDependents = new Set<string>();
    const walkDependents = (
      sheetName: string,
      row: number,
      col: number,
      depth: number,
      ancestors: ReadonlySet<string>,
    ) => {
      if (depth > input.maxDepth || truncated) return;
      const lowerSheet = sheetName.toLowerCase();
      const cellAddr = `${indexToColumnLetters(col)}${row + 1}`;
      const via = formatFullCellId(sheetName, cellAddr);

      for (const entry of formulaEntries) {
        const referencesCurrent = entry.refs.some(
          (ref) =>
            ref.sheetName.toLowerCase() === lowerSheet &&
            row >= ref.startRow &&
            row <= ref.endRow &&
            col >= ref.startCol &&
            col <= ref.endCol,
        );
        if (!referencesCurrent) continue;
        const entryKey = `${entry.sheetName.toLowerCase()}!${entry.address}`;
        if (ancestors.has(entryKey)) {
          circularSet.add(`${via} -> ${formatFullCellId(entry.sheetName, entry.address)}`);
          continue;
        }
        if (!emittedDependents.has(entryKey)) {
          if (dependents.length >= input.maxNodes) {
            truncated = true;
            return;
          }
          emittedDependents.add(entryKey);
          dependents.push({
            sheetName: entry.sheetName,
            address: entry.address,
            value: entry.value,
            formula: entry.formula,
            depth,
            via,
          });
        }
        if (depth < input.maxDepth) {
          const nextAncestors = new Set(ancestors);
          nextAncestors.add(entryKey);
          walkDependents(entry.sheetName, entry.row, entry.col, depth + 1, nextAncestors);
          if (truncated) return;
        }
      }
    };

    for (const seed of seedCells) {
      const seedKey = `${seed.sheetName.toLowerCase()}!${seed.address}`;
      walkDependents(seed.sheetName, seed.row, seed.col, 1, new Set([seedKey]));
    }
  }

  return {
    targetSheet: input.targetSheet,
    targetAddress: input.targetAddress,
    targetValue: targetCell.value,
    targetFormula: targetCell.formula,
    precedents,
    dependents,
    circularReferences: [...circularSet],
    truncated,
  };
}

function normalizeColorHex(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed.length === 0 || trimmed === "NONE" || trimmed === "AUTOMATIC") return undefined;
  return trimmed;
}

/**
 * Produce a compact cell style record only when a cell carries non-default styling
 * (colored fill, colored font, bold/italic, non-standard font size, explicit alignment, or non-General number format).
 */
export function buildCompactCellStyleEntry(input: {
  readonly address: string;
  readonly fillColor?: string;
  readonly fontColor?: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly fontSize?: number;
  readonly horizontalAlignment?: string;
  readonly numberFormat?: string;
}): ExcelCellStyleEntry | null {
  const fill = normalizeColorHex(input.fillColor);
  const nonDefaultFill = fill && fill !== "#FFFFFF" ? fill : undefined;
  const fontColor = normalizeColorHex(input.fontColor);
  const nonDefaultFontColor = fontColor && fontColor !== "#000000" ? fontColor : undefined;
  const bold = input.bold === true ? true : undefined;
  const italic = input.italic === true ? true : undefined;
  const fontSize =
    typeof input.fontSize === "number" && input.fontSize > 0 && input.fontSize !== 11
      ? input.fontSize
      : undefined;
  const alignment =
    typeof input.horizontalAlignment === "string" &&
    input.horizontalAlignment.trim().length > 0 &&
    input.horizontalAlignment !== "General"
      ? input.horizontalAlignment.trim()
      : undefined;
  const numberFormat =
    typeof input.numberFormat === "string" &&
    input.numberFormat.trim().length > 0 &&
    input.numberFormat !== "General"
      ? input.numberFormat.trim()
      : undefined;

  if (
    !nonDefaultFill &&
    !nonDefaultFontColor &&
    !bold &&
    !italic &&
    fontSize === undefined &&
    !alignment &&
    !numberFormat
  ) {
    return null;
  }

  return {
    address: input.address,
    ...(nonDefaultFill ? { fillColor: nonDefaultFill } : {}),
    ...(nonDefaultFontColor ? { fontColor: nonDefaultFontColor } : {}),
    ...(bold ? { bold } : {}),
    ...(italic ? { italic } : {}),
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...(alignment ? { horizontalAlignment: alignment } : {}),
    ...(numberFormat ? { numberFormat } : {}),
  };
}
