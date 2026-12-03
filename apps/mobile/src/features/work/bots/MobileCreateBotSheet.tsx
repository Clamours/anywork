import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_BOT_AVATAR,
  clampManagedRuntimeMode,
  type BotAvatar as BotAvatarModel,
  type BotRecord,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import {
  BOT_STARTER_TEMPLATE_CORES,
  DEFAULT_CUSTOM_BOT_PATROL_PROMPT,
  buildBotStarterPatrolTaskInput,
  type BotPatrolCadenceId,
  type BotStarterTemplateId,
} from "@t3tools/shared/botStarterPatrol";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { ErrorBanner } from "../../../components/ui/ErrorBanner";
import { FitSheet } from "../../../components/ui/FitSheet";
import { ListSection } from "../../../components/ui/ListSection";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { Sheet } from "../../../components/ui/Sheet";
import { botsEnvironment } from "../../../state/bots";
import { useEnvironmentServerConfig, useProjects } from "../../../state/entities";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { scheduledTaskDefaultModel } from "../../settings/scheduledTaskDraft";
import { MobileBotAvatarPicker } from "../BotAvatar";
import { formatMobileBotCommandError } from "./MobileBotInspectorSheet";
import { MobileBotModelPicker } from "./MobileBotModelPicker";

interface MobileBotStarterTemplate {
  readonly id: BotStarterTemplateId;
  readonly label: string;
  readonly defaultName: string;
  readonly description: string;
  readonly avatar: BotAvatarModel;
  readonly soul: string;
  readonly defaultPatrolEnabled: boolean;
  readonly defaultPatrolCadence: BotPatrolCadenceId;
  readonly patrolTitle: string;
  readonly patrolPrompt: string;
}

const MOBILE_TEMPLATE_COPY: Record<
  BotStarterTemplateId,
  {
    readonly label: string;
    readonly defaultName: string;
    readonly description: string;
    readonly patrolTitle: string;
  }
> = {
  partner: {
    label: msg("Proactive partner"),
    defaultName: msg("Proactive Partner"),
    description: msg(
      "Quietly follows your threads and read-only connectors, chiming in only with high-signal insights.",
    ),
    patrolTitle: msg("Proactive cross-project patrol"),
  },
  upstream: {
    label: msg("Upstream watcher"),
    defaultName: msg("Upstream Watcher"),
    description: msg("Tracks upstream repo changes and highlights what affects our fork."),
    patrolTitle: msg("Upstream changes patrol"),
  },
  briefing: {
    label: msg("Daily briefing"),
    defaultName: msg("Daily Briefing"),
    description: msg("Reviews active projects and threads each morning with a crisp digest."),
    patrolTitle: msg("Daily status briefing"),
  },
  ops: {
    label: msg("Work assistant"),
    defaultName: msg("Work Assistant"),
    description: msg("Remembers preferences, delegates work across projects, and tracks progress."),
    patrolTitle: msg("Workspace follow-up patrol"),
  },
};

const MOBILE_BOT_STARTER_TEMPLATES: ReadonlyArray<MobileBotStarterTemplate> =
  BOT_STARTER_TEMPLATE_CORES.map((core) => ({
    ...core,
    ...MOBILE_TEMPLATE_COPY[core.id],
  }));

const MOBILE_PATROL_CADENCE_OPTIONS: ReadonlyArray<{
  readonly value: BotPatrolCadenceId;
  readonly label: string;
}> = [
  { value: "every_4h", label: msg("Every 4 hours") },
  { value: "every_6h", label: msg("Every 6 hours") },
  { value: "every_12h", label: msg("Every 12 hours") },
  { value: "daily_morning", label: msg("Daily at 09:00") },
  { value: "weekdays_morning", label: msg("Weekdays at 09:00") },
];

export function MobileCreateBotSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly envProjects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly onClose: () => void;
  readonly onCreated: (bot: BotRecord) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const allProjects = useProjects();
  const canScheduleRoutine =
    useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(props.environmentId)) ===
    true;
  const upsertBot = useAtomCommand(botsEnvironment.upsert, {
    label: "create bot",
    reportFailure: false,
  });
  const upsertScheduledTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "create bot starter patrol",
    reportFailure: false,
  });

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("custom");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [avatar, setAvatar] = useState<BotAvatarModel>(DEFAULT_BOT_AVATAR);
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const [soul, setSoul] = useState("");
  const [patrolEnabled, setPatrolEnabled] = useState(false);
  const [patrolCadence, setPatrolCadence] = useState<BotPatrolCadenceId>("every_6h");
  const [creating, setCreating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedTemplate =
    MOBILE_BOT_STARTER_TEMPLATES.find((tpl) => tpl.id === selectedTemplateId) ?? null;
  const selectedProjectRecord =
    projectId === null
      ? null
      : (allProjects.find(
          (project) => project.environmentId === props.environmentId && project.id === projectId,
        ) ?? null);
  const defaultPatrolModel = scheduledTaskDefaultModel(serverConfig, selectedProjectRecord);
  const effectivePatrolModel = modelSelection ?? defaultPatrolModel;

  const applyTemplate = (tpl: MobileBotStarterTemplate | null) => {
    if (tpl === null) {
      setSelectedTemplateId("custom");
      setSoul("");
      setPatrolEnabled(false);
      setPatrolCadence("every_6h");
      return;
    }
    setSelectedTemplateId(tpl.id);
    setName(m(tpl.defaultName));
    setDescription(m(tpl.description));
    setAvatar(tpl.avatar);
    setSoul(tpl.soul);
    setPatrolEnabled(tpl.defaultPatrolEnabled);
    setPatrolCadence(tpl.defaultPatrolCadence);
  };

  const handleCreate = async () => {
    const trimmedName = name.trim();
    if (creating || trimmedName.length === 0) return;
    setErrorMessage(null);
    setCreating(true);
    const defaultRuntimeMode =
      clampManagedRuntimeMode(serverConfig?.managedPolicy, "full-access") ?? "full-access";
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        name: trimmedName,
        ...(description.trim() ? { description: description.trim() } : {}),
        avatar,
        modelSelection,
        ...(soul.trim() ? { soul } : {}),
        defaultProjectId: projectId,
        runtimeMode: defaultRuntimeMode,
      },
    });
    if (result._tag === "Failure") {
      setCreating(false);
      setErrorMessage(
        formatMobileBotCommandError(squashAtomCommandFailure(result), gt("Could not create bot.")),
      );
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
        title: selectedTemplate ? m(selectedTemplate.patrolTitle) : gt("Background patrol"),
        prompt: selectedTemplate?.patrolPrompt ?? DEFAULT_CUSTOM_BOT_PATROL_PROMPT,
        cadence: patrolCadence,
        modelSelection: starterPatrolModel,
        runtimeMode:
          clampManagedRuntimeMode(serverConfig?.managedPolicy, createdBot.runtimeMode) ??
          createdBot.runtimeMode,
        interactionMode: createdBot.interactionMode,
        creationSource: "mobile",
      });
      const scheduleResult = await upsertScheduledTask({
        environmentId: props.environmentId,
        input: patrolInput,
      });
      if (scheduleResult._tag === "Failure" && !isAtomCommandInterrupted(scheduleResult)) {
        Dialog.alert(
          gt("Bot created without background patrol"),
          formatMobileBotCommandError(
            squashAtomCommandFailure(scheduleResult),
            gt("You can add a patrol routine later in Routines."),
          ),
        );
      }
    }

    setCreating(false);
    props.onCreated(createdBot);
  };

  return (
    <Sheet title={gt("New bot")} dismissDisabled={creating} onClose={props.onClose}>
      <FitSheet
        header={null}
        avoidsKeyboard
        footer={
          <Button
            tone="primary"
            fullWidth
            loading={creating}
            disabled={creating || name.trim().length === 0}
            label={creating ? gt("Creating…") : gt("Create bot")}
            onPress={() => void handleCreate()}
          />
        }
      >
        {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
        <View className="gap-1.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Template")}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Chip
              label={gt("Blank")}
              selected={selectedTemplateId === "custom"}
              disabled={creating}
              onPress={() => applyTemplate(null)}
            />
            {MOBILE_BOT_STARTER_TEMPLATES.map((tpl) => (
              <Chip
                key={tpl.id}
                label={m(tpl.label)}
                selected={selectedTemplateId === tpl.id}
                disabled={creating}
                onPress={() => applyTemplate(tpl)}
              />
            ))}
          </View>
        </View>
        <MobileBotAvatarPicker value={avatar} onChange={setAvatar} />
        <View className="gap-1.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Name")}
          </Text>
          <AppTextInput
            accessibilityLabel={gt("Name")}
            value={name}
            onChangeText={setName}
            maxLength={80}
            placeholder={gt("e.g. Research Lead")}
          />
        </View>
        <View className="gap-1.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Description")}
          </Text>
          <AppTextInput
            accessibilityLabel={gt("Description")}
            value={description}
            onChangeText={setDescription}
            maxLength={320}
            placeholder={gt("What responsibilities does this bot own?")}
          />
        </View>
        <MobileBotModelPicker
          serverConfig={serverConfig}
          projectId={projectId}
          value={modelSelection}
          defaultModel={defaultPatrolModel}
          disabled={creating}
          onChange={setModelSelection}
        />
        {canScheduleRoutine ? (
          <ListSection
            footer={
              effectivePatrolModel === null
                ? gt("Connect a model provider first to enable automatic patrol.")
                : undefined
            }
          >
            <ListToggleRow
              label={gt("Background patrol")}
              description={gt(
                "Quietly checks newly updated threads and read-only connectors on a schedule, messaging you only when something matters.",
              )}
              disabled={creating || effectivePatrolModel === null}
              value={patrolEnabled && effectivePatrolModel !== null}
              onValueChange={setPatrolEnabled}
            />
            {effectivePatrolModel !== null && patrolEnabled ? (
              <View className="gap-2 border-t border-border-subtle px-4 py-3">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {gt("Patrol cadence")}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  {MOBILE_PATROL_CADENCE_OPTIONS.map((option) => (
                    <Chip
                      key={option.value}
                      label={m(option.label)}
                      selected={patrolCadence === option.value}
                      disabled={creating}
                      onPress={() => setPatrolCadence(option.value)}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </ListSection>
        ) : null}
        {props.envProjects.length > 0 ? (
          <View className="gap-1.5">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              {gt("Home workspace")}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Chip
                label={gt("Isolated folder (auto)")}
                selected={projectId === null}
                disabled={creating}
                onPress={() => setProjectId(null)}
              />
              {props.envProjects.slice(0, 12).map((project) => (
                <Chip
                  key={project.id}
                  label={project.title}
                  selected={projectId === project.id}
                  disabled={creating}
                  onPress={() => setProjectId(project.id)}
                />
              ))}
            </View>
          </View>
        ) : null}
        <View className="gap-1.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Initial SOUL.md (optional)")}
          </Text>
          <AppTextInput
            accessibilityLabel={gt("Initial SOUL.md (optional)")}
            value={soul}
            onChangeText={setSoul}
            multiline
            numberOfLines={5}
            textAlignVertical="top"
            placeholder={gt("Leave blank for a starter persona, or describe role & guardrails…")}
            className="min-h-28 text-sm"
          />
        </View>
      </FitSheet>
    </Sheet>
  );
}
