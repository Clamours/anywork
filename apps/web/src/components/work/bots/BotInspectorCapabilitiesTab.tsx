import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  botExposesReadOnlyConnectorToolsDirectly,
  DEFAULT_BOT_CONNECTOR_POLICY,
  clampManagedRuntimeMode,
  defaultBotBrowserProfileId,
  isRuntimeModeAbove,
  type BotConnectorPolicy,
  type BotDetail,
  type BotToolkitPolicy,
  type EnvironmentId,
  type McpConnectorId,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { T, useGT, useMessages, Var } from "gt-react";
import { SaveIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../../composerDraftStore";
import { useEnvironmentSettings } from "../../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../../modelSelection";
import { providerInstanceEntriesFor } from "../../../providerInstances";
import { botsEnvironment, refreshEnvironmentBots } from "../../../state/bots";
import { useQuietThreadShell } from "../../../state/entities";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { pluginsEnvironment } from "../../../state/plugins";
import { previewEnvironment } from "../../../state/preview";
import { useEnvironmentQuery } from "../../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ProviderModelPicker } from "../../chat/ProviderModelPicker";
import { SettingsGroup } from "../../settings/SettingsGroup";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../../settings/settingsLayout";
import { Button } from "../../ui/button";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { BotNotificationChannelsSection } from "./BotNotificationChannelsSection";
import {
  formatBotFailure,
  INTERACTION_MODE_OPTIONS,
  RUNTIME_MODE_OPTIONS,
  sameConnectorPolicy,
  sameModelSelection,
  sameToolkitPolicy,
  TOOLKIT_ITEMS,
} from "./botInspectorShared";

export function BotInspectorCapabilitiesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: BotDetail;
  readonly canEdit: boolean;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(props.environmentId);
  const managedPolicy = useManagedPolicy(props.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const connectorsQuery = useEnvironmentQuery(
    pluginsEnvironment.listConnectors({ environmentId: props.environmentId, input: {} }),
    messages,
  );
  const upsertBot = useAtomCommand(botsEnvironment.upsert, {
    label: "update bot capabilities",
    reportFailure: false,
  });
  const clearBrowserProfile = useAtomCommand(previewEnvironment.clearProfile, {
    label: "clear bot browser session",
    reportFailure: false,
  });
  const canClearBrowser =
    useAtomValue(previewEnvironment.clearProfile.permissionAtom(props.environmentId)) === true;

  const [useCustomModel, setUseCustomModel] = useState(props.detail.bot.modelSelection !== null);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    props.detail.bot.modelSelection,
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    () =>
      clampManagedRuntimeMode(managedPolicy, props.detail.bot.runtimeMode) ??
      props.detail.bot.runtimeMode,
  );
  const [interactionMode, setInteractionMode] = useState<ProviderInteractionMode>(
    props.detail.bot.interactionMode,
  );
  const [isolateNativeMcp, setIsolateNativeMcp] = useState(props.detail.bot.isolateNativeMcp);
  const [autoMemory, setAutoMemory] = useState(props.detail.bot.autoMemory);
  const [dedicatedBrowser, setDedicatedBrowser] = useState(
    props.detail.bot.browserProfileId !== null,
  );
  const [toolkitPolicy, setToolkitPolicy] = useState<BotToolkitPolicy>(
    props.detail.bot.toolkitPolicy,
  );
  const [connectorPolicy, setConnectorPolicy] = useState<BotConnectorPolicy>(
    props.detail.bot.connectorPolicy,
  );
  const [saving, setSaving] = useState(false);
  const [clearingBrowser, setClearingBrowser] = useState(false);

  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    props.detail.bot.homeProjectId,
  );
  const modelOptionsByInstance = getCustomModelOptionsByInstance(settings, providers);
  const fallbackInstance = instanceEntries[0];
  const fallbackModel =
    fallbackInstance !== undefined
      ? (modelOptionsByInstance.get(fallbackInstance.instanceId)?.[0]?.slug ?? "")
      : "";
  const shownInstanceId =
    modelSelection?.instanceId ?? fallbackInstance?.instanceId ?? ("codex" as ProviderInstanceId);
  const shownModel = modelSelection?.model ?? fallbackModel;
  const effectiveModelSelection: ModelSelection | null =
    useCustomModel && shownModel.length > 0
      ? { instanceId: shownInstanceId, model: shownModel }
      : null;

  const primaryThreadRef =
    props.detail.bot.primaryThreadId !== null
      ? scopeThreadRef(props.environmentId, props.detail.bot.primaryThreadId)
      : null;
  const primaryThreadShell = useQuietThreadShell(primaryThreadRef);
  const currentThreadModelLabel = primaryThreadShell?.modelSelection.model
    ? formatModelSlugName(primaryThreadShell.modelSelection.model)
    : null;

  const nextBrowserProfileId = dedicatedBrowser
    ? (props.detail.bot.browserProfileId ?? defaultBotBrowserProfileId(props.detail.bot.id))
    : null;

  const isDirty =
    !sameModelSelection(effectiveModelSelection, props.detail.bot.modelSelection) ||
    runtimeMode !== props.detail.bot.runtimeMode ||
    interactionMode !== props.detail.bot.interactionMode ||
    isolateNativeMcp !== props.detail.bot.isolateNativeMcp ||
    autoMemory !== props.detail.bot.autoMemory ||
    nextBrowserProfileId !== props.detail.bot.browserProfileId ||
    !sameToolkitPolicy(toolkitPolicy, props.detail.bot.toolkitPolicy) ||
    !sameConnectorPolicy(connectorPolicy, props.detail.bot.connectorPolicy);

  const toggleConnectorId = (connectorId: McpConnectorId, checked: boolean) => {
    const currentIds = connectorPolicy.mode === "allowlist" ? connectorPolicy.connectorIds : [];
    const nextIds = checked
      ? [...new Set([...currentIds, connectorId])]
      : currentIds.filter((id) => id !== connectorId);
    setConnectorPolicy({
      mode: "allowlist",
      connectorIds: nextIds,
      ...(connectorPolicy.exposeReadOnlyToolsDirectly !== undefined
        ? { exposeReadOnlyToolsDirectly: connectorPolicy.exposeReadOnlyToolsDirectly }
        : {}),
    });
  };

  const setExposeReadOnlyToolsDirectly = (checked: boolean) => {
    setConnectorPolicy((current) => ({
      ...current,
      exposeReadOnlyToolsDirectly: checked,
    }));
  };

  const handleSave = async () => {
    if (!props.canEdit || saving || !isDirty) return;
    setSaving(true);
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        id: props.detail.bot.id,
        name: props.detail.bot.name,
        modelSelection: effectiveModelSelection,
        runtimeMode,
        interactionMode,
        isolateNativeMcp,
        autoMemory,
        browserProfileId: nextBrowserProfileId,
        toolkitPolicy,
        connectorPolicy,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not save capabilities"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    if (primaryThreadRef !== null) {
      const draftStore = useComposerDraftStore.getState();
      draftStore.setModelSelection(primaryThreadRef, null);
      draftStore.setRuntimeMode(primaryThreadRef, null);
      draftStore.setInteractionMode(primaryThreadRef, null);
    }
    toastManager.add({
      type: "success",
      title: gt("Saved bot capabilities"),
    });
    refreshEnvironmentBots(props.environmentId);
    props.onSaved();
  };

  const handleClearBrowserSession = async () => {
    const profileId = props.detail.bot.browserProfileId;
    if (!canClearBrowser || clearingBrowser || profileId === null) return;
    setClearingBrowser(true);
    const result = await clearBrowserProfile({
      environmentId: props.environmentId,
      input: { profileId },
    });
    setClearingBrowser(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not clear browser session"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Cleared bot browser session"),
    });
  };

  const connectors = connectorsQuery.data?.connectors ?? [];
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs font-medium text-foreground">
          <T>Model & permissions</T>
        </span>
        {props.canEdit ? (
          <Button size="xs" disabled={!isDirty || saving} onClick={() => void handleSave()}>
            <SaveIcon className="size-3" aria-hidden />
            {saving ? <T>Saving…</T> : <T>Save</T>}
          </Button>
        ) : null}
      </div>

      <SettingsGroup>
        <div className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label htmlFor="inspector-custom-model">
              <T>Pin a dedicated model</T>
            </Label>
            <p className="text-2xs text-muted-foreground">
              {!useCustomModel && currentThreadModelLabel !== null ? (
                <T>
                  Using default model:{" "}
                  <span className="font-medium text-foreground/80">
                    <Var>{currentThreadModelLabel}</Var>
                  </span>
                </T>
              ) : (
                <T>Override default BYOS CLI model for this bot.</T>
              )}
            </p>
          </div>
          <Switch
            id="inspector-custom-model"
            disabled={!props.canEdit || saving || instanceEntries.length === 0}
            checked={useCustomModel}
            onCheckedChange={(checked) => {
              setUseCustomModel(checked);
              if (checked && modelSelection === null && fallbackInstance && fallbackModel) {
                setModelSelection({
                  instanceId: fallbackInstance.instanceId,
                  model: fallbackModel,
                });
              }
            }}
          />
        </div>

        {useCustomModel ? (
          <div className="px-3.5 py-3">
            <ProviderModelPicker
              environmentId={props.environmentId}
              disabled={!props.canEdit || saving}
              activeInstanceId={shownInstanceId}
              model={shownModel}
              lockedProvider={null}
              instanceEntries={instanceEntries}
              modelOptionsByInstance={modelOptionsByInstance}
              isComposerOwned={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onInstanceModelChange={(instanceId, model) =>
                setModelSelection({ instanceId, model })
              }
            />
          </div>
        ) : null}

        <div className="space-y-1.5 px-3.5 py-3">
          <Label htmlFor="inspector-runtime-mode">
            <T>Execution mode</T>
          </Label>
          <Select
            value={runtimeMode}
            disabled={!props.canEdit || saving}
            onValueChange={(value) => {
              if (value) setRuntimeMode(value as RuntimeMode);
            }}
          >
            <SelectTrigger id="inspector-runtime-mode" size="sm">
              <SelectValue>
                {messages(RUNTIME_MODE_OPTIONS.find((opt) => opt.value === runtimeMode)?.label)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {RUNTIME_MODE_OPTIONS.map((option) => {
                const blocked =
                  maxRuntimeMode !== null && isRuntimeModeAbove(option.value, maxRuntimeMode);
                return (
                  <SelectItem key={option.value} value={option.value} disabled={blocked}>
                    {messages(option.label)}
                  </SelectItem>
                );
              })}
            </SelectPopup>
          </Select>
        </div>

        <div className="space-y-1.5 px-3.5 py-3">
          <Label htmlFor="inspector-interaction-mode">
            <T>Interaction mode</T>
          </Label>
          <Select
            value={interactionMode}
            disabled={!props.canEdit || saving}
            onValueChange={(value) => {
              if (value) setInteractionMode(value as ProviderInteractionMode);
            }}
          >
            <SelectTrigger id="inspector-interaction-mode" size="sm">
              <SelectValue>
                {messages(
                  INTERACTION_MODE_OPTIONS.find((opt) => opt.value === interactionMode)?.label,
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {INTERACTION_MODE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {messages(option.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label htmlFor="inspector-isolate-mcp">
              <T>Isolate native CLI MCP</T>
            </Label>
            <p className="text-2xs text-muted-foreground">
              <T>Route tool calls strictly through AnyWork's policy-controlled MCP hub.</T>
            </p>
          </div>
          <Switch
            id="inspector-isolate-mcp"
            disabled={!props.canEdit || saving}
            checked={isolateNativeMcp}
            onCheckedChange={setIsolateNativeMcp}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label htmlFor="inspector-auto-memory">
              <T>Auto-remember from chats</T>
            </Label>
            <p className="text-2xs text-muted-foreground">
              <T>Automatically distill lasting preferences and decisions after DM turns.</T>
            </p>
          </div>
          <Switch
            id="inspector-auto-memory"
            disabled={!props.canEdit || saving}
            checked={autoMemory}
            onCheckedChange={setAutoMemory}
          />
        </div>

        <div className="space-y-2.5 px-3.5 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label htmlFor="inspector-browser-profile">
                <T>Dedicated browser session</T>
              </Label>
              <p className="text-2xs text-muted-foreground">
                <T>Keep logins and cookies isolated to this bot across chats and routines.</T>
              </p>
            </div>
            <Switch
              id="inspector-browser-profile"
              disabled={!props.canEdit || saving}
              checked={dedicatedBrowser}
              onCheckedChange={setDedicatedBrowser}
            />
          </div>
          {props.detail.bot.browserProfileId !== null && canClearBrowser ? (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="truncate font-mono text-2xs text-muted-foreground">
                {props.detail.bot.browserProfileId}
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={clearingBrowser}
                onClick={() => void handleClearBrowserSession()}
              >
                {clearingBrowser ? <T>Clearing…</T> : <T>Clear cookies</T>}
              </Button>
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      <div className="space-y-1.5">
        <span className="px-0.5 text-xs font-medium text-foreground">
          <T>Built-in toolkits</T>
        </span>
        <SettingsGroup>
          {TOOLKIT_ITEMS.map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label htmlFor={`inspector-toolkit-${item.key}`}>{messages(item.label)}</Label>
                <p className="text-2xs text-muted-foreground">{messages(item.description)}</p>
              </div>
              <Switch
                id={`inspector-toolkit-${item.key}`}
                disabled={!props.canEdit || saving}
                checked={toolkitPolicy[item.key]}
                onCheckedChange={(checked) =>
                  setToolkitPolicy({ ...toolkitPolicy, [item.key]: checked })
                }
              />
            </div>
          ))}
        </SettingsGroup>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-xs font-medium text-foreground">
            <T>MCP connectors</T>
          </span>
          <ToggleGroup
            value={[connectorPolicy.mode]}
            onValueChange={(values) => {
              const next = values[0];
              const exposeFlag =
                connectorPolicy.exposeReadOnlyToolsDirectly !== undefined
                  ? { exposeReadOnlyToolsDirectly: connectorPolicy.exposeReadOnlyToolsDirectly }
                  : {};
              if (next === "all") {
                setConnectorPolicy({ ...DEFAULT_BOT_CONNECTOR_POLICY, ...exposeFlag });
              } else if (next === "allowlist") {
                setConnectorPolicy({
                  mode: "allowlist",
                  connectorIds:
                    connectorPolicy.mode === "allowlist" ? connectorPolicy.connectorIds : [],
                  ...exposeFlag,
                });
              }
            }}
          >
            <Toggle value="all" disabled={!props.canEdit || saving}>
              <T>All</T>
            </Toggle>
            <Toggle value="allowlist" disabled={!props.canEdit || saving}>
              <T>Allowlist</T>
            </Toggle>
          </ToggleGroup>
        </div>

        <SettingsGroup>
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label htmlFor="inspector-direct-readonly-connectors">
                <T>Expose read-only connector tools directly</T>
              </Label>
              <p className="text-2xs text-muted-foreground">
                <T>
                  Let this bot call read-only external connector tools immediately without searching
                  first.
                </T>
              </p>
            </div>
            <Switch
              id="inspector-direct-readonly-connectors"
              disabled={!props.canEdit || saving}
              checked={botExposesReadOnlyConnectorToolsDirectly(connectorPolicy)}
              onCheckedChange={setExposeReadOnlyToolsDirectly}
            />
          </div>
          {connectorPolicy.mode === "allowlist" ? (
            connectors.length === 0 ? (
              <div className="px-3.5 py-3 text-xs text-muted-foreground">
                <T>No MCP connectors configured on this environment yet.</T>
              </div>
            ) : (
              connectors.map((connector) => {
                const allowed = connectorPolicy.connectorIds.includes(connector.id);
                return (
                  <div
                    key={connector.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <span className="truncate text-xs text-foreground">{connector.name}</span>
                    <Switch
                      disabled={!props.canEdit || saving}
                      checked={allowed}
                      onCheckedChange={(checked) => toggleConnectorId(connector.id, checked)}
                    />
                  </div>
                );
              })
            )
          ) : null}
        </SettingsGroup>
      </div>

      <BotNotificationChannelsSection
        environmentId={props.environmentId}
        botId={props.detail.bot.id}
      />
    </div>
  );
}
