import { useAtomValue } from "@effect/atom-react";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { isHttpDocumentUrl, normalizeLocalDocumentPath } from "@t3tools/shared/officeToolSummary";
import { isHostPath } from "@t3tools/shared/path";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { DeliverableFileBadge } from "../../components/DeliverableFileBadge";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { relativeTime } from "../../lib/time";
import { uuidv4 } from "../../lib/uuid";
import { botPrimaryThreadKeysAtom } from "../../state/bots";
import { useProjects } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useWorkspaceState } from "../../state/workspace";
import { fileRoutePathSegments } from "../files/filePath";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { resolveThreadListV2RowStatus, threadHasUnseenCompletion } from "../threads/threadListV2";
import {
  buildMobileOutputItems,
  filterAndSortMobileOutputs,
  type MobileOutputItem,
} from "./mobileWorkModel";

export type ProjectHomeRouteParams = {
  readonly environmentId: string;
  readonly projectId: string;
};

type ProjectHomeTab = "overview" | "outputs";

const INITIAL_OVERVIEW_THREADS = 6;
const INITIAL_OVERVIEW_OUTPUTS = 6;

export function ProjectHomeRouteScreen(props: StaticScreenProps<ProjectHomeRouteParams>) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
  const projects = useProjects();
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  const botPrimaryThreadKeys = useAtomValue(botPrimaryThreadKeysAtom);
  const groupingSettings = useMobileProjectGroupingSettings();
  const { environments } = useWorkspaceState();

  const environmentId = props.route.params.environmentId
    ? EnvironmentId.make(props.route.params.environmentId)
    : null;
  const projectId = props.route.params.projectId
    ? ProjectId.make(props.route.params.projectId)
    : null;

  const project =
    environmentId !== null && projectId !== null
      ? (projects.find(
          (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
        ) ?? null)
      : null;

  const [activeTab, setActiveTab] = useState<ProjectHomeTab>("overview");
  const [showAllThreads, setShowAllThreads] = useState(false);

  const envLabel =
    project !== null
      ? (environments.find((env) => env.environmentId === project.environmentId)
          ?.environmentLabel ?? null)
      : null;

  const session = useEnvironmentQuery(
    project !== null ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const envPresentation = useEnvironmentPresentation(project?.environmentId ?? null);
  const access = resolveFilesystemReadAccess(
    {
      isCatalogReady: envPresentation.isReady,
      connection: envPresentation.presentation?.connection ?? null,
      session: session.data,
      sessionError: session.error,
    },
    messages,
  );
  const canRead = project !== null && access.canReadFiles;
  const trackedQuery = useEnvironmentQuery(
    canRead && project !== null
      ? projectEnvironment.listTrackedOutputs({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        })
      : null,
  );

  const projectThreads = useMemo(() => {
    if (!project) return [];
    const filtered = threads.filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.environmentId === project.environmentId &&
        thread.projectId === project.id &&
        !botPrimaryThreadKeys.has(`${thread.environmentId}:${thread.id}`),
    );
    return [...filtered].sort((left, right) => {
      const leftPinned = left.pinnedAt != null;
      const rightPinned = right.pinnedAt != null;
      if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
      const leftTs = Date.parse(resolveThreadActivityTimestamp(left) ?? left.createdAt) || 0;
      const rightTs = Date.parse(resolveThreadActivityTimestamp(right) ?? right.createdAt) || 0;
      return rightTs - leftTs;
    });
  }, [project, threads, botPrimaryThreadKeys]);

  const outputs = useMemo(() => {
    if (!project || !canRead) return [];
    const built = buildMobileOutputItems({
      spaceKey: `${project.environmentId}:${project.id}`,
      spaceName: project.title,
      environmentId: project.environmentId,
      workspaceRoot: project.workspaceRoot,
      trackedOutputs: trackedQuery.data?.outputs ?? [],
    });
    return filterAndSortMobileOutputs(built, { category: "all", query: "" });
  }, [project, canRead, trackedQuery.data?.outputs]);

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.dispatch(StackActions.replace("Home"));
    }
  };

  if (project === null) {
    return (
      <View collapsable={false} className="flex-1 bg-screen">
        <AppBar title={gt("Project")} onBack={handleBack} hideBottomBorder />
        <ScreenContent surface="screen">
          <View className="flex-1 items-center justify-center px-6">
            <EmptyState
              variant="plain"
              title={gt("Project unavailable")}
              detail={gt("This project is no longer available in the current snapshot.")}
              actionLabel={gt("Back to threads")}
              onAction={handleBack}
            />
          </View>
        </ScreenContent>
      </View>
    );
  }

  const handleNewChat = () => {
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId: uuidv4(),
          environmentId: String(project.environmentId),
          projectId: String(project.id),
          title: project.title,
        },
      },
    });
  };

  const handleBrowseFiles = () => {
    navigation.navigate("NewTaskFiles", {
      environmentId: String(project.environmentId),
      cwd: project.workspaceRoot,
      projectName: project.title,
    });
  };

  const handleOpenSettings = () => {
    navigation.navigate("SettingsProjectOverview", {
      projectKey: deriveLogicalProjectKeyFromSettings(project, {
        sidebarProjectGroupingMode: groupingSettings.sidebarProjectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      }),
    });
  };

  const handleOpenOutput = (item: MobileOutputItem) => {
    const openablePath =
      item.isWorkspaceFile !== false
        ? item.path
        : (normalizeLocalDocumentPath(item.documentUrl) ??
          (isHostPath(item.path) ? item.path : null));
    if (openablePath !== null) {
      if (item.latestThreadId) {
        navigation.navigate("ThreadFile", {
          environmentId: String(item.environmentId),
          threadId: item.latestThreadId,
          path: fileRoutePathSegments(openablePath),
        });
        return;
      }
      navigation.navigate("NewTaskFile", {
        environmentId: String(item.environmentId),
        cwd: item.workspaceRoot,
        projectName: item.spaceName,
        path: fileRoutePathSegments(openablePath),
      });
      return;
    }
    if (isHttpDocumentUrl(item.documentUrl)) {
      void tryOpenExternalUrl(item.documentUrl, "file-preview");
    }
  };

  const tabOptions: ReadonlyArray<{ readonly value: ProjectHomeTab; readonly label: string }> = [
    { value: "overview", label: gt("Overview") },
    {
      value: "outputs",
      label:
        outputs.length > 0 ? gt("Outputs ({count})", { count: outputs.length }) : gt("Outputs"),
    },
  ];

  const visibleThreads = showAllThreads
    ? projectThreads
    : projectThreads.slice(0, INITIAL_OVERVIEW_THREADS);
  const overviewOutputs = outputs.slice(0, INITIAL_OVERVIEW_OUTPUTS);

  const renderOutputRow = (item: MobileOutputItem, index: number) => {
    const sizeLabel =
      item.sizeBytes && item.sizeBytes > 0 ? formatAttachmentSize(item.sizeBytes, messages) : null;
    const updatedLabel = item.updatedAt ? relativeTime(item.updatedAt, undefined, messages) : null;
    const subtitle = [item.parentDir || null, sizeLabel, updatedLabel].filter(Boolean).join(" · ");

    return (
      <RowPressable
        key={`${item.isWorkspaceFile === false ? "ext" : "ws"}:${item.path}:${item.name}`}
        accessibilityRole="button"
        accessibilityLabel={[item.name, subtitle].filter(Boolean).join(", ")}
        onPress={() => handleOpenOutput(item)}
        android_ripple={{ color: rippleStyle.backgroundColor }}
        unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
        className={cn("bg-grouped-card", index > 0 && "border-t border-border-subtle")}
      >
        <View className="min-h-14 flex-row items-center gap-3 px-4 py-2.5">
          <DeliverableFileBadge hostKind={item.hostApp} path={item.path || item.name} size="md" />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text textRole="body" numberOfLines={1} className="font-t3-medium text-foreground">
              {item.name}
            </Text>
            {subtitle ? (
              <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                {subtitle}
              </Text>
            ) : null}
          </View>
          <SymbolView
            name="chevron.right"
            size={13}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        </View>
      </RowPressable>
    );
  };

  return (
    <View collapsable={false} className="flex-1 bg-screen">
      <AppBar
        title={project.title}
        subtitle={envLabel ?? undefined}
        onBack={handleBack}
        hideBottomBorder
        actions={[
          {
            accessibilityLabel: gt("New chat"),
            icon: "square.and.pencil",
            onPress: handleNewChat,
          },
          {
            accessibilityLabel: gt("Project settings"),
            icon: "gearshape",
            onPress: handleOpenSettings,
          },
        ]}
      />
      <ScreenScrollViewSurface value="bg-screen">
        <ScreenContent surface="screen">
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            className="flex-1"
            contentContainerClassName="gap-5 px-4 pt-3"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 20 }}
          >
            {/* Project identity & quick actions */}
            <View className="gap-3 rounded-2xl border border-border bg-card p-4">
              <View className="flex-row items-center gap-3">
                <View className="size-11 items-center justify-center rounded-xl bg-subtle">
                  <ProjectFavicon
                    environmentId={project.environmentId}
                    faviconPath={project.faviconPath}
                    projectIcon={project.projectIcon}
                    size={26}
                    projectTitle={project.title}
                    workspaceRoot={project.workspaceRoot}
                  />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <View className="flex-row items-center gap-2">
                    <Text
                      numberOfLines={1}
                      className="shrink font-t3-semibold text-base text-foreground"
                    >
                      {project.title}
                    </Text>
                    {project.pinnedAt ? (
                      <View className="rounded-md bg-subtle px-1.5 py-0.5">
                        <Text className="font-t3-medium text-2xs text-foreground-muted">
                          <T>Pinned</T>
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text numberOfLines={1} className="font-t3-regular text-xs text-foreground-muted">
                    {project.workspaceRoot}
                  </Text>
                </View>
              </View>

              <View className="flex-row flex-wrap items-center gap-2">
                <Chip label={gt("New chat")} icon="square.and.pencil" onPress={handleNewChat} />
                <Chip label={gt("Browse files")} icon="folder" onPress={handleBrowseFiles} />
                <Chip label={gt("Settings")} icon="gearshape" onPress={handleOpenSettings} />
              </View>
            </View>

            <SegmentedControl
              size="compact"
              options={tabOptions}
              selected={activeTab}
              onSelect={setActiveTab}
            />

            {activeTab === "overview" ? (
              <>
                {/* Recent chats */}
                <View className="gap-2">
                  <View className="flex-row items-center justify-between px-1">
                    <Text className="font-t3-semibold text-2xs uppercase tracking-wider text-foreground-muted">
                      <T>Chats</T>
                    </Text>
                    <Text className="font-t3-medium text-2xs tabular-nums text-foreground-muted">
                      {projectThreads.length}
                    </Text>
                  </View>

                  {projectThreads.length === 0 ? (
                    <View className="rounded-2xl border border-border bg-card p-5">
                      <EmptyState
                        variant="plain"
                        title={gt("No chats in this project yet")}
                        detail={gt(
                          "Start a chat to work with files and generate deliverables here.",
                        )}
                        actionLabel={gt("New chat")}
                        onAction={handleNewChat}
                      />
                    </View>
                  ) : (
                    <ListSection>
                      {visibleThreads.map((thread, index) => {
                        const status = resolveThreadListV2RowStatus(thread);
                        const unread = status === "ready" && threadHasUnseenCompletion(thread);
                        const timeText = relativeTime(
                          resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
                          undefined,
                          messages,
                        );
                        return (
                          <RowPressable
                            key={thread.id}
                            accessibilityRole="button"
                            accessibilityLabel={thread.title}
                            onPress={() =>
                              selectDetail({
                                name: "Thread",
                                params: {
                                  environmentId: String(thread.environmentId),
                                  threadId: String(thread.id),
                                },
                              })
                            }
                            android_ripple={{ color: rippleStyle.backgroundColor }}
                            unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
                            className={cn(
                              "bg-grouped-card",
                              index > 0 && "border-t border-border-subtle",
                            )}
                          >
                            <View className="min-h-13 flex-row items-center gap-3 px-4 py-2.5">
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text
                                  textRole="body"
                                  numberOfLines={1}
                                  className="font-t3-medium text-foreground"
                                >
                                  {thread.title}
                                </Text>
                                <View className="flex-row items-center gap-1.5">
                                  {status === "working" ? (
                                    <Text className="font-t3-semibold text-xs text-adaptive-sky-600-400">
                                      <T>Working</T>
                                    </Text>
                                  ) : status === "approval" || status === "input" ? (
                                    <Text className="font-t3-semibold text-xs text-warning-foreground">
                                      <T>Needs attention</T>
                                    </Text>
                                  ) : unread ? (
                                    <Text className="font-t3-semibold text-xs text-adaptive-emerald-700-300">
                                      <T>Done</T>
                                    </Text>
                                  ) : (
                                    <Text className="font-t3-regular text-xs tabular-nums text-foreground-muted">
                                      {timeText}
                                    </Text>
                                  )}
                                  {thread.branch ? (
                                    <Text
                                      numberOfLines={1}
                                      className="font-t3-regular text-xs text-foreground-tertiary"
                                    >
                                      {`· ${thread.branch}`}
                                    </Text>
                                  ) : null}
                                </View>
                              </View>
                              <SymbolView
                                name="chevron.right"
                                size={13}
                                tintColorClassName="accent-chevron"
                                type="monochrome"
                                weight="semibold"
                              />
                            </View>
                          </RowPressable>
                        );
                      })}
                      {projectThreads.length > INITIAL_OVERVIEW_THREADS ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setShowAllThreads((current) => !current)}
                          className="border-t border-border-subtle bg-grouped-card px-4 py-2.5 active:opacity-70"
                        >
                          <Text className="font-t3-medium text-xs text-foreground-muted">
                            {showAllThreads
                              ? gt("Show fewer")
                              : gt("Show all {count} chats", { count: projectThreads.length })}
                          </Text>
                        </Pressable>
                      ) : null}
                    </ListSection>
                  )}
                </View>

                {/* Recent outputs */}
                <View className="gap-2">
                  <View className="flex-row items-center justify-between px-1">
                    <Text className="font-t3-semibold text-2xs uppercase tracking-wider text-foreground-muted">
                      <T>Deliverables</T>
                    </Text>
                    {outputs.length > INITIAL_OVERVIEW_OUTPUTS ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setActiveTab("outputs")}
                        className="active:opacity-70"
                      >
                        <Text className="font-t3-medium text-xs text-foreground-secondary">
                          {gt("View all {count}", { count: outputs.length })}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {trackedQuery.isPending && outputs.length === 0 ? (
                    <View className="items-center rounded-2xl border border-border bg-card py-6">
                      <AppActivityIndicator />
                    </View>
                  ) : overviewOutputs.length === 0 ? (
                    <View className="rounded-2xl border border-border bg-card px-4 py-5">
                      <Text className="text-center font-t3-regular text-xs text-foreground-muted">
                        <T>
                          Documents, decks, and spreadsheets created in this project will appear
                          here.
                        </T>
                      </Text>
                    </View>
                  ) : (
                    <ListSection>
                      {overviewOutputs.map((item, index) => renderOutputRow(item, index))}
                    </ListSection>
                  )}
                </View>
              </>
            ) : /* Outputs tab */
            trackedQuery.isPending && outputs.length === 0 ? (
              <View className="items-center py-12">
                <AppActivityIndicator />
              </View>
            ) : outputs.length === 0 ? (
              <EmptyState
                variant="plain"
                title={gt("No outputs yet")}
                detail={gt(
                  "Documents, spreadsheets, presentations, and PDFs generated in this project will appear here.",
                )}
                actionLabel={gt("Browse files")}
                onAction={handleBrowseFiles}
              />
            ) : (
              <ListSection>
                {outputs.map((item, index) => renderOutputRow(item, index))}
              </ListSection>
            )}
          </ScrollView>
        </ScreenContent>
      </ScreenScrollViewSurface>
    </View>
  );
}
