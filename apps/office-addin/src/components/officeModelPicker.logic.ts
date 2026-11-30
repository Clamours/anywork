import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProviderModel,
  type ServerSettings,
} from "@t3tools/contracts";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";

import {
  getVisibleModelsForProvider,
  isOfficeProviderPickerReady,
  isOfficeProviderPickerVisible,
  officeProviderModelKey,
  type OfficeModelFavorite,
  type OfficeProviderEntry,
} from "../hosts/officeModelOptions.logic.ts";

export type OfficePickerTab = ProviderInstanceId | "favorites";

export interface OfficePickerModelItem {
  readonly key: string;
  readonly slug: string;
  readonly name: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly badge?: "new";
  readonly isLegacy?: boolean;
  readonly isUnavailable?: boolean;
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly instanceDisplayName: string;
  readonly instanceAccentColor?: string;
  readonly acpRegistryAgentId?: string;
  readonly acpRegistryIconUrl?: string;
  readonly model: ServerProviderModel;
}

export type OfficePickerRow =
  | { readonly kind: "model"; readonly key: string; readonly item: OfficePickerModelItem }
  | {
      readonly kind: "legacy-toggle";
      readonly key: string;
      readonly instanceId: ProviderInstanceId;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "sub-provider-header";
      readonly key: string;
      readonly name: string;
      readonly modelCount: number;
      readonly expanded: boolean;
      readonly unavailableReason?: string;
    };

export function officePickerModelRowKey(instanceId: ProviderInstanceId, slug: string): string {
  return `${instanceId}::${slug}`;
}

export function officePickerSubProviderKey(instanceId: ProviderInstanceId, name: string): string {
  return `subprovider::${instanceId}::${name}`;
}

export function officePickerLegacyKey(instanceId: ProviderInstanceId): string {
  return `legacy::${instanceId}`;
}

export function collectOfficePickerFlatModels(input: {
  readonly entries: ReadonlyArray<OfficeProviderEntry>;
  readonly providerModelPreferences?: ServerSettings["providerModelPreferences"] | null | undefined;
  readonly activeInstanceId?: ProviderInstanceId | null | undefined;
  readonly activeModelSlug?: string | null | undefined;
}): ReadonlyArray<OfficePickerModelItem> {
  const { entries, providerModelPreferences, activeInstanceId, activeModelSlug } = input;
  const out: Array<OfficePickerModelItem> = [];
  const seenKeys = new Set<string>();

  for (const entry of entries) {
    if (!isOfficeProviderPickerVisible(entry)) continue;
    const ready = isOfficeProviderPickerReady(entry);
    const models = getVisibleModelsForProvider(entry, providerModelPreferences);

    for (const model of models) {
      if (entry.driverKind === "antigravity" && model.slug === ANTIGRAVITY_DEFAULT_MODEL) {
        continue;
      }
      const isCurrentActive =
        entry.instanceId === activeInstanceId && model.slug === activeModelSlug;
      if (!ready && !isCurrentActive) {
        continue;
      }
      const key = officePickerModelRowKey(entry.instanceId, model.slug);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      out.push({
        key,
        slug: model.slug,
        name: model.name,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        ...(model.badge ? { badge: model.badge } : {}),
        ...(model.isLegacy ? { isLegacy: true } : {}),
        ...(!ready ? { isUnavailable: true } : {}),
        instanceId: entry.instanceId,
        driverKind: entry.driverKind,
        instanceDisplayName: entry.displayName,
        ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
        ...(entry.acpRegistryAgentId ? { acpRegistryAgentId: entry.acpRegistryAgentId } : {}),
        ...(entry.acpRegistryIconUrl ? { acpRegistryIconUrl: entry.acpRegistryIconUrl } : {}),
        model,
      });
    }
  }

  return out;
}

export function resolveInitialOfficePickerTab(input: {
  readonly entries: ReadonlyArray<OfficeProviderEntry>;
  readonly flatModels: ReadonlyArray<OfficePickerModelItem>;
  readonly favorites: ReadonlyArray<OfficeModelFavorite>;
  readonly activeInstanceId: ProviderInstanceId | null;
}): OfficePickerTab {
  const { entries, flatModels, favorites, activeInstanceId } = input;
  const pickableFavoriteKeys = new Set(
    flatModels
      .filter((item) => !item.isUnavailable)
      .map((item) => officeProviderModelKey(item.instanceId, item.slug)),
  );
  const hasPickableFavorite = favorites.some((favorite) =>
    pickableFavoriteKeys.has(officeProviderModelKey(favorite.provider, favorite.model)),
  );
  if (hasPickableFavorite) return "favorites";

  if (
    activeInstanceId &&
    entries.some(
      (entry) => entry.instanceId === activeInstanceId && isOfficeProviderPickerVisible(entry),
    )
  ) {
    return activeInstanceId;
  }

  const firstReady = entries.find(
    (entry) => isOfficeProviderPickerVisible(entry) && isOfficeProviderPickerReady(entry),
  );
  if (firstReady) return firstReady.instanceId;

  const firstVisible = entries.find(isOfficeProviderPickerVisible);
  return firstVisible ? firstVisible.instanceId : "favorites";
}

function sortPickerItems(
  items: ReadonlyArray<OfficePickerModelItem>,
  options: {
    readonly favoritesSet: ReadonlySet<string>;
    readonly groupFavorites: boolean;
    readonly instanceOrder: ReadonlyArray<ProviderInstanceId>;
  },
): Array<OfficePickerModelItem> {
  const instanceRank = new Map(
    options.instanceOrder.map((instanceId, index) => [instanceId, index] as const),
  );
  const originalRank = new Map(items.map((item, index) => [item.key, index] as const));

  return [...items].sort((left, right) => {
    if (options.groupFavorites) {
      const leftFav = options.favoritesSet.has(officeProviderModelKey(left.instanceId, left.slug));
      const rightFav = options.favoritesSet.has(
        officeProviderModelKey(right.instanceId, right.slug),
      );
      if (leftFav !== rightFav) return leftFav ? -1 : 1;
    }
    if (instanceRank.size > 0) {
      const leftInst = instanceRank.get(left.instanceId) ?? Number.POSITIVE_INFINITY;
      const rightInst = instanceRank.get(right.instanceId) ?? Number.POSITIVE_INFINITY;
      if (leftInst !== rightInst) return leftInst - rightInst;
    }
    return (originalRank.get(left.key) ?? 0) - (originalRank.get(right.key) ?? 0);
  });
}

export function buildOfficePickerRows(input: {
  readonly entries: ReadonlyArray<OfficeProviderEntry>;
  readonly flatModels: ReadonlyArray<OfficePickerModelItem>;
  readonly selectedTab: OfficePickerTab;
  readonly searchQuery: string;
  readonly favoritesSet: ReadonlySet<string>;
  readonly expandedLegacyInstances: ReadonlySet<ProviderInstanceId>;
  readonly expandedSubProviderKeys: ReadonlySet<string>;
  readonly isMacPlatform: boolean;
}): {
  readonly rows: ReadonlyArray<OfficePickerRow>;
  readonly visibleModels: ReadonlyArray<OfficePickerModelItem>;
  readonly jumpLabelByKey: ReadonlyMap<string, string>;
  readonly jumpTargetKeys: ReadonlyArray<string>;
} {
  const {
    entries,
    flatModels,
    selectedTab,
    searchQuery,
    favoritesSet,
    expandedLegacyInstances,
    expandedSubProviderKeys,
    isMacPlatform,
  } = input;

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;
  const instanceOrder = entries.map((entry) => entry.instanceId);

  let filtered: ReadonlyArray<OfficePickerModelItem>;
  if (isSearching) {
    filtered = rankModelPickerSearch(flatModels, trimmedQuery, (item) => ({
      name: item.name,
      ...(item.shortName ? { shortName: item.shortName } : {}),
      ...(item.subProvider ? { subProvider: item.subProvider } : {}),
      driverKind: item.driverKind,
      providerDisplayName: item.instanceDisplayName,
      isFavorite: favoritesSet.has(officeProviderModelKey(item.instanceId, item.slug)),
    }));
  } else if (selectedTab === "favorites") {
    const favModels = flatModels.filter((item) =>
      favoritesSet.has(officeProviderModelKey(item.instanceId, item.slug)),
    );
    filtered = sortPickerItems(favModels, {
      favoritesSet,
      groupFavorites: false,
      instanceOrder,
    });
  } else {
    const providerModels = flatModels.filter((item) => item.instanceId === selectedTab);
    filtered = sortPickerItems(providerModels, {
      favoritesSet,
      groupFavorites: true,
      instanceOrder: [],
    });
  }

  const rows: Array<OfficePickerRow> = [];
  const visibleModels: Array<OfficePickerModelItem> = [];

  const selectedEntry =
    selectedTab === "favorites"
      ? undefined
      : entries.find((entry) => entry.instanceId === selectedTab);
  const subProviders =
    !isSearching && selectedTab !== "favorites" ? selectedEntry?.snapshot.subProviders : undefined;

  if (subProviders && subProviders.length > 0 && selectedTab !== "favorites") {
    const grouped = groupModelsBySubProvider(filtered, subProviders, (item) => item.subProvider);
    for (const item of grouped.ungrouped) {
      rows.push({ kind: "model", key: item.key, item });
      visibleModels.push(item);
    }
    for (const { subProvider, models } of grouped.groups) {
      const sectionKey = officePickerSubProviderKey(selectedTab, subProvider.name);
      const expanded = expandedSubProviderKeys.has(sectionKey);
      rows.push({
        kind: "sub-provider-header",
        key: sectionKey,
        name: subProvider.name,
        modelCount: models.length,
        expanded,
        ...(subProvider.unavailableReason
          ? { unavailableReason: subProvider.unavailableReason }
          : {}),
      });
      if (expanded && !subProvider.unavailableReason) {
        for (const item of models) {
          rows.push({ kind: "model", key: item.key, item });
          visibleModels.push(item);
        }
      }
    }
  } else if (!isSearching && selectedTab !== "favorites") {
    const currentModels: Array<OfficePickerModelItem> = [];
    const legacyModels: Array<OfficePickerModelItem> = [];
    for (const item of filtered) {
      const isLegacy =
        item.isLegacy === true &&
        !favoritesSet.has(officeProviderModelKey(item.instanceId, item.slug));
      (isLegacy ? legacyModels : currentModels).push(item);
    }
    const expanded = expandedLegacyInstances.has(selectedTab);
    for (const item of currentModels) {
      rows.push({ kind: "model", key: item.key, item });
      visibleModels.push(item);
    }
    if (legacyModels.length > 0) {
      if (expanded) {
        for (const item of legacyModels) {
          rows.push({ kind: "model", key: item.key, item });
          visibleModels.push(item);
        }
      }
      rows.push({
        kind: "legacy-toggle",
        key: officePickerLegacyKey(selectedTab),
        instanceId: selectedTab,
        expanded,
      });
    }
  } else {
    for (const item of filtered) {
      rows.push({ kind: "model", key: item.key, item });
      visibleModels.push(item);
    }
  }

  const jumpPrefix = isMacPlatform ? "⌘" : "Ctrl+";
  const jumpTargetKeys = visibleModels
    .filter((item) => !item.isUnavailable)
    .slice(0, 9)
    .map((item) => item.key);
  const jumpLabelByKey = new Map<string, string>();
  jumpTargetKeys.forEach((key, index) => {
    jumpLabelByKey.set(key, `${jumpPrefix}${index + 1}`);
  });

  return { rows, visibleModels, jumpLabelByKey, jumpTargetKeys };
}

export function adjacentOfficePickerTab(input: {
  readonly entries: ReadonlyArray<OfficeProviderEntry>;
  readonly currentTab: OfficePickerTab;
  readonly direction: 1 | -1;
}): OfficePickerTab {
  const tabs: Array<OfficePickerTab> = [
    "favorites",
    ...input.entries
      .filter((entry) => isOfficeProviderPickerVisible(entry) && isOfficeProviderPickerReady(entry))
      .map((entry) => entry.instanceId),
  ];
  const index = tabs.indexOf(input.currentTab);
  if (index < 0) {
    return input.direction === 1 ? tabs[0]! : tabs[tabs.length - 1]!;
  }
  return tabs[(index + input.direction + tabs.length) % tabs.length]!;
}
