import { diffLineStats } from "@t3tools/shared/textDiff";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function isRetainedFileChangeStatus(status: string): boolean {
  return status === "completed" || status === "interrupted";
}

export function extractFileChangePaths(
  payload: Record<string, unknown> | undefined,
): ReadonlyArray<string> {
  if (!payload) return [];
  const paths: Array<string> = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length > 0 && !paths.includes(trimmed)) {
      paths.push(trimmed);
    }
  };
  push(payload.fileName);
  if (Array.isArray(payload.changes)) {
    for (const change of payload.changes) {
      const rec = asRecord(change);
      if (rec?.operation === "delete") continue;
      push(rec?.path);
    }
  }
  return paths;
}

function isUnifiedDiffLike(diffStr: string): boolean {
  const trimmed = diffStr.trimStart();
  return (
    trimmed.startsWith("diff --git ") ||
    trimmed.startsWith("--- ") ||
    trimmed.startsWith("@@ ") ||
    /\n@@ -\d/.test(diffStr)
  );
}

function countRawLines(text: string): number {
  if (text.length === 0) return 0;
  const normalized = text.replaceAll("\r\n", "\n");
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  if (body.length === 0) return normalized.endsWith("\n") ? 1 : 0;
  return body.split("\n").length;
}

function countUnifiedDiffLineStats(diffStr: string): {
  readonly additions: number;
  readonly deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  let start = 0;
  const len = diffStr.length;
  while (start < len) {
    let end = diffStr.indexOf("\n", start);
    if (end === -1) end = len;
    const first = diffStr.charCodeAt(start);
    if (first === 43 /* + */) {
      if (!(end - start >= 3 && diffStr.startsWith("+++", start))) {
        additions += 1;
      }
    } else if (first === 45 /* - */) {
      if (!(end - start >= 3 && diffStr.startsWith("---", start))) {
        deletions += 1;
      }
    }
    start = end + 1;
  }
  return { additions, deletions };
}

function stripDiffPathDecorations(raw: string): string | null {
  let value = raw.trim();
  if (!value || value === "/dev/null") return null;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") value = parsed;
    } catch {
      value = value.slice(1, -1);
    }
  }
  const tabIndex = value.indexOf("\t");
  if (tabIndex !== -1) value = value.slice(0, tabIndex).trim();
  if (value.startsWith("a/") || value.startsWith("b/")) {
    value = value.slice(2);
  }
  return value.replaceAll("\\", "/").replace(/^\/+/, "") || null;
}

function parsePerFileUnifiedDiffStats(diffStr: string): ReadonlyArray<{
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}> {
  const lines = diffStr.replaceAll("\r\n", "\n").split("\n");
  const sections: Array<{ path: string | null; additions: number; deletions: number }> = [];
  let current: { path: string | null; additions: number; deletions: number } | null = null;
  let inHeader = false;

  const startSection = (path: string | null) => {
    const next = { path, additions: 0, deletions: 0 };
    sections.push(next);
    inHeader = true;
    return next;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git ("a\/(?:[^"\\]|\\.)*"|a\/.+?) ("b\/(?:[^"\\]|\\.)*"|b\/.+?)$/.exec(
        line,
      );
      const nextPath = match
        ? (stripDiffPathDecorations(match[2]!) ?? stripDiffPathDecorations(match[1]!))
        : null;
      current = startSection(nextPath);
      continue;
    }
    if (line.startsWith("--- ") && (!current || !inHeader)) {
      current = startSection(stripDiffPathDecorations(line.slice(4)));
      continue;
    }
    if (line.startsWith("+++ ") && current && inHeader) {
      const candidate = stripDiffPathDecorations(line.slice(4));
      if (candidate) current.path = candidate;
      continue;
    }
    if (line.startsWith("@@ ")) {
      if (!current) current = startSection(null);
      inHeader = false;
      continue;
    }
    if (!current || inHeader) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      current.additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      current.deletions += 1;
    }
  }

  return sections.filter(
    (section): section is { path: string; additions: number; deletions: number } =>
      section.path !== null,
  );
}

function normalizeMatchPath(rawPath: string): string {
  return rawPath.trim().replaceAll("\\", "/").replace(/^\/+/, "");
}

function pathsReferToSameFile(left: string, right: string): boolean {
  const a = normalizeMatchPath(left);
  const b = normalizeMatchPath(right);
  if (!a || !b) return false;
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

export function extractFileChangeDiffStats(payload: Record<string, unknown> | undefined): {
  readonly additions: number;
  readonly deletions: number;
} {
  if (!payload) return { additions: 0, deletions: 0 };
  const hasExplicitAdditions =
    typeof payload.additions === "number" && Number.isFinite(payload.additions);
  const hasExplicitDeletions =
    typeof payload.deletions === "number" && Number.isFinite(payload.deletions);
  if (hasExplicitAdditions || hasExplicitDeletions) {
    return {
      additions: hasExplicitAdditions ? Math.max(0, Math.trunc(payload.additions as number)) : 0,
      deletions: hasExplicitDeletions ? Math.max(0, Math.trunc(payload.deletions as number)) : 0,
    };
  }
  if (typeof payload.diffStr === "string" && payload.diffStr.length > 0) {
    if (isUnifiedDiffLike(payload.diffStr)) {
      return countUnifiedDiffLineStats(payload.diffStr);
    }
    const firstChange = Array.isArray(payload.changes) ? asRecord(payload.changes[0]) : undefined;
    if (firstChange?.operation === "add") {
      return { additions: countRawLines(payload.diffStr), deletions: 0 };
    }
    if (firstChange?.operation === "delete") {
      return { additions: 0, deletions: countRawLines(payload.diffStr) };
    }
    return countUnifiedDiffLineStats(payload.diffStr);
  }
  const hasOld = typeof payload.oldStr === "string";
  const hasNew = typeof payload.newStr === "string";
  if (hasOld || hasNew) {
    return diffLineStats(
      hasOld ? (payload.oldStr as string) : "",
      hasNew ? (payload.newStr as string) : "",
    );
  }
  return { additions: 0, deletions: 0 };
}

export interface ExtractedFileChangeEntry {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export function extractFileChangeEntries(
  payload: Record<string, unknown> | undefined,
): ReadonlyArray<ExtractedFileChangeEntry> {
  const paths = extractFileChangePaths(payload);
  if (paths.length === 0) return [];
  if (paths.length === 1) {
    const stats = extractFileChangeDiffStats(payload);
    return [{ path: paths[0]!, additions: stats.additions, deletions: stats.deletions }];
  }
  const sections =
    typeof payload?.diffStr === "string" &&
    payload.diffStr.length > 0 &&
    isUnifiedDiffLike(payload.diffStr)
      ? parsePerFileUnifiedDiffStats(payload.diffStr)
      : [];
  return paths.map((rawPath) => {
    let additions = 0;
    let deletions = 0;
    for (const section of sections) {
      if (pathsReferToSameFile(rawPath, section.path)) {
        additions += section.additions;
        deletions += section.deletions;
      }
    }
    return { path: rawPath, additions, deletions };
  });
}
