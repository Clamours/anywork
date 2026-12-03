export interface TextDiffStats {
  readonly additions: number;
  readonly deletions: number;
}

interface SplitLines {
  readonly lines: ReadonlyArray<string>;
  readonly hasTrailingNewline: boolean;
}

type DiffOp =
  | { readonly kind: "equal"; readonly line: string }
  | { readonly kind: "delete"; readonly line: string }
  | { readonly kind: "insert"; readonly line: string };

const MAX_MYERS_DISTANCE = 1_500;
const MAX_MYERS_TOTAL_LINES = 20_000;

function splitLines(text: string): SplitLines {
  if (text.length === 0) {
    return { lines: [], hasTrailingNewline: false };
  }
  const normalized = text.replaceAll("\r\n", "\n");
  const hasTrailingNewline = normalized.endsWith("\n");
  const body = hasTrailingNewline ? normalized.slice(0, -1) : normalized;
  return {
    lines: body.length === 0 && hasTrailingNewline ? [""] : body.split("\n"),
    hasTrailingNewline,
  };
}

function myersDiff(oldLines: ReadonlyArray<string>, newLines: ReadonlyArray<string>): DiffOp[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return newLines.map((line) => ({ kind: "insert", line }));
  if (m === 0) return oldLines.map((line) => ({ kind: "delete", line }));

  const maxD = Math.min(n + m, MAX_MYERS_DISTANCE);
  if (n + m > MAX_MYERS_TOTAL_LINES) {
    return [
      ...oldLines.map((line): DiffOp => ({ kind: "delete", line })),
      ...newLines.map((line): DiffOp => ({ kind: "insert", line })),
    ];
  }

  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Array<Int32Array> = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && oldLines[x] === newLines[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) {
    return [
      ...oldLines.map((line): DiffOp => ({ kind: "delete", line })),
      ...newLines.map((line): DiffOp => ({ kind: "insert", line })),
    ];
  }

  const reversed: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d]!;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prevV[offset + k - 1]! < prevV[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = prevV[offset + prevK]!;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      reversed.push({ kind: "equal", line: oldLines[x - 1]! });
      x -= 1;
      y -= 1;
    }

    if (x === prevX) {
      reversed.push({ kind: "insert", line: newLines[y - 1]! });
      y -= 1;
    } else {
      reversed.push({ kind: "delete", line: oldLines[x - 1]! });
      x -= 1;
    }
  }

  while (x > 0 && y > 0) {
    reversed.push({ kind: "equal", line: oldLines[x - 1]! });
    x -= 1;
    y -= 1;
  }

  reversed.reverse();
  return reversed;
}

function diffLineOperations(
  oldLines: ReadonlyArray<string>,
  newLines: ReadonlyArray<string>,
): DiffOp[] {
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "equal", line: oldLines[i]! });
  }
  const middle = myersDiff(
    oldLines.slice(prefix, oldLines.length - suffix),
    newLines.slice(prefix, newLines.length - suffix),
  );
  for (const op of middle) {
    ops.push(op);
  }
  for (let i = oldLines.length - suffix; i < oldLines.length; i += 1) {
    ops.push({ kind: "equal", line: oldLines[i]! });
  }
  return ops;
}

/**
 * Counts added and deleted lines between two text snapshots using Myers line diffing
 * with common prefix/suffix trimming and bounded worst-case fallback.
 */
export function diffLineStats(oldText: string, newText: string): TextDiffStats {
  if (oldText === newText) {
    return { additions: 0, deletions: 0 };
  }
  const before = splitLines(oldText);
  const after = splitLines(newText);
  if (before.lines.length === 0) {
    return { additions: after.lines.length, deletions: 0 };
  }
  if (after.lines.length === 0) {
    return { additions: 0, deletions: before.lines.length };
  }
  const ops = diffLineOperations(before.lines, after.lines);
  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op.kind === "insert") additions += 1;
    else if (op.kind === "delete") deletions += 1;
  }
  return { additions, deletions };
}

function formatHunkRange(start: number, count: number): string {
  return count === 1 ? `${start}` : `${start},${count}`;
}

export interface BuildUnifiedDiffPatchInput {
  readonly oldPath: string;
  readonly newPath: string;
  readonly oldText?: string;
  readonly newText?: string;
  readonly operation?: string;
  readonly contextLines?: number;
}

/**
 * Synthesizes a valid git-style unified diff patch from before/after text snapshots.
 * Returns `undefined` when there is no renderable line diff (identical text or empty file).
 */
export function buildUnifiedDiffPatch(input: BuildUnifiedDiffPatchInput): string | undefined {
  const contextLines = Math.max(0, Math.trunc(input.contextLines ?? 3));
  const isAdd =
    input.operation === "add" || (input.oldText === undefined && input.newText !== undefined);
  const isDelete =
    input.operation === "delete" || (input.newText === undefined && input.oldText !== undefined);

  const beforeText = isAdd ? "" : (input.oldText ?? "");
  const afterText = isDelete ? "" : (input.newText ?? "");
  if (beforeText === afterText && !isAdd && !isDelete) {
    return undefined;
  }

  const before = splitLines(beforeText);
  const after = splitLines(afterText);
  if (before.lines.length === 0 && after.lines.length === 0) {
    return undefined;
  }

  const headerOld = isAdd ? "/dev/null" : JSON.stringify(`a/${input.oldPath}`);
  const headerNew = isDelete ? "/dev/null" : JSON.stringify(`b/${input.newPath}`);
  const header = `diff --git ${JSON.stringify(`a/${input.oldPath}`)} ${JSON.stringify(`b/${input.newPath}`)}\n--- ${headerOld}\n+++ ${headerNew}\n`;

  if (before.lines.length === 0) {
    const body = after.lines.map((line) => `+${line}`).join("\n");
    const noNewline = after.hasTrailingNewline ? "" : "\n\\ No newline at end of file";
    return `${header}@@ -0,0 +${formatHunkRange(1, after.lines.length)} @@\n${body}${noNewline}\n`;
  }

  if (after.lines.length === 0) {
    const body = before.lines.map((line) => `-${line}`).join("\n");
    const noNewline = before.hasTrailingNewline ? "" : "\n\\ No newline at end of file";
    return `${header}@@ -${formatHunkRange(1, before.lines.length)} +0,0 @@\n${body}${noNewline}\n`;
  }

  const ops = diffLineOperations(before.lines, after.lines);

  // Track 1-based line numbers for each operation.
  const entries: Array<{
    readonly op: DiffOp;
    readonly oldLine: number;
    readonly newLine: number;
  }> = [];
  let oldCursor = 1;
  let newCursor = 1;
  for (const op of ops) {
    entries.push({ op, oldLine: oldCursor, newLine: newCursor });
    if (op.kind === "equal") {
      oldCursor += 1;
      newCursor += 1;
    } else if (op.kind === "delete") {
      oldCursor += 1;
    } else {
      newCursor += 1;
    }
  }

  const changeIndices: number[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (entries[i]!.op.kind !== "equal") {
      changeIndices.push(i);
    }
  }

  // If line contents are identical, check whether only trailing newline differs.
  if (changeIndices.length === 0) {
    if (before.hasTrailingNewline === after.hasTrailingNewline) {
      return undefined;
    }
    const lastOld = before.lines[before.lines.length - 1]!;
    const lastIdx = before.lines.length;
    const startIdx = Math.max(1, lastIdx - contextLines);
    const lines: string[] = [];
    for (let i = startIdx; i < lastIdx; i += 1) {
      lines.push(` ${before.lines[i - 1]!}`);
    }
    lines.push(`-${lastOld}`);
    if (!before.hasTrailingNewline) lines.push("\\ No newline at end of file");
    lines.push(`+${lastOld}`);
    if (!after.hasTrailingNewline) lines.push("\\ No newline at end of file");
    const count = lastIdx - startIdx + 1;
    return `${header}@@ -${formatHunkRange(startIdx, count)} +${formatHunkRange(startIdx, count)} @@\n${lines.join("\n")}\n`;
  }

  // Group change indices into hunks separated by more than 2 * contextLines equal lines.
  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const hunkStart = Math.max(0, idx - contextLines);
    const hunkEnd = Math.min(entries.length - 1, idx + contextLines);
    const prev = hunks[hunks.length - 1];
    if (prev && hunkStart <= prev.end + 1) {
      prev.end = Math.max(prev.end, hunkEnd);
    } else {
      hunks.push({ start: hunkStart, end: hunkEnd });
    }
  }

  const renderedHunks: string[] = [];
  for (const hunk of hunks) {
    const slice = entries.slice(hunk.start, hunk.end + 1);
    let oldCount = 0;
    let newCount = 0;
    const lines: string[] = [];
    for (const item of slice) {
      const { op } = item;
      if (op.kind === "equal") {
        oldCount += 1;
        newCount += 1;
        lines.push(` ${op.line}`);
        if (
          item.oldLine === before.lines.length &&
          item.newLine === after.lines.length &&
          !before.hasTrailingNewline &&
          !after.hasTrailingNewline
        ) {
          lines.push("\\ No newline at end of file");
        }
      } else if (op.kind === "delete") {
        oldCount += 1;
        lines.push(`-${op.line}`);
        if (item.oldLine === before.lines.length && !before.hasTrailingNewline) {
          lines.push("\\ No newline at end of file");
        }
      } else {
        newCount += 1;
        lines.push(`+${op.line}`);
        if (item.newLine === after.lines.length && !after.hasTrailingNewline) {
          lines.push("\\ No newline at end of file");
        }
      }
    }
    const first = slice[0]!;
    const oldStart = oldCount === 0 ? Math.max(0, first.oldLine - 1) : first.oldLine;
    const newStart = newCount === 0 ? Math.max(0, first.newLine - 1) : first.newLine;
    renderedHunks.push(
      `@@ -${formatHunkRange(oldStart, oldCount)} +${formatHunkRange(newStart, newCount)} @@\n${lines.join("\n")}`,
    );
  }

  return `${header}${renderedHunks.join("\n")}\n`;
}
