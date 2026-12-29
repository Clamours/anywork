import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const NonNegativeBytes = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
const NonNegativeCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const SafeSegment = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u),
);

export const STORAGE_USAGE_MAX_CATEGORY_ITEMS = 50;

export const StorageUsageCategoryId = Schema.Literals([
  "obsolete-tools",
  "tools-and-runtimes",
  "worktrees",
  "chat-data",
  "caches",
  "artifacts-and-logs",
  "other",
]);
export type StorageUsageCategoryId = typeof StorageUsageCategoryId.Type;

export const StorageUsageItemStatus = Schema.Literals(["active", "reclaimable", "protected"]);
export type StorageUsageItemStatus = typeof StorageUsageItemStatus.Type;

export const StorageCleanAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("prune-obsolete-tools"),
    agentId: Schema.optionalKey(SafeSegment),
    version: Schema.optionalKey(SafeSegment),
    runtimeVersion: Schema.optionalKey(SafeSegment),
  }),
  Schema.Struct({
    kind: Schema.Literal("clear-caches"),
    cacheKey: Schema.optionalKey(SafeSegment),
  }),
  Schema.Struct({
    kind: Schema.Literal("clear-browser-artifacts"),
  }),
  Schema.Struct({
    kind: Schema.Literal("clear-computer-artifacts"),
  }),
  Schema.Struct({
    kind: Schema.Literal("clear-rotated-logs"),
  }),
  Schema.Struct({
    kind: Schema.Literal("clear-stale-attachments"),
  }),
  Schema.Struct({
    kind: Schema.Literal("remove-worktree"),
    worktreePath: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  }),
]);
export type StorageCleanAction = typeof StorageCleanAction.Type;

export const StorageUsageItem = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  detail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_024))),
  bytes: NonNegativeBytes,
  fileCount: Schema.NullOr(NonNegativeCount),
  modifiedAt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))),
  status: StorageUsageItemStatus,
  protectedReason: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  cleanAction: Schema.NullOr(StorageCleanAction),
  threadId: Schema.optionalKey(ThreadId),
});
export type StorageUsageItem = typeof StorageUsageItem.Type;

export const StorageUsageCategory = Schema.Struct({
  id: StorageUsageCategoryId,
  bytes: NonNegativeBytes,
  reclaimableBytes: NonNegativeBytes,
  itemCount: NonNegativeCount,
  partial: Schema.Boolean,
  items: Schema.Array(StorageUsageItem),
  omittedCount: NonNegativeCount,
  omittedBytes: NonNegativeBytes,
  cleanAction: Schema.NullOr(StorageCleanAction),
});
export type StorageUsageCategory = typeof StorageUsageCategory.Type;

export const StorageUsageSnapshot = Schema.Struct({
  scannedAt: Schema.String.check(Schema.isMaxLength(64)),
  durationMs: NonNegativeBytes,
  totalBytes: NonNegativeBytes,
  reclaimableBytes: NonNegativeBytes,
  volumeTotalBytes: Schema.NullOr(NonNegativeBytes),
  volumeAvailableBytes: Schema.NullOr(NonNegativeBytes),
  partial: Schema.Boolean,
  categories: Schema.Array(StorageUsageCategory),
});
export type StorageUsageSnapshot = typeof StorageUsageSnapshot.Type;

export const StorageUsageInput = Schema.Struct({
  refresh: Schema.optionalKey(Schema.Boolean),
});
export type StorageUsageInput = typeof StorageUsageInput.Type;

export const StorageCleanInput = Schema.Struct({
  action: StorageCleanAction,
});
export type StorageCleanInput = typeof StorageCleanInput.Type;

export const StorageCleanSkippedEntry = Schema.Struct({
  label: Schema.String.check(Schema.isMaxLength(512)),
  reason: Schema.String.check(Schema.isMaxLength(512)),
});
export type StorageCleanSkippedEntry = typeof StorageCleanSkippedEntry.Type;

export const StorageCleanResult = Schema.Struct({
  bytesFreed: NonNegativeBytes,
  removedCount: NonNegativeCount,
  skipped: Schema.Array(StorageCleanSkippedEntry),
  snapshot: StorageUsageSnapshot,
});
export type StorageCleanResult = typeof StorageCleanResult.Type;

export class StorageUsageError extends Schema.TaggedError<StorageUsageError>()(
  "StorageUsageError",
  {
    reason: Schema.String,
  },
) {
  override get message() {
    return this.reason;
  }
}
