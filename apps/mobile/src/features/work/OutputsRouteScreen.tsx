import { useAtomValue } from "@effect/atom-react";
import {
  buildOutputThreadMetaMap,
  groupOutputsByProjectAndThread,
  outputThreadLookupKey,
} from "@t3tools/client-runtime/outputs-grouping";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts";
import { isHttpDocumentUrl, normalizeLocalDocumentPath } from "@t3tools/shared/officeToolSummary";
import { isHostPath } from "@t3tools/shared/path";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView as HorizontalScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { DeliverableFileBadge } from "../../components/DeliverableFileBadge";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { relativeTime } from "../../lib/time";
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
      trackedQuery.refresh();
    }
  }, [refreshTick, canRead, trackedQuery]);

  const items = useMemo(
    () =>
      canRead
        ? buildMobileOutputItems({
            spaceKey: space.key,
            spaceName: space.title,
            environmentId: space.environmentId,
            workspaceRoot: space.workspaceRoot,
            trackedOutputs: trackedQuery.data?.outputs ?? [],
          })
        : [],
    [
      canRead,
      space.key,
      space.title,
      space.environmentId,
      space.workspaceRoot,
      trackedQuery.data?.outputs,
    ],
  );
  const loading = access.isPending || (canRead && trackedQuery.isPending);
  const error = trackedQuery.error ?? null;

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
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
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
  const projectByKey = useMemo(
    () => new Map(projects.map((project) => [`${project.environmentId}:${project.id}`, project])),
    [projects],
  );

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
    <View collapsable={false} className="flex-1 bg-screen">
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
      <ScreenScrollViewSurface value="bg-screen">
        <ScreenContent surface="screen">
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            className="flex-1"
            contentContainerClassName="gap-4 px-4 pt-3"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          >
            <HorizontalScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              className="-mx-4"
              contentContainerClassName="items-center gap-2 px-4 py-0.5"
            >
              {categories.map((entry) => (
                <Chip
                  key={entry.id}
                  label={entry.label}
                  selected={category === entry.id}
                  onPress={() => setCategory(entry.id)}
                />
              ))}
            </HorizontalScrollView>

            {anyLoading && filteredItems.length === 0 ? (
              <View className="items-center gap-2 py-12">
                <AppActivityIndicator />
                <Text textRole="footnote" className="text-foreground-muted">
                  {gt("Scanning projects…")}
                </Text>
              </View>
            ) : filteredItems.length === 0 ? (
              <EmptyState
                variant="plain"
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
                  <View key={projectGroup.projectKey} className="gap-2.5">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: projectExpanded }}
                      onPress={() => toggleProjectCollapsed(projectGroup.projectKey)}
                      hitSlop={6}
                      className="min-h-9 flex-row items-center gap-2 px-2 py-1 active:opacity-70"
                    >
                      <SymbolView
                        name={projectExpanded ? "chevron.down" : "chevron.right"}
                        size={12}
                        tintColorClassName="accent-foreground-muted"
                        type="monochrome"
                      />
                      {(() => {
                        const matchedProject = projectByKey.get(projectGroup.projectKey);
                        return matchedProject ? (
                          <ProjectFavicon
                            environmentId={matchedProject.environmentId}
                            faviconPath={matchedProject.faviconPath}
                            projectIcon={matchedProject.projectIcon}
                            size={16}
                            projectTitle={matchedProject.title}
                            workspaceRoot={matchedProject.workspaceRoot}
                          />
                        ) : (
                          <SymbolView
                            name="folder"
                            size={15}
                            tintColorClassName="accent-foreground-muted"
                            type="monochrome"
                          />
                        );
                      })()}
                      <Text
                        textRole="footnote"
                        className="min-w-0 flex-1 font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {projectGroup.projectDisplayName}
                      </Text>
                      <Text textRole="caption" className="text-foreground-muted">
                        {projectCountLabel}
                      </Text>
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
                            <View key={section.key} className="gap-2">
                              {showSectionHeader ? (
                                <View className="flex-row items-center gap-2 px-2 py-0.5">
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: sectionExpanded }}
                                    onPress={() => toggleSectionCollapsed(section.key)}
                                    hitSlop={6}
                                    className="min-h-8 min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-70"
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
                                      textRole="footnote"
                                      className="min-w-0 flex-1 font-t3-medium text-foreground-muted"
                                      numberOfLines={1}
                                    >
                                      {sectionTitle}
                                    </Text>
                                    <Text textRole="caption" className="text-foreground-muted">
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
                                      hitSlop={8}
                                      className="size-8 items-center justify-center rounded-full bg-subtle active:opacity-70"
                                    >
                                      <SymbolView
                                        name="arrow.up.right"
                                        size={13}
                                        tintColorClassName="accent-foreground-muted"
                                        type="monochrome"
                                      />
                                    </Pressable>
                                  ) : null}
                                </View>
                              ) : null}

                              {sectionExpanded ? (
                                <ListSection>
                                  {section.items.map((item, itemIndex) => {
                                    const handlePress = () => {
                                      const openablePath =
                                        item.isWorkspaceFile !== false
                                          ? item.path
                                          : (normalizeLocalDocumentPath(item.documentUrl) ??
                                            (isHostPath(item.path) ? item.path : null));
                                      if (openablePath !== null) {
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
                                        return;
                                      }
                                      const fallbackThreadId =
                                        section.threadId ?? item.latestThreadId;
                                      if (fallbackThreadId) {
                                        openThread(item.environmentId, fallbackThreadId);
                                      }
                                    };
                                    const updatedLabel = item.updatedAt
                                      ? relativeTime(item.updatedAt, undefined, messages)
                                      : null;
                                    const metaParts = [
                                      item.description?.trim() || item.parentDir || null,
                                      item.sizeBytes && item.sizeBytes > 0
                                        ? formatAttachmentSize(item.sizeBytes, messages)
                                        : null,
                                      updatedLabel,
                                    ].filter(Boolean);

                                    return (
                                      <RowPressable
                                        key={`${item.spaceKey}:${item.isWorkspaceFile === false ? "ext" : "ws"}:${item.path}:${item.name}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={[item.name, metaParts.join(" · ")]
                                          .filter(Boolean)
                                          .join(", ")}
                                        onPress={handlePress}
                                        android_ripple={{ color: rippleStyle.backgroundColor }}
                                        unstable_pressDelay={
                                          Platform.OS === "android" ? 50 : undefined
                                        }
                                        className={cn(
                                          "bg-grouped-card",
                                          itemIndex > 0 && "border-t border-border-subtle",
                                        )}
                                      >
                                        <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
                                          <DeliverableFileBadge
                                            hostKind={item.hostApp}
                                            path={item.path || item.name}
                                            size="md"
                                          />
                                          <View className="min-w-0 flex-1 gap-0.5">
                                            <Text
                                              textRole="body"
                                              className="font-t3-medium text-foreground"
                                              numberOfLines={1}
                                            >
                                              {item.name}
                                            </Text>
                                            {metaParts.length > 0 ? (
                                              <Text
                                                textRole="footnote"
                                                className="text-foreground-muted"
                                                numberOfLines={1}
                                              >
                                                {metaParts.join(" · ")}
                                              </Text>
                                            ) : null}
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
                                    );
                                  })}
                                </ListSection>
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
              <Button
                tone="secondary"
                fullWidth
                label={gt("Scan more projects ({count} remaining)", {
                  count: String(remainingSpaces),
                })}
                onPress={() =>
                  setScanLimit((current) =>
                    Math.min(current + INITIAL_SPACES_TO_SCAN, MAX_SPACES_TO_SCAN),
                  )
                }
              />
            ) : null}
          </ScrollView>
        </ScreenContent>
      </ScreenScrollViewSurface>
    </View>
  );
}
