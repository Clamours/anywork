import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  deriveOfficeProviderEntries,
  officeProviderModelKey,
} from "../hosts/officeModelOptions.logic.ts";
import {
  adjacentOfficePickerTab,
  buildOfficePickerRows,
  collectOfficePickerFlatModels,
  officePickerSubProviderKey,
  resolveInitialOfficePickerTab,
} from "./officeModelPicker.logic.ts";

const MOCK_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "",
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "gpt-6-luna",
        name: "GPT-6 Luna",
        shortName: "GPT-6-Luna",
        isCustom: false,
        isDefault: true,
        capabilities: { optionDescriptors: [] },
      },
      {
        slug: "gpt-5-legacy",
        name: "GPT-5 Legacy",
        isCustom: false,
        isDefault: false,
        isLegacy: true,
        capabilities: { optionDescriptors: [] },
      },
    ],
  },
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "",
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        isDefault: true,
        badge: "new",
        capabilities: { optionDescriptors: [] },
      },
    ],
  },
  {
    instanceId: ProviderInstanceId.make("openrouter"),
    driver: ProviderDriverKind.make("openrouter"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "",
    slashCommands: [],
    skills: [],
    subProviders: [{ name: "Anthropic" }],
    models: [
      {
        slug: "anthropic/claude-sonnet",
        name: "Anthropic: Claude Sonnet",
        subProvider: "Anthropic",
        isCustom: false,
        isDefault: false,
        capabilities: { optionDescriptors: [] },
      },
    ],
  },
];

describe("officeModelPicker.logic", () => {
  it("opens Favorites tab when at least one pickable favorite exists, otherwise opens active provider", () => {
    const entries = deriveOfficeProviderEntries(MOCK_PROVIDERS);
    const flatModels = collectOfficePickerFlatModels({ entries });

    expect(
      resolveInitialOfficePickerTab({
        entries,
        flatModels,
        favorites: [{ provider: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" }],
        activeInstanceId: ProviderInstanceId.make("codex"),
      }),
    ).toBe("favorites");

    expect(
      resolveInitialOfficePickerTab({
        entries,
        flatModels,
        favorites: [],
        activeInstanceId: ProviderInstanceId.make("claudeAgent"),
      }),
    ).toBe("claudeAgent");
  });

  it("collapses legacy models behind a toggle, groups sub-providers, and supports cross-provider search", () => {
    const entries = deriveOfficeProviderEntries(MOCK_PROVIDERS);
    const flatModels = collectOfficePickerFlatModels({ entries });
    const favoritesSet = new Set<string>();

    const collapsed = buildOfficePickerRows({
      entries,
      flatModels,
      selectedTab: ProviderInstanceId.make("codex"),
      searchQuery: "",
      favoritesSet,
      expandedLegacyInstances: new Set(),
      expandedSubProviderKeys: new Set(),
      isMacPlatform: true,
    });
    expect(collapsed.rows.map((r) => r.kind)).toEqual(["model", "legacy-toggle"]);
    expect(collapsed.jumpLabelByKey.get("codex::gpt-6-luna")).toBe("⌘1");

    const expanded = buildOfficePickerRows({
      entries,
      flatModels,
      selectedTab: ProviderInstanceId.make("codex"),
      searchQuery: "",
      favoritesSet,
      expandedLegacyInstances: new Set([ProviderInstanceId.make("codex")]),
      expandedSubProviderKeys: new Set(),
      isMacPlatform: false,
    });
    expect(expanded.rows.map((r) => r.kind)).toEqual(["model", "model", "legacy-toggle"]);
    expect(expanded.jumpLabelByKey.get("codex::gpt-5-legacy")).toBe("Ctrl+2");

    const subCollapsed = buildOfficePickerRows({
      entries,
      flatModels,
      selectedTab: ProviderInstanceId.make("openrouter"),
      searchQuery: "",
      favoritesSet,
      expandedLegacyInstances: new Set(),
      expandedSubProviderKeys: new Set(),
      isMacPlatform: true,
    });
    expect(subCollapsed.rows.map((r) => r.kind)).toEqual(["sub-provider-header"]);

    const subExpanded = buildOfficePickerRows({
      entries,
      flatModels,
      selectedTab: ProviderInstanceId.make("openrouter"),
      searchQuery: "",
      favoritesSet,
      expandedLegacyInstances: new Set(),
      expandedSubProviderKeys: new Set([
        officePickerSubProviderKey(ProviderInstanceId.make("openrouter"), "Anthropic"),
      ]),
      isMacPlatform: true,
    });
    expect(subExpanded.rows.map((r) => r.kind)).toEqual(["sub-provider-header", "model"]);

    const searched = buildOfficePickerRows({
      entries,
      flatModels,
      selectedTab: ProviderInstanceId.make("codex"),
      searchQuery: "opus 5.5",
      favoritesSet: new Set([
        officeProviderModelKey(ProviderInstanceId.make("claudeAgent"), "claude-opus-5-5"),
      ]),
      expandedLegacyInstances: new Set(),
      expandedSubProviderKeys: new Set(),
      isMacPlatform: true,
    });
    expect(searched.visibleModels.map((m) => m.slug)).toEqual(["claude-opus-5-5"]);
  });

  it("cycles across Favorites and ready providers", () => {
    const entries = deriveOfficeProviderEntries(MOCK_PROVIDERS);
    expect(
      adjacentOfficePickerTab({
        entries,
        currentTab: "favorites",
        direction: 1,
      }),
    ).toBe("codex");
    expect(
      adjacentOfficePickerTab({
        entries,
        currentTab: "favorites",
        direction: -1,
      }),
    ).toBe("openrouter");
  });
});
