import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  BOT_MEMORY_FACT_MAX_CHARS,
  BOT_SOUL_MAX_CHARS,
  botExposesReadOnlyConnectorToolsDirectly,
  BotError,
  DEFAULT_BOT_CONNECTOR_POLICY,
  defaultBotBrowserProfileId,
  isRuntimeModeAbove,
  type BotAvatar as BotAvatarModel,
  type BotConnectorPolicy,
  type BotDetail,
  type BotId,
  type BotMemoryFact,
  type BotMemoryScope,
  type BotMemoryTier,
  type BotRecord,
  type BotStatus,
  type BotToolkitPolicy,
  type EnvironmentId,
  type McpConnectorId,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScheduledTaskRunRecord,
  type ThreadWatchRecord,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView as HorizontalScrollView, View } from "react-native";
import { useResolveClassNames } from "uniwind";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { ErrorBanner } from "../../../components/ui/ErrorBanner";
import { FitSheet } from "../../../components/ui/FitSheet";
import { IconButton } from "../../../components/ui/IconButton";
import { ListSection } from "../../../components/ui/ListSection";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { Notice } from "../../../components/ui/Notice";
import { RowPressable } from "../../../components/ui/RowPressable";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { Sheet } from "../../../components/ui/Sheet";
import { cn } from "../../../lib/cn";
import { botsEnvironment } from "../../../state/bots";
import { useEnvironmentServerConfig, useProject } from "../../../state/entities";
import { pluginsEnvironment } from "../../../state/plugins";
import { previewEnvironment } from "../../../state/preview";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../../layout/workspace/useSelectWorkspaceDetail";
import { scheduledTaskDefaultModel } from "../../settings/scheduledTaskDraft";
import { MobileBotAvatar, MobileBotAvatarPicker } from "../BotAvatar";
import { MobileBotModelPicker } from "./MobileBotModelPicker";
import { MobileBotNotificationChannelsSection } from "./MobileBotNotificationChannelsSection";

type BotDetailTab = "profile" | "memory" | "capabilities" | "activity";

const isBotError = Schema.is(BotError);

export const MOBILE_BOT_STATUS_LABELS: Record<BotStatus, string> = {
  active: msg("Active", { $context: "bot status" }),
  paused: msg("Paused", { $context: "bot status" }),
  archived: msg("Archived", { $context: "bot status" }),
};

const RUNTIME_MODES: ReadonlyArray<{ readonly value: RuntimeMode; readonly label: string }> = [
  { value: "approval-required", label: msg("Approval required") },
  { value: "auto-accept-edits", label: msg("Auto-accept edits") },
  { value: "auto", label: msg("Auto") },
  { value: "full-access", label: msg("Full access") },
];

const INTERACTION_MODES: ReadonlyArray<{
  readonly value: ProviderInteractionMode;
  readonly label: string;
}> = [
  { value: "default", label: msg("Default (execute)") },
  { value: "plan", label: msg("Plan first") },
];

const TOOLKIT_TOGGLES: ReadonlyArray<{
  readonly key: keyof BotToolkitPolicy;
  readonly label: string;
}> = [
  { key: "orchestration", label: msg("Cross-project & thread tools") },
  { key: "browser", label: msg("Browser automation") },
  { key: "office", label: msg("Office documents") },
  { key: "worktree", label: msg("Git worktrees") },
  { key: "pullRequests", label: msg("Pull requests") },
  { key: "issues", label: msg("Issues") },
];

export function formatMobileBotCommandError(error: unknown, fallback: string): string {
  if (isBotError(error)) return error.message;
  if (error instanceof Error) return errorDisplayMessage(error) ?? error.message;
  return fallback;
}

export function MobileBotInspectorSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
  readonly envProjects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly onClose: () => void;
  readonly onOpenChat?: () => void;
  readonly onMutated: () => void;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<BotDetailTab>("profile");
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [sheetNotice, setSheetNotice] = useState<string | null>(null);

  const detailQuery = useEnvironmentQuery(
    botsEnvironment.get({ environmentId: props.environmentId, input: { id: props.bot.id } }),
  );
  const refreshDetail = detailQuery.refresh;
  const lastBotUpdateRef = useRef(`${props.bot.id}:${props.bot.updatedAt}`);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-fetches Bot detail when bots.subscribe pushes a newer revision
  useEffect(() => {
    const stamp = `${props.bot.id}:${props.bot.updatedAt}`;
    if (lastBotUpdateRef.current === stamp) return;
    lastBotUpdateRef.current = stamp;
    refreshDetail();
  }, [props.bot.id, props.bot.updatedAt, refreshDetail]);

  const detail = detailQuery.data;
  const activeBot = detail?.bot ?? props.bot;

  const canManage =
    useAtomValue(botsEnvironment.upsert.permissionAtom(props.environmentId)) === true;
  const canDelete =
    useAtomValue(botsEnvironment.delete.permissionAtom(props.environmentId)) === true;
  const canOperate =
    useAtomValue(botsEnvironment.openPrimaryThread.permissionAtom(props.environmentId)) === true;
  const canWriteMemory =
    useAtomValue(botsEnvironment.writeMemory.permissionAtom(props.environmentId)) === true;
  const canCancelWatch =
    useAtomValue(botsEnvironment.cancelWatch.permissionAtom(props.environmentId)) === true;

  const setBotStatus = useAtomCommand(botsEnvironment.setStatus, {
    label: "set bot status",
    reportFailure: false,
  });
  const deleteBot = useAtomCommand(botsEnvironment.delete, {
    label: "delete bot",
    reportFailure: false,
  });

  const handleSetStatus = async (status: BotStatus) => {
    if (!canOperate) return;
    setSheetError(null);
    const result = await setBotStatus({
      environmentId: props.environmentId,
      input: { id: activeBot.id, status },
    });
    if (result._tag === "Failure") {
      setSheetError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not update bot status."),
        ),
      );
      return;
    }
    detailQuery.refresh();
    props.onMutated();
  };

  const handleDelete = () => {
    if (!canDelete) return;
    Dialog.alert(
      gt("Delete bot “{name}”?", { name: activeBot.name }),
      gt(
        "This permanently deletes this bot, its conversation, scheduled routines, active watches, SOUL.md, bot-specific memory, and private isolated workspace. Shared user memory stays intact.",
      ),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Delete"),
          style: "destructive",
          onPress: () => {
            void deleteBot({
              environmentId: props.environmentId,
              input: { id: activeBot.id },
            }).then((result) => {
              if (result._tag === "Failure") {
                setSheetError(
                  formatMobileBotCommandError(
                    squashAtomCommandFailure(result),
                    gt("Could not delete bot."),
                  ),
                );
                return;
              }
              props.onDeleted();
            });
          },
        },
      ],
    );
  };

  const detailKey = detail
    ? `${detail.bot.id}:${detail.bot.updatedAt}:${detail.soulUpdatedAt ?? ""}`
    : `${activeBot.id}:loading`;

  const tabItems: ReadonlyArray<{ readonly id: BotDetailTab; readonly label: string }> = [
    { id: "profile", label: gt("Profile & Soul") },
    { id: "memory", label: gt("Memory", { $context: "bot persistent memory tab" }) },
    { id: "capabilities", label: gt("Capabilities") },
    { id: "activity", label: gt("Activity") },
  ];

  return (
    <Sheet title={activeBot.name} onClose={props.onClose}>
      <FitSheet header={null} avoidsKeyboard>
        {sheetError ? <ErrorBanner message={sheetError} /> : null}
        {sheetNotice ? <Notice message={sheetNotice} /> : null}

        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <View className="flex-row items-center gap-2">
            <MobileBotAvatar
              avatar={activeBot.avatar}
              size="xs"
              dimmed={activeBot.status !== "active"}
            />
            <Text className="font-mono text-xs text-foreground-muted">@{activeBot.slug}</Text>
            <Text className="text-xs text-foreground-muted">
              · {m(MOBILE_BOT_STATUS_LABELS[activeBot.status])}
            </Text>
          </View>
          <View className="flex-row items-center gap-2">
            {activeBot.status === "archived" ? (
              <Button
                size="compact"
                tone="secondary"
                disabled={!canOperate}
                label={gt("Restore")}
                onPress={() => void handleSetStatus("active")}
              />
            ) : props.onOpenChat ? (
              <Button
                size="compact"
                tone="primary"
                disabled={!canOperate}
                label={gt("Chat")}
                onPress={props.onOpenChat}
              />
            ) : null}
          </View>
        </View>

        <HorizontalScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-2 py-1"
        >
          {tabItems.map((item) => (
            <Chip
              key={item.id}
              label={item.label}
              selected={tab === item.id}
              onPress={() => setTab(item.id)}
            />
          ))}
        </HorizontalScrollView>

        {tab === "profile" ? (
          detail ? (
            <MobileBotProfileSection
              key={detailKey}
              environmentId={props.environmentId}
              detail={detail}
              envProjects={props.envProjects}
              canManage={canManage}
              canOperate={canOperate}
              canDelete={canDelete}
              onError={setSheetError}
              onNotice={setSheetNotice}
              onSaved={() => {
                detailQuery.refresh();
                props.onMutated();
              }}
              onSetStatus={(status) => void handleSetStatus(status)}
              onDelete={handleDelete}
            />
          ) : (
            <View className="items-center py-8">
              <AppActivityIndicator />
            </View>
          )
        ) : tab === "memory" ? (
          <MobileBotMemorySection
            environmentId={props.environmentId}
            botId={activeBot.id}
            botUpdatedAt={activeBot.updatedAt}
            canWrite={canWriteMemory}
            onError={setSheetError}
            onNotice={setSheetNotice}
            onChanged={() => detailQuery.refresh()}
          />
        ) : tab === "capabilities" ? (
          detail ? (
            <MobileBotCapabilitiesSection
              key={detailKey}
              environmentId={props.environmentId}
              detail={detail}
              canManage={canManage}
              onError={setSheetError}
              onNotice={setSheetNotice}
              onSaved={() => {
                detailQuery.refresh();
                props.onMutated();
              }}
            />
          ) : (
            <View className="items-center py-8">
              <AppActivityIndicator />
            </View>
          )
        ) : (
          <MobileBotActivitySection
            environmentId={props.environmentId}
            bot={activeBot}
            canCancelWatch={canCancelWatch}
            onError={setSheetError}
            onCloseSheet={props.onClose}
          />
        )}
      </FitSheet>
    </Sheet>
  );
}

function MobileBotProfileSection(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: BotDetail;
  readonly envProjects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly canManage: boolean;
  readonly canOperate: boolean;
  readonly canDelete: boolean;
  readonly onError: (message: string | null) => void;
  readonly onNotice: (message: string | null) => void;
  readonly onSaved: () => void;
  readonly onSetStatus: (status: BotStatus) => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const upsertBot = useAtomCommand(botsEnvironment.upsert, {
    label: "save bot profile",
    reportFailure: false,
  });
  const isUsingManagedWorkspace =
    props.detail.bot.homeProjectId === null ||
    props.detail.bot.homeProjectId === props.detail.bot.managedWorkspaceProjectId;
  const [name, setName] = useState(props.detail.bot.name);
  const [description, setDescription] = useState(props.detail.bot.description);
  const [avatar, setAvatar] = useState<BotAvatarModel>(props.detail.bot.avatar);
  const [homeProjectId, setHomeProjectId] = useState<ProjectId | null>(
    isUsingManagedWorkspace ? null : props.detail.bot.homeProjectId,
  );
  const [soul, setSoul] = useState(props.detail.soul);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!props.canManage || saving || name.trim().length === 0) return;
    props.onError(null);
    setSaving(true);
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        id: props.detail.bot.id,
        name: name.trim(),
        description: description.trim(),
        avatar,
        defaultProjectId: homeProjectId,
        soul,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      props.onError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not save bot profile."),
        ),
      );
      return;
    }
    props.onNotice(gt("Saved bot profile"));
    props.onSaved();
  };

  return (
    <View className="gap-4">
      <MobileBotAvatarPicker value={avatar} onChange={setAvatar} />
      <View className="gap-1.5">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {gt("Name")}
        </Text>
        <AppTextInput
          accessibilityLabel={gt("Name")}
          editable={props.canManage && !saving}
          value={name}
          onChangeText={setName}
          maxLength={80}
        />
      </View>

      <View className="gap-1.5">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {gt("Description")}
        </Text>
        <AppTextInput
          accessibilityLabel={gt("Description")}
          editable={props.canManage && !saving}
          value={description}
          onChangeText={setDescription}
          maxLength={320}
          placeholder={gt("Short summary")}
        />
      </View>

      {props.envProjects.length > 0 ? (
        <View className="gap-1.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Home workspace")}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Chip
              label={gt("Isolated folder (auto)")}
              selected={homeProjectId === null}
              disabled={!props.canManage || saving}
              onPress={() => setHomeProjectId(null)}
            />
            {props.envProjects.slice(0, 12).map((project) => (
              <Chip
                key={project.id}
                label={project.title}
                selected={homeProjectId === project.id}
                disabled={!props.canManage || saving}
                onPress={() => setHomeProjectId(project.id)}
              />
            ))}
          </View>
        </View>
      ) : null}

      <View className="gap-1.5">
        <View className="flex-row items-center justify-between">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("SOUL.md")}
          </Text>
          <Text textRole="caption" className="text-foreground-muted">
            {soul.length} / {BOT_SOUL_MAX_CHARS}
          </Text>
        </View>
        <AppTextInput
          accessibilityLabel={gt("SOUL.md")}
          editable={props.canManage && !saving}
          value={soul}
          onChangeText={setSoul}
          multiline
          numberOfLines={8}
          textAlignVertical="top"
          className="min-h-40 font-mono text-xs"
        />
      </View>

      {props.canManage ? (
        <Button
          tone="primary"
          fullWidth
          loading={saving}
          disabled={saving || name.trim().length === 0}
          label={saving ? gt("Saving…") : gt("Save profile")}
          onPress={() => void handleSave()}
        />
      ) : null}

      <View className="flex-row flex-wrap gap-2 pt-2">
        {props.detail.bot.status === "active" && props.canOperate ? (
          <Button
            size="compact"
            tone="secondary"
            label={gt("Pause")}
            onPress={() => props.onSetStatus("paused")}
          />
        ) : null}
        {props.detail.bot.status === "paused" && props.canOperate ? (
          <Button
            size="compact"
            tone="secondary"
            label={gt("Resume")}
            onPress={() => props.onSetStatus("active")}
          />
        ) : null}
        {props.detail.bot.status !== "archived" && props.canOperate ? (
          <Button
            size="compact"
            tone="secondary"
            label={gt("Archive")}
            onPress={() => props.onSetStatus("archived")}
          />
        ) : null}
        {props.canDelete ? (
          <Button size="compact" tone="danger" label={gt("Delete")} onPress={props.onDelete} />
        ) : null}
      </View>
    </View>
  );
}

function MobileBotMemorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botUpdatedAt: string;
  readonly canWrite: boolean;
  readonly onError: (message: string | null) => void;
  readonly onNotice: (message: string | null) => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<BotMemoryScope>("agent");
  const [tier, setTier] = useState<BotMemoryTier>("profile");
  const [factText, setFactText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const memoryQuery = useEnvironmentQuery(
    botsEnvironment.listMemory({
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        ...(query.trim() ? { query: query.trim() } : {}),
        limit: 80,
      },
    }),
  );
  const refreshMemory = memoryQuery.refresh;
  const lastMemoryStampRef = useRef(`${props.botId}:${props.botUpdatedAt}`);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-fetches Bot memory shards when bots.subscribe pushes a newer revision
  useEffect(() => {
    const stamp = `${props.botId}:${props.botUpdatedAt}`;
    if (lastMemoryStampRef.current === stamp) return;
    lastMemoryStampRef.current = stamp;
    refreshMemory();
  }, [props.botId, props.botUpdatedAt, refreshMemory]);

  const writeMemory = useAtomCommand(botsEnvironment.writeMemory, {
    label: "write bot memory",
    reportFailure: false,
  });
  const deleteMemory = useAtomCommand(botsEnvironment.deleteMemory, {
    label: "delete bot memory",
    reportFailure: false,
  });

  const handleAdd = async () => {
    const trimmed = factText.trim();
    if (!props.canWrite || submitting || trimmed.length === 0) return;
    props.onError(null);
    setSubmitting(true);
    const result = await writeMemory({
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        scope,
        tier,
        content: trimmed,
        source: "user",
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      props.onError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not save memory fact."),
        ),
      );
      return;
    }
    setFactText("");
    props.onNotice(
      result.value.duplicate ? gt("Fact already saved in memory") : gt("Saved to bot memory"),
    );
    memoryQuery.refresh();
    props.onChanged();
  };

  const handleDelete = async (fact: BotMemoryFact) => {
    if (!props.canWrite) return;
    const result = await deleteMemory({
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        scope: fact.scope,
        tier: fact.tier,
        factId: fact.id,
      },
    });
    if (result._tag === "Failure") {
      props.onError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not delete memory fact."),
        ),
      );
      return;
    }
    memoryQuery.refresh();
    props.onChanged();
  };

  const memory = memoryQuery.data;

  const renderGroup = (title: string, facts: ReadonlyArray<BotMemoryFact>, readOnly = false) =>
    facts.length === 0 ? (
      <View className="gap-1.5 px-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {title} ({facts.length})
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {gt("No facts yet.")}
        </Text>
      </View>
    ) : (
      <ListSection title={`${title} (${facts.length})`}>
        {facts.map((fact, index) => (
          <View
            key={`${fact.ownerBotId}:${fact.scope}:${fact.tier}:${fact.id}`}
            className={cn(
              "flex-row items-center justify-between gap-2 bg-grouped-card px-4 py-3",
              index > 0 && "border-t border-border-subtle",
            )}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <Text textRole="body" className="text-foreground">
                {fact.content}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                {fact.date}
                {readOnly && fact.ownerBotName ? ` · ${fact.ownerBotName}` : ""}
              </Text>
            </View>
            {!readOnly && props.canWrite ? (
              <IconButton
                icon="trash"
                variant="standard"
                tintColorClassName="accent-danger-foreground"
                accessibilityLabel={gt("Delete memory fact")}
                onPress={() => void handleDelete(fact)}
              />
            ) : null}
          </View>
        ))}
      </ListSection>
    );

  return (
    <View className="gap-4">
      <AppTextInput
        accessibilityLabel={gt("Recall memory facts…")}
        value={query}
        onChangeText={setQuery}
        placeholder={gt("Recall memory facts…")}
      />

      {props.canWrite ? (
        <ListSection>
          <View className="gap-3 bg-grouped-card p-4">
            <SegmentedControl
              size="compact"
              options={[
                { value: "agent" as const, label: gt("Bot memory") },
                { value: "user" as const, label: gt("User memory") },
              ]}
              selected={scope}
              onSelect={setScope}
            />
            <SegmentedControl
              size="compact"
              options={[
                { value: "profile" as const, label: gt("Profile") },
                { value: "log" as const, label: gt("Log") },
              ]}
              selected={tier}
              onSelect={setTier}
            />
            <AppTextInput
              accessibilityLabel={gt("Add a durable fact (secrets are blocked)…")}
              value={factText}
              onChangeText={setFactText}
              maxLength={BOT_MEMORY_FACT_MAX_CHARS}
              placeholder={gt("Add a durable fact (secrets are blocked)…")}
            />
            <Button
              size="compact"
              tone="primary"
              fullWidth
              loading={submitting}
              disabled={submitting || factText.trim().length === 0}
              label={gt("Add fact")}
              onPress={() => void handleAdd()}
            />
          </View>
        </ListSection>
      ) : null}

      {memoryQuery.isPending && memory === null ? (
        <View className="items-center py-6">
          <AppActivityIndicator />
        </View>
      ) : memory ? (
        <View className="gap-4">
          {renderGroup(gt("Bot profile"), memory.profile)}
          {renderGroup(gt("Bot log"), memory.log)}
          {renderGroup(gt("User memory (this bot)"), memory.userOwn)}
          {memory.userOtherBots.length > 0
            ? renderGroup(gt("User memory (other bots)"), memory.userOtherBots, true)
            : null}
        </View>
      ) : null}
    </View>
  );
}

function MobileBotCapabilitiesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: BotDetail;
  readonly canManage: boolean;
  readonly onError: (message: string | null) => void;
  readonly onNotice: (message: string | null) => void;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const homeProject = useProject(
    props.detail.bot.homeProjectId !== null
      ? { environmentId: props.environmentId, projectId: props.detail.bot.homeProjectId }
      : null,
  );
  const defaultModel = scheduledTaskDefaultModel(serverConfig, homeProject);
  const ceiling = serverConfig?.managedPolicy?.limits?.maxRuntimeMode;
  const connectorsQuery = useEnvironmentQuery(
    pluginsEnvironment.listConnectors({ environmentId: props.environmentId, input: {} }),
  );
  const connectors = connectorsQuery.data?.connectors ?? [];
  const upsertBot = useAtomCommand(botsEnvironment.upsert, {
    label: "save bot capabilities",
    reportFailure: false,
  });
  const clearBrowserProfile = useAtomCommand(previewEnvironment.clearProfile, {
    label: "clear bot browser session",
    reportFailure: false,
  });
  const canClearBrowser =
    useAtomValue(previewEnvironment.clearProfile.permissionAtom(props.environmentId)) === true;

  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    props.detail.bot.modelSelection,
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(props.detail.bot.runtimeMode);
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

  const toggleConnector = (connectorId: McpConnectorId, allowed: boolean) => {
    const existing = connectorPolicy.mode === "allowlist" ? connectorPolicy.connectorIds : [];
    const nextIds = allowed
      ? [...new Set([...existing, connectorId])]
      : existing.filter((id) => id !== connectorId);
    setConnectorPolicy({
      mode: "allowlist",
      connectorIds: nextIds,
      ...(connectorPolicy.exposeReadOnlyToolsDirectly !== undefined
        ? { exposeReadOnlyToolsDirectly: connectorPolicy.exposeReadOnlyToolsDirectly }
        : {}),
    });
  };

  const handleSave = async () => {
    if (!props.canManage || saving) return;
    props.onError(null);
    setSaving(true);
    const nextBrowserProfileId = dedicatedBrowser
      ? (props.detail.bot.browserProfileId ?? defaultBotBrowserProfileId(props.detail.bot.id))
      : null;
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        id: props.detail.bot.id,
        name: props.detail.bot.name,
        modelSelection,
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
      props.onError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not save bot capabilities."),
        ),
      );
      return;
    }
    props.onNotice(gt("Saved capabilities"));
    props.onSaved();
  };

  const handleClearBrowserSession = async () => {
    const profileId = props.detail.bot.browserProfileId;
    if (!canClearBrowser || clearingBrowser || profileId === null) return;
    props.onError(null);
    setClearingBrowser(true);
    const result = await clearBrowserProfile({
      environmentId: props.environmentId,
      input: { profileId },
    });
    setClearingBrowser(false);
    if (result._tag === "Failure") {
      props.onError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not clear browser session."),
        ),
      );
      return;
    }
    props.onNotice(gt("Cleared bot browser session"));
  };

  return (
    <View className="gap-4">
      <MobileBotModelPicker
        serverConfig={serverConfig}
        projectId={props.detail.bot.homeProjectId}
        value={modelSelection}
        defaultModel={defaultModel}
        disabled={!props.canManage || saving}
        onChange={setModelSelection}
      />

      <View className="gap-2">
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          {gt("Execution mode")}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {RUNTIME_MODES.map((option) => (
            <Chip
              key={option.value}
              label={m(option.label)}
              selected={runtimeMode === option.value}
              disabled={!props.canManage || saving || isRuntimeModeAbove(option.value, ceiling)}
              onPress={() => setRuntimeMode(option.value)}
            />
          ))}
        </View>
      </View>

      <View className="gap-2">
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          {gt("Interaction mode")}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {INTERACTION_MODES.map((option) => (
            <Chip
              key={option.value}
              label={m(option.label)}
              selected={interactionMode === option.value}
              disabled={!props.canManage || saving}
              onPress={() => setInteractionMode(option.value)}
            />
          ))}
        </View>
      </View>

      <ListSection>
        <ListToggleRow
          label={gt("Isolate native CLI MCP servers")}
          disabled={!props.canManage || saving}
          value={isolateNativeMcp}
          onValueChange={setIsolateNativeMcp}
        />
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt("Auto-remember from chats")}
            disabled={!props.canManage || saving}
            value={autoMemory}
            onValueChange={setAutoMemory}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt("Dedicated browser session")}
            disabled={!props.canManage || saving}
            value={dedicatedBrowser}
            onValueChange={setDedicatedBrowser}
          />
          {props.detail.bot.browserProfileId !== null && canClearBrowser ? (
            <View className="flex-row items-center justify-between gap-2 px-4 pb-3">
              <Text
                className="min-w-0 flex-1 font-mono text-xs text-foreground-muted"
                numberOfLines={1}
              >
                {props.detail.bot.browserProfileId}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={clearingBrowser}
                label={clearingBrowser ? gt("Clearing…") : gt("Clear cookies")}
                onPress={() => void handleClearBrowserSession()}
              />
            </View>
          ) : null}
        </View>
        {TOOLKIT_TOGGLES.map((item) => (
          <View key={item.key} className="border-t border-border-subtle">
            <ListToggleRow
              label={m(item.label)}
              disabled={!props.canManage || saving}
              value={toolkitPolicy[item.key]}
              onValueChange={(checked) =>
                setToolkitPolicy((current) => ({ ...current, [item.key]: checked }))
              }
            />
          </View>
        ))}
      </ListSection>

      <View className="gap-3">
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          {gt("MCP connectors")}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          <Chip
            label={gt("All enabled")}
            selected={connectorPolicy.mode === "all"}
            disabled={!props.canManage || saving}
            onPress={() =>
              setConnectorPolicy((current) => ({
                ...DEFAULT_BOT_CONNECTOR_POLICY,
                ...(current.exposeReadOnlyToolsDirectly !== undefined
                  ? { exposeReadOnlyToolsDirectly: current.exposeReadOnlyToolsDirectly }
                  : {}),
              }))
            }
          />
          <Chip
            label={gt("Allowlist")}
            selected={connectorPolicy.mode === "allowlist"}
            disabled={!props.canManage || saving}
            onPress={() =>
              setConnectorPolicy((current) =>
                current.mode === "allowlist"
                  ? current
                  : {
                      mode: "allowlist",
                      connectorIds: connectors.filter((c) => c.enabled).map((c) => c.id),
                      ...(current.exposeReadOnlyToolsDirectly !== undefined
                        ? { exposeReadOnlyToolsDirectly: current.exposeReadOnlyToolsDirectly }
                        : {}),
                    },
              )
            }
          />
        </View>

        <ListSection>
          <ListToggleRow
            label={gt("Expose read-only connector tools directly")}
            description={gt(
              "Call read-only external connector tools immediately without searching first.",
            )}
            disabled={!props.canManage || saving}
            value={botExposesReadOnlyConnectorToolsDirectly(connectorPolicy)}
            onValueChange={(checked) =>
              setConnectorPolicy((current) => ({
                ...current,
                exposeReadOnlyToolsDirectly: checked,
              }))
            }
          />
        </ListSection>

        {connectorPolicy.mode === "allowlist" ? (
          connectors.length === 0 ? (
            <Text textRole="footnote" className="px-2 text-foreground-muted">
              {gt("No MCP connectors configured yet.")}
            </Text>
          ) : (
            <ListSection>
              {connectors.map((connector, index) => (
                <View
                  key={connector.id}
                  className={index > 0 ? "border-t border-border-subtle" : undefined}
                >
                  <ListToggleRow
                    label={connector.name}
                    disabled={!props.canManage || saving}
                    value={connectorPolicy.connectorIds.includes(connector.id)}
                    onValueChange={(next) => toggleConnector(connector.id, next)}
                  />
                </View>
              ))}
            </ListSection>
          )
        ) : null}
      </View>

      {props.canManage ? (
        <Button
          tone="primary"
          fullWidth
          loading={saving}
          disabled={saving}
          label={saving ? gt("Saving…") : gt("Save capabilities")}
          onPress={() => void handleSave()}
        />
      ) : null}

      <MobileBotNotificationChannelsSection
        environmentId={props.environmentId}
        botId={props.detail.bot.id}
        formatError={formatMobileBotCommandError}
        onError={props.onError}
        onNotice={props.onNotice}
      />
    </View>
  );
}

function MobileBotActivitySection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
  readonly canCancelWatch: boolean;
  readonly onError: (message: string | null) => void;
  readonly onCloseSheet: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const rippleStyle = useResolveClassNames("bg-subtle-strong");

  const watchesQuery = useEnvironmentQuery(
    botsEnvironment.listWatches({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const refreshWatches = watchesQuery.refresh;
  const lastWatchStampRef = useRef(`${props.bot.id}:${props.bot.updatedAt}`);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-fetches Bot thread watches when bots.subscribe pushes a newer revision
  useEffect(() => {
    const stamp = `${props.bot.id}:${props.bot.updatedAt}`;
    if (lastWatchStampRef.current === stamp) return;
    lastWatchStampRef.current = stamp;
    refreshWatches();
  }, [props.bot.id, props.bot.updatedAt, refreshWatches]);

  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
  );
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTaskRuns({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, limit: 25 },
    }),
  );
  const refreshRuns = runsQuery.refresh;
  const cancelWatch = useAtomCommand(botsEnvironment.cancelWatch, {
    label: "cancel thread watch",
    reportFailure: false,
  });

  const watches = watchesQuery.data?.watches ?? [];
  const linkedTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.botId === props.bot.id);
  const taskRunStamp = linkedTasks
    .map((task) => `${task.id}:${task.lastRunAt ?? ""}:${task.lastRunStatus}:${task.runCount}`)
    .join("|");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes run history when scheduledTasks.subscribe pushes a routine run update
  useEffect(() => {
    if (taskRunStamp.length === 0) return;
    refreshRuns();
  }, [taskRunStamp, refreshRuns]);
  const runs: ReadonlyArray<ScheduledTaskRunRecord> = runsQuery.data?.runs ?? [];
  const taskTitleById = new Map(linkedTasks.map((task) => [task.id, task.title]));

  const handleCancelWatch = async (watch: ThreadWatchRecord) => {
    if (!props.canCancelWatch) return;
    const result = await cancelWatch({
      environmentId: props.environmentId,
      input: { watchId: watch.id },
    });
    if (result._tag === "Failure") {
      props.onError(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not cancel thread watch."),
        ),
      );
      return;
    }
    watchesQuery.refresh();
  };

  return (
    <View className="gap-5">
      {linkedTasks.length === 0 ? (
        <View className="gap-2">
          <View className="flex-row items-center justify-between gap-2 px-2">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              {gt("Scheduled routines")} ({linkedTasks.length})
            </Text>
            <Chip
              label={gt("Manage")}
              onPress={() => {
                props.onCloseSheet();
                navigation.navigate("SettingsScheduledTasks");
              }}
            />
          </View>
          <Text textRole="footnote" className="px-2 text-foreground-muted">
            {gt("No scheduled routines bound to this bot yet.")}
          </Text>
        </View>
      ) : (
        <ListSection
          title={`${gt("Scheduled routines")} (${linkedTasks.length})`}
          trailing={
            <Chip
              label={gt("Manage")}
              onPress={() => {
                props.onCloseSheet();
                navigation.navigate("SettingsScheduledTasks");
              }}
            />
          }
        >
          {linkedTasks.map((task, index) => (
            <View
              key={task.id}
              className={cn(
                "bg-grouped-card px-4 py-3",
                index > 0 && "border-t border-border-subtle",
              )}
            >
              <Text textRole="body" className="font-t3-medium text-foreground">
                {task.title}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                {task.enabled ? gt("Enabled") : gt("Paused")}
                {task.silentUnlessSent ? ` · ${gt("Quiet unless sent")}` : ""}
              </Text>
            </View>
          ))}
        </ListSection>
      )}

      {runs.length === 0 ? (
        <View className="gap-1.5 px-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Recent runs")} ({runs.length})
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt("No background runs recorded yet.")}
          </Text>
        </View>
      ) : (
        <ListSection title={`${gt("Recent runs")} (${runs.length})`}>
          {runs.map((run, index) => {
            const title = taskTitleById.get(run.taskId) ?? gt("Routine");
            const statusLabel =
              run.status === "running"
                ? gt("Running")
                : run.status === "failed"
                  ? gt("Failed")
                  : run.delivered
                    ? gt("Delivered")
                    : gt("Quiet");
            return (
              <RowPressable
                key={run.id}
                accessibilityRole="button"
                accessibilityLabel={[title, statusLabel].join(", ")}
                disabled={run.threadId === null}
                onPress={() => {
                  if (run.threadId === null) return;
                  props.onCloseSheet();
                  selectDetail({
                    name: "Thread",
                    params: {
                      environmentId: String(props.environmentId),
                      threadId: String(run.threadId),
                    },
                  });
                }}
                android_ripple={{ color: rippleStyle.backgroundColor }}
                unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
                className={cn("bg-grouped-card", index > 0 && "border-t border-border-subtle")}
              >
                <View className="gap-0.5 px-4 py-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text
                      textRole="body"
                      className="min-w-0 flex-1 font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {title}
                    </Text>
                    <Text
                      textRole="footnote"
                      className={cn(
                        "font-t3-medium",
                        run.status === "failed"
                          ? "text-danger-foreground"
                          : run.delivered
                            ? "text-primary-text"
                            : "text-foreground-muted",
                      )}
                    >
                      {statusLabel}
                    </Text>
                  </View>
                  {run.error ? (
                    <Text textRole="footnote" className="text-danger-foreground" numberOfLines={2}>
                      {run.error}
                    </Text>
                  ) : run.deliveredSummary ? (
                    <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
                      {run.deliveredSummary}
                    </Text>
                  ) : null}
                </View>
              </RowPressable>
            );
          })}
        </ListSection>
      )}

      {watches.length === 0 ? (
        <View className="gap-1.5 px-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("Active thread watches")} ({watches.length})
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt("No active thread watches.")}
          </Text>
        </View>
      ) : (
        <ListSection title={`${gt("Active thread watches")} (${watches.length})`}>
          {watches.map((watch, index) => (
            <View
              key={watch.id}
              className={cn(
                "flex-row items-center justify-between gap-2 bg-grouped-card px-4 py-3",
                index > 0 && "border-t border-border-subtle",
              )}
            >
              <RowPressable
                accessibilityRole="button"
                accessibilityLabel={watch.watchedThreadId}
                className="min-w-0 flex-1 rounded-xl"
                onPress={() => {
                  props.onCloseSheet();
                  selectDetail({
                    name: "Thread",
                    params: {
                      environmentId: String(props.environmentId),
                      threadId: String(watch.watchedThreadId),
                    },
                  });
                }}
              >
                <View className="gap-0.5 py-0.5">
                  <Text
                    textRole="body"
                    className="font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {watch.watchedThreadId}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                    {watch.triggers
                      .map((trigger) =>
                        trigger === "completed"
                          ? gt("Completed")
                          : trigger === "failed"
                            ? gt("Failed")
                            : gt("Needs input"),
                      )
                      .join(", ")}
                    {watch.note ? ` · ${watch.note}` : ""}
                  </Text>
                </View>
              </RowPressable>
              {props.canCancelWatch ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt("Unwatch")}
                  onPress={() => void handleCancelWatch(watch)}
                />
              ) : null}
            </View>
          ))}
        </ListSection>
      )}
    </View>
  );
}
