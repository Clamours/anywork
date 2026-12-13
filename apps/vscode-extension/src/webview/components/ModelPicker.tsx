import type {
  ManagedPolicySummary,
  ModelSelection,
  ProviderInstanceId,
  RuntimeMode,
  ServerProvider,
} from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  LockIcon,
  PenLineIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  StarIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  describeSelectedModelLabel,
  getDisplayModelName,
  isFavoriteModel,
  providerModelKey,
  resolveCompatibleRuntimeMode,
  resolveReasoningControl,
  RUNTIME_MODE_ORDER,
  switchModelSelection,
  updateModelSelectionOption,
} from "../../shared/modelOptions.logic.ts";
import type { VscodeModelFavorite, VscodeModelOption } from "../../shared/protocol.ts";
import type { VscodeStrings } from "../i18n.ts";
import { ProviderIcon } from "./ProviderIcon.tsx";
import { Tooltip } from "./Tooltip.tsx";

function runtimeModeLabel(mode: RuntimeMode, strings: VscodeStrings): string {
  switch (mode) {
    case "approval-required":
      return strings.modeApproval;
    case "auto-accept-edits":
      return strings.modeAutoEdits;
    case "auto":
      return strings.modeAuto;
    case "full-access":
      return strings.modeFullAccess;
  }
}

function RuntimeModeIcon({ mode }: { readonly mode: RuntimeMode }) {
  switch (mode) {
    case "approval-required":
      return <LockIcon aria-hidden="true" className="size-3" />;
    case "auto-accept-edits":
      return <PenLineIcon aria-hidden="true" className="size-3" />;
    case "auto":
      return <ShieldCheckIcon aria-hidden="true" className="size-3" />;
    case "full-access":
      return <ShieldOffIcon aria-hidden="true" className="size-3" />;
  }
}

export function ModelPicker({
  providers,
  managedPolicy,
  availableModels,
  selectedModel,
  modelFavorites,
  runtimeMode,
  disabled,
  strings,
  onSelectModel,
  onToggleFavorite,
  onSelectRuntimeMode,
  onRefreshModels,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly availableModels: ReadonlyArray<VscodeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly modelFavorites: ReadonlyArray<VscodeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly disabled: boolean;
  readonly strings: VscodeStrings;
  readonly onSelectModel: (selection: ModelSelection) => void;
  readonly onToggleFavorite: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onSelectRuntimeMode: (mode: RuntimeMode) => void;
  readonly onRefreshModels: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const activeOption = selectedModel
    ? availableModels.find(
        (opt) => opt.instanceId === selectedModel.instanceId && opt.model === selectedModel.model,
      )
    : undefined;

  const { modelTitle, traitLabel } = describeSelectedModelLabel({
    selection: selectedModel,
    availableModels,
  });

  const reasoningControl = resolveReasoningControl({
    capabilities: activeOption?.capabilities,
    selection: selectedModel,
  });

  const activeProvider = providers.find((p) => p.instanceId === selectedModel?.instanceId);
  const modeCompat = resolveCompatibleRuntimeMode({
    runtimeMode,
    supportedRuntimeModes: activeProvider?.supportedRuntimeModes,
    managedPolicy,
  });

  const normalizedQuery = query.trim().toLowerCase();
  const filteredModels = availableModels.filter((opt) => {
    if (!normalizedQuery) return true;
    return (
      opt.model.toLowerCase().includes(normalizedQuery) ||
      opt.modelName.toLowerCase().includes(normalizedQuery) ||
      opt.providerLabel.toLowerCase().includes(normalizedQuery)
    );
  });

  const favoriteModels = filteredModels.filter((opt) =>
    isFavoriteModel(modelFavorites, opt.instanceId, opt.model),
  );

  // Group remaining models by providerLabel
  const groupedByProvider = new Map<string, Array<VscodeModelOption>>();
  for (const opt of filteredModels) {
    const existing = groupedByProvider.get(opt.providerLabel);
    if (existing) {
      existing.push(opt);
    } else {
      groupedByProvider.set(opt.providerLabel, [opt]);
    }
  }

  return (
    <div ref={containerRef} className="flex min-w-0 max-w-full shrink items-center">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={strings.selectModel}
        className="inline-flex min-w-0 max-w-[210px] cursor-pointer items-center gap-1 rounded-[7px] px-1.5 py-1 text-[12px] font-medium text-[var(--foreground)]/90 transition-colors hover:bg-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        <ProviderIcon
          driverKind={activeOption?.driverKind ?? activeProvider?.driver}
          className="size-3.5 shrink-0"
        />
        <span className="min-w-0 truncate">{modelTitle}</span>
        {traitLabel && (
          <span className="hidden shrink-0 text-[11px] font-normal text-[var(--muted-foreground)] @[240px]:inline">
            {traitLabel}
          </span>
        )}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 shrink-0 text-[var(--muted-foreground)]"
        />
      </button>

      {open && (
        <div className="anywork-popover absolute bottom-full left-0 z-50 mb-2 flex w-[min(320px,100%)] flex-col overflow-hidden rounded-[12px]">
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-2.5 py-2">
            <SearchIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
            />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={strings.searchModels}
              autoFocus
              className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)]"
            />
            <Tooltip label={strings.refreshModels} side="bottom" align="end">
              <button
                type="button"
                onClick={onRefreshModels}
                aria-label={strings.refreshModels}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <RefreshCwIcon aria-hidden="true" className="size-3" />
              </button>
            </Tooltip>
          </div>

          <div className="max-h-[240px] overflow-y-auto p-1.5">
            {favoriteModels.length > 0 && (
              <div className="mb-1.5">
                <div className="px-2 py-1 text-[10.5px] font-semibold tracking-wide text-[var(--muted-foreground)] uppercase">
                  {strings.favorites}
                </div>
                {favoriteModels.map((opt) => {
                  const selected =
                    selectedModel?.instanceId === opt.instanceId &&
                    selectedModel?.model === opt.model;
                  return (
                    <div
                      key={`fav:${providerModelKey(opt.instanceId, opt.model)}`}
                      className="flex items-center gap-1 rounded-[6px] hover:bg-[var(--accent)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectModel(
                            switchModelSelection({ option: opt, currentSelection: selectedModel }),
                          );
                          setOpen(false);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-[12px]"
                      >
                        <ProviderIcon driverKind={opt.driverKind} className="size-3.5" />
                        <span className="min-w-0 flex-1 truncate">
                          {getDisplayModelName({
                            name: opt.modelName,
                            shortName: opt.shortName,
                            subProvider: opt.subProvider,
                          })}
                        </span>
                        {selected && <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(opt.instanceId, opt.model)}
                        aria-label={strings.toggleFavorite}
                        className="mr-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--warning)] hover:bg-[var(--secondary)]"
                      >
                        <StarIcon aria-hidden="true" className="size-3 fill-current" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {[...groupedByProvider.entries()].map(([providerName, models]) => (
              <div key={providerName} className="mb-1.5 last:mb-0">
                <div className="px-2 py-1 text-[10.5px] font-semibold tracking-wide text-[var(--muted-foreground)] uppercase">
                  {providerName}
                </div>
                {models.map((opt) => {
                  const selected =
                    selectedModel?.instanceId === opt.instanceId &&
                    selectedModel?.model === opt.model;
                  const fav = isFavoriteModel(modelFavorites, opt.instanceId, opt.model);
                  return (
                    <div
                      key={providerModelKey(opt.instanceId, opt.model)}
                      className="group flex items-center gap-1 rounded-[6px] hover:bg-[var(--accent)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectModel(
                            switchModelSelection({ option: opt, currentSelection: selectedModel }),
                          );
                          setOpen(false);
                        }}
                        className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-[12px] ${
                          opt.isUnavailable ? "opacity-55" : ""
                        }`}
                      >
                        <ProviderIcon driverKind={opt.driverKind} className="size-3.5" />
                        <span className="min-w-0 flex-1 truncate">
                          {getDisplayModelName({
                            name: opt.modelName,
                            shortName: opt.shortName,
                            subProvider: opt.subProvider,
                          })}
                        </span>
                        {opt.badge === "new" && (
                          <span className="rounded-[4px] bg-[var(--secondary)] px-1 py-0.5 text-[9.5px] font-medium text-[var(--muted-foreground)] uppercase">
                            new
                          </span>
                        )}
                        {selected && <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(opt.instanceId, opt.model)}
                        aria-label={strings.toggleFavorite}
                        className={`mr-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] transition-opacity ${
                          fav
                            ? "text-[var(--warning)] opacity-100"
                            : "text-[var(--muted-foreground)] opacity-0 hover:text-[var(--foreground)] focus-visible:opacity-100 group-hover:opacity-100"
                        }`}
                      >
                        <StarIcon
                          aria-hidden="true"
                          className={`size-3 ${fav ? "fill-current" : ""}`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}

            {filteredModels.length === 0 && (
              <div className="px-3 py-4 text-center text-[12px] text-[var(--muted-foreground)]">
                {strings.noMatchingModels}
              </div>
            )}
          </div>

          {reasoningControl && selectedModel && (
            <div className="border-t border-[var(--border-subtle)] px-2.5 py-2">
              <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--muted-foreground)] uppercase">
                {strings.reasoningEffort}
              </div>
              <div className="flex flex-wrap gap-1">
                {reasoningControl.choices.map((choice) => {
                  const active = reasoningControl.currentValue === choice.value;
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      onClick={() =>
                        onSelectModel(
                          updateModelSelectionOption({
                            selection: selectedModel,
                            capabilities: activeOption?.capabilities,
                            descriptor: reasoningControl.descriptor,
                            value: choice.value,
                          }),
                        )
                      }
                      className={`cursor-pointer rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "bg-[var(--secondary)] text-[var(--foreground)]/80 hover:bg-[var(--accent)]"
                      }`}
                    >
                      {choice.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="border-t border-[var(--border-subtle)] px-2.5 py-2">
            <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--muted-foreground)] uppercase">
              {strings.runtimeMode}
            </div>
            <div className="grid grid-cols-2 gap-1">
              {RUNTIME_MODE_ORDER.map((mode) => {
                const active = runtimeMode === mode;
                const denied = modeCompat.isModeDenied(mode);
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={denied}
                    onClick={() => onSelectRuntimeMode(mode)}
                    className={`flex cursor-pointer items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      active
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "bg-[var(--secondary)] text-[var(--foreground)]/85 hover:bg-[var(--accent)]"
                    }`}
                  >
                    <RuntimeModeIcon mode={mode} />
                    <span className="truncate">{runtimeModeLabel(mode, strings)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
