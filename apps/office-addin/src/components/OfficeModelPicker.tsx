import {
  ProviderDriverKind,
  type ManagedPolicySummary,
  type ModelCapabilities,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  getDescriptorStringValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  LockIcon,
  PenLineIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  StarIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import {
  applyOfficeModelOption,
  deriveOfficeProviderEntries,
  describeOfficeModelTrigger,
  getOfficeDisplayModelName,
  isOfficeProviderPickerReady,
  isOfficeProviderPickerVisible,
  officeProviderModelKey,
  resolveCompatibleOfficeRuntimeMode,
  resolveOfficeModelOptionControls,
  resolveSelectedProviderModel,
  switchOfficeModelSelection,
  type OfficeColumnControl,
  type OfficeModelFavorite,
  type OfficeModelOption,
  type OfficeProviderEntry,
  type OfficeSelectDescriptor,
} from "../hosts/officeModelOptions.logic.ts";
import type { AddinStrings } from "../lib/i18n.ts";
import {
  adjacentOfficePickerTab,
  buildOfficePickerRows,
  collectOfficePickerFlatModels,
  resolveInitialOfficePickerTab,
  type OfficePickerModelItem,
  type OfficePickerRow,
  type OfficePickerTab,
} from "./officeModelPicker.logic.ts";
import { OfficeFastBolt, OfficeProviderIcon } from "./OfficeProviderIcon.tsx";
import { OfficeTooltip } from "./OfficeTooltip.tsx";

export interface OfficeModelPickerProps {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings | null;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly boundProjectId: ProjectId | null;
  readonly availableModels: ReadonlyArray<OfficeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly serverDefaultModelSelection: ModelSelection | null;
  readonly modelFavorites: ReadonlyArray<OfficeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly disabled: boolean;
  readonly strings: AddinStrings;
  readonly onSelectModel: (selection: ModelSelection) => void;
  readonly onToggleFavoriteModel: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onSelectRuntimeMode: (mode: RuntimeMode) => void;
  readonly onRefreshModelCatalog?: () => void;
}

const RUNTIME_MODE_ICON: Record<RuntimeMode, LucideIcon> = {
  "approval-required": LockIcon,
  "auto-accept-edits": PenLineIcon,
  auto: ShieldCheckIcon,
  "full-access": ShieldOffIcon,
};

function isMacNavigator(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { readonly userAgentData?: { readonly platform?: string } })
      .userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function synthesizeFallbackEntries(
  availableModels: ReadonlyArray<OfficeModelOption>,
): ReadonlyArray<OfficeProviderEntry> {
  const byInstance = new Map<
    ProviderInstanceId,
    {
      readonly driverKind: ProviderDriverKind;
      readonly displayName: string;
      readonly models: Array<ServerProviderModel>;
    }
  >();

  for (const option of availableModels) {
    const existing = byInstance.get(option.instanceId);
    const model: ServerProviderModel = {
      slug: option.model,
      name: option.modelName,
      ...(option.shortName ? { shortName: option.shortName } : {}),
      ...(option.subProvider ? { subProvider: option.subProvider } : {}),
      ...(option.badge ? { badge: option.badge } : {}),
      ...(option.isLegacy ? { isLegacy: true } : {}),
      isCustom: false,
      isDefault: option.isDefault ?? false,
      capabilities: option.capabilities ?? { optionDescriptors: [] },
    };
    if (existing) {
      existing.models.push(model);
    } else {
      byInstance.set(option.instanceId, {
        driverKind: option.driverKind ?? ProviderDriverKind.make("codex"),
        displayName: option.providerLabel,
        models: [model],
      });
    }
  }

  return Array.from(byInstance.entries()).map(([instanceId, group]) => ({
    instanceId,
    driverKind: group.driverKind,
    displayName: group.displayName,
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: true,
    isAvailable: true,
    snapshot: {
      instanceId,
      driver: group.driverKind,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "",
      slashCommands: [],
      skills: [],
      models: group.models,
    },
    models: group.models,
  }));
}

function shouldShowProviderBadge(
  entry: OfficeProviderEntry,
  visibleEntries: ReadonlyArray<OfficeProviderEntry>,
): boolean {
  if (entry.driverKind === "openaiCompatible") return false;
  let sameDriverCount = 0;
  for (const candidate of visibleEntries) {
    if (candidate.driverKind === entry.driverKind) {
      sameDriverCount += 1;
      if (sameDriverCount > 1) return true;
    }
  }
  return false;
}

function describeProviderTooltip(entry: OfficeProviderEntry, strings: AddinStrings): string {
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return strings.providerDisabledTooltip(entry.displayName);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return entry.displayName;
  }
  const message = entry.snapshot.message?.trim() || undefined;
  if (entry.status === "error") {
    return strings.providerUnavailableTooltip(entry.displayName, message);
  }
  if (entry.status === "warning") {
    return strings.providerLimitedTooltip(entry.displayName, message);
  }
  return strings.providerNotReadyTooltip(entry.displayName, message);
}

function itemToOfficeModelOption(item: OfficePickerModelItem): OfficeModelOption {
  return {
    instanceId: item.instanceId,
    driverKind: item.driverKind,
    providerLabel: item.instanceDisplayName,
    model: item.slug,
    modelName: item.name,
    ...(item.shortName ? { shortName: item.shortName } : {}),
    ...(item.subProvider ? { subProvider: item.subProvider } : {}),
    ...(item.badge ? { badge: item.badge } : {}),
    ...(item.model.isDefault !== undefined ? { isDefault: item.model.isDefault } : {}),
    ...(item.isLegacy ? { isLegacy: true } : {}),
    ...(item.isUnavailable ? { isUnavailable: true } : {}),
    capabilities: item.model.capabilities,
  };
}

const COLUMN_ROW_CLASS =
  "flex h-[32px] w-full shrink-0 cursor-pointer items-center gap-2 rounded-[6px] px-2 text-left text-[13px] text-[var(--popover-foreground)] outline-none transition-colors hover:bg-[var(--foreground)]/[0.09] focus-visible:bg-[var(--foreground)]/[0.09] disabled:cursor-not-allowed disabled:opacity-55";

const FOOTER_SEGMENT_CLASS =
  "flex h-[24px] cursor-pointer items-center justify-center gap-1 rounded-[6px] px-2 text-[11.5px] text-[var(--muted-foreground)] outline-none transition-colors hover:text-[var(--popover-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-inset";

function OfficeToggleSwitch({
  checked,
  ariaLabel,
  tabIndex,
  onChange,
}: {
  readonly checked: boolean;
  readonly ariaLabel: string;
  readonly tabIndex: number;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-effort-row="true"
      tabIndex={tabIndex}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!checked);
      }}
      className={`relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
        checked
          ? "border-transparent bg-[var(--primary)]"
          : "border-[var(--border)] bg-[var(--input)]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none block size-3.5 rounded-full shadow-xs transition-transform ${
          checked
            ? "translate-x-[15px] bg-[var(--primary-foreground)]"
            : "translate-x-[1px] bg-[var(--popover-foreground)]/80"
        }`}
      />
    </button>
  );
}

function OfficePermissionsMenu({
  runtimeMode,
  modes,
  isModeDenied,
  managedPolicy,
  open,
  onToggle,
  onClose,
  onSelectMode,
  strings,
}: {
  readonly runtimeMode: RuntimeMode;
  readonly modes: ReadonlyArray<RuntimeMode>;
  readonly isModeDenied: (mode: RuntimeMode) => boolean;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly onSelectMode: (mode: RuntimeMode) => void;
  readonly strings: AddinStrings;
}) {
  const [previewMode, setPreviewMode] = useState<RuntimeMode | null>(null);
  const groupRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const checked =
        groupRef.current?.querySelector<HTMLButtonElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        ) ?? groupRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
      checked?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const currentLabel = strings.runtimeModeLabels[runtimeMode];
  const CurrentIcon = RUNTIME_MODE_ICON[runtimeMode];
  const shownMode = previewMode ?? runtimeMode;
  const ceiling = managedPolicy?.limits?.maxRuntimeMode;

  const getDeniedReason = (mode: RuntimeMode): string | undefined => {
    if (!isModeDenied(mode) || !ceiling || !managedPolicy) return undefined;
    return strings.managedRuntimeModeDenied(
      managedPolicy.organization,
      strings.runtimeModeLabels[ceiling],
    );
  };

  const shownDeniedReason = getDeniedReason(shownMode);

  return (
    <div className="relative ms-auto">
      <button
        ref={triggerRef}
        type="button"
        data-office-permissions-trigger="true"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={strings.permissionsAria(currentLabel)}
        onClick={() => {
          setPreviewMode(null);
          onToggle();
        }}
        className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-[12px] outline-none transition-colors hover:bg-[var(--foreground)]/[0.09] hover:text-[var(--popover-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-inset ${
          open
            ? "bg-[var(--foreground)]/[0.09] text-[var(--popover-foreground)]"
            : "text-[var(--muted-foreground)]"
        }`}
      >
        <CurrentIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{currentLabel}</span>
        <ChevronUpIcon
          aria-hidden="true"
          className={`size-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={strings.permissionsLabel}
          data-office-permissions-popup="true"
          className="dropdown-glass absolute right-0 bottom-full z-40 mb-1.5 w-[min(288px,calc(100vw-36px))] rounded-[var(--radius)] border border-[var(--border)] p-1 shadow-[var(--shadow-popover)]"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setPreviewMode(null);
              onClose();
              triggerRef.current?.focus();
            }
          }}
        >
          <div className="grid gap-1.5 px-2 py-1.5">
            <div className="text-[11.5px] font-medium text-[var(--muted-foreground)]">
              {strings.permissionsLabel}
            </div>
            <div
              ref={groupRef}
              role="radiogroup"
              aria-label={strings.permissionsLabel}
              className="flex rounded-[8px] bg-[var(--input)]/45 p-0.5"
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    '[role="menuitemradio"]:not(:disabled)',
                  ),
                );
                const index = items.findIndex((item) => item === document.activeElement);
                const next = items[index + (event.key === "ArrowRight" ? 1 : -1)];
                if (index < 0 || !next) return;
                event.preventDefault();
                event.stopPropagation();
                next.focus();
              }}
            >
              {modes.map((mode) => {
                const ModeIcon = RUNTIME_MODE_ICON[mode];
                const denied = getDeniedReason(mode) !== undefined;
                const checked = mode === runtimeMode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={checked}
                    aria-label={strings.runtimeModeLabels[mode]}
                    aria-describedby={`${descriptionId}-${mode}`}
                    disabled={denied}
                    onMouseEnter={() => setPreviewMode(mode)}
                    onMouseLeave={() => setPreviewMode(null)}
                    onPointerEnter={() => setPreviewMode(mode)}
                    onPointerLeave={() => setPreviewMode(null)}
                    onFocus={() => setPreviewMode(mode)}
                    onBlur={() => setPreviewMode(null)}
                    onClick={() => {
                      if (denied) return;
                      if (mode !== runtimeMode) {
                        onSelectMode(mode);
                      }
                      setPreviewMode(null);
                      onClose();
                      triggerRef.current?.focus();
                    }}
                    className={`flex h-6 flex-1 cursor-pointer items-center justify-center outline-none transition-colors first:rounded-l-[6px] last:rounded-r-[6px] focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-40 ${
                      checked
                        ? "bg-[var(--input)]/80 text-[var(--popover-foreground)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--popover-foreground)]"
                    }`}
                  >
                    <ModeIcon aria-hidden="true" className="size-3.5" />
                  </button>
                );
              })}
            </div>

            {modes.map((mode) => (
              <span key={mode} id={`${descriptionId}-${mode}`} className="sr-only">
                {getDeniedReason(mode) ?? strings.runtimeModeDescriptions[mode]}
              </span>
            ))}

            <div className="grid gap-0.5" aria-hidden="true">
              <span
                className={`text-[13px] leading-snug ${
                  shownMode === runtimeMode
                    ? "text-[var(--popover-foreground)]"
                    : "text-[var(--muted-foreground)]"
                }`}
              >
                {strings.runtimeModeLabels[shownMode]}
              </span>
              <span className="min-h-8 text-[11.5px] leading-4 text-[var(--muted-foreground)]">
                {shownDeniedReason ?? strings.runtimeModeDescriptions[shownMode]}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function OfficeModelPicker({
  providers,
  serverSettings,
  managedPolicy,
  boundProjectId,
  availableModels,
  selectedModel,
  serverDefaultModelSelection,
  modelFavorites,
  runtimeMode,
  disabled,
  strings,
  onSelectModel,
  onToggleFavoriteModel,
  onSelectRuntimeMode,
  onRefreshModelCatalog,
}: OfficeModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [selectedTab, setSelectedTab] = useState<OfficePickerTab>("favorites");
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [openSelectOption, setOpenSelectOption] = useState<{
    readonly modelKey: string;
    readonly descriptorId: string;
  } | null>(null);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [hoveredRailInstanceId, setHoveredRailInstanceId] = useState<ProviderInstanceId | null>(
    null,
  );

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const effortContainerRef = useRef<HTMLDivElement | null>(null);

  const isMacPlatform = useMemo(() => isMacNavigator(), []);

  const providerEntries = useMemo(() => {
    if (providers.length > 0) {
      return deriveOfficeProviderEntries(providers, serverSettings, boundProjectId);
    }
    return synthesizeFallbackEntries(availableModels);
  }, [providers, serverSettings, boundProjectId, availableModels]);

  const visibleEntries = useMemo(
    () => providerEntries.filter(isOfficeProviderPickerVisible),
    [providerEntries],
  );

  const activeModelOption = useMemo(() => {
    if (selectedModel) {
      const match = availableModels.find(
        (opt) => opt.instanceId === selectedModel.instanceId && opt.model === selectedModel.model,
      );
      if (match) return match;
    }
    return availableModels[0] ?? null;
  }, [availableModels, selectedModel]);

  const activeSelection: ModelSelection | null = useMemo(
    () =>
      selectedModel ??
      (activeModelOption
        ? { instanceId: activeModelOption.instanceId, model: activeModelOption.model }
        : null),
    [selectedModel, activeModelOption],
  );

  const selectedEntry = useMemo(
    () =>
      activeSelection
        ? (providerEntries.find((entry) => entry.instanceId === activeSelection.instanceId) ?? null)
        : null,
    [providerEntries, activeSelection],
  );

  const selectedProviderModel = useMemo(
    () =>
      activeSelection
        ? resolveSelectedProviderModel({ entry: selectedEntry, model: activeSelection.model })
        : undefined,
    [selectedEntry, activeSelection],
  );

  const activeModelKey = activeSelection
    ? `${activeSelection.instanceId}::${selectedProviderModel?.slug ?? activeSelection.model}`
    : null;

  const activeCapabilities: ModelCapabilities | null =
    selectedProviderModel?.capabilities ?? activeModelOption?.capabilities ?? null;

  const optionControls = useMemo(
    () => resolveOfficeModelOptionControls(activeCapabilities, activeSelection),
    [activeCapabilities, activeSelection],
  );

  const triggerSummary = useMemo(
    () =>
      describeOfficeModelTrigger({
        entry: selectedEntry,
        model: selectedProviderModel ?? null,
        option: activeModelOption,
        selection: activeSelection,
        fallbackLabel: strings.selectModel,
        onLabel: strings.optionOn,
        offLabel: strings.optionOff,
      }),
    [selectedEntry, selectedProviderModel, activeModelOption, activeSelection, strings],
  );

  const flatModels = useMemo(
    () =>
      collectOfficePickerFlatModels({
        entries: providerEntries,
        providerModelPreferences: serverSettings?.providerModelPreferences ?? null,
        activeInstanceId: activeSelection?.instanceId ?? null,
        activeModelSlug: selectedProviderModel?.slug ?? activeSelection?.model ?? null,
      }),
    [
      providerEntries,
      serverSettings?.providerModelPreferences,
      activeSelection,
      selectedProviderModel?.slug,
    ],
  );

  const favoritesSet = useMemo(
    () =>
      new Set(
        modelFavorites.map((favorite) => officeProviderModelKey(favorite.provider, favorite.model)),
      ),
    [modelFavorites],
  );

  const effectiveTab: OfficePickerTab =
    selectedTab === "favorites" || visibleEntries.some((entry) => entry.instanceId === selectedTab)
      ? selectedTab
      : resolveInitialOfficePickerTab({
          entries: providerEntries,
          flatModels,
          favorites: modelFavorites,
          activeInstanceId: activeSelection?.instanceId ?? null,
        });

  const isSearching = searchQuery.trim().length > 0;

  const { rows, jumpLabelByKey, jumpTargetKeys } = useMemo(
    () =>
      buildOfficePickerRows({
        entries: providerEntries,
        flatModels,
        selectedTab: effectiveTab,
        searchQuery,
        favoritesSet,
        expandedLegacyInstances,
        expandedSubProviderKeys,
        isMacPlatform,
      }),
    [
      providerEntries,
      flatModels,
      effectiveTab,
      searchQuery,
      favoritesSet,
      expandedLegacyInstances,
      expandedSubProviderKeys,
      isMacPlatform,
    ],
  );

  const activeHighlightedKey = useMemo(() => {
    if (highlightedKey && rows.some((row) => row.key === highlightedKey)) {
      return highlightedKey;
    }
    if (activeModelKey && rows.some((row) => row.key === activeModelKey)) {
      return activeModelKey;
    }
    return rows[0]?.key ?? null;
  }, [highlightedKey, rows, activeModelKey]);

  const activeSubOptionDescriptor: OfficeSelectDescriptor | null = useMemo(() => {
    if (!openSelectOption || !activeModelKey || openSelectOption.modelKey !== activeModelKey) {
      return null;
    }
    const found = optionControls.others.find(
      (
        control,
      ): control is { readonly kind: "select"; readonly descriptor: OfficeSelectDescriptor } =>
        control.kind === "select" && control.descriptor.id === openSelectOption.descriptorId,
    );
    return found?.descriptor ?? null;
  }, [openSelectOption, activeModelKey, optionControls.others]);

  const compatibleRuntime = useMemo(
    () =>
      resolveCompatibleOfficeRuntimeMode({
        runtimeMode,
        supportedRuntimeModes: selectedEntry?.snapshot.supportedRuntimeModes,
        managedPolicy,
      }),
    [runtimeMode, selectedEntry?.snapshot.supportedRuntimeModes, managedPolicy],
  );

  const activeDriverKind =
    selectedEntry?.driverKind ?? activeModelOption?.driverKind ?? ProviderDriverKind.make("codex");
  const activeProviderDisplayName =
    selectedEntry?.displayName ?? activeModelOption?.providerLabel ?? "";
  const showActiveInstanceBadge = selectedEntry
    ? shouldShowProviderBadge(selectedEntry, visibleEntries)
    : false;
  const activeModelIsUnavailable =
    selectedEntry !== null && !isOfficeProviderPickerReady(selectedEntry);

  const closePicker = (returnFocus = false) => {
    setOpen(false);
    setPermissionsOpen(false);
    setOpenSelectOption(null);
    setSearchQuery("");
    if (returnFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const openPicker = () => {
    if (disabled) return;
    const initialTab = resolveInitialOfficePickerTab({
      entries: providerEntries,
      flatModels,
      favorites: modelFavorites,
      activeInstanceId: activeSelection?.instanceId ?? null,
    });
    setSelectedTab(initialTab);
    setSearchQuery("");
    setHighlightedKey(activeModelKey);
    setOpenSelectOption(null);
    setPermissionsOpen(false);
    setOpen(true);
    onRefreshModelCatalog?.();
  };

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setPermissionsOpen(false);
      setOpenSelectOption(null);
      setSearchQuery("");
    };
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (permissionsOpen) {
        setPermissionsOpen(false);
        return;
      }
      if (activeSubOptionDescriptor) {
        setOpenSelectOption(null);
        return;
      }
      setOpen(false);
      setPermissionsOpen(false);
      setOpenSelectOption(null);
      setSearchQuery("");
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, [open, permissionsOpen, activeSubOptionDescriptor]);

  useLayoutEffect(() => {
    const indicator = indicatorRef.current;
    const content = sidebarContentRef.current;
    if (!indicator || !content || !open || isSearching) return;
    const targetTab =
      effectiveTab === "favorites"
        ? "favorites"
        : visibleEntries.find((entry) => entry.instanceId === effectiveTab)?.instanceId;
    const selectedItem = targetTab
      ? Array.from(content.querySelectorAll<HTMLElement>("[data-model-picker-provider]")).find(
          (element) => element.dataset.modelPickerProvider === targetTab,
        )
      : undefined;
    if (!selectedItem) {
      indicator.style.opacity = "0";
      return;
    }
    indicator.style.top = `${selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10}px`;
    indicator.style.opacity = "1";
  }, [open, isSearching, effectiveTab, visibleEntries]);

  const handleSelectPickerItem = (item: OfficePickerModelItem) => {
    if (item.isUnavailable) return;
    const nextOption = itemToOfficeModelOption(item);
    const nextSelection = switchOfficeModelSelection({
      current: activeSelection,
      currentOption: activeModelOption,
      nextOption,
      serverDefault: serverDefaultModelSelection,
    });
    setOpenSelectOption(null);
    onSelectModel(nextSelection);
  };

  const handleActivateRow = (row: OfficePickerRow) => {
    if (row.kind === "model") {
      handleSelectPickerItem(row.item);
      return;
    }
    if (row.kind === "legacy-toggle") {
      setExpandedLegacyInstances((prev) => {
        const next = new Set(prev);
        if (next.has(row.instanceId)) {
          next.delete(row.instanceId);
        } else {
          next.add(row.instanceId);
        }
        return next;
      });
      return;
    }
    if (row.unavailableReason) return;
    setExpandedSubProviderKeys((prev) => {
      const next = new Set(prev);
      if (next.has(row.key)) {
        next.delete(row.key);
      } else {
        next.add(row.key);
      }
      return next;
    });
  };

  const handleOptionChange = (descriptorId: string, value: string | boolean) => {
    if (!activeSelection) return;
    onSelectModel(
      applyOfficeModelOption({
        selection: activeSelection,
        capabilities: activeCapabilities,
        descriptorId,
        value,
      }),
    );
  };

  const scrollRowIntoView = (rowKey: string) => {
    window.requestAnimationFrame(() => {
      const container = listRef.current;
      if (!container) return;
      const target = Array.from(
        container.querySelectorAll<HTMLElement>("[data-office-picker-row]"),
      ).find((el) => el.dataset.officePickerRow === rowKey);
      target?.scrollIntoView({ block: "nearest" });
    });
  };

  const focusEffortPane = () => {
    const container = effortContainerRef.current;
    if (!container) return;
    const target =
      container.querySelector<HTMLButtonElement>('[data-effort-row="true"][aria-checked="true"]') ??
      container.querySelector<HTMLButtonElement>('[data-effort-row="true"]:not(:disabled)');
    target?.focus();
    target?.scrollIntoView({ block: "nearest" });
  };

  const focusSidebarTab = (tab: OfficePickerTab) => {
    const content = sidebarContentRef.current;
    if (!content) return;
    const button = Array.from(
      content.querySelectorAll<HTMLButtonElement>("[data-model-picker-provider] button"),
    ).find(
      (el) =>
        el.closest<HTMLElement>("[data-model-picker-provider]")?.dataset.modelPickerProvider ===
        tab,
    );
    button?.focus();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (
      (isMacPlatform ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key >= "1" &&
      event.key <= "9"
    ) {
      const targetKey = jumpTargetKeys[Number(event.key) - 1];
      const match = targetKey ? flatModels.find((item) => item.key === targetKey) : undefined;
      if (match && !match.isUnavailable) {
        event.preventDefault();
        handleSelectPickerItem(match);
        setHighlightedKey(match.key);
      }
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (rows.length === 0) return;
      event.preventDefault();
      const currentIndex = rows.findIndex((row) => row.key === activeHighlightedKey);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex =
        currentIndex < 0
          ? delta > 0
            ? 0
            : rows.length - 1
          : Math.min(rows.length - 1, Math.max(0, currentIndex + delta));
      const nextRow = rows[nextIndex];
      if (nextRow) {
        setHighlightedKey(nextRow.key);
        scrollRowIntoView(nextRow.key);
      }
      return;
    }

    if (event.key === "Enter") {
      const activeRow = rows.find((row) => row.key === activeHighlightedKey);
      if (activeRow) {
        event.preventDefault();
        handleActivateRow(activeRow);
      }
      return;
    }

    if (
      event.key === "ArrowLeft" &&
      !isSearching &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0
    ) {
      event.preventDefault();
      focusSidebarTab(effectiveTab);
      return;
    }

    if (
      event.key === "ArrowRight" &&
      event.currentTarget.selectionStart === event.currentTarget.value.length &&
      event.currentTarget.selectionEnd === event.currentTarget.value.length
    ) {
      event.preventDefault();
      focusEffortPane();
    }
  };

  const handleEffortKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (activeSubOptionDescriptor) {
        setOpenSelectOption(null);
      } else {
        searchInputRef.current?.focus();
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[data-effort-row="true"]:not(:disabled)',
      ),
    );
    const index = buttons.findIndex((btn) => btn === document.activeElement);
    if (buttons.length === 0) return;
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next =
      index < 0 ? buttons[0] : buttons[Math.min(buttons.length - 1, Math.max(0, index + delta))];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  };

  const triggerTooltip = triggerSummary.detail
    ? `${triggerSummary.fullModelName} · ${triggerSummary.detail}`
    : triggerSummary.fullModelName;

  const effortHeaderLabel =
    optionControls.effort?.descriptor.label ??
    (optionControls.others.length > 0 ? strings.optionsHeading : strings.effortHeading);

  const renderEffortControl = (control: OfficeColumnControl) => {
    if (control.kind === "boolean") {
      const checked = control.descriptor.currentValue === true;
      return (
        <div
          role="radiogroup"
          aria-label={control.descriptor.label}
          className="flex flex-col gap-0.5"
        >
          {([true, false] as const).map((value) => {
            const selected = checked === value;
            return (
              <button
                key={String(value)}
                type="button"
                role="radio"
                aria-checked={selected}
                data-effort-row="true"
                tabIndex={selected ? 0 : -1}
                onClick={() => handleOptionChange(control.descriptor.id, value)}
                className={COLUMN_ROW_CLASS}
              >
                <span className="min-w-0 flex-1 truncate">
                  {value ? strings.optionOn : strings.optionOff}
                </span>
                {selected && <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
      );
    }

    const choices = selectableProviderOptionChoices(control.descriptor);
    const currentValue = getDescriptorStringValue(control.descriptor, activeSelection);
    const hasMatch = choices.some((choice) => choice.id === currentValue);
    return (
      <div
        role="radiogroup"
        aria-label={control.descriptor.label}
        className="flex flex-col gap-0.5"
      >
        {choices.map((choice, index) => {
          const selected = choice.id === currentValue;
          return (
            <OfficeTooltip key={choice.id} label={choice.description} className="block w-full">
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                data-effort-row="true"
                tabIndex={hasMatch ? (selected ? 0 : -1) : index === 0 ? 0 : -1}
                onClick={() => handleOptionChange(control.descriptor.id, choice.id)}
                className={COLUMN_ROW_CLASS}
              >
                <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                {selected ? (
                  <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                ) : choice.isDefault ? (
                  <span className="shrink-0 text-[11px] text-[var(--muted-foreground)]/70">
                    {strings.defaultOptionBadge}
                  </span>
                ) : null}
              </button>
            </OfficeTooltip>
          );
        })}
      </div>
    );
  };

  return (
    <>
      <OfficeTooltip label={open ? undefined : triggerTooltip}>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${strings.selectModel}: ${triggerTooltip}`}
          onClick={() => (open ? closePicker() : openPicker())}
          className={`group/model-trigger inline-flex h-[30px] max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[var(--control-radius)] px-2 text-[12.5px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:pointer-events-none disabled:opacity-50 ${
            open
              ? "bg-[var(--foreground)]/[0.09] text-[var(--foreground)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--foreground)]/[0.08] hover:text-[var(--foreground)]"
          }`}
        >
          <OfficeProviderIcon
            driverKind={activeDriverKind}
            displayName={activeProviderDisplayName}
            accentColor={selectedEntry?.accentColor}
            acpRegistryAgentId={selectedEntry?.acpRegistryAgentId}
            acpRegistryIconUrl={selectedEntry?.acpRegistryIconUrl}
            showBadge={showActiveInstanceBadge}
            className="size-[16px] shrink-0"
            iconClassName="size-[16px]"
            indicatorBackground="var(--surface-raised)"
          />
          <span className="min-w-0 truncate">{triggerSummary.modelTitle}</span>
          {(triggerSummary.effortWord ||
            triggerSummary.fastSpeed ||
            triggerSummary.ultracode ||
            triggerSummary.contextWindow) && (
            <span
              className={`flex shrink-0 items-center gap-1.5 transition-colors ${
                open
                  ? "text-[var(--foreground)]/85"
                  : "text-[var(--muted-foreground)] group-hover/model-trigger:text-[var(--foreground)]"
              }`}
            >
              {triggerSummary.effortWord && (
                <span className="max-w-20 truncate">{triggerSummary.effortWord}</span>
              )}
              {triggerSummary.fastSpeed && (
                <OfficeFastBolt ultra={triggerSummary.fastSpeed === "Ultrafast"} />
              )}
              {triggerSummary.ultracode && (
                <WorkflowIcon aria-hidden="true" className="size-3 shrink-0" />
              )}
              {triggerSummary.contextWindow && (
                <span className="max-w-20 truncate text-[11px]">
                  {triggerSummary.contextWindow}
                </span>
              )}
            </span>
          )}
        </button>
      </OfficeTooltip>

      {open && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={strings.selectModel}
          data-office-model-picker-popup="true"
          className="dropdown-glass absolute right-0 bottom-full left-0 z-30 mb-2 flex max-h-[calc(100vh-104px)] flex-col rounded-[var(--radius)] border border-[var(--border)] text-[var(--popover-foreground)] shadow-[var(--shadow-popover)] min-[568px]:left-auto min-[568px]:w-[552px] min-[568px]:max-w-full"
          onPointerDown={(event) => {
            if (!permissionsOpen) return;
            const target = event.target as HTMLElement | null;
            if (
              target?.closest('[data-office-permissions-popup="true"]') ||
              target?.closest('[data-office-permissions-trigger="true"]')
            ) {
              return;
            }
            setPermissionsOpen(false);
          }}
        >
          {/* Main multi-pane body: 3 columns on >=568px, stacked rail+list over effort on narrow Office taskpanes */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[var(--radius)] min-[568px]:h-[346px] min-[568px]:flex-none min-[568px]:flex-row">
            {/* Left/Top: Provider Sidebar Rail + Searchable Model List */}
            <div className="flex h-[min(212px,33vh)] min-h-0 min-w-0 flex-row min-[568px]:h-auto min-[568px]:w-[360px] min-[568px]:shrink-0">
              {!isSearching && (
                <div
                  role="toolbar"
                  aria-label={strings.providersLabel}
                  aria-orientation="vertical"
                  data-model-picker-sidebar="true"
                  className="w-[44px] shrink-0 overflow-hidden bg-[var(--popover-muted)]/30"
                  onKeyDown={(event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    if (event.key === "ArrowRight") {
                      event.preventDefault();
                      searchInputRef.current?.focus();
                      return;
                    }
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      const nextTab = adjacentOfficePickerTab({
                        entries: providerEntries,
                        currentTab: effectiveTab,
                        direction: event.key === "ArrowDown" ? 1 : -1,
                      });
                      setSelectedTab(nextTab);
                      setHighlightedKey(null);
                      focusSidebarTab(nextTab);
                    }
                  }}
                >
                  <div className="h-full overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    <div
                      ref={sidebarContentRef}
                      className="relative flex min-h-full flex-col gap-1 p-1"
                    >
                      <div
                        ref={indicatorRef}
                        data-model-picker-selected-indicator="true"
                        style={{ opacity: 0 }}
                        className="pointer-events-none absolute right-1 z-10 h-5 w-[3px] rounded-full bg-[var(--primary)] transition-[top,opacity] duration-200 ease-out"
                      />

                      <div className="relative w-full" data-model-picker-provider="favorites">
                        <OfficeTooltip
                          label={strings.modelFavorites}
                          side="right"
                          className="block w-full"
                        >
                          <button
                            type="button"
                            aria-label={strings.modelFavorites}
                            aria-pressed={effectiveTab === "favorites"}
                            onClick={() => {
                              setSelectedTab("favorites");
                              setHighlightedKey(null);
                              searchInputRef.current?.focus({ preventScroll: true });
                            }}
                            className="relative isolate flex aspect-square w-full cursor-pointer items-center justify-center rounded-[6px] text-[var(--popover-foreground)] outline-none transition-colors hover:bg-[var(--foreground)]/10 focus-visible:bg-[var(--foreground)]/10"
                          >
                            <StarIcon
                              aria-hidden="true"
                              className="size-[19px] shrink-0 fill-current"
                            />
                          </button>
                        </OfficeTooltip>
                      </div>

                      <div className="border-b border-[var(--border)]/70" aria-hidden="true" />

                      {visibleEntries.map((entry) => {
                        const isReady = isOfficeProviderPickerReady(entry);
                        const isActiveProvider = activeSelection?.instanceId === entry.instanceId;
                        const isTabDisabled = !isReady && !isActiveProvider;
                        const isSelected = effectiveTab === entry.instanceId;
                        const isHovered = hoveredRailInstanceId === entry.instanceId;
                        const showBadge = shouldShowProviderBadge(entry, visibleEntries);
                        const tooltip = describeProviderTooltip(entry, strings);

                        return (
                          <div
                            key={entry.instanceId}
                            className="relative w-full"
                            data-model-picker-provider={entry.instanceId}
                          >
                            <OfficeTooltip label={tooltip} side="right" className="block w-full">
                              <button
                                type="button"
                                disabled={isTabDisabled}
                                aria-label={tooltip}
                                aria-pressed={isSelected}
                                onMouseEnter={() => setHoveredRailInstanceId(entry.instanceId)}
                                onMouseLeave={() =>
                                  setHoveredRailInstanceId((cur) =>
                                    cur === entry.instanceId ? null : cur,
                                  )
                                }
                                onFocus={() => setHoveredRailInstanceId(entry.instanceId)}
                                onBlur={() =>
                                  setHoveredRailInstanceId((cur) =>
                                    cur === entry.instanceId ? null : cur,
                                  )
                                }
                                onClick={() => {
                                  if (isTabDisabled) return;
                                  setSelectedTab(entry.instanceId);
                                  setHighlightedKey(null);
                                  searchInputRef.current?.focus({ preventScroll: true });
                                }}
                                className={`relative isolate flex aspect-square w-full cursor-pointer items-center justify-center rounded-[6px] outline-none transition-colors hover:bg-[var(--foreground)]/10 focus-visible:bg-[var(--foreground)]/10 ${
                                  isTabDisabled
                                    ? "cursor-not-allowed opacity-45 hover:bg-transparent"
                                    : ""
                                }`}
                              >
                                <OfficeProviderIcon
                                  driverKind={entry.driverKind}
                                  displayName={entry.displayName}
                                  accentColor={entry.accentColor}
                                  acpRegistryAgentId={entry.acpRegistryAgentId}
                                  acpRegistryIconUrl={entry.acpRegistryIconUrl}
                                  showBadge={showBadge}
                                  className="size-[24px]"
                                  iconClassName="size-[20px]"
                                  indicatorBackground={
                                    isHovered && !isTabDisabled
                                      ? "var(--accent)"
                                      : isSelected
                                        ? "var(--popover)"
                                        : "var(--popover-muted)"
                                  }
                                />
                              </button>
                            </OfficeTooltip>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Search Header + Scrollable Model List */}
              <div
                className={`flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--popover-muted)]/40 ${
                  !isSearching ? "border-l border-[var(--border)]/70" : ""
                }`}
              >
                <div className="shrink-0 px-3 pt-2.5">
                  <div className="flex h-[33px] items-center gap-2 border-b border-[var(--border)]/70 pb-1.5 transition-colors focus-within:border-[var(--ring)]">
                    <SearchIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-[var(--muted-foreground)]"
                    />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(event) => {
                        setSearchQuery(event.target.value);
                        setHighlightedKey(null);
                      }}
                      onKeyDown={handleSearchKeyDown}
                      placeholder={strings.searchModelsPlaceholder}
                      aria-label={strings.searchModelsPlaceholder}
                      className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--popover-foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none"
                    />
                  </div>
                </div>

                <div
                  ref={listRef}
                  role="listbox"
                  aria-label={strings.selectModel}
                  className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2 pb-1.5"
                >
                  {rows.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center px-3 py-6 text-center text-[12.5px] text-[var(--muted-foreground)]">
                      {!isSearching && effectiveTab === "favorites"
                        ? strings.noFavoritesYet
                        : strings.noModelsFound}
                    </div>
                  ) : (
                    rows.map((row) => {
                      const isHighlighted = row.key === activeHighlightedKey;

                      if (row.kind === "legacy-toggle") {
                        return (
                          <button
                            key={row.key}
                            type="button"
                            data-office-picker-row={row.key}
                            onMouseEnter={() => setHighlightedKey(row.key)}
                            onClick={() => handleActivateRow(row)}
                            className={`flex h-8 w-full shrink-0 cursor-pointer items-center rounded-[6px] px-2 text-left text-[12.5px] text-[var(--muted-foreground)] outline-none transition-colors hover:text-[var(--popover-foreground)] ${
                              isHighlighted ? "bg-[var(--foreground)]/[0.09]" : ""
                            }`}
                          >
                            {row.expanded ? strings.showLessModels : strings.showMoreModels}
                          </button>
                        );
                      }

                      if (row.kind === "sub-provider-header") {
                        const isSectionDisabled = Boolean(row.unavailableReason);
                        return (
                          <OfficeTooltip
                            key={row.key}
                            label={row.unavailableReason}
                            className="block w-full"
                          >
                            <button
                              type="button"
                              disabled={isSectionDisabled}
                              data-office-picker-row={row.key}
                              onMouseEnter={() => setHighlightedKey(row.key)}
                              onClick={() => handleActivateRow(row)}
                              className={`flex h-8 w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-left text-[12.5px] text-[var(--muted-foreground)] outline-none transition-colors hover:text-[var(--popover-foreground)] disabled:cursor-not-allowed disabled:opacity-50 ${
                                isHighlighted && !isSectionDisabled
                                  ? "bg-[var(--foreground)]/[0.09]"
                                  : ""
                              }`}
                            >
                              <ChevronRightIcon
                                aria-hidden="true"
                                className={`size-3.5 shrink-0 transition-transform ${
                                  row.expanded ? "rotate-90" : ""
                                }`}
                              />
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {row.name}
                              </span>
                              <span className="shrink-0 text-[11px] opacity-70">
                                {row.modelCount}
                              </span>
                            </button>
                          </OfficeTooltip>
                        );
                      }

                      const { item } = row;
                      const isSelected = row.key === activeModelKey;
                      const isFavorite = favoritesSet.has(
                        officeProviderModelKey(item.instanceId, item.slug),
                      );
                      const favoriteStarOnHover = !isSearching && effectiveTab === "favorites";
                      const jumpLabel = jumpLabelByKey.get(row.key) ?? null;
                      const entry = providerEntries.find((e) => e.instanceId === item.instanceId);
                      const showBadge = entry
                        ? shouldShowProviderBadge(entry, visibleEntries)
                        : false;
                      const displayName = getOfficeDisplayModelName({
                        name: item.name,
                        subProvider: item.subProvider,
                      });

                      return (
                        <div
                          key={row.key}
                          role="option"
                          aria-selected={isSelected}
                          aria-disabled={item.isUnavailable || undefined}
                          data-office-picker-row={row.key}
                          data-highlighted={isHighlighted || undefined}
                          onMouseEnter={() => setHighlightedKey(row.key)}
                          onClick={() => handleSelectPickerItem(item)}
                          className={`group flex h-[32px] w-full shrink-0 items-center gap-2 rounded-[6px] px-2 text-left outline-none transition-colors ${
                            item.isUnavailable ? "cursor-not-allowed opacity-55" : "cursor-pointer"
                          } ${isHighlighted ? "bg-[var(--foreground)]/[0.09]" : ""}`}
                        >
                          <OfficeProviderIcon
                            driverKind={item.driverKind}
                            displayName={item.instanceDisplayName}
                            accentColor={item.instanceAccentColor}
                            acpRegistryAgentId={item.acpRegistryAgentId}
                            acpRegistryIconUrl={item.acpRegistryIconUrl}
                            showBadge={showBadge}
                            className="size-[16px] shrink-0"
                            iconClassName="size-[16px]"
                            indicatorBackground="var(--popover)"
                          />

                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span
                              className="min-w-0 truncate text-[13px] font-normal leading-snug text-[var(--popover-foreground)]"
                              onPointerEnter={(event) => {
                                const el = event.currentTarget;
                                el.title = el.scrollWidth > el.clientWidth ? displayName : "";
                              }}
                            >
                              {displayName}
                            </span>
                            {isSelected && (
                              <CheckIcon
                                aria-hidden="true"
                                className="size-3.5 shrink-0 text-[var(--popover-foreground)]/80"
                              />
                            )}
                            {item.subProvider && (
                              <span className="min-w-0 shrink truncate text-[11px] text-[var(--muted-foreground)]/70">
                                {item.subProvider}
                              </span>
                            )}
                            {item.badge === "new" && (
                              <span className="shrink-0 rounded border border-[var(--update)]/35 bg-[var(--update)]/15 px-1 py-px text-[9px] font-bold uppercase leading-none tracking-wide text-[var(--update-foreground)]">
                                {strings.modelNewBadge}
                              </span>
                            )}
                            {item.isUnavailable && (
                              <span className="shrink-0 rounded border border-[var(--border)] px-1 py-px text-[10px] text-[var(--muted-foreground)]">
                                {strings.modelUnavailableBadge}
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <OfficeTooltip
                              label={
                                isFavorite ? strings.removeFromFavorites : strings.addToFavorites
                              }
                            >
                              <button
                                type="button"
                                disabled={Boolean(item.isUnavailable)}
                                aria-label={
                                  isFavorite ? strings.removeFromFavorites : strings.addToFavorites
                                }
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onToggleFavoriteModel(item.instanceId, item.slug);
                                }}
                                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-[4px] text-[var(--muted-foreground)] transition-colors hover:text-[var(--popover-foreground)] focus-visible:opacity-100 focus-visible:outline-none disabled:cursor-not-allowed"
                              >
                                <StarIcon
                                  aria-hidden="true"
                                  className={`size-3 transition-opacity ${
                                    isFavorite ? "fill-current text-[var(--warning)]" : ""
                                  } ${
                                    !isFavorite || favoriteStarOnHover
                                      ? isHighlighted
                                        ? "opacity-100"
                                        : "opacity-0 group-hover:opacity-100"
                                      : "opacity-100"
                                  }`}
                                />
                              </button>
                            </OfficeTooltip>
                            {jumpLabel && (
                              <kbd className="inline-flex h-5 min-w-5 shrink-0 select-none items-center justify-center rounded-[4px] bg-[var(--foreground)]/[0.06] px-1 font-sans text-[11px] font-medium text-[var(--muted-foreground)]">
                                {jumpLabel}
                              </kbd>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Right / Bottom Docked Effort & Options Column */}
            <div className="flex max-h-[min(220px,35vh)] min-h-0 flex-col border-t border-[var(--border)]/70 bg-[var(--popover-muted)]/40 min-[568px]:max-h-none min-[568px]:w-[192px] min-[568px]:min-w-0 min-[568px]:flex-1 min-[568px]:border-t-0 min-[568px]:border-l">
              <div className="shrink-0 px-3 pt-2.5">
                <div className="flex h-[33px] items-center gap-2 border-b border-[var(--border)]/70 pb-1.5 text-[13px]">
                  {activeSubOptionDescriptor ? (
                    <button
                      type="button"
                      onClick={() => setOpenSelectOption(null)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-[var(--muted-foreground)] transition-colors hover:text-[var(--popover-foreground)]"
                    >
                      <ChevronLeftIcon aria-hidden="true" className="-ms-1 size-3.5 shrink-0" />
                      <span className="truncate">{activeSubOptionDescriptor.label}</span>
                    </button>
                  ) : (
                    <>
                      <span className="shrink-0 text-[var(--muted-foreground)]">
                        {effortHeaderLabel}
                      </span>
                      <span className="ms-auto min-w-0 truncate text-[11.5px] text-[var(--muted-foreground)]">
                        {triggerSummary.modelTitle}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div
                ref={effortContainerRef}
                onKeyDown={handleEffortKeyDown}
                className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2 pb-1.5"
              >
                {activeModelIsUnavailable ? (
                  optionControls.descriptors.length > 0 ? (
                    optionControls.descriptors.map((descriptor) => {
                      const val =
                        descriptor.type === "boolean"
                          ? descriptor.currentValue === true
                            ? strings.optionOn
                            : strings.optionOff
                          : (descriptor.options.find(
                              (choice) =>
                                choice.id === getDescriptorStringValue(descriptor, activeSelection),
                            )?.label ?? "");
                      return val ? (
                        <div key={descriptor.id} className="px-2 py-1">
                          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                            {descriptor.label}
                          </div>
                          <div className="text-[12px] text-[var(--muted-foreground)]/80">{val}</div>
                        </div>
                      ) : null;
                    })
                  ) : (
                    <div className="flex h-8 items-center px-2 text-[13px] text-[var(--muted-foreground)]">
                      {strings.noEffortLevels}
                    </div>
                  )
                ) : activeSubOptionDescriptor ? (
                  <div
                    role="radiogroup"
                    aria-label={activeSubOptionDescriptor.label}
                    className="flex flex-col gap-0.5"
                  >
                    {selectableProviderOptionChoices(activeSubOptionDescriptor).map(
                      (choice, index) => {
                        const currentVal = getDescriptorStringValue(
                          activeSubOptionDescriptor,
                          activeSelection,
                        );
                        const selected = choice.id === currentVal;
                        return (
                          <button
                            key={choice.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-effort-row="true"
                            tabIndex={selected || index === 0 ? 0 : -1}
                            onClick={() => {
                              handleOptionChange(activeSubOptionDescriptor.id, choice.id);
                              setOpenSelectOption(null);
                            }}
                            className="flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[13px] text-[var(--popover-foreground)] outline-none transition-colors hover:bg-[var(--foreground)]/[0.09] focus-visible:bg-[var(--foreground)]/[0.09]"
                          >
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate">{choice.label}</span>
                              {choice.description && (
                                <span className="line-clamp-2 text-[11px] leading-tight text-[var(--muted-foreground)]">
                                  {choice.description}
                                </span>
                              )}
                            </span>
                            {selected ? (
                              <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                            ) : choice.isDefault ? (
                              <span className="shrink-0 text-[11px] text-[var(--muted-foreground)]/70">
                                {strings.defaultOptionBadge}
                              </span>
                            ) : null}
                          </button>
                        );
                      },
                    )}
                  </div>
                ) : !optionControls.effort && optionControls.others.length === 0 ? (
                  <div className="flex h-8 items-center px-2 text-[13px] text-[var(--muted-foreground)]">
                    {strings.noEffortLevels}
                  </div>
                ) : (
                  <>
                    {optionControls.effort && renderEffortControl(optionControls.effort)}
                    {optionControls.others.length > 0 && (
                      <div
                        className={`flex flex-col gap-0.5 ${
                          optionControls.effort
                            ? "mt-1 border-t border-[var(--border)]/70 pt-1"
                            : ""
                        }`}
                      >
                        {optionControls.others.map((control, index) => {
                          const isTabStop = !optionControls.effort && index === 0;
                          if (control.kind === "boolean") {
                            const checked = control.descriptor.currentValue === true;
                            return (
                              <div
                                key={control.descriptor.id}
                                onClick={() => handleOptionChange(control.descriptor.id, !checked)}
                                className="flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[13px] text-[var(--popover-foreground)] transition-colors hover:bg-[var(--foreground)]/[0.09]"
                              >
                                <span className="flex min-w-0 flex-1 flex-col">
                                  <span className="truncate text-[11px] text-[var(--muted-foreground)]">
                                    {control.descriptor.label}
                                  </span>
                                  <span className="truncate leading-snug">
                                    {checked ? strings.optionOn : strings.optionOff}
                                  </span>
                                </span>
                                <OfficeToggleSwitch
                                  checked={checked}
                                  ariaLabel={control.descriptor.label}
                                  tabIndex={isTabStop ? 0 : -1}
                                  onChange={(next) =>
                                    handleOptionChange(control.descriptor.id, next)
                                  }
                                />
                              </div>
                            );
                          }

                          const choices = selectableProviderOptionChoices(control.descriptor);
                          const currentVal = getDescriptorStringValue(
                            control.descriptor,
                            activeSelection,
                          );
                          const currentLabel =
                            choices.find((choice) => choice.id === currentVal)?.label ?? "";

                          return (
                            <button
                              key={control.descriptor.id}
                              type="button"
                              data-effort-row="true"
                              tabIndex={isTabStop ? 0 : -1}
                              aria-label={`${control.descriptor.label}: ${currentLabel}`}
                              onClick={() => {
                                if (!activeModelKey) return;
                                setOpenSelectOption({
                                  modelKey: activeModelKey,
                                  descriptorId: control.descriptor.id,
                                });
                              }}
                              onKeyDown={(event) => {
                                if (event.key !== "ArrowRight" || !activeModelKey) return;
                                event.preventDefault();
                                event.stopPropagation();
                                setOpenSelectOption({
                                  modelKey: activeModelKey,
                                  descriptorId: control.descriptor.id,
                                });
                              }}
                              className="flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[13px] text-[var(--popover-foreground)] outline-none transition-colors hover:bg-[var(--foreground)]/[0.09] focus-visible:bg-[var(--foreground)]/[0.09]"
                            >
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[11px] text-[var(--muted-foreground)]">
                                  {control.descriptor.label}
                                </span>
                                <span className="truncate leading-snug">{currentLabel}</span>
                              </span>
                              <ChevronRightIcon
                                aria-hidden="true"
                                className="-me-1 size-3.5 shrink-0 text-[var(--muted-foreground)]"
                              />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Footer: Speed segmented toggle + Ultracode + Permissions menu */}
          <div className="flex flex-wrap items-center gap-2 rounded-b-[var(--radius)] border-t border-[var(--border)]/70 bg-[var(--popover-muted)]/40 px-3 py-2">
            {!activeModelIsUnavailable &&
              (optionControls.speedSelect || optionControls.fastToggle) && (
                <div
                  role="radiogroup"
                  aria-label={optionControls.speedSelect?.label ?? optionControls.fastToggle?.label}
                  className="flex rounded-[8px] bg-[var(--input)]/45 p-0.5"
                >
                  {optionControls.speedSelect
                    ? selectableProviderOptionChoices(optionControls.speedSelect).map((choice) => {
                        const currentSpeed = getDescriptorStringValue(
                          optionControls.speedSelect!,
                          activeSelection,
                        );
                        const checked = choice.id === currentSpeed;
                        const isFast = choice.label === "Fast" || choice.label === "Ultrafast";
                        return (
                          <OfficeTooltip key={choice.id} label={choice.description}>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={checked}
                              onClick={() =>
                                handleOptionChange(optionControls.speedSelect!.id, choice.id)
                              }
                              className={`${FOOTER_SEGMENT_CLASS} ${
                                checked
                                  ? "bg-[var(--input)]/80 text-[var(--popover-foreground)]"
                                  : ""
                              }`}
                            >
                              {isFast && <OfficeFastBolt ultra={choice.label === "Ultrafast"} />}
                              <span>{choice.label}</span>
                            </button>
                          </OfficeTooltip>
                        );
                      })
                    : optionControls.fastToggle
                      ? ([false, true] as const).map((value) => {
                          const checked =
                            (optionControls.fastToggle!.currentValue === true) === value;
                          return (
                            <button
                              key={String(value)}
                              type="button"
                              role="radio"
                              aria-checked={checked}
                              onClick={() =>
                                handleOptionChange(optionControls.fastToggle!.id, value)
                              }
                              className={`${FOOTER_SEGMENT_CLASS} ${
                                checked
                                  ? "bg-[var(--input)]/80 text-[var(--popover-foreground)]"
                                  : ""
                              }`}
                            >
                              {value && <OfficeFastBolt ultra={false} />}
                              <span>{value ? strings.speedFast : strings.speedStandard}</span>
                            </button>
                          );
                        })
                      : null}
                </div>
              )}

            {!activeModelIsUnavailable && optionControls.ultracodeToggle && (
              <div className="flex rounded-[8px] bg-[var(--input)]/45 p-0.5">
                <button
                  type="button"
                  aria-pressed={optionControls.ultracodeToggle.currentValue === true}
                  onClick={() =>
                    handleOptionChange(
                      optionControls.ultracodeToggle!.id,
                      optionControls.ultracodeToggle!.currentValue !== true,
                    )
                  }
                  className={`${FOOTER_SEGMENT_CLASS} rounded-[6px] ${
                    optionControls.ultracodeToggle.currentValue === true
                      ? "bg-[var(--input)]/80 text-[var(--popover-foreground)]"
                      : ""
                  }`}
                >
                  <WorkflowIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span>{optionControls.ultracodeToggle.label}</span>
                </button>
              </div>
            )}

            <OfficePermissionsMenu
              runtimeMode={compatibleRuntime.mode}
              modes={compatibleRuntime.modes}
              isModeDenied={compatibleRuntime.isModeDenied}
              managedPolicy={managedPolicy}
              open={permissionsOpen}
              onToggle={() => setPermissionsOpen((prev) => !prev)}
              onClose={() => setPermissionsOpen(false)}
              onSelectMode={onSelectRuntimeMode}
              strings={strings}
            />
          </div>
        </div>
      )}
    </>
  );
}
