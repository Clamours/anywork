import { useAtomValue } from "@effect/atom-react";
import {
  buildOutputThreadMetaMap,
  groupOutputsByProjectAndThread,
  outputThreadLookupKey,
} from "@t3tools/client-runtime/outputs-grouping";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts";
import { isHttpDocumentUrl } from "@t3tools/shared/officeToolSummary";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, ScrollView as HorizontalScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useProjects } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { fileRoutePathSegments } from "../files/filePath";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  buildMobileOutputItems,
  filterAndSortMobileOutputs,
  isMobileScratchProject,
  type MobileOutputCategory,
  type MobileOutputItem,
} from "./mobileWorkModel";

const INITIAL_SPACES_TO_SCAN = 8;
const MAX_SPACES_TO_SCAN = 48;

interface ScannedSpaceTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly title: string;
}

interface SpaceOutputBucket {
  readonly items: ReadonlyArray<MobileOutputItem>;
  readonly loading: boolean;
  readonly error: string | null;
}

function SpaceOutputsLoader(props: {
  readonly space: ScannedSpaceTarget;
  readonly refreshTick: number;
  readonly onResult: (spaceKey: string, bucket: SpaceOutputBucket) => void;
}) {
  const { space, refreshTick, onResult } = props;
  const messages = useMessages();
  const session = useEnvironmentQuery(environmentSession.sessionStateAtom(space.environmentId));
  const env = useEnvironmentPresentation(space.environmentId);
  const access = resolveFilesystemReadAccess(
    {
      isCatalogReady: env.isReady,
      connection: env.presentation?.connection ?? null,
      session: session.data,
      sessionError: session.error,
    },
    messages,
  );
  const canRead = access.canReadFiles;
  const searchQuery = useEnvironmentQuery(
    canRead
      ? projectEnvironment.searchEntries({
          environmentId: space.environmentId,
          input: { cwd: space.workspaceRoot, query: "", limit: 120 },
        })
      : null,
  );
  const trackedQuery = useEnvironmentQuery(
    canRead
      ? projectEnvironment.listTrackedOutputs({
          environmentId: space.environmentId,
          input: { cwd: space.workspaceRoot },
        })
      : null,
  );

  const lastRefreshTickRef = useRef(refreshTick);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- explicitly refreshes cached space queries when the user taps Refresh
  useEffect(() => {
    if (lastRefreshTickRef.current === refreshTick) return;
    lastRefreshTickRef.current = refreshTick;
    if (canRead) {
      searchQuery.refresh();
      trackedQuery.refresh();
    }
  }, [refreshTick, canRead, searchQuery, trackedQuery]);

  const items = useMemo(
    () =>
      canRead
        ? buildMobileOutputItems({
            spaceKey: space.key,
            spaceName: space.title,
            environmentId: space.environmentId,
            workspaceRoot: space.workspaceRoot,
            entries: searchQuery.data?.entries ?? [],
            trackedOutputs: trackedQuery.data?.outputs ?? [],
          })
        : [],
    [
      canRead,
      space.key,
      space.title,
      space.environmentId,
      space.workspaceRoot,
      searchQuery.data?.entries,
      trackedQuery.data?.outputs,
    ],
  );
  const loading =
    access.isPending || (canRead && (searchQuery.isPending || trackedQuery.isPending));
  const error = searchQuery.error ?? trackedQuery.error ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes per-space query results into the parent aggregated list
  useEffect(() => {
    onResult(space.key, { items, loading, error });
  }, [onResult, space.key, items, loading, error]);

  return null;
}

export function OutputsRouteScreen() {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  const [searchQuery, setSearchQuery] = useState("");
  const [category, setCategory] = useState<MobileOutputCategory>("all");
  const [scanLimit, setScanLimit] = useState(INITIAL_SPACES_TO_SCAN);
  const [refreshTick, setRefreshTick] = useState(0);
  const [buckets, setBuckets] = useState<Readonly<Record<string, SpaceOutputBucket>>>({});
  const [collapsedProjectKeys, setCollapsedProjectKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collapsedSectionKeys, setCollapsedSectionKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const threadsByKey = useMemo(() => buildOutputThreadMetaMap(threads), [threads]);

  const allSpaces = useMemo<ReadonlyArray<ScannedSpaceTarget>>(
    () =>
      projects
        .filter((project) => !project.archivedAt && !isMobileScratchProject(project))
        .sort((left, right) => {
          if (Boolean(left.pinnedAt) !== Boolean(right.pinnedAt)) {
            return left.pinnedAt ? -1 : 1;
          }
          return left.title.localeCompare(right.title, undefined, {
            numeric: true,
            sensitivity: "base",
          });
        })
        .map((project) => ({
          key: `${project.environmentId}:${project.id}`,
          environmentId: project.environmentId,
          workspaceRoot: project.workspaceRoot,
          title: project.title,
        })),
    [projects],
  );

  const scannedSpaces = useMemo(
    () => allSpaces.slice(0, Math.min(scanLimit, MAX_SPACES_TO_SCAN)),
    [allSpaces, scanLimit],
  );

  const handleBucketResult = useCallback((spaceKey: string, bucket: SpaceOutputBucket) => {
    setBuckets((current) => ({ ...current, [spaceKey]: bucket }));
  }, []);

  const scannedKeys = useMemo(
    () => new Set(scannedSpaces.map((space) => space.key)),
    [scannedSpaces],
  );
  const allItems = useMemo(() => {
    const merged: MobileOutputItem[] = [];
    for (const [key, bucket] of Object.entries(buckets)) {
      if (scannedKeys.has(key)) {
        merged.push(...bucket.items);
      }
    }
    return merged;
  }, [buckets, scannedKeys]);

  const anyLoading = scannedSpaces.some((space) => buckets[space.key]?.loading ?? true);
  const filteredItems = useMemo(
    () => filterAndSortMobileOutputs(allItems, { category, query: searchQuery, threadsByKey }),
    [allItems, category, searchQuery, threadsByKey],
  );
  const projectGroups = useMemo(
    () => groupOutputsByProjectAndThread(filteredItems, threadsByKey),
    [filteredItems, threadsByKey],
  );
  const isSearching = searchQuery.trim().length > 0;

  const toggleProjectCollapsed = (projectKey: string) => {
    setCollapsedProjectKeys((current) => {
      const next = new Set(current);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      return next;
    });
  };

  const toggleSectionCollapsed = (sectionKey: string) => {
    setCollapsedSectionKeys((current) => {
      const next = new Set(current);
      if (next.has(sectionKey)) next.delete(sectionKey);
      else next.add(sectionKey);
      return next;
    });
  };

  const categories: ReadonlyArray<{ readonly id: MobileOutputCategory; readonly label: string }> = [
    { id: "all", label: gt("All") },
    { id: "documents", label: gt("Documents") },
    { id: "slides", label: gt("Slides") },
    { id: "spreadsheets", label: gt("Spreadsheets") },
    { id: "pdfs", label: gt("PDFs") },
    { id: "images", label: gt("Images") },
  ];

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.dispatch(StackActions.replace("Home"));
    }
  };

  const openThread = (environmentId: EnvironmentId, threadId: string) => {
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(environmentId),
        threadId,
      },
    });
  };

  const remainingSpaces = Math.min(allSpaces.length, MAX_SPACES_TO_SCAN) - scannedSpaces.length;

  return (
    <View className="flex-1 bg-screen">
      {scannedSpaces.map((space) => (
        <SpaceOutputsLoader
          key={space.key}
          space={space}
          refreshTick={refreshTick}
          onResult={handleBucketResult}
        />
      ))}
      <AppBar
        title={gt("Outputs")}
        onBack={handleBack}
        hideBottomBorder
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt("Search files, chats, or projects"),
        }}
        refresh={{
          accessibilityLabel: gt("Refresh outputs"),
          onPress: () => setRefreshTick((tick) => tick + 1),
        }}
      />
      <ScreenContent>
        <HorizontalScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="max-h-12 border-b border-border bg-card"
          contentContainerClassName="items-center gap-2 px-4 py-2"
        >
          {categories.map((entry) => {
            const active = category === entry.id;
            return (
              <Pressable
                key={entry.id}
                onPress={() => setCategory(entry.id)}
                className={cn("rounded-full px-3 py-1", active ? "bg-primary" : "bg-subtle")}
              >
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    active ? "text-primary-foreground" : "text-foreground",
                  )}
                >
                  {entry.label}
                </Text>
              </Pressable>
            );
          })}
        </HorizontalScrollView>

        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-4 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          {anyLoading && filteredItems.length === 0 ? (
            <View className="items-center gap-2 py-12">
              <AppActivityIndicator />
              <Text className="text-xs text-foreground-muted">{gt("Scanning projects…")}</Text>
            </View>
          ) : filteredItems.length === 0 ? (
            <View className="py-12">
              <EmptyState
                title={
                  isSearching || category !== "all"
                    ? gt("No matching outputs")
                    : gt("No deliverables yet")
                }
                detail={
                  isSearching || category !== "all"
                    ? gt("Try clearing the filter or search query.")
                    : gt(
                        "Documents, slides, spreadsheets, and PDFs created in your projects appear here.",
                      )
                }
              />
            </View>
          ) : (
            projectGroups.map((projectGroup) => {
              const projectExpanded =
                isSearching || !collapsedProjectKeys.has(projectGroup.projectKey);
              const projectCountLabel =
                projectGroup.threadGroupCount > 0
                  ? [
                      gt("{count, plural, one {{count} chat} other {{count} chats}}", {
                        count: projectGroup.threadGroupCount,
                      }),
                      gt("{count, plural, one {{count} file} other {{count} files}}", {
                        count: projectGroup.totalCount,
                      }),
                    ].join(" · ")
                  : gt("{count, plural, one {{count} file} other {{count} files}}", {
                      count: projectGroup.totalCount,
                    });

              return (
                <View key={projectGroup.projectKey} className="gap-2">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: projectExpanded }}
                    onPress={() => toggleProjectCollapsed(projectGroup.projectKey)}
                    className="flex-row items-center gap-2 px-1 py-1"
                  >
                    <SymbolView
                      name={projectExpanded ? "chevron.down" : "chevron.right"}
                      size={13}
                      tintColorClassName="accent-foreground-muted"
                      type="monochrome"
                    />
                    <SymbolView
                      name="folder"
                      size={15}
                      tintColorClassName="accent-foreground-muted"
                      type="monochrome"
                    />
                    <Text
                      className="min-w-0 flex-1 font-t3-bold text-sm text-foreground"
                      numberOfLines={1}
                    >
                      {projectGroup.projectDisplayName}
                    </Text>
                    <View className="rounded-full bg-subtle px-2 py-0.5">
                      <Text className="text-2xs text-foreground-muted">{projectCountLabel}</Text>
                    </View>
                  </Pressable>

                  {projectExpanded
                    ? projectGroup.sections.map((section) => {
                        const showSectionHeader =
                          section.threadId !== null || projectGroup.threadGroupCount > 0;
                        const sectionExpanded =
                          !showSectionHeader ||
                          isSearching ||
                          !collapsedSectionKeys.has(section.key);
                        const isThread = section.threadId !== null;
                        const sectionTitle = isThread
                          ? section.threadTitle || gt("Untitled chat")
                          : gt("Project files");

                        return (
                          <View key={section.key} className="gap-1.5">
                            {showSectionHeader ? (
                              <View className="flex-row items-center gap-2 pl-4 pr-1 py-0.5">
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityState={{ expanded: sectionExpanded }}
                                  onPress={() => toggleSectionCollapsed(section.key)}
                                  className="min-w-0 flex-1 flex-row items-center gap-1.5"
                                >
                                  <SymbolView
                                    name={sectionExpanded ? "chevron.down" : "chevron.right"}
                                    size={11}
                                    tintColorClassName="accent-foreground-muted"
                                    type="monochrome"
                                  />
                                  <SymbolView
                                    name={isThread ? "bubble.left" : "folder"}
                                    size={13}
                                    tintColorClassName="accent-foreground-muted"
                                    type="monochrome"
                                  />
                                  <Text
                                    className="min-w-0 flex-1 font-t3-medium text-xs text-foreground-muted"
                                    numberOfLines={1}
                                  >
                                    {sectionTitle}
                                  </Text>
                                  <Text className="text-2xs text-foreground-muted">
                                    {String(section.items.length)}
                                  </Text>
                                </Pressable>
                                {isThread ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={gt("Open chat")}
                                    onPress={() =>
                                      openThread(section.environmentId, section.threadId!)
                                    }
                                    className="rounded-full bg-subtle p-1.5"
                                  >
                                    <SymbolView
                                      name="arrow.up.right"
                                      size={12}
                                      tintColorClassName="accent-foreground-muted"
                                      type="monochrome"
                                    />
                                  </Pressable>
                                ) : null}
                              </View>
                            ) : null}

                            {sectionExpanded ? (
                              <View className={cn("gap-2", showSectionHeader && "pl-4")}>
                                {section.items.map((item) => {
                                  const handlePress = () => {
                                    if (item.isWorkspaceFile !== false) {
                                      const linkedThreadId =
                                        section.threadId !== null &&
                                        threadsByKey.has(
                                          outputThreadLookupKey(
                                            item.environmentId,
                                            section.threadId,
                                          ),
                                        )
                                          ? section.threadId
                                          : null;
                                      if (linkedThreadId !== null) {
                                        navigation.navigate("ThreadFile", {
                                          environmentId: String(item.environmentId),
                                          threadId: linkedThreadId,
                                          path: fileRoutePathSegments(item.path),
                                        });
                                        return;
                                      }
                                      navigation.navigate("NewTaskFile", {
                                        environmentId: String(item.environmentId),
                                        cwd: item.workspaceRoot,
                                        projectName: item.spaceName,
                                        path: fileRoutePathSegments(item.path),
                                      });
                                      return;
                                    }
                                    if (isHttpDocumentUrl(item.documentUrl)) {
                                      void Linking.openURL(item.documentUrl);
                                      return;
                                    }
                                    const fallbackThreadId =
                                      section.threadId ?? item.latestThreadId;
                                    if (fallbackThreadId) {
                                      openThread(item.environmentId, fallbackThreadId);
                                    }
                                  };
                                  const metaParts = [
                                    item.parentDir || null,
                                    item.sizeBytes && item.sizeBytes > 0
                                      ? formatAttachmentSize(item.sizeBytes, messages)
                                      : null,
                                  ].filter(Boolean);

                                  return (
                                    <Pressable
                                      key={`${item.spaceKey}:${item.isWorkspaceFile === false ? "ext" : "ws"}:${item.path}:${item.name}`}
                                      accessibilityRole="button"
                                      accessibilityLabel={item.name}
                                      onPress={handlePress}
                                      className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5"
                                    >
                                      <View className="h-8 min-w-[38px] items-center justify-center rounded-xl bg-subtle px-1.5">
                                        <Text className="font-mono text-2xs font-t3-bold text-foreground-muted">
                                          {item.extension || "FILE"}
                                        </Text>
                                      </View>
                                      <View className="min-w-0 flex-1 gap-0.5">
                                        <Text
                                          className="font-t3-bold text-sm text-foreground"
                                          numberOfLines={1}
                                        >
                                          {item.name}
                                        </Text>
                                        {metaParts.length > 0 ? (
                                          <Text
                                            className="text-xs text-foreground-muted"
                                            numberOfLines={1}
                                          >
                                            {metaParts.join(" · ")}
                                          </Text>
                                        ) : null}
                                      </View>
                                      <SymbolView
                                        name="chevron.right"
                                        size={14}
                                        tintColorClassName="accent-chevron"
                                        type="monochrome"
                                      />
                                    </Pressable>
                                  );
                                })}
                              </View>
                            ) : null}
                          </View>
                        );
                      })
                    : null}
                </View>
              );
            })
          )}

          {remainingSpaces > 0 ? (
            <Pressable
              onPress={() =>
                setScanLimit((current) =>
                  Math.min(current + INITIAL_SPACES_TO_SCAN, MAX_SPACES_TO_SCAN),
                )
              }
              className="mt-2 items-center rounded-xl border border-border bg-card py-3"
            >
              <Text className="font-t3-medium text-xs text-primary-text">
                {gt("Scan more projects ({count} remaining)", { count: String(remainingSpaces) })}
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
