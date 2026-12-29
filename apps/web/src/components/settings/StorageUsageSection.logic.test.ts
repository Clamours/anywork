import {
  EnvironmentId,
  type StorageUsageCategory,
  type StorageUsageSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildStorageUsageBarSegments,
  requiresCleanConfirmation,
  selectNewestStorageSnapshot,
} from "./StorageUsageSection.logic";

function category(id: StorageUsageCategory["id"], bytes: number): StorageUsageCategory {
  return {
    id,
    bytes,
    reclaimableBytes: 0,
    itemCount: bytes > 0 ? 1 : 0,
    partial: false,
    items: [],
    omittedCount: 0,
    omittedBytes: 0,
    cleanAction: null,
  };
}

function snapshot(scannedAt: string, totalBytes: number): StorageUsageSnapshot {
  return {
    scannedAt,
    durationMs: 10,
    totalBytes,
    reclaimableBytes: 0,
    volumeTotalBytes: null,
    volumeAvailableBytes: null,
    partial: false,
    categories: [],
  };
}

describe("StorageUsageSection.logic", () => {
  it("normalizes stacked bar segment widths to 100% while preserving visibility for tiny slices", () => {
    const categories = [
      category("caches", 1_000),
      category("worktrees", 1_000_000_000),
      category("obsolete-tools", 500_000_000),
      category("chat-data", 0),
    ];
    const segments = buildStorageUsageBarSegments(categories, 1_500_001_000);
    expect(segments.map((segment) => segment.id)).toEqual([
      "obsolete-tools",
      "worktrees",
      "caches",
    ]);
    expect(segments[2]!.widthPercent).toBeGreaterThan(1);
    const totalWidth = segments.reduce((sum, segment) => sum + segment.widthPercent, 0);
    expect(totalWidth).toBeCloseTo(100, 5);
  });

  it("prefers the newest snapshot for the matching environment only", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const older = snapshot("2026-12-14T10:00:00.000Z", 100);
    const newer = snapshot("2026-12-14T10:01:00.000Z", 50);

    expect(selectNewestStorageSnapshot(envA, older, { environmentId: envA, snapshot: newer })).toBe(
      newer,
    );
    expect(selectNewestStorageSnapshot(envA, newer, { environmentId: envA, snapshot: older })).toBe(
      newer,
    );
    expect(selectNewestStorageSnapshot(envA, older, { environmentId: envB, snapshot: newer })).toBe(
      older,
    );
  });

  it("requires explicit confirmation only for irreversible or content-removing actions", () => {
    expect(requiresCleanConfirmation({ kind: "prune-obsolete-tools" })).toBe(false);
    expect(requiresCleanConfirmation({ kind: "clear-caches" })).toBe(false);
    expect(requiresCleanConfirmation({ kind: "clear-rotated-logs" })).toBe(false);
    expect(requiresCleanConfirmation({ kind: "clear-stale-attachments" })).toBe(false);
    expect(requiresCleanConfirmation({ kind: "clear-browser-artifacts" })).toBe(true);
    expect(requiresCleanConfirmation({ kind: "clear-computer-artifacts" })).toBe(true);
    expect(requiresCleanConfirmation({ kind: "remove-worktree", worktreePath: "/tmp/wt" })).toBe(
      true,
    );
  });
});
