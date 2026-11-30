import type { ExcelFormulaAuditFinding, OfficeCellScalar } from "@t3tools/contracts";

export const EXCEL_BULK_OVERWRITE_APPROVAL_THRESHOLD = 25;

const FORMULA_ERROR_TOKENS = new Set([
  "#REF!",
  "#DIV/0!",
  "#VALUE!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#NULL!",
  "#SPILL!",
  "#CALC!",
]);

export interface NormalizedExcelAddress {
  readonly sheetName: string;
  readonly rangeAddress: string;
  readonly fullAddress: string;
}

export function formatSheetPrefix(sheetName: string): string {
  const needsQuotes = /[^A-Za-z0-9_.]/.test(sheetName);
  if (!needsQuotes) return sheetName;
  return `'${sheetName.replace(/'/g, "''")}'`;
}

export function normalizeSheetAndAddress(
  address: string,
  fallbackSheetName: string,
  explicitSheetName?: string,
): NormalizedExcelAddress {
  const trimmed = address.trim();
  const bangIndex = trimmed.lastIndexOf("!");
  if (bangIndex > 0) {
    const rawSheet = trimmed.slice(0, bangIndex).trim();
    const unquotedSheet =
      rawSheet.startsWith("'") && rawSheet.endsWith("'")
        ? rawSheet.slice(1, -1).replace(/''/g, "'")
        : rawSheet;
    const rangeAddress = trimmed.slice(bangIndex + 1).trim();
    const sheetName = explicitSheetName?.trim() || unquotedSheet || fallbackSheetName;
    return {
      sheetName,
      rangeAddress,
      fullAddress: `${formatSheetPrefix(sheetName)}!${rangeAddress}`,
    };
  }
  const sheetName = explicitSheetName?.trim() || fallbackSheetName;
  return {
    sheetName,
    rangeAddress: trimmed,
    fullAddress: `${formatSheetPrefix(sheetName)}!${trimmed}`,
  };
}

export function columnLettersToIndex(letters: string): number | null {
  if (!/^[A-Za-z]{1,3}$/.test(letters)) return null;
  let index = 0;
  for (const ch of letters.toUpperCase()) {
    index = index * 26 + (ch.charCodeAt(0) - 64);
  }
  return index - 1;
}

export function indexToColumnLetters(index: number): string {
  let value = index + 1;
  let out = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    out = String.fromCharCode(65 + remainder) + out;
    value = Math.floor((value - 1) / 26);
  }
  return out;
}

export interface ParsedA1Range {
  readonly startCol: number;
  readonly startRow: number;
  readonly endCol: number;
  readonly endRow: number;
  readonly rows: number;
  readonly columns: number;
  readonly cellCount: number;
}

export function parseA1RangeDimensions(address: string): ParsedA1Range | null {
  const withoutSheet = address.includes("!")
    ? address.slice(address.lastIndexOf("!") + 1)
    : address;
  const cleaned = withoutSheet.replace(/\$/g, "").trim();
  const match = /^([A-Za-z]{1,3})(\d+)(?::([A-Za-z]{1,3})(\d+))?$/.exec(cleaned);
  if (!match) return null;
  const startCol = columnLettersToIndex(match[1]!);
  const startRow = Number(match[2]!) - 1;
  const endCol = match[3] ? columnLettersToIndex(match[3]) : startCol;
  const endRow = match[4] ? Number(match[4]) - 1 : startRow;
  if (
    startCol === null ||
    endCol === null ||
    !Number.isInteger(startRow) ||
    !Number.isInteger(endRow) ||
    startRow < 0 ||
    endRow < 0
  ) {
    return null;
  }
  const minCol = Math.min(startCol, endCol);
  const maxCol = Math.max(startCol, endCol);
  const minRow = Math.min(startRow, endRow);
  const maxRow = Math.max(startRow, endRow);
  const rows = maxRow - minRow + 1;
  const columns = maxCol - minCol + 1;
  return {
    startCol: minCol,
    startRow: minRow,
    endCol: maxCol,
    endRow: maxRow,
    rows,
    columns,
    cellCount: rows * columns,
  };
}

function fnv1aHex(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function normalizeCellValue(value: unknown): OfficeCellScalar {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return String(value);
}

export function normalizeExcelMatrix(
  matrix: ReadonlyArray<ReadonlyArray<unknown>>,
): Array<Array<OfficeCellScalar>> {
  return matrix.map((row) => row.map(normalizeCellValue));
}

export function computeRangeChecksum(input: {
  readonly sheetName: string;
  readonly address: string;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas?: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
}): string {
  const payload = JSON.stringify({
    sheetName: input.sheetName,
    address: input.address,
    values: input.values,
    formulas: input.formulas ?? [],
  });
  return `xl_${fnv1aHex(payload, 0x811c9dc5)}${fnv1aHex(`t3:${payload}`, 0x9e3779b1)}`;
}

export function computeWordSectionChecksum(
  paragraphs: ReadonlyArray<{
    readonly index: number;
    readonly style: string;
    readonly text: string;
  }>,
): string {
  const payload = JSON.stringify(
    paragraphs.map(({ index, style, text }) => ({ index, style, text })),
  );
  return `wd_${fnv1aHex(payload, 0x811c9dc5)}${fnv1aHex(`t3:${payload}`, 0x9e3779b1)}`;
}

export function computeWordTableChecksum(input: {
  readonly tableIndex: number;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}): string {
  const payload = JSON.stringify(input);
  return `wdtbl_${fnv1aHex(payload, 0x811c9dc5)}${fnv1aHex(`t3:${payload}`, 0x9e3779b1)}`;
}

export function computeSlideChecksum(input: {
  readonly slideId: string;
  readonly shapes: ReadonlyArray<{ readonly id: string; readonly text: string | null }>;
  readonly notes: string | null;
}): string {
  const payload = JSON.stringify(input);
  return `ppt_${fnv1aHex(payload, 0x811c9dc5)}${fnv1aHex(`t3:${payload}`, 0x9e3779b1)}`;
}

function isNonEmptyCell(value: OfficeCellScalar | undefined): boolean {
  return value !== null && value !== undefined && value !== "";
}

export function countNonEmptyOverwrites(
  existingValues: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>,
  nextValues: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>,
): number {
  let count = 0;
  for (let r = 0; r < nextValues.length; r += 1) {
    const nextRow = nextValues[r] ?? [];
    const existingRow = existingValues[r] ?? [];
    for (let c = 0; c < nextRow.length; c += 1) {
      const prev = existingRow[c] ?? null;
      const next = nextRow[c] ?? null;
      if (isNonEmptyCell(prev) && prev !== next) {
        count += 1;
      }
    }
  }
  return count;
}

export function shouldRequireWriteApproval(input: {
  readonly existingValues: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly nextValues: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly requiresApproval?: boolean;
  readonly threshold?: number;
}): {
  readonly required: boolean;
  readonly overwrittenCount: number;
  readonly reason?: string;
} {
  const threshold = input.threshold ?? EXCEL_BULK_OVERWRITE_APPROVAL_THRESHOLD;
  const overwrittenCount = countNonEmptyOverwrites(input.existingValues, input.nextValues);
  if (input.requiresApproval) {
    return {
      required: true,
      overwrittenCount,
      reason: "The requested workbook modification requires explicit user approval.",
    };
  }
  if (overwrittenCount > threshold) {
    return {
      required: true,
      overwrittenCount,
      reason: `Overwriting ${overwrittenCount} non-empty cells exceeds the ${threshold}-cell safety threshold.`,
    };
  }
  return { required: false, overwrittenCount };
}

export function auditSheetMatrix(input: {
  readonly startRow: number;
  readonly startCol: number;
  readonly values: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly formulas: ReadonlyArray<ReadonlyArray<OfficeCellScalar>>;
  readonly includeHardcodedInFormulaColumns?: boolean;
}): {
  readonly findings: Array<ExcelFormulaAuditFinding>;
  readonly formulaCount: number;
} {
  const findings: Array<ExcelFormulaAuditFinding> = [];
  const rowCount = input.values.length;
  const colCount = Math.max(0, ...input.values.map((row) => row.length));

  const formulaCountByCol = new Array<number>(colCount).fill(0);
  const numericCountByCol = new Array<number>(colCount).fill(0);
  let formulaCount = 0;

  for (let r = 0; r < rowCount; r += 1) {
    const valueRow = input.values[r] ?? [];
    const formulaRow = input.formulas[r] ?? [];
    for (let c = 0; c < colCount; c += 1) {
      const value = valueRow[c] ?? null;
      const formula = formulaRow[c] ?? null;
      const cellRef = `${indexToColumnLetters(input.startCol + c)}${input.startRow + r + 1}`;
      if (typeof value === "string" && FORMULA_ERROR_TOKENS.has(value.trim().toUpperCase())) {
        findings.push({
          address: cellRef,
          kind: "error_value",
          value,
          formula,
          detail: `Cell evaluates to ${value.trim().toUpperCase()}`,
        });
      }
      if (typeof formula === "string" && formula.startsWith("=")) {
        formulaCount += 1;
        formulaCountByCol[c] = (formulaCountByCol[c] ?? 0) + 1;
      } else if (typeof value === "number") {
        numericCountByCol[c] = (numericCountByCol[c] ?? 0) + 1;
      }
    }
  }

  if (input.includeHardcodedInFormulaColumns !== false) {
    for (let c = 0; c < colCount; c += 1) {
      const fCount = formulaCountByCol[c] ?? 0;
      const nCount = numericCountByCol[c] ?? 0;
      const total = fCount + nCount;
      if (fCount < 2 || nCount === 0 || fCount / total < 0.6) {
        continue;
      }
      for (let r = 0; r < rowCount; r += 1) {
        const value = input.values[r]?.[c] ?? null;
        const formula = input.formulas[r]?.[c] ?? null;
        if (
          typeof value === "number" &&
          !(typeof formula === "string" && formula.startsWith("="))
        ) {
          const cellRef = `${indexToColumnLetters(input.startCol + c)}${input.startRow + r + 1}`;
          findings.push({
            address: cellRef,
            kind: "hardcoded_in_formula_column",
            value,
            formula,
            detail: `Hardcoded value ${value} in a column where ${fCount}/${total} numeric cells use formulas.`,
          });
        }
      }
    }
  }

  return { findings, formulaCount };
}
