export const MAX_KEPT_ALIVE_OFFICE_DOCS = 5;

export interface KeptAliveOfficeEntry<T> {
  readonly key: string;
  readonly lastActiveSeq: number;
  readonly item: T;
}

export interface KeptAliveOfficePool<T> {
  readonly seq: number;
  readonly lastActiveKey: string | null;
  readonly entries: ReadonlyArray<KeptAliveOfficeEntry<T>>;
}

export function createEmptyKeptAliveOfficePool<T>(): KeptAliveOfficePool<T> {
  return {
    seq: 0,
    lastActiveKey: null,
    entries: [],
  };
}

export interface ReconcileKeptAliveOfficePoolInput<T> {
  readonly pool: KeptAliveOfficePool<T>;
  readonly activeKey: string | null;
  readonly activeItem: T | null;
  readonly sameItem: (left: T, right: T) => boolean;
  /** Keys that currently remain open in the tab strip; entries outside this set are evicted immediately. */
  readonly openKeys?: ReadonlySet<string> | undefined;
  /** Entries with unsaved edits are evicted only after all clean inactive entries have been evicted. */
  readonly dirtyKeys?: ReadonlySet<string> | undefined;
  readonly maxEntries?: number | undefined;
}

/**
 * Reconciles the bounded LRU pool for mounted Office tabs in stable array order,
 * pruning closed tabs immediately and evicting clean inactive tabs before dirty ones.
 */
export function reconcileKeptAliveOfficePool<T>(
  input: ReconcileKeptAliveOfficePoolInput<T>,
): KeptAliveOfficePool<T> {
  const { pool, activeKey, activeItem, sameItem, openKeys, dirtyKeys } = input;
  const maxEntries = Math.max(1, input.maxEntries ?? MAX_KEPT_ALIVE_OFFICE_DOCS);
  const hasActive = activeKey !== null && activeItem !== null;

  let changed = false;
  let nextSeq = pool.seq;
  const nextEntries: KeptAliveOfficeEntry<T>[] = [];
  let activeIndex = -1;

  for (const entry of pool.entries) {
    const isActive = hasActive && entry.key === activeKey;
    if (!isActive && openKeys !== undefined && !openKeys.has(entry.key)) {
      changed = true;
      continue;
    }
    if (isActive) {
      activeIndex = nextEntries.length;
    }
    nextEntries.push(entry);
  }

  if (hasActive) {
    if (activeIndex === -1) {
      nextSeq += 1;
      nextEntries.push({
        key: activeKey,
        lastActiveSeq: nextSeq,
        item: activeItem,
      });
      changed = true;
    } else {
      const existing = nextEntries[activeIndex]!;
      const activeSwitched = pool.lastActiveKey !== activeKey;
      const itemChanged = !sameItem(existing.item, activeItem);
      if (activeSwitched || itemChanged) {
        if (activeSwitched) {
          nextSeq += 1;
        }
        nextEntries[activeIndex] = {
          key: activeKey,
          lastActiveSeq: activeSwitched ? nextSeq : existing.lastActiveSeq,
          item: itemChanged ? activeItem : existing.item,
        };
        changed = true;
      }
    }
  } else if (pool.lastActiveKey !== null) {
    changed = true;
  }

  while (nextEntries.length > maxEntries) {
    let evictCleanIndex = -1;
    let evictCleanSeq = Number.POSITIVE_INFINITY;
    let evictDirtyIndex = -1;
    let evictDirtySeq = Number.POSITIVE_INFINITY;

    for (let index = 0; index < nextEntries.length; index += 1) {
      const entry = nextEntries[index]!;
      if (hasActive && entry.key === activeKey) continue;
      const isDirty = dirtyKeys?.has(entry.key) ?? false;
      if (isDirty) {
        if (entry.lastActiveSeq < evictDirtySeq) {
          evictDirtySeq = entry.lastActiveSeq;
          evictDirtyIndex = index;
        }
      } else if (entry.lastActiveSeq < evictCleanSeq) {
        evictCleanSeq = entry.lastActiveSeq;
        evictCleanIndex = index;
      }
    }

    const evictIndex = evictCleanIndex !== -1 ? evictCleanIndex : evictDirtyIndex;
    if (evictIndex === -1) break;
    nextEntries.splice(evictIndex, 1);
    changed = true;
  }

  if (!changed) {
    return pool;
  }

  return {
    seq: nextSeq,
    lastActiveKey: hasActive ? activeKey : null,
    entries: nextEntries,
  };
}
