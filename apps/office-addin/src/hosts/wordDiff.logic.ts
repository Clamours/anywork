import type { WordEditDiffMode } from "@t3tools/contracts";

export interface WordDiffToken {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface WordDiffHunk {
  readonly start: number;
  readonly end: number;
  readonly deleteText: string;
  readonly insertText: string;
}

export type SurgicalRangeOp =
  | {
      readonly kind: "insert_edge";
      readonly edge: "Start" | "End";
      readonly insertText: string;
      readonly sortOffset: number;
    }
  | {
      readonly kind: "insert_relative";
      readonly position: "Before" | "After";
      readonly searchNeedle: string;
      readonly occurrenceIndex: number;
      readonly expectedTotalOccurrences: number;
      readonly insertText: string;
      readonly sortOffset: number;
    }
  | {
      readonly kind: "delete_range";
      readonly searchNeedle: string;
      readonly occurrenceIndex: number;
      readonly expectedTotalOccurrences: number;
      readonly sortOffset: number;
    }
  | {
      readonly kind: "replace_range";
      readonly searchNeedle: string;
      readonly occurrenceIndex: number;
      readonly expectedTotalOccurrences: number;
      readonly insertText: string;
      readonly sortOffset: number;
    };

export type SurgicalEditPlan =
  | { readonly kind: "noop" }
  | { readonly kind: "surgical"; readonly ops: ReadonlyArray<SurgicalRangeOp> }
  | { readonly kind: "fallback"; readonly reason: string };

const MAX_MYERS_EDIT_DISTANCE = 256;
const MAX_WORD_SEARCH_NEEDLE_CHARS = 200;
const MAX_ANCHOR_CANDIDATE_CHARS = 36;
const TOKEN_REGEX = /[A-Za-z0-9_\u00C0-\u024F\u0400-\u04FF]+|[ \t]+|[\s\S]/g;

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function tokenizeForWordDiff(text: string): Array<WordDiffToken> {
  const tokens: Array<WordDiffToken> = [];
  if (text.length === 0) return tokens;
  TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_REGEX.exec(text)) !== null) {
    const tokenText = match[0]!;
    tokens.push({
      text: tokenText,
      start: match.index,
      end: match.index + tokenText.length,
    });
  }
  return tokens;
}

type DiffStep =
  | { readonly kind: "equal"; readonly oldIndex: number; readonly newIndex: number }
  | { readonly kind: "delete"; readonly oldIndex: number }
  | { readonly kind: "insert"; readonly newIndex: number };

/**
 * Myers O(ND) shortest edit script over token slices, returning null when the edit
 * distance exceeds `maxD` (which indicates a wholesale rewrite rather than a surgical edit).
 */
function myersDiffTokens(
  oldSlice: ReadonlyArray<WordDiffToken>,
  newSlice: ReadonlyArray<WordDiffToken>,
  maxD: number,
): Array<DiffStep> | null {
  const n = oldSlice.length;
  const m = newSlice.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return newSlice.map((_t, idx) => ({ kind: "insert", newIndex: idx }));
  }
  if (m === 0) {
    return oldSlice.map((_t, idx) => ({ kind: "delete", oldIndex: idx }));
  }

  const limit = Math.min(maxD, n + m);
  const offset = limit;
  const size = 2 * limit + 1;
  const v = new Int32Array(size);
  const trace: Array<Int32Array> = [];

  let foundD = -1;
  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && oldSlice[x]!.text === newSlice[y]!.text) {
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

  if (foundD === -1) return null;

  const steps: Array<DiffStep> = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d -= 1) {
    const prev = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prev[offset + k - 1]! < prev[offset + k + 1]!)) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[offset + prevK]!;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      steps.push({ kind: "equal", oldIndex: x, newIndex: y });
    }
    if (x === prevX) {
      y -= 1;
      steps.push({ kind: "insert", newIndex: y });
    } else {
      x -= 1;
      steps.push({ kind: "delete", oldIndex: x });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    steps.push({ kind: "equal", oldIndex: x, newIndex: y });
  }

  steps.reverse();
  return steps;
}

export function buildWordDiffHunks(
  oldText: string,
  newText: string,
): { readonly hunks: Array<WordDiffHunk>; readonly unchangedChars: number } | null {
  if (oldText === newText) {
    return { hunks: [], unchangedChars: oldText.length };
  }
  const oldTokens = tokenizeForWordDiff(oldText);
  const newTokens = tokenizeForWordDiff(newText);

  let prefix = 0;
  const minLen = Math.min(oldTokens.length, newTokens.length);
  while (prefix < minLen && oldTokens[prefix]!.text === newTokens[prefix]!.text) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldTokens[oldTokens.length - 1 - suffix]!.text ===
      newTokens[newTokens.length - 1 - suffix]!.text
  ) {
    suffix += 1;
  }

  const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
  const newMid = newTokens.slice(prefix, newTokens.length - suffix);
  const midSteps = myersDiffTokens(oldMid, newMid, MAX_MYERS_EDIT_DISTANCE);
  if (midSteps === null) return null;

  let unchangedChars = 0;
  for (let i = 0; i < prefix; i += 1) {
    unchangedChars += oldTokens[i]!.text.length;
  }
  for (let i = oldTokens.length - suffix; i < oldTokens.length; i += 1) {
    unchangedChars += oldTokens[i]!.text.length;
  }

  const rawHunks: Array<WordDiffHunk> = [];
  let cursorOld = prefix;
  let pendingStart: number | null = null;
  let pendingEnd: number | null = null;
  let pendingDelete = "";
  let pendingInsert = "";

  const flushPending = () => {
    if (pendingStart !== null && pendingEnd !== null) {
      if (pendingDelete.length > 0 || pendingInsert.length > 0) {
        rawHunks.push({
          start: pendingStart,
          end: pendingEnd,
          deleteText: pendingDelete,
          insertText: pendingInsert,
        });
      }
      pendingStart = null;
      pendingEnd = null;
      pendingDelete = "";
      pendingInsert = "";
    }
  };

  for (const step of midSteps) {
    if (step.kind === "equal") {
      flushPending();
      const tok = oldTokens[prefix + step.oldIndex]!;
      unchangedChars += tok.text.length;
      cursorOld = prefix + step.oldIndex + 1;
      continue;
    }

    if (step.kind === "delete") {
      const tok = oldTokens[prefix + step.oldIndex]!;
      if (pendingStart === null) {
        pendingStart = tok.start;
      }
      pendingEnd = tok.end;
      pendingDelete += tok.text;
      cursorOld = prefix + step.oldIndex + 1;
      continue;
    }

    // insert
    const newTok = newTokens[prefix + step.newIndex]!;
    if (pendingStart === null) {
      const charPos = cursorOld < oldTokens.length ? oldTokens[cursorOld]!.start : oldText.length;
      pendingStart = charPos;
      pendingEnd = charPos;
    }
    pendingInsert += newTok.text;
  }
  flushPending();

  // Merge adjacent replacement/deletion hunks bridged solely by whitespace so consecutive
  // rewritten words form one clean redline (e.g. "big red" -> "small blue") and produce
  // stronger search anchors.
  const merged: Array<WordDiffHunk> = [];
  for (const hunk of rawHunks) {
    const prev = merged[merged.length - 1];
    if (prev && prev.deleteText.length > 0 && hunk.deleteText.length > 0) {
      const gap = oldText.slice(prev.end, hunk.start);
      if (gap.length > 0 && /^[ \t]+$/.test(gap)) {
        unchangedChars = Math.max(0, unchangedChars - gap.length);
        merged[merged.length - 1] = {
          start: prev.start,
          end: hunk.end,
          deleteText: `${prev.deleteText}${gap}${hunk.deleteText}`,
          insertText: `${prev.insertText}${gap}${hunk.insertText}`,
        };
        continue;
      }
    }
    merged.push(hunk);
  }

  return { hunks: merged, unchangedChars };
}

function findNonOverlappingOccurrence(
  haystack: string,
  needle: string,
  targetStart: number,
): { readonly occurrenceIndex: number; readonly totalOccurrences: number } | null {
  if (needle.length === 0 || needle.length > MAX_WORD_SEARCH_NEEDLE_CHARS) return null;
  let pos = 0;
  let totalOccurrences = 0;
  let occurrenceIndex = -1;
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos);
    if (found === -1) break;
    if (found === targetStart) {
      occurrenceIndex = totalOccurrences;
    }
    totalOccurrences += 1;
    pos = found + needle.length;
  }
  if (occurrenceIndex === -1 || totalOccurrences === 0) return null;
  return { occurrenceIndex, totalOccurrences };
}

function chooseInsertionAnchor(
  oldText: string,
  insertOffset: number,
  leftBound: number,
  rightBound: number,
): {
  readonly position: "Before" | "After";
  readonly searchNeedle: string;
  readonly occurrenceIndex: number;
  readonly expectedTotalOccurrences: number;
} | null {
  const trySpan = (
    spanStart: number,
    spanEnd: number,
    position: "Before" | "After",
  ): {
    readonly position: "Before" | "After";
    readonly searchNeedle: string;
    readonly occurrenceIndex: number;
    readonly expectedTotalOccurrences: number;
  } | null => {
    const raw = oldText.slice(spanStart, spanEnd);
    if (raw.trim().length === 0) return null;
    const found = findNonOverlappingOccurrence(oldText, raw, spanStart);
    if (!found) return null;
    return {
      position,
      searchNeedle: raw,
      occurrenceIndex: found.occurrenceIndex,
      expectedTotalOccurrences: found.totalOccurrences,
    };
  };

  let bestFallback: {
    readonly position: "Before" | "After";
    readonly searchNeedle: string;
    readonly occurrenceIndex: number;
    readonly expectedTotalOccurrences: number;
  } | null = null;

  // Prefer anchoring "Before" the unchanged text immediately to the right of insertOffset,
  // expanding up to MAX_ANCHOR_CANDIDATE_CHARS until we find a unique match (total === 1).
  const rightAvailable = Math.min(rightBound - insertOffset, MAX_ANCHOR_CANDIDATE_CHARS);
  if (rightAvailable > 0) {
    const rightTokens = tokenizeForWordDiff(
      oldText.slice(insertOffset, insertOffset + rightAvailable),
    );
    let endOffset = insertOffset;
    for (const tok of rightTokens) {
      endOffset = insertOffset + tok.end;
      const candidate = trySpan(insertOffset, endOffset, "Before");
      if (!candidate) continue;
      if (candidate.expectedTotalOccurrences === 1) return candidate;
      if (
        !bestFallback ||
        candidate.expectedTotalOccurrences < bestFallback.expectedTotalOccurrences
      ) {
        bestFallback = candidate;
      }
    }
  }

  // Also try anchoring "After" the unchanged text immediately to the left of insertOffset.
  const leftAvailable = Math.min(insertOffset - leftBound, MAX_ANCHOR_CANDIDATE_CHARS);
  if (leftAvailable > 0) {
    const leftSliceStart = insertOffset - leftAvailable;
    const leftTokens = tokenizeForWordDiff(oldText.slice(leftSliceStart, insertOffset));
    for (let idx = leftTokens.length - 1; idx >= 0; idx -= 1) {
      const startOffset = leftSliceStart + leftTokens[idx]!.start;
      const candidate = trySpan(startOffset, insertOffset, "After");
      if (!candidate) continue;
      if (candidate.expectedTotalOccurrences === 1) return candidate;
      if (
        !bestFallback ||
        candidate.expectedTotalOccurrences < bestFallback.expectedTotalOccurrences
      ) {
        bestFallback = candidate;
      }
    }
  }

  return bestFallback;
}

export function planSurgicalRangeEdits(
  oldText: string,
  newText: string,
  diffMode: WordEditDiffMode = "auto",
): SurgicalEditPlan {
  if (oldText === newText) {
    return { kind: "noop" };
  }
  if (diffMode === "replace") {
    return { kind: "fallback", reason: "explicit_replace" };
  }
  if (oldText.length === 0 || newText.length === 0) {
    return { kind: "fallback", reason: "empty_endpoint" };
  }
  if (hasControlChars(oldText) || hasControlChars(newText)) {
    return { kind: "fallback", reason: "multiline_or_control_chars" };
  }

  const diff = buildWordDiffHunks(oldText, newText);
  if (diff === null) {
    return { kind: "fallback", reason: "edit_distance_exceeded" };
  }
  if (diff.hunks.length === 0) {
    return { kind: "noop" };
  }

  const minSimilarity = diffMode === "surgical" ? 0.15 : 0.35;
  const maxHunks = diffMode === "surgical" ? 24 : 12;
  const minUnchangedChars = diffMode === "surgical" ? 2 : 3;
  const similarity = diff.unchangedChars / Math.max(oldText.length, newText.length);

  if (
    diff.hunks.length > maxHunks ||
    diff.unchangedChars < minUnchangedChars ||
    similarity < minSimilarity
  ) {
    return { kind: "fallback", reason: "low_similarity_or_fragmented" };
  }

  const ops: Array<SurgicalRangeOp> = [];
  for (let i = 0; i < diff.hunks.length; i += 1) {
    const hunk = diff.hunks[i]!;
    if (hunk.deleteText.length === 0) {
      // Pure insertion
      if (hunk.start === 0) {
        ops.push({
          kind: "insert_edge",
          edge: "Start",
          insertText: hunk.insertText,
          sortOffset: 0,
        });
        continue;
      }
      if (hunk.start === oldText.length) {
        ops.push({
          kind: "insert_edge",
          edge: "End",
          insertText: hunk.insertText,
          sortOffset: oldText.length,
        });
        continue;
      }
      const prevEnd = i > 0 ? diff.hunks[i - 1]!.end : 0;
      const nextStart = i + 1 < diff.hunks.length ? diff.hunks[i + 1]!.start : oldText.length;
      const anchor = chooseInsertionAnchor(oldText, hunk.start, prevEnd, nextStart);
      if (!anchor) {
        return { kind: "fallback", reason: "no_insertion_anchor" };
      }
      ops.push({
        kind: "insert_relative",
        position: anchor.position,
        searchNeedle: anchor.searchNeedle,
        occurrenceIndex: anchor.occurrenceIndex,
        expectedTotalOccurrences: anchor.expectedTotalOccurrences,
        insertText: hunk.insertText,
        sortOffset: hunk.start,
      });
      continue;
    }

    const located = findNonOverlappingOccurrence(oldText, hunk.deleteText, hunk.start);
    if (!located) {
      return { kind: "fallback", reason: "unlocatable_delete_span" };
    }

    if (hunk.insertText.length === 0) {
      ops.push({
        kind: "delete_range",
        searchNeedle: hunk.deleteText,
        occurrenceIndex: located.occurrenceIndex,
        expectedTotalOccurrences: located.totalOccurrences,
        sortOffset: hunk.start,
      });
    } else {
      ops.push({
        kind: "replace_range",
        searchNeedle: hunk.deleteText,
        occurrenceIndex: located.occurrenceIndex,
        expectedTotalOccurrences: located.totalOccurrences,
        insertText: hunk.insertText,
        sortOffset: hunk.start,
      });
    }
  }

  // Apply right-to-left (highest character offset first) so earlier ranges keep exact positions.
  ops.sort((a, b) => b.sortOffset - a.sortOffset);
  return { kind: "surgical", ops };
}
