import { useAtomValue } from "@effect/atom-react";
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { uuidv4 } from "../../lib/uuid";
import { useProjects } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useWorkspaceState } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { isMobileScratchProject } from "./mobileWorkModel";

export function SpacesRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const groupingSettings = useMobileProjectGroupingSettings();
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  const { environments, state: catalogState } = useWorkspaceState();
  const [searchQuery, setSearchQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const envLabelById = new Map(
    environments.map((env) => [env.environmentId, env.environmentLabel] as const),
  );

  const threadCountByProject = new Map<string, number>();
  for (const thread of threads) {
    if (thread.archivedAt) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    threadCountByProject.set(key, (threadCountByProject.get(key) ?? 0) + 1);
  }

  const query = searchQuery.trim().toLowerCase();
  const matchesQuery = (project: (typeof projects)[number]) => {
    if (query.length === 0) return true;
    const envLabel = envLabelById.get(project.environmentId) ?? "";
    return `${project.title} ${project.workspaceRoot} ${envLabel}`.toLowerCase().includes(query);
  };
  const compareProjects = (left: (typeof projects)[number], right: (typeof projects)[number]) => {
    if (Boolean(left.pinnedAt) !== Boolean(right.pinnedAt)) {
      return left.pinnedAt ? -1 : 1;
    }
    return left.title.localeCompare(right.title, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  };
  const visibleSpaces = projects
    .filter((project) => !project.archivedAt && !isMobileScratchProject(project))
    .filter(matchesQuery)
    .sort(compareProjects);
  const archivedSpaces = projects
    .filter((project) => Boolean(project.archivedAt) && !isMobileScratchProject(project))
    .filter(matchesQuery)
    .sort(compareProjects);
  const archivedExpanded = showArchived || (query.length > 0 && archivedSpaces.length > 0);

  const openProjectSettings = (space: (typeof projects)[number]) => {
    navigation.navigate("SettingsProjectOverview", {
      projectKey: deriveLogicalProjectKeyFromSettings(space, {
        sidebarProjectGroupingMode: groupingSettings.sidebarProjectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      }),
    });
  };

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.dispatch(StackActions.replace("Home"));
    }
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt("Projects")}
        onBack={handleBack}
        hideBottomBorder
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt("Search projects"),
        }}
        actions={[
          {
            accessibilityLabel: gt("Outputs"),
            icon: "doc.text",
            onPress: () => navigation.navigate("Outputs"),
          },
          ...(catalogState.hasReadyEnvironment
            ? [
                {
                  accessibilityLabel: gt("Add project"),
                  icon: "plus" as const,
                  onPress: () => navigation.dispatch(StackActions.push("AddProject")),
                },
              ]
            : []),
        ]}
      />
      <ScreenContent>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-3 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          {visibleSpaces.length === 0 ? (
            <View className="py-12">
              <EmptyState
                title={query.length > 0 ? gt("No matching projects") : gt("No projects yet")}
                detail={
                  query.length > 0
                    ? gt("Try a different search term.")
                    : gt(
                        "Connect an environment or add a project to browse files and deliverables.",
                      )
                }
              />
            </View>
          ) : (
            visibleSpaces.map((space) => {
              const key = `${space.environmentId}:${space.id}`;
              const chatCount = threadCountByProject.get(key) ?? 0;
              const envLabel = envLabelById.get(space.environmentId);
              return (
                <View
                  key={key}
                  className="overflow-hidden rounded-2xl border border-border bg-card"
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={space.title}
                    onPress={() =>
                      navigation.navigate("NewTaskFiles", {
                        environmentId: String(space.environmentId),
                        cwd: space.workspaceRoot,
                        projectName: space.title,
                      })
                    }
                    className="flex-row items-center gap-3 px-4 py-3.5"
                  >
                    <View className="h-9 w-9 items-center justify-center rounded-xl bg-subtle">
                      <SymbolView
                        name="folder"
                        size={18}
                        tintColorClassName="accent-icon"
                        type="monochrome"
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <View className="flex-row items-center gap-2">
                        <Text
                          className="flex-1 font-t3-bold text-base text-foreground"
                          numberOfLines={1}
                        >
                          {space.title}
                        </Text>
                        {space.pinnedAt ? (
                          <View className="rounded-md bg-subtle px-1.5 py-0.5">
                            <Text className="font-t3-medium text-2xs text-foreground-muted">
                              {gt("Pinned")}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {envLabel ? `${envLabel} · ${space.workspaceRoot}` : space.workspaceRoot}
                      </Text>
                    </View>
                    <SymbolView
                      name="chevron.right"
                      size={14}
                      tintColorClassName="accent-chevron"
                      type="monochrome"
                    />
                  </Pressable>
                  <View className="flex-row items-center justify-between border-t border-border bg-subtle px-4 py-2">
                    <Text className="text-xs text-foreground-muted">
                      {gt("{count, plural, one {# chat} other {# chats}}", { count: chatCount })}
                    </Text>
                    <View className="flex-row items-center gap-3">
                      <Pressable onPress={() => openProjectSettings(space)}>
                        <Text className="font-t3-medium text-xs text-primary-text">
                          {gt("Settings")}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() =>
                          navigation.navigate("NewTaskFiles", {
                            environmentId: String(space.environmentId),
                            cwd: space.workspaceRoot,
                            projectName: space.title,
                          })
                        }
                      >
                        <Text className="font-t3-medium text-xs text-primary-text">
                          {gt("Browse files")}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() =>
                          selectDetail({
                            name: "Thread",
                            params: {
                              draft: {
                                requestId: uuidv4(),
                                environmentId: String(space.environmentId),
                                projectId: String(space.id),
                                title: space.title,
                              },
                            },
                          })
                        }
                      >
                        <Text className="font-t3-medium text-xs text-primary-text">
                          {gt("New chat")}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              );
            })
          )}
          {archivedSpaces.length > 0 ? (
            <View className="mt-2 gap-2.5">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: archivedExpanded }}
                onPress={() => setShowArchived((open) => !open)}
                className="flex-row items-center gap-2 px-1 py-1"
              >
                <SymbolView
                  name="archivebox"
                  size={14}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
                <Text className="font-t3-medium text-xs text-foreground-muted">
                  {gt("Archived", { $context: "project state" })} ({archivedSpaces.length})
                </Text>
              </Pressable>
              {archivedExpanded
                ? archivedSpaces.map((space) => {
                    const key = `${space.environmentId}:${space.id}`;
                    const envLabel = envLabelById.get(space.environmentId);
                    return (
                      <Pressable
                        key={key}
                        accessibilityRole="button"
                        accessibilityLabel={space.title}
                        onPress={() => openProjectSettings(space)}
                        className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3"
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            className="font-t3-medium text-sm text-foreground"
                            numberOfLines={1}
                          >
                            {space.title}
                          </Text>
                          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                            {envLabel
                              ? `${envLabel} · ${space.workspaceRoot}`
                              : space.workspaceRoot}
                          </Text>
                        </View>
                        <Text className="font-t3-medium text-xs text-primary-text">
                          {gt("Settings")}
                        </Text>
                      </Pressable>
                    );
                  })
                : null}
            </View>
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
