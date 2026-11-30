import {
  ANTIGRAVITY_DEFAULT_MODEL,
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
  type ProviderOptionChoice,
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
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import {
  buildProviderOptionSelectionsFromDescriptors,
  createModelCapabilities,
  getProviderOptionCurrentLabel,
  getProviderOptionDescriptors,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";

export interface OfficeModelFavorite {
  readonly provider: ProviderInstanceId;
  readonly model: string;
}

export interface OfficeProviderEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string;
  readonly acpRegistryAgentId?: string;
  readonly acpRegistryIconUrl?: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly status: ServerProviderState;
  readonly isDefault: boolean;
  readonly isAvailable: boolean;
  readonly snapshot: ServerProvider;
  readonly models: ReadonlyArray<ServerProviderModel>;
}

export interface OfficeModelOption {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind?: ProviderDriverKind;
  readonly providerLabel: string;
  readonly model: string;
  readonly modelName: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly badge?: "new";
  readonly isDefault?: boolean;
  readonly isLegacy?: boolean;
  readonly isUnavailable?: boolean;
  readonly capabilities?: ModelCapabilities | null;
}

export type OfficeReasoningControl =
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly currentValue: string | undefined;
      readonly currentLabel: string;
      readonly choices: ReadonlyArray<ProviderOptionChoice>;
    }
  | {
      readonly kind: "boolean";
      readonly id: string;
      readonly label: string;
      readonly currentValue: boolean;
    };

export type OfficeSelectDescriptor = Extract<ProviderOptionDescriptor, { readonly type: "select" }>;
export type OfficeBooleanDescriptor = Extract<
  ProviderOptionDescriptor,
  { readonly type: "boolean" }
>;

export type OfficeColumnControl =
  | { readonly kind: "select"; readonly descriptor: OfficeSelectDescriptor }
  | { readonly kind: "boolean"; readonly descriptor: OfficeBooleanDescriptor };

export interface OfficeModelOptionControls {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly effort: OfficeColumnControl | null;
  readonly others: ReadonlyArray<OfficeColumnControl>;
  readonly speedSelect: OfficeSelectDescriptor | null;
  readonly fastToggle: OfficeBooleanDescriptor | null;
  readonly ultracodeToggle: OfficeBooleanDescriptor | null;
  readonly contextWindowDescriptor: OfficeSelectDescriptor | null;
}

export interface OfficeModelTriggerSummary {
  readonly modelTitle: string;
  readonly fullModelName: string;
  readonly effortWord: string | null;
  readonly fastSpeed: "Fast" | "Ultrafast" | null;
  readonly ultracode: boolean;
  readonly contextWindow: string | null;
  readonly detail: string | null;
}

const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });

export const OFFICE_RUNTIME_MODE_ORDER: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

const RUNTIME_MODE_SET = new Set<string>(OFFICE_RUNTIME_MODE_ORDER);

/** Matches `REASONING_EFFORT_OPTION_IDS` in `@t3tools/client-runtime`. */
const REASONING_SELECT_OPTION_IDS: ReadonlyArray<string> = [
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripLeadingQualifier(value: string, qualifier: string | null | undefined): string {
  const trimmedQualifier = qualifier?.trim();
  if (!trimmedQualifier) return value;
  const pattern = new RegExp(`^${escapeRegExp(trimmedQualifier)}(?:\\s*[.:/-]\\s*|\\s+)`, "iu");
  return value.replace(pattern, "").trim() || value;
}

export function getOfficeDisplayModelName(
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

export function getOfficeTriggerDisplayModelName(
  model: {
    readonly name: string;
    readonly shortName?: string | undefined;
    readonly subProvider?: string | undefined;
  },
  driverKind: ProviderDriverKind | null | undefined,
): string {
  const shortName = resolveModelShortName(model, driverKind);
  return getOfficeDisplayModelName({ ...model, shortName }, { preferShortName: true });
}

export function officeProviderModelKey(instanceId: ProviderInstanceId, model: string): string {
  return `${instanceId}:${model}`;
}

function isOfficeProviderHealthy(entry: OfficeProviderEntry): boolean {
  if (!entry.enabled || !entry.isAvailable) return false;
  if (entry.status === "ready") return true;
  if (entry.status !== "warning") return false;
  const usable = new Set(
    entry.snapshot.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  return entry.models.some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

/** Matches `isProviderInstancePickerReady` in `apps/web/src/providerInstances.ts`. */
export function isOfficeProviderPickerReady(entry: OfficeProviderEntry): boolean {
  if (isOfficeProviderHealthy(entry)) return true;
  const { subProviders, auth, modelsRetained } = entry.snapshot;
  if (!entry.enabled || !entry.isAvailable || subProviders !== undefined) return false;
  if (modelsRetained === true) return true;
  return (
    entry.status === "warning" &&
    entry.installed &&
    auth.status === "authenticated" &&
    entry.models.length > 0
  );
}

export function isOfficeProviderPickerVisible(entry: OfficeProviderEntry): boolean {
  return entry.enabled;
}

function applyOfficeProviderBranding(
  entry: OfficeProviderEntry,
  settings: Pick<ServerSettings, "providerInstances"> | null | undefined,
): OfficeProviderEntry {
  if (!settings || entry.driverKind !== "acpRegistry") return entry;
  const explicitInstance = Object.hasOwn(settings.providerInstances, entry.instanceId)
    ? settings.providerInstances[entry.instanceId]
    : undefined;
  if (explicitInstance === undefined) return entry;
  const config =
    explicitInstance.config !== null && typeof explicitInstance.config === "object"
      ? (explicitInstance.config as Readonly<Record<string, unknown>>)
      : null;
  if (config?.source === "local") {
    const { acpRegistryAgentId: _a, acpRegistryIconUrl: _i, ...rest } = entry;
    return rest;
  }
  const agentId = config?.agentId;
  const iconUrl = config?.registryIconUrl;
  return {
    ...entry,
    ...(typeof agentId === "string" && agentId.trim()
      ? { acpRegistryAgentId: agentId.trim() }
      : {}),
    ...(typeof iconUrl === "string" && iconUrl.trim()
      ? { acpRegistryIconUrl: iconUrl.trim() }
      : {}),
  };
}

function sortOfficeProviderEntries(
  entries: ReadonlyArray<OfficeProviderEntry>,
): ReadonlyArray<OfficeProviderEntry> {
  const byKind = new Map<ProviderDriverKind, Array<OfficeProviderEntry>>();
  for (const entry of entries) {
    const bucket = byKind.get(entry.driverKind);
    if (bucket) {
      bucket.push(entry);
    } else {
      byKind.set(entry.driverKind, [entry]);
    }
  }
  const sorted: Array<OfficeProviderEntry> = [];
  for (const bucket of byKind.values()) {
    const defaults = bucket.filter((entry) => entry.isDefault);
    const customs = bucket.filter((entry) => !entry.isDefault);
    sorted.push(...defaults, ...customs);
  }
  return sorted;
}

export function deriveOfficeProviderEntries(
  providers: ReadonlyArray<ServerProvider>,
  settings?: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> | null,
  projectId: ProjectId | null = null,
): ReadonlyArray<OfficeProviderEntry> {
  const raw = providers.map((snapshot): OfficeProviderEntry => {
    const instanceId = snapshot.instanceId;
    const driverKind = snapshot.driver;
    const isDefault = instanceId === defaultInstanceIdForDriver(driverKind);
    const enabled = settings
      ? resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)
      : snapshot.enabled;
    const accentColor = normalizeProviderAccentColor(snapshot.accentColor);
    const base: OfficeProviderEntry = {
      instanceId,
      driverKind,
      displayName: resolveProviderInstanceDisplayName(snapshot),
      ...(accentColor ? { accentColor } : {}),
      ...(driverKind === "acpRegistry" && snapshot.iconUrl
        ? { acpRegistryIconUrl: snapshot.iconUrl }
        : {}),
      enabled,
      installed: snapshot.installed,
      status: snapshot.status,
      isDefault,
      isAvailable: snapshot.availability !== "unavailable",
      snapshot,
      models: snapshot.models,
    };
    return applyOfficeProviderBranding(base, settings);
  });
  return sortOfficeProviderEntries(raw);
}

export function getVisibleModelsForProvider(
  entry: OfficeProviderEntry,
  providerModelPreferences?: ServerSettings["providerModelPreferences"] | null,
): ReadonlyArray<ServerProviderModel> {
  const prefs = providerModelPreferences?.[entry.instanceId];
  const hiddenSet = new Set(prefs?.hiddenModels ?? []);
  const orderMap = new Map((prefs?.modelOrder ?? []).map((slug, index) => [slug, index] as const));

  const filtered = entry.models.filter((model) => {
    if (entry.driverKind === "antigravity" && model.slug === ANTIGRAVITY_DEFAULT_MODEL) {
      return false;
    }
    return !hiddenSet.has(model.slug);
  });

  if (orderMap.size === 0) return filtered;

  return [...filtered].sort((left, right) => {
    const leftRank = orderMap.get(left.slug) ?? Number.POSITIVE_INFINITY;
    const rightRank = orderMap.get(right.slug) ?? Number.POSITIVE_INFINITY;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return 0;
  });
}

export function buildAvailableOfficeModelOptions(
  entries: ReadonlyArray<OfficeProviderEntry>,
  providerModelPreferences?: ServerSettings["providerModelPreferences"] | null,
): ReadonlyArray<OfficeModelOption> {
  const ready = entries.filter(
    (entry) => isOfficeProviderPickerReady(entry) && entry.models.length > 0,
  );
  const candidates =
    ready.length > 0 ? ready : entries.filter((entry) => entry.enabled && entry.models.length > 0);
  return candidates.flatMap((entry) =>
    getVisibleModelsForProvider(entry, providerModelPreferences).map((model) => ({
      instanceId: entry.instanceId,
      driverKind: entry.driverKind,
      providerLabel: entry.displayName,
      model: model.slug,
      modelName: model.name,
      ...(model.shortName ? { shortName: model.shortName } : {}),
      ...(model.subProvider ? { subProvider: model.subProvider } : {}),
      ...(model.badge ? { badge: model.badge } : {}),
      ...(model.isDefault !== undefined ? { isDefault: model.isDefault } : {}),
      ...(model.isLegacy ? { isLegacy: true } : {}),
      capabilities: model.capabilities,
    })),
  );
}

export function resolveSelectedProviderModel(input: {
  readonly entry: OfficeProviderEntry | null | undefined;
  readonly model: string;
}): ServerProviderModel | undefined {
  const { entry, model } = input;
  if (!entry) return undefined;
  if (entry.driverKind === "antigravity" && model === ANTIGRAVITY_DEFAULT_MODEL) {
    const available = entry.models.filter((item) => item.slug !== ANTIGRAVITY_DEFAULT_MODEL);
    return (
      available.find((item) => item.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      available.find((item) => item.isDefault)
    );
  }
  return entry.models.find((item) => item.slug === model);
}

function withoutPlanAgentOption(caps: ModelCapabilities): ModelCapabilities {
  return {
    ...caps,
    optionDescriptors: (caps.optionDescriptors ?? []).flatMap((descriptor) => {
      if (descriptor.type !== "select" || descriptor.id !== "agent") {
        return [descriptor];
      }
      const options = descriptor.options.filter((option) => option.id !== "plan");
      if (options.length === 0) {
        return [];
      }
      const currentValue =
        descriptor.currentValue && options.some((option) => option.id === descriptor.currentValue)
          ? descriptor.currentValue
          : (options.find((option) => option.isDefault)?.id ?? options[0]?.id);
      return [{ ...descriptor, options, ...(currentValue ? { currentValue } : {}) }];
    }),
  };
}

export function resolveOfficeModelOptionControls(
  capabilities: ModelCapabilities | null | undefined,
  selection: ModelSelection | null | undefined,
): OfficeModelOptionControls {
  const effectiveCaps = withoutPlanAgentOption(capabilities ?? EMPTY_CAPABILITIES);
  const effectiveSelections = withImplicitFastModeDefault(effectiveCaps, selection?.options);
  const descriptors = getProviderOptionDescriptors({
    caps: effectiveCaps,
    selections: effectiveSelections,
  });

  const selects = descriptors.filter(
    (descriptor): descriptor is OfficeSelectDescriptor => descriptor.type === "select",
  );
  const booleans = descriptors.filter(
    (descriptor): descriptor is OfficeBooleanDescriptor => descriptor.type === "boolean",
  );

  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = booleans.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = booleans.find((descriptor) => descriptor.id === "ultracode") ?? null;
  const contextWindowDescriptor =
    selects.find((descriptor) => descriptor.id === "contextWindow") ?? null;

  const columnSelects = selects.filter((descriptor) => descriptor !== speedSelect);
  const columnBooleans = booleans.filter(
    (descriptor) => descriptor !== fastToggle && descriptor !== ultracodeToggle,
  );

  const controls: ReadonlyArray<OfficeColumnControl> = [
    ...columnSelects.map((descriptor) => ({ kind: "select" as const, descriptor })),
    ...columnBooleans.map((descriptor) => ({ kind: "boolean" as const, descriptor })),
  ];
  const effort = controls.find((control) => isReasoningControl(control.descriptor)) ?? null;
  const others = controls.filter((control) => control !== effort);

  return {
    descriptors,
    effort,
    others,
    speedSelect,
    fastToggle,
    ultracodeToggle,
    contextWindowDescriptor,
  };
}

export function applyOfficeModelOption(input: {
  readonly selection: ModelSelection;
  readonly capabilities: ModelCapabilities | null | undefined;
  readonly descriptorId: string;
  readonly value: string | boolean;
}): ModelSelection {
  const { selection, capabilities, descriptorId, value } = input;
  const controls = resolveOfficeModelOptionControls(capabilities, selection);
  const target = controls.descriptors.find((descriptor) => descriptor.id === descriptorId);
  if (!target) return selection;
  if (target.type === "select") {
    if (typeof value !== "string" || !value) return selection;
    if (target.promptInjectedValues?.includes(value)) return selection;
    const choices = selectableProviderOptionChoices(target);
    if (choices.length > 0 && !choices.some((choice) => choice.id === value)) {
      return selection;
    }
  } else if (typeof value !== "boolean") {
    return selection;
  }

  const updated = replaceDescriptorCurrentValue(controls.descriptors, descriptorId, value);
  const nextOptions = buildProviderOptionSelectionsFromDescriptors(updated);
  return nextOptions && nextOptions.length > 0
    ? { instanceId: selection.instanceId, model: selection.model, options: nextOptions }
    : { instanceId: selection.instanceId, model: selection.model };
}

export function describeOfficeModelTrigger(input: {
  readonly entry: OfficeProviderEntry | null | undefined;
  readonly model: ServerProviderModel | null | undefined;
  readonly option: OfficeModelOption | null | undefined;
  readonly selection: ModelSelection | null | undefined;
  readonly fallbackLabel: string;
  readonly onLabel: string;
  readonly offLabel: string;
}): OfficeModelTriggerSummary {
  const { entry, model, option, selection, fallbackLabel, onLabel, offLabel } = input;
  const modelLike = model
    ? {
        name: model.name,
        shortName: model.shortName,
        subProvider: model.subProvider,
      }
    : option
      ? {
          name: option.modelName,
          shortName: option.shortName,
          subProvider: option.subProvider,
        }
      : null;

  const modelTitle = modelLike
    ? getOfficeTriggerDisplayModelName(modelLike, entry?.driverKind ?? option?.driverKind)
    : selection?.model === ANTIGRAVITY_DEFAULT_MODEL
      ? fallbackLabel
      : selection?.model || fallbackLabel;
  const fullModelName = modelLike ? getOfficeDisplayModelName(modelLike) : modelTitle;

  const capabilities = model?.capabilities ?? option?.capabilities;
  const controls = resolveOfficeModelOptionControls(capabilities, selection);
  const hasAnyControls = controls.descriptors.length > 0;
  if (!hasAnyControls) {
    return {
      modelTitle,
      fullModelName,
      effortWord: null,
      fastSpeed: null,
      ultracode: false,
      contextWindow: null,
      detail: null,
    };
  }

  const primarySelect = controls.descriptors.find(
    (descriptor): descriptor is OfficeSelectDescriptor => descriptor.type === "select",
  );
  const display = buildTraitsTriggerDisplay({
    descriptors: controls.descriptors,
    primarySelectDescriptorId: primarySelect?.id ?? null,
    ultrathinkPromptControlled: false,
    modelSelection: selection ?? null,
  });

  const reasoning = controls.effort?.descriptor ?? null;
  let effortWord: string | null = null;
  if (reasoning) {
    if (reasoning.type === "boolean") {
      effortWord =
        reasoning.currentValue === true
          ? `${reasoning.label} ${onLabel}`
          : `${reasoning.label} ${offLabel}`;
    } else {
      const val = getDescriptorStringValue(reasoning, selection ?? null);
      effortWord =
        reasoning.options.find((choice) => choice.id === val)?.label ??
        getProviderOptionCurrentLabel(reasoning, selection ?? null) ??
        (reasoning.id === "thinking" ? reasoning.label : null);
    }
  }

  const fastSpeed =
    display.speedLabel === "Ultrafast"
      ? "Ultrafast"
      : display.speedLabel === "Fast"
        ? "Fast"
        : null;
  const contextWindow = controls.contextWindowDescriptor
    ? (getProviderOptionCurrentLabel(controls.contextWindowDescriptor, selection ?? null) ?? null)
    : null;

  return {
    modelTitle,
    fullModelName,
    effortWord,
    fastSpeed,
    ultracode: display.ultracode,
    contextWindow,
    detail: display.label || null,
  };
}

export function resolveCompatibleOfficeRuntimeMode(input: {
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly managedPolicy?: ManagedPolicySummary | null | undefined;
}): {
  readonly modes: ReadonlyArray<RuntimeMode>;
  readonly mode: RuntimeMode;
  readonly isModeDenied: (mode: RuntimeMode) => boolean;
} {
  const supported =
    input.supportedRuntimeModes && input.supportedRuntimeModes.length > 0
      ? OFFICE_RUNTIME_MODE_ORDER.filter((mode) => input.supportedRuntimeModes!.includes(mode))
      : OFFICE_RUNTIME_MODE_ORDER;
  const ceiling = input.managedPolicy?.limits?.maxRuntimeMode;
  const isModeDenied = (mode: RuntimeMode) => isRuntimeModeAbove(mode, ceiling);
  const allowed = supported.filter((mode) => !isModeDenied(mode));
  const pool = allowed.length > 0 ? allowed : supported;
  const mode = pool.includes(input.runtimeMode)
    ? input.runtimeMode
    : (pool[0] ?? input.runtimeMode);
  return { modes: supported, mode, isModeDenied };
}

function selectableChoicesForDescriptor(
  descriptor: OfficeSelectDescriptor,
): ReadonlyArray<ProviderOptionChoice> {
  if (!descriptor.promptInjectedValues || descriptor.promptInjectedValues.length === 0) {
    return descriptor.options;
  }
  const excluded = new Set(descriptor.promptInjectedValues);
  return descriptor.options.filter((choice) => !excluded.has(choice.id));
}

export function findOfficeReasoningDescriptor(
  capabilities: ModelCapabilities | null | undefined,
): ProviderOptionDescriptor | null {
  const descriptors = capabilities?.optionDescriptors ?? [];
  if (descriptors.length === 0) return null;

  const explicitRole = descriptors.find(
    (descriptor): descriptor is OfficeSelectDescriptor =>
      descriptor.type === "select" &&
      descriptor.role === "reasoning" &&
      selectableChoicesForDescriptor(descriptor).length > 0,
  );
  if (explicitRole) return explicitRole;

  for (const id of REASONING_SELECT_OPTION_IDS) {
    const match = descriptors.find(
      (descriptor): descriptor is OfficeSelectDescriptor =>
        descriptor.type === "select" &&
        descriptor.id === id &&
        selectableChoicesForDescriptor(descriptor).length > 0,
    );
    if (match) return match;
  }

  const thinkingToggle = descriptors.find(
    (descriptor): descriptor is OfficeBooleanDescriptor =>
      descriptor.type === "boolean" && descriptor.id === "thinking",
  );
  return thinkingToggle ?? null;
}

function defaultSelectValue(descriptor: OfficeSelectDescriptor): string | undefined {
  const choices = selectableChoicesForDescriptor(descriptor);
  if (choices.length === 0) return undefined;
  if (descriptor.currentValue && choices.some((choice) => choice.id === descriptor.currentValue)) {
    return descriptor.currentValue;
  }
  return choices.find((choice) => choice.isDefault)?.id ?? choices[0]?.id;
}

export function normalizeOfficeModelOptions(
  capabilities: ModelCapabilities | null | undefined,
  rawOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const descriptors = capabilities?.optionDescriptors ?? [];
  if (descriptors.length === 0) return undefined;

  const descriptorById = new Map(descriptors.map((descriptor) => [descriptor.id, descriptor]));
  const result: Array<ProviderOptionSelection> = [];
  const seen = new Set<string>();

  for (const option of rawOptions ?? []) {
    if (seen.has(option.id)) continue;
    const descriptor = descriptorById.get(option.id);
    if (!descriptor) continue;
    if (descriptor.type === "boolean" && typeof option.value === "boolean") {
      seen.add(option.id);
      result.push({ id: option.id, value: option.value });
    } else if (descriptor.type === "select" && typeof option.value === "string") {
      const choices = selectableChoicesForDescriptor(descriptor);
      if (choices.some((choice) => choice.id === option.value)) {
        seen.add(option.id);
        result.push({ id: option.id, value: option.value });
      }
    }
  }

  const reasoningDescriptor = findOfficeReasoningDescriptor(capabilities);
  if (reasoningDescriptor && !seen.has(reasoningDescriptor.id)) {
    if (reasoningDescriptor.type === "select") {
      const fallback = defaultSelectValue(reasoningDescriptor);
      if (fallback !== undefined) {
        result.push({ id: reasoningDescriptor.id, value: fallback });
      }
    } else if (typeof reasoningDescriptor.currentValue === "boolean") {
      result.push({ id: reasoningDescriptor.id, value: reasoningDescriptor.currentValue });
    }
  }

  return result.length > 0 ? result : undefined;
}

export function resolveOfficeReasoningControl(
  option: OfficeModelOption | null | undefined,
  selection: ModelSelection | null | undefined,
): OfficeReasoningControl | null {
  if (!option) return null;
  const descriptor = findOfficeReasoningDescriptor(option.capabilities);
  if (!descriptor) return null;

  const explicit = selection?.options?.find((entry) => entry.id === descriptor.id)?.value;

  if (descriptor.type === "boolean") {
    const currentValue =
      typeof explicit === "boolean" ? explicit : descriptor.currentValue === true;
    return {
      kind: "boolean",
      id: descriptor.id,
      label: descriptor.label,
      currentValue,
    };
  }

  const choices = selectableChoicesForDescriptor(descriptor);
  if (choices.length === 0) return null;
  const currentValue =
    typeof explicit === "string" && choices.some((choice) => choice.id === explicit)
      ? explicit
      : defaultSelectValue(descriptor);
  const currentLabel =
    choices.find((choice) => choice.id === currentValue)?.label ?? currentValue ?? descriptor.label;

  return {
    kind: "select",
    id: descriptor.id,
    label: descriptor.label,
    currentValue,
    currentLabel,
    choices,
  };
}

function buildNormalizedSelection(
  option: OfficeModelOption,
  rawOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): ModelSelection {
  const options = normalizeOfficeModelOptions(option.capabilities, rawOptions);
  return options
    ? { instanceId: option.instanceId, model: option.model, options }
    : { instanceId: option.instanceId, model: option.model };
}

export function resolveInitialOfficeModelSelection(input: {
  readonly availableModels: ReadonlyArray<OfficeModelOption>;
  readonly storedSelection: ModelSelection | null;
  readonly serverDefault: ModelSelection | null | undefined;
}): ModelSelection | null {
  const { availableModels, storedSelection, serverDefault } = input;
  if (availableModels.length === 0) return null;

  const findOption = (selection: ModelSelection | null | undefined) =>
    selection
      ? availableModels.find(
          (option) =>
            option.instanceId === selection.instanceId && option.model === selection.model,
        )
      : undefined;

  const storedMatch = findOption(storedSelection);
  if (storedMatch && storedSelection) {
    const inheritServerOptions =
      (!storedSelection.options || storedSelection.options.length === 0) &&
      serverDefault !== null &&
      serverDefault !== undefined &&
      serverDefault.instanceId === storedMatch.instanceId &&
      serverDefault.model === storedMatch.model
        ? serverDefault.options
        : storedSelection.options;
    return buildNormalizedSelection(storedMatch, inheritServerOptions);
  }

  const serverDefaultMatch = findOption(serverDefault);
  if (serverDefaultMatch && serverDefault) {
    return buildNormalizedSelection(serverDefaultMatch, serverDefault.options);
  }

  const nonReplay = availableModels.filter((option) => option.instanceId !== "devReplay");
  const fallback =
    nonReplay.find((option) => option.isDefault === true) ?? nonReplay[0] ?? availableModels[0]!;
  return buildNormalizedSelection(fallback, undefined);
}

export function switchOfficeModelSelection(input: {
  readonly current: ModelSelection | null;
  readonly currentOption: OfficeModelOption | null | undefined;
  readonly nextOption: OfficeModelOption;
  readonly serverDefault: ModelSelection | null | undefined;
}): ModelSelection {
  const { current, currentOption, nextOption, serverDefault } = input;
  if (
    current &&
    current.instanceId === nextOption.instanceId &&
    current.model === nextOption.model
  ) {
    return buildNormalizedSelection(nextOption, current.options);
  }

  if (
    serverDefault &&
    serverDefault.instanceId === nextOption.instanceId &&
    serverDefault.model === nextOption.model
  ) {
    return buildNormalizedSelection(nextOption, serverDefault.options);
  }

  // Carry over matching reasoning effort level when switching between models (e.g. high -> high).
  const carriedOptions: Array<ProviderOptionSelection> = [];
  const currentReasoning = resolveOfficeReasoningControl(currentOption, current);
  const nextDescriptor = findOfficeReasoningDescriptor(nextOption.capabilities);
  if (
    currentReasoning?.kind === "select" &&
    currentReasoning.currentValue !== undefined &&
    nextDescriptor?.type === "select"
  ) {
    const nextChoices = selectableChoicesForDescriptor(nextDescriptor);
    if (nextChoices.some((choice) => choice.id === currentReasoning.currentValue)) {
      carriedOptions.push({ id: nextDescriptor.id, value: currentReasoning.currentValue });
    }
  } else if (
    currentReasoning?.kind === "boolean" &&
    nextDescriptor?.type === "boolean" &&
    currentReasoning.id === nextDescriptor.id
  ) {
    carriedOptions.push({ id: nextDescriptor.id, value: currentReasoning.currentValue });
  }

  return buildNormalizedSelection(nextOption, carriedOptions);
}

export function applyOfficeReasoningOption(input: {
  readonly selection: ModelSelection;
  readonly option: OfficeModelOption;
  readonly value: string | boolean;
}): ModelSelection {
  const descriptor = findOfficeReasoningDescriptor(input.option.capabilities);
  if (!descriptor) return input.selection;
  const remaining = (input.selection.options ?? []).filter((entry) => entry.id !== descriptor.id);
  return buildNormalizedSelection(input.option, [
    ...remaining,
    { id: descriptor.id, value: input.value },
  ]);
}

export function parseStoredOfficeModelSelection(raw: string | null): ModelSelection | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      readonly instanceId?: unknown;
      readonly model?: unknown;
      readonly options?: unknown;
    };
    if (
      typeof parsed.instanceId !== "string" ||
      parsed.instanceId.trim().length === 0 ||
      typeof parsed.model !== "string" ||
      parsed.model.trim().length === 0
    ) {
      return null;
    }
    const options: Array<ProviderOptionSelection> = [];
    if (Array.isArray(parsed.options)) {
      for (const item of parsed.options) {
        if (
          typeof item === "object" &&
          item !== null &&
          typeof (item as { readonly id?: unknown }).id === "string" &&
          (item as { readonly id: string }).id.trim().length > 0
        ) {
          const id = (item as { readonly id: string }).id.trim();
          const value = (item as { readonly value?: unknown }).value;
          if (typeof value === "string" && value.trim().length > 0) {
            options.push({ id, value: value.trim() });
          } else if (typeof value === "boolean") {
            options.push({ id, value });
          }
        }
      }
    }
    return options.length > 0
      ? {
          instanceId: ProviderInstanceId.make(parsed.instanceId.trim()),
          model: parsed.model.trim(),
          options,
        }
      : {
          instanceId: ProviderInstanceId.make(parsed.instanceId.trim()),
          model: parsed.model.trim(),
        };
  } catch {
    return null;
  }
}

export function serializeStoredOfficeModelSelection(selection: ModelSelection): string {
  return JSON.stringify({
    instanceId: selection.instanceId,
    model: selection.model,
    ...(selection.options && selection.options.length > 0 ? { options: selection.options } : {}),
  });
}

export function parseStoredOfficeFavorites(raw: string | null): ReadonlyArray<OfficeModelFavorite> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: Array<OfficeModelFavorite> = [];
    for (const item of parsed) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as { readonly provider?: unknown }).provider === "string" &&
        typeof (item as { readonly model?: unknown }).model === "string"
      ) {
        const providerRaw = (item as { readonly provider: string }).provider.trim();
        const model = (item as { readonly model: string }).model.trim();
        if (!providerRaw || !model) continue;
        const key = `${providerRaw}:${model}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ provider: ProviderInstanceId.make(providerRaw), model });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeStoredOfficeFavorites(
  favorites: ReadonlyArray<OfficeModelFavorite>,
): string {
  return JSON.stringify(favorites.map((item) => ({ provider: item.provider, model: item.model })));
}

export function parseStoredOfficeRuntimeMode(raw: string | null): RuntimeMode | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return RUNTIME_MODE_SET.has(trimmed) ? (trimmed as RuntimeMode) : null;
}

export function getDefaultModelSlugForProvider(entry: OfficeProviderEntry): string | undefined {
  return (
    entry.models.find((model) => model.isDefault && !model.isCustom)?.slug ??
    entry.models.find((model) => !model.isCustom)?.slug ??
    entry.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[entry.driverKind]
  );
}
