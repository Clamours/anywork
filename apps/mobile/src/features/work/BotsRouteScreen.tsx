import { useAtomValue } from "@effect/atom-react";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { classifyBotTriage, type BotTriageEntry } from "@t3tools/client-runtime/state/bot-triage";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  BotId,
  BotRecord,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Platform, ScrollView as HorizontalScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { isBotsFeatureEnabled } from "../../env";
import { cn } from "../../lib/cn";
import { botsEnvironment, refreshEnvironmentBots } from "../../state/bots";
import { useAllQuietThreadShells, useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceState } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { MobileBotAvatar, type MobileBotAvatarStatusDot } from "./BotAvatar";
import {
  MOBILE_BOT_STATUS_LABELS,
  MobileBotInspectorSheet,
  formatMobileBotCommandError,
} from "./bots/MobileBotInspectorSheet";
import { MobileCreateBotSheet } from "./bots/MobileCreateBotSheet";
import { isMobileScratchProject } from "./mobileWorkModel";

export type BotsRouteParams = {
  readonly environmentId?: string;
  readonly botId?: string;
};

type BotsStatusFilter = "active" | "all" | "archived";

function mobileStatusDotForEntry(entry: BotTriageEntry): MobileBotAvatarStatusDot {
  if (entry.bot.status === "paused" || entry.bot.status === "archived") return "paused";
  if (entry.needsAttention) return "attention";
  if (entry.isRunning) return "running";
  if (entry.isUnread) return "unread";
  return null;
}

function BotsDisabledRedirect() {
  const navigation = useNavigation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative router redirect when a disabled Bots screen is mounted
  useEffect(() => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.dispatch(StackActions.replace("Home"));
    }
  }, [navigation]);
  return null;
}

export function BotsRouteScreen(props: StaticScreenProps<BotsRouteParams | undefined>) {
  if (!isBotsFeatureEnabled) {
    return <BotsDisabledRedirect />;
  }
  return <EnabledBotsRouteScreen {...props} />;
}

function EnabledBotsRouteScreen({ route }: StaticScreenProps<BotsRouteParams | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environments } = useWorkspaceState();
  const routeParams = route.params;
  const initialEnvId =
    typeof routeParams?.environmentId === "string" && routeParams.environmentId.trim().length > 0
      ? (routeParams.environmentId.trim() as EnvironmentId)
      : null;
  const initialBotId =
    typeof routeParams?.botId === "string" && routeParams.botId.trim().length > 0
      ? (routeParams.botId.trim() as BotId)
      : null;

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(initialEnvId);
  const [statusFilter, setStatusFilter] = useState<BotsStatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  const activeEnvironment =
    environments.find((env) => env.environmentId === selectedEnvId) ??
    environments.find((env) => env.connectionState === "connected") ??
    environments[0] ??
    null;

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.dispatch(StackActions.replace("Home"));
    }
  };

  const filterOptions: ReadonlyArray<{ readonly value: BotsStatusFilter; readonly label: string }> =
    [
      { value: "active", label: gt("Active") },
      { value: "all", label: gt("All") },
      { value: "archived", label: gt("Archived") },
    ];

  const filterHeader = (
    <View className="gap-2.5">
      <SegmentedControl
        size="compact"
        options={filterOptions}
        selected={statusFilter}
        onSelect={setStatusFilter}
      />
      {environments.length > 1 ? (
        <HorizontalScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="-mx-4"
          contentContainerClassName="items-center gap-2 px-4 py-0.5"
        >
          {environments.map((env) => (
            <Chip
              key={env.environmentId}
              label={env.environmentLabel}
              selected={activeEnvironment?.environmentId === env.environmentId}
              onPress={() => setSelectedEnvId(env.environmentId)}
            />
          ))}
        </HorizontalScrollView>
      ) : null}
    </View>
  );

  return (
    <View collapsable={false} className="flex-1 bg-screen">
      <AppBar
        title={gt("Bots")}
        onBack={handleBack}
        hideBottomBorder
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt("Search bots"),
        }}
        refresh={{
          accessibilityLabel: gt("Refresh"),
          onPress: () => setRefreshTick((tick) => tick + 1),
        }}
      />
      <ScreenScrollViewSurface value="bg-screen">
        <ScreenContent surface="screen">
          {activeEnvironment === null ? (
            <View className="flex-1 items-center justify-center px-6">
              <EmptyState
                variant="plain"
                title={gt("No connected environment")}
                detail={gt("Connect to a server to create and manage persistent bots.")}
              />
            </View>
          ) : (
            <BotsEnvironmentBody
              key={`${activeEnvironment.environmentId}:${refreshTick}`}
              environmentId={activeEnvironment.environmentId}
              statusFilter={statusFilter}
              searchQuery={searchQuery}
              initialBotId={initialBotId}
              bottomInset={insets.bottom}
              header={filterHeader}
            />
          )}
        </ScreenContent>
      </ScreenScrollViewSurface>
    </View>
  );
}

function BotsEnvironmentBody(props: {
  readonly environmentId: EnvironmentId;
  readonly statusFilter: BotsStatusFilter;
  readonly searchQuery: string;
  readonly initialBotId: BotId | null;
  readonly bottomInset: number;
  readonly header: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
  const allProjects = useProjects();
  const allThreadShells = useAllQuietThreadShells();
  const envProjects = allProjects
    .filter(
      (project) =>
        project.environmentId === props.environmentId &&
        !project.archivedAt &&
        !isMobileScratchProject(project),
    )
    .sort((left, right) => left.title.localeCompare(right.title));

  const botsQuery = useEnvironmentQuery(
    botsEnvironment.listLive({
      environmentId: props.environmentId,
      input: { includeArchived: true },
    }),
  );
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({
      environmentId: props.environmentId,
      input: {},
    }),
  );

  const canCreateBot =
    useAtomValue(botsEnvironment.upsert.permissionAtom(props.environmentId)) === true;
  const canOperateBot =
    useAtomValue(botsEnvironment.openPrimaryThread.permissionAtom(props.environmentId)) === true;

  const openPrimaryThread = useAtomCommand(botsEnvironment.openPrimaryThread, {
    label: "open bot primary thread",
    reportFailure: false,
  });
  const markBotRead = useAtomCommand(botsEnvironment.markRead, {
    label: "mark bot read",
    reportFailure: false,
  });

  const [selectedBotId, setSelectedBotId] = useState<BotId | null>(props.initialBotId);
  const [createOpen, setCreateOpen] = useState(false);
  const [openingBotId, setOpeningBotId] = useState<BotId | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const bots = botsQuery.data?.bots ?? [];
  const query = props.searchQuery.trim().toLowerCase();
  const filteredBots = bots.filter((bot) => {
    if (props.statusFilter === "active" && bot.status === "archived") return false;
    if (props.statusFilter === "archived" && bot.status !== "archived") return false;
    if (!query) return true;
    return `${bot.name} ${bot.slug} ${bot.description}`.toLowerCase().includes(query);
  });

  const threadsById = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const shell of allThreadShells) {
    if (shell.environmentId === props.environmentId) {
      threadsById.set(shell.id, shell.source);
    }
  }
  const triage = classifyBotTriage({
    bots: filteredBots,
    threadsById,
    tasks: tasksQuery.data?.tasks ?? [],
  });

  const selectedBot = bots.find((bot) => bot.id === selectedBotId) ?? null;

  const handleOpenChat = async (bot: BotRecord, isUnread = false) => {
    if (!canOperateBot || openingBotId !== null || bot.status === "archived") return;
    setErrorMessage(null);
    if (isUnread) {
      void markBotRead({
        environmentId: props.environmentId,
        input: { id: bot.id },
      }).then(() => refreshEnvironmentBots(props.environmentId));
    }
    if (bot.primaryThreadId !== null) {
      selectDetail({
        name: "Thread",
        params: {
          environmentId: String(props.environmentId),
          threadId: String(bot.primaryThreadId),
        },
      });
      return;
    }
    setOpeningBotId(bot.id);
    const result = await openPrimaryThread({
      environmentId: props.environmentId,
      input: { id: bot.id },
    });
    setOpeningBotId(null);
    if (result._tag === "Failure") {
      setErrorMessage(
        formatMobileBotCommandError(
          squashAtomCommandFailure(result),
          gt("Could not open bot chat."),
        ),
      );
      return;
    }
    refreshEnvironmentBots(props.environmentId);
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(props.environmentId),
        threadId: String(result.value.threadId),
      },
    });
  };

  const entrySubtitle = (entry: BotTriageEntry): string => {
    if (entry.bot.status === "paused") return gt("Paused");
    if (entry.bot.status === "archived") return gt("Archived");
    if (entry.attentionReason === "pending_request") return gt("Waiting for approval");
    if (entry.attentionReason === "proposed_plan") return gt("Plan ready for review");
    if (entry.attentionReason === "failed_run") return gt("Last run failed");
    if (entry.attentionReason === "routine_failed") {
      return entry.failedRoutineTitle
        ? gt("Routine failed: {title}", { title: entry.failedRoutineTitle })
        : gt("Routine failed");
    }
    if (entry.isRunning) {
      return entry.runningRoutineTitle
        ? gt("Running: {title}", { title: entry.runningRoutineTitle })
        : gt("Working…");
    }
    if (entry.latestPreviewText) return entry.latestPreviewText;
    if (entry.bot.description.trim().length > 0) return entry.bot.description;
    return `@${entry.bot.slug}`;
  };

  const triageSections: ReadonlyArray<{
    readonly key: string;
    readonly title: string;
    readonly entries: ReadonlyArray<BotTriageEntry>;
  }> = [
    { key: "attention", title: gt("Needs attention"), entries: triage.needsAttention },
    { key: "running", title: gt("In progress"), entries: triage.inProgress },
    { key: "unread", title: gt("Unread"), entries: triage.unread },
    {
      key: "read",
      title:
        triage.needsAttention.length > 0 || triage.inProgress.length > 0 || triage.unread.length > 0
          ? gt("Read")
          : gt("All bots"),
      entries: triage.read,
    },
    { key: "paused", title: gt("Paused"), entries: triage.paused },
    { key: "archived", title: gt("Archived"), entries: triage.archived },
  ].filter((section) => section.entries.length > 0);

  return (
    <View className="flex-1">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(props.bottomInset + 24, 32) }}
      >
        {props.header}
        {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
        {noticeMessage ? <Notice message={noticeMessage} /> : null}

        {canCreateBot ? (
          <View className="flex-row items-center justify-between gap-3">
            <Text textRole="footnote" className="flex-1 text-foreground-muted">
              {gt("Persistent assistants with SOUL.md, sharded memory, and scoped tools.")}
            </Text>
            <Button
              size="compact"
              tone="primary"
              icon="plus"
              label={gt("New bot")}
              onPress={() => setCreateOpen(true)}
            />
          </View>
        ) : null}

        {botsQuery.error ? (
          <ErrorBanner message={botsQuery.error} />
        ) : botsQuery.isPending && bots.length === 0 ? (
          <View className="items-center py-12">
            <AppActivityIndicator />
          </View>
        ) : triageSections.length === 0 ? (
          <EmptyState
            variant="plain"
            title={bots.length === 0 ? gt("No bots yet") : gt("No matching bots")}
            detail={
              bots.length === 0
                ? gt(
                    "Create your first persistent bot to keep memory and workflows across sessions.",
                  )
                : gt("Try another status filter or search term.")
            }
          />
        ) : (
          <View className="gap-5">
            {triageSections.map((section) => (
              <ListSection key={section.key} title={section.title}>
                {section.entries.map((entry, index) => {
                  const { bot } = entry;
                  const canTapToChat = bot.status !== "archived" && canOperateBot;
                  const subtitle = entrySubtitle(entry);
                  return (
                    <RowPressable
                      key={bot.id}
                      accessibilityRole="button"
                      accessibilityLabel={[bot.name, subtitle].filter(Boolean).join(", ")}
                      onPress={() => {
                        if (canTapToChat) {
                          void handleOpenChat(bot, entry.isUnread);
                        } else {
                          setSelectedBotId(bot.id);
                        }
                      }}
                      android_ripple={{ color: rippleStyle.backgroundColor }}
                      unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
                      className={cn(
                        "bg-grouped-card",
                        index > 0 && "border-t border-border-subtle",
                      )}
                    >
                      <View className="min-h-16 flex-row items-center gap-3 px-4 py-3">
                        <MobileBotAvatar
                          avatar={bot.avatar}
                          size="md"
                          statusDot={mobileStatusDotForEntry(entry)}
                          dimmed={bot.status !== "active"}
                        />
                        <View className="min-w-0 flex-1 gap-0.5">
                          <View className="flex-row items-center gap-2">
                            <Text
                              textRole="body"
                              className={cn(
                                "shrink text-foreground",
                                entry.isUnread ? "font-t3-bold" : "font-t3-medium",
                              )}
                              numberOfLines={1}
                            >
                              {bot.name}
                            </Text>
                            {bot.status !== "active" ? (
                              <Text textRole="caption" className="text-foreground-muted">
                                {m(MOBILE_BOT_STATUS_LABELS[bot.status])}
                              </Text>
                            ) : null}
                          </View>
                          <Text
                            textRole="footnote"
                            className="text-foreground-muted"
                            numberOfLines={1}
                          >
                            {subtitle}
                          </Text>
                        </View>
                        <Button
                          size="compact"
                          tone="secondary"
                          loading={openingBotId === bot.id}
                          label={gt("Details")}
                          onPress={() => setSelectedBotId(bot.id)}
                        />
                      </View>
                    </RowPressable>
                  );
                })}
              </ListSection>
            ))}
          </View>
        )}
      </ScrollView>

      {createOpen ? (
        <MobileCreateBotSheet
          environmentId={props.environmentId}
          envProjects={envProjects}
          onClose={() => setCreateOpen(false)}
          onCreated={(createdBot) => {
            setCreateOpen(false);
            setNoticeMessage(gt("Created bot {name}", { name: createdBot.name }));
            refreshEnvironmentBots(props.environmentId);
            botsQuery.refresh();
            if (createdBot.primaryThreadId !== null) {
              selectDetail({
                name: "Thread",
                params: {
                  environmentId: String(props.environmentId),
                  threadId: String(createdBot.primaryThreadId),
                },
              });
            } else {
              setSelectedBotId(createdBot.id);
            }
          }}
        />
      ) : null}

      {selectedBot ? (
        <MobileBotInspectorSheet
          key={`${props.environmentId}:${selectedBot.id}`}
          environmentId={props.environmentId}
          bot={selectedBot}
          envProjects={envProjects}
          onClose={() => setSelectedBotId(null)}
          onOpenChat={() => void handleOpenChat(selectedBot)}
          onMutated={() => {
            refreshEnvironmentBots(props.environmentId);
            botsQuery.refresh();
          }}
          onDeleted={() => {
            setSelectedBotId(null);
            refreshEnvironmentBots(props.environmentId);
            botsQuery.refresh();
          }}
        />
      ) : null}
    </View>
  );
}
