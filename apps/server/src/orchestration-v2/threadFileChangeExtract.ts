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

export function countUnifiedDiffLineStats(diffStr: string): {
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
    return countUnifiedDiffLineStats(payload.diffStr);
  }
  return { additions: 0, deletions: 0 };
}
