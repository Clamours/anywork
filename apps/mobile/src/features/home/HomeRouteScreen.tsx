import { uuidv4 } from "../../lib/uuid";
import { ThreadUndoNotice } from "./ThreadUndoNotice";
import { use } from "react";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { Platform } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  deriveLogicalProjectKeyFromSettings,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";

import { isBotsFeatureEnabled } from "../../env";
import { scopedProjectKey } from "../../lib/scopedEntities";
import {
  botsEnvironment,
  hiddenBotWorkspaceProjectKeysAtom,
  refreshEnvironmentBots,
  type MobileActiveBotItem,
} from "../../state/bots";
import { useProjects } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { useAtomCommand } from "../../state/use-atom-command";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useLaunchingThreads, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { useWorkspaceState } from "../../state/workspace";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { AndroidHomeFabLayout } from "./AndroidHomeFab";
import { HomeScreen } from "./HomeScreen";
import { useHomeListOptions } from "./home-list-options";
import {
  runWhenHomeCovered,
  useAtomValueWhileVisible,
  useHomeRouteVisible,
} from "./home-route-visibility";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import { useThreadListActions } from "./useThreadListActions";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";

export function HomeRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, setPrimarySidebarSearchQuery, startNewTask } = useAdaptiveWorkspaceLayout();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects();
  const hiddenBotWorkspaceProjectKeys = useAtomValue(hiddenBotWorkspaceProjectKeysAtom);
  const groupingSettings = useMobileProjectGroupingSettings();
  const markBotRead = useAtomCommand(botsEnvironment.markRead, { reportFailure: false });
  // Stop rebuilding the streaming thread list while Thread covers Home.
  const visible = useHomeRouteVisible();
  const threads = useLaunchingThreads(
    useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, visible),
  );
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const workspace = useWorkspaceTabs();
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const searchQuery =
    Platform.OS === "android"
      ? primarySidebarSearchQuery
      : (workspace?.state.tabs.threads.query ?? localSearchQuery);
  const setSearchQuery = (query: string) => {
    if (Platform.OS === "android") setPrimarySidebarSearchQuery(query);
    else if (workspace) workspace.dispatch({ type: "query", query, tab: "threads" });
    else setLocalSearchQuery(query);
  };
  // Split layouts keep the query; only the stacked layout opens the thread over the list.
  // Android's search field keeps its own open state, which a cleared query would leave open.
  const clearsSearchOnOpen = Platform.OS !== "android" && !layout.usesSplitView;
  const selectThreadRoute = (params: ReactNavigation.RootParamList["Thread"]) => {
    if (searchQuery !== "" && clearsSearchOnOpen && workspace)
      runWhenHomeCovered(() => workspace.cancelSearch("threads"));
    selectDetail({ name: "Thread", params });
  };
  const handleSelectThread = (thread: EnvironmentThreadShell) =>
    selectThreadRoute({ environmentId: String(thread.environmentId), threadId: String(thread.id) });
  const handleNewThreadOnBranch = (thread: EnvironmentThreadShell) => {
    selectThreadRoute({
      draft: {
        requestId: uuidv4(),
        environmentId: String(thread.environmentId),
        projectId: String(thread.projectId),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      },
    });
  };

  const {
    archiveThread,
    confirmDeleteThread,
    pinThread,
    unpinThread,
    moveThread,
    renameThread,
    regenerateThreadTitle,
  } = useThreadListActions();
  const pendingTasks = usePendingNewTasks();
  const { openPendingTask, confirmDeletePendingTask } =
    usePendingTaskListActions(selectThreadRoute);
  const environments = homeListFilterEnvironments(workspaceEnvironments);
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const {
    options: listOptions,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  } = useHomeListOptions(availableEnvironmentIds);
  const selectedEnvironmentId = listOptions.selectedEnvironmentId;
  const visibleProjects = useMemo(
    () =>
      projects.filter(
        (project) =>
          !hiddenBotWorkspaceProjectKeys.has(scopedProjectKey(project.environmentId, project.id)),
      ),
    [projects, hiddenBotWorkspaceProjectKeys],
  );
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects: visibleProjects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode: listOptions.projectGroupingMode,
        },
        m,
      ),
    [listOptions.projectGroupingMode, visibleProjects, selectedEnvironmentId, m],
  );
  const projectFilterOptions = useMemo(
    () =>
      pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: projectScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ).map((scope) => ({
        key: scope.key,
        label: scope.title,
      })),
    [projectScopes, threads],
  );
  const selectedProjectKey =
    resolveHomeProjectFilterScope(projectScopes, projects, listOptions)?.key ?? null;

  if (layout.usesSplitView && !nativePrimaryColumn) {
    return (
      <WorkspaceListEmptyDetail
        hasConnections={catalogState.hasConnections}
        onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
        onStartNewTask={startNewTask}
      />
    );
  }

  return (
    <AndroidHomeFabLayout onStartNewTask={startNewTask}>
      <>
        <WorkspaceListHeader
          accessibilityLabel={gt("AnyWork, Threads")}
          onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: gt("Search", { $context: "search field placeholder" }),
            accessibilityLabel: gt("Search threads"),
          }}
          filter={{
            customized: selectedEnvironmentId !== null || selectedProjectKey !== null,
            items: [
              {
                id: "workspace",
                title: gt("Workspace"),
                items: [
                  {
                    id: "workspace:spaces",
                    title: gt("Projects"),
                    icon: "folder",
                    onPress: () => navigation.navigate("Spaces"),
                  },
                  ...(isBotsFeatureEnabled
                    ? [
                        {
                          id: "workspace:bots",
                          title: gt("Bots"),
                          icon: "brain" as const,
                          onPress: () => navigation.navigate("Bots"),
                        },
                      ]
                    : []),
                  {
                    id: "workspace:outputs",
                    title: gt("Outputs"),
                    icon: "doc.text",
                    onPress: () => navigation.navigate("Outputs"),
                  },
                  {
                    id: "workspace:scheduled",
                    title: gt("Scheduled tasks"),
                    icon: "clock",
                    onPress: () => navigation.navigate("SettingsScheduledTasks"),
                  },
                  {
                    id: "workspace:customize",
                    title: gt("Customize"),
                    icon: "slider.horizontal.3",
                    onPress: () => navigation.navigate("Customize"),
                  },
                ],
              },
              ...buildHomeListFilterMenuItems(
                {
                  environments,
                  projects: projectFilterOptions,
                  selectedEnvironmentId,
                  selectedProjectKey,
                  onEnvironmentChange: setSelectedEnvironmentId,
                  onProjectChange: setSelectedProjectKey,
                },
                m,
              ),
            ],
          }}
        />

        <HomeScreen
          catalogState={catalogState}
          environments={environments}
          onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
          onArchiveThread={archiveThread}
          onDeleteThread={confirmDeleteThread}
          onPinThread={pinThread}
          onUnpinThread={unpinThread}
          onMoveThread={moveThread}
          onRenameThread={renameThread}
          onRegenerateThreadTitle={regenerateThreadTitle}
          onEnvironmentChange={setSelectedEnvironmentId}
          onProjectChange={setSelectedProjectKey}
          onOpenSettings={() => selectTab("settings")}
          onSearchQueryChange={setSearchQuery}
          onSelectThread={handleSelectThread}
          onSelectPendingTask={openPendingTask}
          onDeletePendingTask={confirmDeletePendingTask}
          onNewThreadOnBranch={handleNewThreadOnBranch}
          onNewThreadInProject={(project) => {
            selectThreadRoute({
              draft: {
                requestId: uuidv4(),
                environmentId: String(project.environmentId),
                projectId: String(project.id),
                title: project.title,
              },
            });
          }}
          onOpenProjectHome={(project: EnvironmentProject) => {
            navigation.navigate("ProjectHome", {
              environmentId: String(project.environmentId),
              projectId: String(project.id),
            });
          }}
          onBrowseProjectFiles={(project: EnvironmentProject) => {
            navigation.navigate("NewTaskFiles", {
              environmentId: String(project.environmentId),
              cwd: project.workspaceRoot,
              projectName: project.title,
            });
          }}
          onOpenProjectSettings={(project: EnvironmentProject) => {
            navigation.navigate("SettingsProjectOverview", {
              projectKey: deriveLogicalProjectKeyFromSettings(project, {
                sidebarProjectGroupingMode: groupingSettings.sidebarProjectGroupingMode,
                sidebarProjectGroupingOverrides: {},
              }),
            });
          }}
          onAddProject={() => navigation.dispatch(StackActions.push("AddProject"))}
          onSelectBot={(entry: MobileActiveBotItem) => {
            if (entry.triage.isUnread) {
              void markBotRead({
                environmentId: entry.environmentId,
                input: { id: entry.bot.id },
              }).then(() => refreshEnvironmentBots(entry.environmentId));
            }
            if (entry.bot.primaryThreadId !== null) {
              selectThreadRoute({
                environmentId: String(entry.environmentId),
                threadId: String(entry.bot.primaryThreadId),
              });
              return;
            }
            navigation.navigate("Bots", {
              environmentId: String(entry.environmentId),
              botId: String(entry.bot.id),
            });
          }}
          onOpenBots={() => navigation.navigate("Bots")}
          canAddProject={catalogState.hasReadyEnvironment}
          onStartNewTask={startNewTask}
          pendingTasks={pendingTasks}
          projectGroupingMode={listOptions.projectGroupingMode}
          projects={projects}
          projectSortOrder={listOptions.projectSortOrder}
          savedConnectionsById={savedConnectionsById}
          searchQuery={searchQuery}
          selectedEnvironmentId={selectedEnvironmentId}
          selectedProjectKey={selectedProjectKey}
          threads={threads}
          visible={visible}
        />
        <ThreadUndoNotice visible={visible} />
      </>
    </AndroidHomeFabLayout>
  );
}
