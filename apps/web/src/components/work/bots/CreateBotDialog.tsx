import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  clampManagedRuntimeMode,
  DEFAULT_BOT_AVATAR,
  type BotAvatar as BotAvatarModel,
  type BotRecord,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  buildBotStarterPatrolTaskInput,
  type BotPatrolCadenceId,
} from "@t3tools/shared/botStarterPatrol";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../../modelSelection";
import { providerInstanceEntriesFor } from "../../../providerInstances";
import { botsEnvironment, refreshEnvironmentBots } from "../../../state/bots";
import { useProjects } from "../../../state/entities";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ProviderModelPicker } from "../../chat/ProviderModelPicker";
import { scheduledTaskDefaultModel } from "../../settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../../settings/settingsLayout";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { BotAvatarPicker } from "../BotAvatar";
import { formatBotFailure, MANAGED_WORKSPACE_SENTINEL } from "./botInspectorShared";
import {
  BOT_PATROL_CADENCE_OPTIONS,
  BOT_STARTER_TEMPLATES,
  DEFAULT_CUSTOM_BOT_PATROL_PROMPT,
  previewAvatarForName,
  type BotStarterTemplate,
} from "./botStarterTemplates";

export function CreateBotDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly initialTemplate: BotStarterTemplate | null;
  readonly onCreated: (bot: BotRecord) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(props.environmentId);
  const managedPolicy = useManagedPolicy(props.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const canScheduleRoutine =
    useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(props.environmentId)) ===
    true;
  const allProjects = useProjects();
  const selectableProjects = allProjects.filter(
    (project) => project.environmentId === props.environmentId && project.archivedAt == null,
  );
  const upsertBot = useAtomCommand(botsEnvironment.upsert, {
    label: "create bot",
    reportFailure: false,
  });
  const upsertScheduledTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "create bot starter patrol",
    reportFailure: false,
  });

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [avatar, setAvatar] = useState<BotAvatarModel>(DEFAULT_BOT_AVATAR);
  const [avatarTouched, setAvatarTouched] = useState(false);
  const [templateSoul, setTemplateSoul] = useState<string | undefined>(undefined);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("custom");
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const [patrolEnabled, setPatrolEnabled] = useState(false);
  const [patrolCadence, setPatrolCadence] = useState<BotPatrolCadenceId>("every_6h");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [defaultProjectId, setDefaultProjectId] = useState<string>(MANAGED_WORKSPACE_SENTINEL);
  const [saving, setSaving] = useState(false);

  const selectedTemplate =
    BOT_STARTER_TEMPLATES.find((tpl) => tpl.id === selectedTemplateId) ?? null;
  const selectedProject =
    defaultProjectId === MANAGED_WORKSPACE_SENTINEL
      ? null
      : (selectableProjects.find((project) => project.id === defaultProjectId) ?? null);
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );
  const modelOptionsByInstance = getCustomModelOptionsByInstance(settings, providers);
  const defaultPatrolModel = scheduledTaskDefaultModel(settings, selectedProject, instanceEntries);
  const validPinnedModelSelection =
    modelSelection !== null &&
    instanceEntries.some((entry) => entry.instanceId === modelSelection.instanceId && entry.enabled)
      ? modelSelection
      : null;
  const effectivePatrolModel = validPinnedModelSelection ?? defaultPatrolModel;
  const fallbackInstance = instanceEntries.find((entry) => entry.enabled) ?? instanceEntries[0];
  const shownInstanceId =
    effectivePatrolModel?.instanceId ?? fallbackInstance?.instanceId ?? ("" as ProviderInstanceId);
  const shownModel =
    effectivePatrolModel?.model ??
    (shownInstanceId ? (modelOptionsByInstance.get(shownInstanceId)?.[0]?.slug ?? "") : "");

  const [prevOpen, setPrevOpen] = useState(props.open);
  if (props.open !== prevOpen) {
    setPrevOpen(props.open);
    if (props.open) {
      const tpl = props.initialTemplate;
      if (tpl !== null) {
        setSelectedTemplateId(tpl.id);
        setName(messages(tpl.defaultName));
        setDescription(messages(tpl.description));
        setAvatar(tpl.avatar);
        setAvatarTouched(true);
        setTemplateSoul(tpl.soul);
        setPatrolEnabled(tpl.defaultPatrolEnabled);
        setPatrolCadence(tpl.defaultPatrolCadence);
      } else {
        setSelectedTemplateId("custom");
        setName("");
        setDescription("");
        setAvatar(DEFAULT_BOT_AVATAR);
        setAvatarTouched(false);
        setTemplateSoul(undefined);
        setPatrolEnabled(false);
        setPatrolCadence("every_6h");
      }
      setModelSelection(null);
      setShowAdvanced(false);
      setDefaultProjectId(MANAGED_WORKSPACE_SENTINEL);
    }
  }

  const applyTemplate = (tpl: BotStarterTemplate | null) => {
    if (tpl === null) {
      setSelectedTemplateId("custom");
      setTemplateSoul(undefined);
      setAvatarTouched(false);
      setAvatar(previewAvatarForName(name));
      setPatrolEnabled(false);
      setPatrolCadence("every_6h");
      return;
    }
    setSelectedTemplateId(tpl.id);
    setName(messages(tpl.defaultName));
    setDescription(messages(tpl.description));
    setAvatar(tpl.avatar);
    setAvatarTouched(true);
    setTemplateSoul(tpl.soul);
    setPatrolEnabled(tpl.defaultPatrolEnabled);
    setPatrolCadence(tpl.defaultPatrolCadence);
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0 || saving) return;
    setSaving(true);
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        name: trimmedName,
        description: description.trim(),
        avatar,
        modelSelection: validPinnedModelSelection,
        defaultProjectId:
          defaultProjectId === MANAGED_WORKSPACE_SENTINEL ? null : (defaultProjectId as ProjectId),
        ...(templateSoul !== undefined ? { soul: templateSoul } : {}),
      },
    });
    if (result._tag === "Failure") {
      setSaving(false);
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not create bot"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }

    const createdBot = result.value.bot;
    const starterPatrolModel = createdBot.modelSelection ?? effectivePatrolModel;
    if (
      patrolEnabled &&
      canScheduleRoutine &&
      starterPatrolModel !== null &&
      createdBot.homeProjectId !== null
    ) {
      const patrolInput = buildBotStarterPatrolTaskInput({
        botId: createdBot.id,
        projectId: createdBot.homeProjectId,
        title: selectedTemplate ? messages(selectedTemplate.patrolTitle) : gt("Background patrol"),
        prompt: selectedTemplate?.patrolPrompt ?? DEFAULT_CUSTOM_BOT_PATROL_PROMPT,
        cadence: patrolCadence,
        modelSelection: starterPatrolModel,
        runtimeMode:
          clampManagedRuntimeMode(managedPolicy, createdBot.runtimeMode) ?? createdBot.runtimeMode,
        interactionMode: createdBot.interactionMode,
        creationSource: "web",
      });
      const scheduleResult = await upsertScheduledTask({
        environmentId: props.environmentId,
        input: patrolInput,
      });
      if (scheduleResult._tag === "Failure" && !isAtomCommandInterrupted(scheduleResult)) {
        toastManager.add({
          type: "warning",
          title: gt("Bot created without background patrol"),
          description: formatBotFailure(
            squashAtomCommandFailure(scheduleResult),
            gt("You can add a patrol routine later in Routines."),
            messages,
          ),
        });
      }
    }

    setSaving(false);
    refreshEnvironmentBots(props.environmentId);
    props.onOpenChange(false);
    props.onCreated(createdBot);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New bot</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Give your bot a name and face, then chat directly to teach it routines, rules, and
              preferences.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant={selectedTemplateId === "custom" ? "secondary" : "outline"}
                onClick={() => applyTemplate(null)}
              >
                <T>Blank</T>
              </Button>
              {BOT_STARTER_TEMPLATES.map((tpl) => (
                <Button
                  key={tpl.id}
                  size="xs"
                  variant={selectedTemplateId === tpl.id ? "secondary" : "outline"}
                  onClick={() => applyTemplate(tpl)}
                >
                  {messages(tpl.label)}
                </Button>
              ))}
            </div>

            <BotAvatarPicker
              value={avatar}
              onChange={(next) => {
                setAvatar(next);
                setAvatarTouched(true);
              }}
            />

            <div className="space-y-1.5">
              <Label htmlFor="create-bot-name">
                <T>Name</T>
              </Label>
              <Input
                id="create-bot-name"
                autoFocus
                value={name}
                maxLength={80}
                placeholder={gt("e.g. Release Assistant")}
                onChange={(event) => {
                  const next = event.target.value;
                  setName(next);
                  if (!avatarTouched) {
                    setAvatar(previewAvatarForName(next));
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && name.trim().length > 0 && !saving) {
                    event.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-bot-desc">
                <T>Short role (optional)</T>
              </Label>
              <Input
                id="create-bot-desc"
                value={description}
                maxLength={320}
                placeholder={gt("What should this bot help you stay on top of?")}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label>
                  <T>Provider & model</T>
                </Label>
                {validPinnedModelSelection !== null ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setModelSelection(null)}
                  >
                    <T>Use default</T>
                  </Button>
                ) : null}
              </div>
              {instanceEntries.length > 0 && shownModel.length > 0 ? (
                <div>
                  <ProviderModelPicker
                    environmentId={props.environmentId}
                    disabled={saving}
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
              ) : (
                <p className="text-2xs text-muted-foreground">
                  <T>Connect a model provider in Settings to choose a provider and model.</T>
                </p>
              )}
              <p className="text-2xs text-muted-foreground">
                {validPinnedModelSelection !== null ? (
                  <T>
                    Pinned to this bot's conversation and scheduled routines. You can change it
                    anytime in Access.
                  </T>
                ) : (
                  <T>
                    Following your default provider & model. Click above to pin a dedicated provider
                    for this bot.
                  </T>
                )}
              </p>
            </div>

            {canScheduleRoutine ? (
              <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <Label htmlFor="create-bot-patrol">
                      <T>Background patrol</T>
                    </Label>
                    <p className="text-2xs leading-relaxed text-muted-foreground">
                      <T>
                        Quietly checks newly updated threads and read-only connectors on a schedule,
                        messaging you only when something matters.
                      </T>
                    </p>
                  </div>
                  <Switch
                    id="create-bot-patrol"
                    disabled={saving || effectivePatrolModel === null}
                    checked={patrolEnabled && effectivePatrolModel !== null}
                    onCheckedChange={setPatrolEnabled}
                  />
                </div>
                {effectivePatrolModel === null ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>Connect a model provider first to enable automatic patrol.</T>
                  </p>
                ) : patrolEnabled ? (
                  <div className="space-y-1.5 border-t border-border/50 pt-2.5">
                    <Label htmlFor="create-bot-patrol-cadence">
                      <T>Patrol cadence</T>
                    </Label>
                    <Select
                      value={patrolCadence}
                      disabled={saving}
                      onValueChange={(value) => {
                        if (value) setPatrolCadence(value as BotPatrolCadenceId);
                      }}
                    >
                      <SelectTrigger id="create-bot-patrol-cadence" size="sm">
                        <SelectValue>
                          {messages(
                            BOT_PATROL_CADENCE_OPTIONS.find((opt) => opt.value === patrolCadence)
                              ?.label,
                          )}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {BOT_PATROL_CADENCE_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {messages(option.label)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <p className="text-2xs text-muted-foreground">
                      <T>
                        Runs silently in a fresh background thread. You can edit, pause, or delete
                        it anytime in Routines.
                      </T>
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div>
              <button
                type="button"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((open) => !open)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {showAdvanced ? (
                  <ChevronDownIcon className="size-3.5" aria-hidden />
                ) : (
                  <ChevronRightIcon className="size-3.5" aria-hidden />
                )}
                <T>Workspace options</T>
              </button>
              {showAdvanced ? (
                <div className="mt-2.5 space-y-1.5">
                  <Label htmlFor="create-bot-workspace">
                    <T>Home workspace</T>
                  </Label>
                  <Select
                    value={defaultProjectId}
                    onValueChange={(value) =>
                      setDefaultProjectId(value ?? MANAGED_WORKSPACE_SENTINEL)
                    }
                  >
                    <SelectTrigger id="create-bot-workspace">
                      <SelectValue>
                        {defaultProjectId === MANAGED_WORKSPACE_SENTINEL
                          ? gt("Private isolated workspace (hidden)")
                          : (selectableProjects.find((project) => project.id === defaultProjectId)
                              ?.title ?? gt("Private isolated workspace (hidden)"))}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={MANAGED_WORKSPACE_SENTINEL}>
                        <T>Private isolated workspace (hidden)</T>
                      </SelectItem>
                      {selectableProjects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.title}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      By default each bot gets its own private hidden folder and can still inspect
                      any of your projects on demand.
                    </T>
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => props.onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button disabled={saving || name.trim().length === 0} onClick={() => void handleSubmit()}>
            {saving ? <T>Creating…</T> : <T>Create & chat</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
