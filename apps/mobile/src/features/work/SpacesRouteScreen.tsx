import { useAtomValue } from "@effect/atom-react";
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { botPrimaryThreadKeysAtom, hiddenBotWorkspaceProjectKeysAtom } from "../../state/bots";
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
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
  const projects = useProjects();
  const hiddenBotWorkspaceProjectKeys = useAtomValue(hiddenBotWorkspaceProjectKeysAtom);
  const botPrimaryThreadKeys = useAtomValue(botPrimaryThreadKeysAtom);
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
    if (botPrimaryThreadKeys.has(`${thread.environmentId}:${thread.id}`)) continue;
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
  const isVisibleNonBotProject = (project: (typeof projects)[number]) =>
    !isMobileScratchProject(project) &&
    !hiddenBotWorkspaceProjectKeys.has(scopedProjectKey(project.environmentId, project.id));
  const visibleSpaces = projects
    .filter((project) => !project.archivedAt && isVisibleNonBotProject(project))
    .filter(matchesQuery)
    .sort(compareProjects);
  const archivedSpaces = projects
    .filter((project) => Boolean(project.archivedAt) && isVisibleNonBotProject(project))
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
    <View collapsable={false} className="flex-1 bg-screen">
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
      <ScreenScrollViewSurface value="bg-screen">
        <ScreenContent surface="screen">
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            className="flex-1"
            contentContainerClassName="gap-5 px-4 pt-3"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          >
            {visibleSpaces.length === 0 ? (
              <EmptyState
                variant="plain"
                title={query.length > 0 ? gt("No matching projects") : gt("No projects yet")}
                detail={
                  query.length > 0
                    ? gt("Try a different search term.")
                    : gt(
                        "Connect an environment or add a project to browse files and deliverables.",
                      )
                }
              />
            ) : (
              <ListSection>
                {visibleSpaces.map((space, index) => {
                  const key = `${space.environmentId}:${space.id}`;
                  const chatCount = threadCountByProject.get(key) ?? 0;
                  const envLabel = envLabelById.get(space.environmentId);
                  const chatCountLabel = gt("{count, plural, one {# chat} other {# chats}}", {
                    count: chatCount,
                  });
                  const pathMeta = envLabel
                    ? `${envLabel} · ${space.workspaceRoot}`
                    : space.workspaceRoot;
                  return (
                    <View
                      key={key}
                      className={cn(
                        "bg-grouped-card",
                        index > 0 && "border-t border-border-subtle",
                      )}
                    >
                      <RowPressable
                        accessibilityRole="button"
                        accessibilityLabel={[space.title, chatCountLabel, pathMeta].join(", ")}
                        onPress={() =>
                          navigation.navigate("ProjectHome", {
                            environmentId: String(space.environmentId),
                            projectId: String(space.id),
                          })
                        }
                        android_ripple={{ color: rippleStyle.backgroundColor }}
                        unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
                        className="bg-grouped-card"
                      >
                        <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
                          <View className="size-9 items-center justify-center rounded-xl bg-subtle">
                            <ProjectFavicon
                              environmentId={space.environmentId}
                              faviconPath={space.faviconPath}
                              projectIcon={space.projectIcon}
                              size={20}
                              projectTitle={space.title}
                              workspaceRoot={space.workspaceRoot}
                            />
                          </View>
                          <View className="min-w-0 flex-1 gap-0.5">
                            <View className="flex-row items-center gap-2">
                              <Text
                                textRole="body"
                                className="min-w-0 shrink font-t3-medium text-foreground"
                                numberOfLines={1}
                              >
                                {space.title}
                              </Text>
                              {space.pinnedAt ? (
                                <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                  <Text
                                    textRole="caption"
                                    className="font-t3-medium text-foreground-muted"
                                  >
                                    {gt("Pinned")}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            <Text
                              textRole="footnote"
                              className="text-foreground-muted"
                              numberOfLines={1}
                            >
                              {pathMeta}
                            </Text>
                            <Text
                              textRole="caption"
                              className="text-foreground-muted"
                              numberOfLines={1}
                            >
                              {chatCountLabel}
                            </Text>
                          </View>
                          <SymbolView
                            name="chevron.right"
                            size={16}
                            tintColorClassName="accent-chevron"
                            type="monochrome"
                            weight="semibold"
                          />
                        </View>
                      </RowPressable>
                      <View className="flex-row flex-wrap items-center gap-2 px-4 pb-3">
                        <Chip
                          label={gt("New chat")}
                          icon="square.and.pencil"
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
                        />
                        <Chip
                          label={gt("Browse files")}
                          icon="folder"
                          onPress={() =>
                            navigation.navigate("NewTaskFiles", {
                              environmentId: String(space.environmentId),
                              cwd: space.workspaceRoot,
                              projectName: space.title,
                            })
                          }
                        />
                        <Chip
                          label={gt("Settings")}
                          icon="gearshape"
                          onPress={() => openProjectSettings(space)}
                        />
                      </View>
                    </View>
                  );
                })}
              </ListSection>
            )}
            {archivedSpaces.length > 0 ? (
              <View className="gap-2">
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: archivedExpanded }}
                  onPress={() => setShowArchived((open) => !open)}
                  hitSlop={8}
                  className="min-h-9 flex-row items-center gap-2 px-2 py-1 active:opacity-70"
                >
                  <SymbolView
                    name={archivedExpanded ? "chevron.down" : "chevron.right"}
                    size={12}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                  <SymbolView
                    name="archivebox"
                    size={14}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                  <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {gt("Archived", { $context: "project state" })} ({archivedSpaces.length})
                  </Text>
                </Pressable>
                {archivedExpanded ? (
                  <ListSection>
                    {archivedSpaces.map((space, index) => {
                      const key = `${space.environmentId}:${space.id}`;
                      const envLabel = envLabelById.get(space.environmentId);
                      return (
                        <View
                          key={key}
                          className={index > 0 ? "border-t border-border-subtle" : undefined}
                        >
                          <ListRow
                            icon="archivebox"
                            label={space.title}
                            description={
                              envLabel
                                ? `${envLabel} · ${space.workspaceRoot}`
                                : space.workspaceRoot
                            }
                            detail={gt("Settings")}
                            onPress={() => openProjectSettings(space)}
                          />
                        </View>
                      );
                    })}
                  </ListSection>
                ) : null}
              </View>
            ) : null}
          </ScrollView>
        </ScreenContent>
      </ScreenScrollViewSurface>
    </View>
  );
}
