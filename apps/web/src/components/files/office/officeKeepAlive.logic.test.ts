import { describe, expect, it } from "vite-plus/test";

import {
  createEmptyKeptAliveOfficePool,
  reconcileKeptAliveOfficePool,
} from "./officeKeepAlive.logic";

interface DocItem {
  readonly path: string;
  readonly name: string;
}

const sameDocItem = (left: DocItem, right: DocItem) =>
  left.path === right.path && left.name === right.name;

describe("reconcileKeptAliveOfficePool", () => {
  it("keeps array order stable across tab switches and returns the same reference when unchanged", () => {
    const openKeys = new Set(["a", "b", "c"]);
    let pool = createEmptyKeptAliveOfficePool<DocItem>();

    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: "a",
      activeItem: { path: "a.docx", name: "a.docx" },
      sameItem: sameDocItem,
      openKeys,
      maxEntries: 5,
    });
    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: "b",
      activeItem: { path: "b.docx", name: "b.docx" },
      sameItem: sameDocItem,
      openKeys,
      maxEntries: 5,
    });
    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: "a",
      activeItem: { path: "a.docx", name: "a.docx" },
      sameItem: sameDocItem,
      openKeys,
      maxEntries: 5,
    });

    expect(pool.entries.map((entry) => entry.key)).toEqual(["a", "b"]);
    expect(pool.entries[0]!.lastActiveSeq).toBeGreaterThan(pool.entries[1]!.lastActiveSeq);

    // Reconciling again with identical active entry and metadata is a strict no-op.
    const unchanged = reconcileKeptAliveOfficePool({
      pool,
      activeKey: "a",
      activeItem: { path: "a.docx", name: "a.docx" },
      sameItem: sameDocItem,
      openKeys,
      maxEntries: 5,
    });
    expect(unchanged).toBe(pool);
  });

  it("evicts least-recently-used clean tabs before dirty tabs and falls back to dirty when full", () => {
    const openKeys = new Set(["a", "b", "c", "d", "e"]);
    let pool = createEmptyKeptAliveOfficePool<DocItem>();

    for (const key of ["a", "b", "c"]) {
      pool = reconcileKeptAliveOfficePool({
        pool,
        activeKey: key,
        activeItem: { path: `${key}.docx`, name: `${key}.docx` },
        sameItem: sameDocItem,
        openKeys,
        maxEntries: 3,
      });
    }

    // `a` is oldest but dirty, so inserting `d` must evict clean `b` instead of `a`.
    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: "d",
      activeItem: { path: "d.docx", name: "d.docx" },
      sameItem: sameDocItem,
      openKeys,
      dirtyKeys: new Set(["a"]),
      maxEntries: 3,
    });
    expect(pool.entries.map((entry) => entry.key)).toEqual(["a", "c", "d"]);

    // When all inactive entries (`a`, `c`, `d`) are dirty, inserting `e` evicts oldest dirty `a`.
    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: "e",
      activeItem: { path: "e.docx", name: "e.docx" },
      sameItem: sameDocItem,
      openKeys,
      dirtyKeys: new Set(["a", "c", "d"]),
      maxEntries: 3,
    });
    expect(pool.entries.map((entry) => entry.key)).toEqual(["c", "d", "e"]);
  });

  it("immediately prunes closed tabs even while hidden (activeKey is null)", () => {
    let pool = createEmptyKeptAliveOfficePool<DocItem>();
    for (const key of ["a", "b"]) {
      pool = reconcileKeptAliveOfficePool({
        pool,
        activeKey: key,
        activeItem: { path: `${key}.docx`, name: `${key}.docx` },
        sameItem: sameDocItem,
        openKeys: new Set(["a", "b"]),
        maxEntries: 5,
      });
    }

    // Switching to a non-file surface (activeKey: null) preserves open entries.
    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: null,
      activeItem: null,
      sameItem: sameDocItem,
      openKeys: new Set(["a", "b"]),
      maxEntries: 5,
    });
    expect(pool.entries.map((entry) => entry.key)).toEqual(["a", "b"]);

    // Closing `b` directly from the tab strip while hidden removes `b` immediately.
    pool = reconcileKeptAliveOfficePool({
      pool,
      activeKey: null,
      activeItem: null,
      sameItem: sameDocItem,
      openKeys: new Set(["a"]),
      dirtyKeys: new Set(["b"]),
      maxEntries: 5,
    });
    expect(pool.entries.map((entry) => entry.key)).toEqual(["a"]);
  });
});
