import {
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  isRuntimeModeAbove,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ManagedPolicySummary,
  type ModelCapabilities,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderState,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  isReasoningControl,
  replaceDescriptorCurrentValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  buildProviderOptionSelectionsFromDescriptors,
  createModelCapabilities,
  getProviderOptionDescriptors,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";

import type { VscodeModelFavorite, VscodeModelOption } from "./protocol.ts";

export interface VscodeProviderEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly status: ServerProviderState;
  readonly isDefault: boolean;
  readonly isAvailable: boolean;
  readonly snapshot: ServerProvider;
  readonly models: ReadonlyArray<ServerProviderModel>;
}

export const RUNTIME_MODE_ORDER: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

const REASONING_OPTION_IDS = new Set([
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
]);

const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripLeadingQualifier(value: string, qualifier: string | null | undefined): string {
  const trimmed = qualifier?.trim();
  if (!trimmed) return value;
  const pattern = new RegExp(`^${escapeRegExp(trimmed)}(?:\\s*[.:/-]\\s*|\\s+)`, "iu");
  return value.replace(pattern, "").trim() || value;
}

export function getDisplayModelName(
  model: {
    readonly name: string;
    readonly shortName?: string | undefined;
    readonly subProvider?: string | undefined;
  },
  options?: { readonly preferShortName?: boolean },
): string {
  const name = options?.preferShortName && model.shortName ? model.shortName : model.name;
  return stripLeadingQualifier(name, model.subProvider);
}

export function getTriggerModelName(
  model: {
    readonly name: string;
    readonly shortName?: string | undefined;
    readonly subProvider?: string | undefined;
  },
  driverKind: ProviderDriverKind | null | undefined,
): string {
  const shortName = resolveModelShortName(model, driverKind);
  return getDisplayModelName({ ...model, shortName }, { preferShortName: true });
}

export function providerModelKey(instanceId: ProviderInstanceId, model: string): string {
  return `${instanceId}:${model}`;
}

export function deriveProviderEntries(
  providers: ReadonlyArray<ServerProvider>,
  serverSettings: ServerSettings | null,
  projectId: ProjectId | null,
): ReadonlyArray<VscodeProviderEntry> {
  return providers.map((snapshot): VscodeProviderEntry => {
    const instanceId = snapshot.instanceId;
    const driverKind = snapshot.driver;
    const enabled = serverSettings
      ? resolveProjectProviderInstanceEnabled(serverSettings, projectId, instanceId)
      : snapshot.enabled;
    const displayName = resolveProviderInstanceDisplayName(snapshot);
    const isDefault = instanceId === defaultInstanceIdForDriver(driverKind);
    return {
      instanceId,
      driverKind,
      displayName,
      enabled,
      installed: snapshot.installed,
      status: snapshot.status,
      isDefault,
      isAvailable: snapshot.availability !== "unavailable",
      snapshot,
      models: snapshot.models,
    };
  });
}

export function buildAvailableModelOptions(
  entries: ReadonlyArray<VscodeProviderEntry>,
  providerModelPreferences?: ServerSettings["providerModelPreferences"],
): ReadonlyArray<VscodeModelOption> {
  const options: Array<VscodeModelOption> = [];
  for (const entry of entries) {
    if (!entry.enabled) continue;
    const prefs = providerModelPreferences?.[entry.instanceId];
    const hiddenSet = new Set(prefs?.hiddenModels ?? []);
    const defaultSlug = DEFAULT_MODEL_BY_PROVIDER[entry.driverKind];
    for (const model of entry.models) {
      if (hiddenSet.has(model.slug)) continue;
      options.push({
        instanceId: entry.instanceId,
        driverKind: entry.driverKind,
        providerLabel: entry.displayName,
        model: model.slug,
        modelName: model.name,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        ...(model.badge === "new" ? { badge: "new" as const } : {}),
        ...(model.slug === defaultSlug ? { isDefault: true } : {}),
        ...(model.isLegacy ? { isLegacy: true } : {}),
        ...(!entry.isAvailable || entry.status === "error" || !entry.installed
          ? { isUnavailable: true }
          : {}),
        capabilities: model.capabilities ?? null,
      });
    }
  }
  return options;
}

export function buildDefaultOptionsForCapabilities(
  capabilities: ModelCapabilities | null | undefined,
  existingSelections?: ReadonlyArray<ProviderOptionSelection>,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const caps = capabilities ?? EMPTY_CAPABILITIES;
  const descriptors = getProviderOptionDescriptors({
    caps,
    ...(existingSelections ? { selections: existingSelections } : {}),
  });
  if (descriptors.length === 0) return undefined;
  return withImplicitFastModeDefault(
    caps,
    buildProviderOptionSelectionsFromDescriptors(descriptors),
  );
}

export function resolveInitialModelSelection(input: {
  readonly availableModels: ReadonlyArray<VscodeModelOption>;
  readonly storedSelection: ModelSelection | null;
  readonly serverDefault: ModelSelection | null;
}): ModelSelection | null {
  const matchesAvailable = (selection: ModelSelection | null): boolean => {
    if (!selection) return false;
    return input.availableModels.some(
      (opt) => opt.instanceId === selection.instanceId && opt.model === selection.model,
    );
  };

  if (matchesAvailable(input.storedSelection)) {
    return input.storedSelection;
  }
  if (matchesAvailable(input.serverDefault)) {
    return input.serverDefault;
  }

  const preferred =
    input.availableModels.find((opt) => !opt.isUnavailable && opt.isDefault) ??
    input.availableModels.find((opt) => !opt.isUnavailable) ??
    input.availableModels[0];

  if (!preferred) {
    return input.serverDefault ?? input.storedSelection ?? null;
  }

  const options = buildDefaultOptionsForCapabilities(preferred.capabilities);
  return {
    instanceId: preferred.instanceId,
    model: preferred.model,
    ...(options && options.length > 0 ? { options } : {}),
  };
}

export function switchModelSelection(input: {
  readonly option: VscodeModelOption;
  readonly currentSelection: ModelSelection | null;
}): ModelSelection {
  const existingSelections =
    input.currentSelection?.instanceId === input.option.instanceId
      ? input.currentSelection.options
      : undefined;
  const options = buildDefaultOptionsForCapabilities(input.option.capabilities, existingSelections);
  return {
    instanceId: input.option.instanceId,
    model: input.option.model,
    ...(options && options.length > 0 ? { options } : {}),
  };
}

export function updateModelSelectionOption(input: {
  readonly selection: ModelSelection;
  readonly capabilities: ModelCapabilities | null | undefined;
  readonly descriptor: ProviderOptionDescriptor;
  readonly value: string | boolean;
}): ModelSelection {
  const caps = input.capabilities ?? EMPTY_CAPABILITIES;
  const descriptors = getProviderOptionDescriptors({
    caps,
    ...(input.selection.options ? { selections: input.selection.options } : {}),
  });
  const updated = replaceDescriptorCurrentValue(descriptors, input.descriptor.id, input.value);
  const nextOptions = buildProviderOptionSelectionsFromDescriptors(updated);
  return nextOptions && nextOptions.length > 0
    ? { instanceId: input.selection.instanceId, model: input.selection.model, options: nextOptions }
    : { instanceId: input.selection.instanceId, model: input.selection.model };
}

export interface EffortControlInfo {
  readonly descriptor: Extract<ProviderOptionDescriptor, { readonly type: "select" }>;
  readonly currentValue: string | undefined;
  readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>;
}

export function resolveReasoningControl(input: {
  readonly capabilities: ModelCapabilities | null | undefined;
  readonly selection: ModelSelection | null;
}): EffortControlInfo | null {
  const caps = input.capabilities ?? EMPTY_CAPABILITIES;
  const descriptors = getProviderOptionDescriptors({
    caps,
    ...(input.selection?.options ? { selections: input.selection.options } : {}),
  });
  const reasoningDesc = descriptors.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { readonly type: "select" }> =>
      descriptor.type === "select" &&
      (REASONING_OPTION_IDS.has(descriptor.id) || isReasoningControl(descriptor)),
  );
  if (!reasoningDesc) return null;
  const choices = selectableProviderOptionChoices(reasoningDesc);
  if (choices.length === 0) return null;
  const currentValue = getDescriptorStringValue(reasoningDesc, input.selection) ?? undefined;
  return {
    descriptor: reasoningDesc,
    currentValue,
    choices: choices.map((choice) => ({ value: choice.id, label: choice.label })),
  };
}

export function describeSelectedModelLabel(input: {
  readonly selection: ModelSelection | null;
  readonly availableModels: ReadonlyArray<VscodeModelOption>;
}): { readonly modelTitle: string; readonly traitLabel: string | null } {
  if (!input.selection) {
    return { modelTitle: "Select model", traitLabel: null };
  }
  const matched = input.availableModels.find(
    (opt) => opt.instanceId === input.selection?.instanceId && opt.model === input.selection?.model,
  );
  const modelTitle = matched
    ? getTriggerModelName(
        {
          name: matched.modelName,
          ...(matched.shortName ? { shortName: matched.shortName } : {}),
          ...(matched.subProvider ? { subProvider: matched.subProvider } : {}),
        },
        matched.driverKind,
      )
    : input.selection.model;

  const caps = matched?.capabilities ?? EMPTY_CAPABILITIES;
  const descriptors = getProviderOptionDescriptors({
    caps,
    ...(input.selection.options ? { selections: input.selection.options } : {}),
  });
  if (descriptors.length === 0) {
    return { modelTitle, traitLabel: null };
  }
  const primarySelect = descriptors.find((d) => d.type === "select");
  const traits = buildTraitsTriggerDisplay({
    descriptors,
    primarySelectDescriptorId: primarySelect?.id ?? null,
    ultrathinkPromptControlled: false,
    modelSelection: input.selection,
  });
  const parts: Array<string> = [];
  if (traits.label) parts.push(traits.label);
  if (traits.speedLabel) parts.push(traits.speedLabel);
  return {
    modelTitle,
    traitLabel: parts.length > 0 ? parts.join(" ") : null,
  };
}

export function resolveCompatibleRuntimeMode(input: {
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly managedPolicy?: ManagedPolicySummary | null | undefined;
}): {
  readonly mode: RuntimeMode;
  readonly isModeDenied: (mode: RuntimeMode) => boolean;
} {
  const maxAllowed = input.managedPolicy?.limits?.maxRuntimeMode;
  const supported =
    input.supportedRuntimeModes && input.supportedRuntimeModes.length > 0
      ? new Set<RuntimeMode>(input.supportedRuntimeModes)
      : new Set<RuntimeMode>(RUNTIME_MODE_ORDER);

  const isModeDenied = (candidate: RuntimeMode): boolean => {
    if (!supported.has(candidate)) return true;
    if (isRuntimeModeAbove(candidate, maxAllowed)) return true;
    return false;
  };

  if (!isModeDenied(input.runtimeMode)) {
    return { mode: input.runtimeMode, isModeDenied };
  }

  const preferredOrder: ReadonlyArray<RuntimeMode> = [
    "auto-accept-edits",
    "approval-required",
    "auto",
    "full-access",
  ];
  const fallback =
    preferredOrder.find((mode) => !isModeDenied(mode)) ??
    RUNTIME_MODE_ORDER.find((mode) => !isModeDenied(mode)) ??
    "approval-required";
  return { mode: fallback, isModeDenied };
}

export function isFavoriteModel(
  favorites: ReadonlyArray<VscodeModelFavorite>,
  instanceId: ProviderInstanceId,
  model: string,
): boolean {
  return favorites.some((fav) => fav.provider === instanceId && fav.model === model);
}
