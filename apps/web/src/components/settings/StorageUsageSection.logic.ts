import type {
  EnvironmentId,
  StorageCleanAction,
  StorageUsageCategory,
  StorageUsageCategoryId,
  StorageUsageSnapshot,
} from "@t3tools/contracts";

const STORAGE_CATEGORY_ORDER: ReadonlyArray<StorageUsageCategoryId> = [
  "obsolete-tools",
  "worktrees",
  "tools-and-runtimes",
  "chat-data",
  "caches",
  "artifacts-and-logs",
  "other",
];

export const STORAGE_CATEGORY_COLOR_CLASS: Readonly<Record<StorageUsageCategoryId, string>> = {
  "obsolete-tools": "bg-warning",
  worktrees: "bg-primary",
  "tools-and-runtimes": "bg-info",
  "chat-data": "bg-success",
  caches: "bg-foreground/45",
  "artifacts-and-logs": "bg-muted-foreground/55",
  other: "bg-muted-foreground/25",
};

export interface StorageUsageBarSegment {
  readonly id: StorageUsageCategoryId;
  readonly bytes: number;
  readonly exactPercent: number;
  readonly widthPercent: number;
  readonly colorClass: string;
}

const MIN_VISIBLE_SEGMENT_PERCENT = 1.5;

/**
 * Computes normalized segment widths for a stacked storage bar.
 * Tiny non-zero categories stay legible at `MIN_VISIBLE_SEGMENT_PERCENT` while the
 * segments sum to 100% so the bar never overflows its container.
 */
export function buildStorageUsageBarSegments(
  categories: ReadonlyArray<StorageUsageCategory>,
  totalBytes: number,
): ReadonlyArray<StorageUsageBarSegment> {
  if (totalBytes <= 0) return [];
  const order = new Map(STORAGE_CATEGORY_ORDER.map((id, index) => [id, index] as const));
  const nonZero = categories
    .filter((category) => category.bytes > 0)
    .toSorted((left, right) => (order.get(left.id) ?? 99) - (order.get(right.id) ?? 99));
  if (nonZero.length === 0) return [];

  const raw = nonZero.map((category) => {
    const exactPercent = (category.bytes / totalBytes) * 100;
    return {
      id: category.id,
      bytes: category.bytes,
      exactPercent,
      floored: Math.max(exactPercent, MIN_VISIBLE_SEGMENT_PERCENT),
      colorClass: STORAGE_CATEGORY_COLOR_CLASS[category.id],
    };
  });
  const totalFloored = raw.reduce((sum, entry) => sum + entry.floored, 0);
  return raw.map((entry) => ({
    id: entry.id,
    bytes: entry.bytes,
    exactPercent: entry.exactPercent,
    widthPercent: (entry.floored / totalFloored) * 100,
    colorClass: entry.colorClass,
  }));
}

export function sortStorageUsageCategories(
  categories: ReadonlyArray<StorageUsageCategory>,
): ReadonlyArray<StorageUsageCategory> {
  const order = new Map(STORAGE_CATEGORY_ORDER.map((id, index) => [id, index] as const));
  return categories.toSorted(
    (left, right) => (order.get(left.id) ?? 99) - (order.get(right.id) ?? 99),
  );
}

export function selectNewestStorageSnapshot(
  environmentId: EnvironmentId | null,
  queried: StorageUsageSnapshot | null,
  override: {
    readonly environmentId: EnvironmentId;
    readonly snapshot: StorageUsageSnapshot;
  } | null,
): StorageUsageSnapshot | null {
  if (environmentId === null) return null;
  const matchingOverride = override?.environmentId === environmentId ? override.snapshot : null;
  if (matchingOverride === null) return queried;
  if (queried === null) return matchingOverride;
  return Date.parse(matchingOverride.scannedAt) >= Date.parse(queried.scannedAt)
    ? matchingOverride
    : queried;
}

export function requiresCleanConfirmation(action: StorageCleanAction): boolean {
  return (
    action.kind === "clear-browser-artifacts" ||
    action.kind === "clear-computer-artifacts" ||
    action.kind === "remove-worktree"
  );
}
