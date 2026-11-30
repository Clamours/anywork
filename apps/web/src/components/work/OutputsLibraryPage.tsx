import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildOutputThreadMetaMap,
  groupOutputsByProjectAndThread,
  type OutputProjectGroup,
} from "@t3tools/client-runtime/outputs-grouping";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  LayersIcon,
  ListIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import {
  getSidebarProjectSettingsKey,
  resolvePrimaryProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { revisionedQuery } from "../../state/revisionedQuery";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRightPanelStore } from "../../rightPanelStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { requestThreadOutputReveal } from "../chat/threadOutputRevealStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  OutputSectionItemsGrid,
  OutputSectionItemsList,
  OutputSessionSectionHeader,
  OutputsListColumnHeader,
} from "./GroupedOutputsView";
import {
  WorkBreadcrumbFilter,
  WorkPageIntro,
  WorkPageShell,
  WorkPillSearch,
} from "./WorkPageChrome";
import {
  filterAndSortOutputItems,
  isScratchSpaceGroup,
  resolveOutputOpenAction,
  toOutputFileItems,
  type OutputCategory,
  type OutputFileItem,
} from "./workOutputModel";

const INITIAL_SPACES_TO_SCAN = 8;
const MAX_SPACES_TO_SCAN = 48;
const MAX_FILES_PER_SPACE = 160;
const ALL_SPACES_VALUE = "__all__";

const outputsManagePermissionsAtom = environmentAtomList(
  "web-outputs-manage-permissions",
  (environmentId) => projectEnvironment.manageFile.permissionAtom(environmentId),
);

interface SpaceOutputBucket {
  readonly items: ReadonlyArray<OutputFileItem>;
  readonly loading: boolean;
}

function SpaceOutputsLoader(props: {
  readonly group: SidebarProjectSnapshot;
  readonly routeProjectKey: string;
  readonly refreshTick: number;
  readonly onResult: (projectKey: string, bucket: SpaceOutputBucket) => void;
}) {
  const messages = useMessages();
  const member = resolvePrimaryProjectGroupMember(props.group);
  const environmentId = member?.environmentId ?? null;
  const workspaceRoot = member?.workspaceRoot ?? null;
  const access = useFilesystemReadAccess(environmentId, messages);
  const ready = environmentId !== null && workspaceRoot !== null && access.canReadFiles;
  const query = useEnvironmentQuery(
    ready
      ? revisionedQuery(
          projectEnvironment.searchEntries({
            environmentId,
            input: { cwd: workspaceRoot, query: "", limit: MAX_FILES_PER_SPACE },
          }),
          String(props.refreshTick),
        )
      : null,
    messages,
  );
  const trackedQuery = useEnvironmentQuery(
    ready
      ? revisionedQuery(
          projectEnvironment.listTrackedOutputs({
            environmentId,
            input: { cwd: workspaceRoot },
          }),
          String(props.refreshTick),
        )
      : null,
    messages,
  );

  const items =
    ready && (query.data || trackedQuery.data)
      ? toOutputFileItems({
          projectKey: props.routeProjectKey,
          projectDisplayName: props.group.displayName,
          environmentId,
          workspaceRoot,
          entries: query.data?.entries ?? [],
          trackedOutputs: trackedQuery.data?.outputs,
        })
      : [];
  const loading = access.isPending || query.isPending || trackedQuery.isPending;

  const reportResult = useStableCallback(props.onResult);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aggregates per-space query results into the parent library view after commit
  useEffect(() => {
    reportResult(props.routeProjectKey, { items, loading });
  }, [items, loading, props.routeProjectKey, reportResult]);

  return null;
}

export function OutputsLibraryPage() {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const navigate = useNavigate();
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const groups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const manageFile = useAtomCommand(projectEnvironment.manageFile, "move file to trash");

  const [category, setCategory] = useState<OutputCategory>("all");
  const [query, setQuery] = useState("");
  const [selectedSpaceKey, setSelectedSpaceKey] = useState<string>(ALL_SPACES_VALUE);
  const [scanLimit, setScanLimit] = useState(INITIAL_SPACES_TO_SCAN);
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [refreshTick, setRefreshTick] = useState(0);
  const [bucketsByKey, setBucketsByKey] = useState<Readonly<Record<string, SpaceOutputBucket>>>({});
  const [collapsedProjectKeys, setCollapsedProjectKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collapsedSectionKeys, setCollapsedSectionKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const spaces = groups
    .filter(
      (group) => !group.archived && !isScratchSpaceGroup(group) && group.memberProjects.length > 0,
    )
    .map((group) => ({
      group,
      routeProjectKey: getSidebarProjectSettingsKey(group, groupingSettings, projects),
    }));
  const spaceByKey = new Map(spaces.map((space) => [space.routeProjectKey, space]));
  const threadsByKey = buildOutputThreadMetaMap(threads);

  const spaceEnvIds = [
    ...new Set(
      spaces.flatMap((space) => space.group.memberProjects.map((member) => member.environmentId)),
    ),
  ];
  const spaceEnvKey = environmentIdsKey(spaceEnvIds);
  const managePermissions = useAtomValue(outputsManagePermissionsAtom(spaceEnvKey));
  const canManageEnvMap = new Map<EnvironmentId, boolean>(
    spaceEnvIds.map((envId, index) => [envId, managePermissions[index] === true]),
  );

  const activeSpaceFilter =
    selectedSpaceKey !== ALL_SPACES_VALUE &&
    spaces.some((space) => space.routeProjectKey === selectedSpaceKey)
      ? selectedSpaceKey
      : null;

  const spacesToScan = activeSpaceFilter
    ? spaces.filter((space) => space.routeProjectKey === activeSpaceFilter)
    : spaces.slice(0, Math.min(scanLimit, MAX_SPACES_TO_SCAN));
  const remainingUnscannedSpaces =
    activeSpaceFilter === null
      ? Math.max(0, Math.min(spaces.length, MAX_SPACES_TO_SCAN) - spacesToScan.length)
      : 0;

  const handleBucketResult = (projectKey: string, bucket: SpaceOutputBucket) => {
    setBucketsByKey((previous) => {
      const existing = previous[projectKey];
      if (
        existing &&
        existing.loading === bucket.loading &&
        existing.items.length === bucket.items.length &&
        existing.items.every(
          (item, index) =>
            item.path === bucket.items[index]?.path &&
            item.name === bucket.items[index]?.name &&
            item.isWorkspaceFile === bucket.items[index]?.isWorkspaceFile &&
            item.updatedAt === bucket.items[index]?.updatedAt &&
            item.sizeBytes === bucket.items[index]?.sizeBytes &&
            item.latestThreadId === bucket.items[index]?.latestThreadId &&
            item.latestThreadTitle === bucket.items[index]?.latestThreadTitle &&
            item.latestRunId === bucket.items[index]?.latestRunId &&
            item.latestEntryId === bucket.items[index]?.latestEntryId,
        )
      ) {
        return previous;
      }
      return { ...previous, [projectKey]: bucket };
    });
  };

  const scannedKeys = new Set(spacesToScan.map((space) => space.routeProjectKey));
  const allItems = spacesToScan.flatMap(
    (space) => bucketsByKey[space.routeProjectKey]?.items ?? [],
  );
  const isLoading = spacesToScan.some(
    (space) => bucketsByKey[space.routeProjectKey]?.loading ?? true,
  );

  const visibleItems = filterAndSortOutputItems(
    allItems.filter((item) => scannedKeys.has(item.projectKey)),
    {
      category,
      query,
      projectKey: activeSpaceFilter,
      threadsByKey,
    },
  );
  const projectGroups = groupOutputsByProjectAndThread(visibleItems, threadsByKey);
  const isSearching = query.trim().length > 0;

  const toggleProjectCollapsed = (projectKey: string) => {
    setCollapsedProjectKeys((previous) => {
      const next = new Set(previous);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      return next;
    });
  };

  const toggleSectionCollapsed = (sectionKey: string) => {
    setCollapsedSectionKeys((previous) => {
      const next = new Set(previous);
      if (next.has(sectionKey)) next.delete(sectionKey);
      else next.add(sectionKey);
      return next;
    });
  };

  const canTrashItem = (item: OutputFileItem) =>
    item.isWorkspaceFile !== false && canManageEnvMap.get(item.environmentId) === true;

  const handleTrashOutput = async (item: OutputFileItem) => {
    if (item.isWorkspaceFile === false) return;
    const result = await manageFile({
      environmentId: item.environmentId,
      input: {
        action: "trash",
        cwd: item.workspaceRoot,
        relativePath: item.path,
      },
    });
    if (result._tag === "Success") {
      setRefreshTick((tick) => tick + 1);
      toastManager.add({
        type: "success",
        title: gt("Moved “{name}” to Trash", { name: item.name }),
      });
    }
  };

  const openProjectByKey = (projectKey: string) => {
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey },
    });
  };

  const openThread = (environmentId: EnvironmentId, threadId: string) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, ThreadId.make(threadId))),
    });
  };

  const openOutput = (item: OutputFileItem) => {
    const action = resolveOutputOpenAction(item, threadsByKey);
    switch (action.kind) {
      case "thread": {
        const threadRef = scopeThreadRef(action.environmentId, ThreadId.make(action.threadId));
        if (action.previewPath !== null) {
          const rightPanel = useRightPanelStore.getState();
          rightPanel.setMaximized(threadRef, false);
          rightPanel.openFile(threadRef, action.previewPath);
        }
        requestThreadOutputReveal(threadRef, action.revealTarget);
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
        return;
      }
      case "project-file":
        void navigate({
          to: "/projects/$projectKey",
          params: { projectKey: action.projectKey },
          search: {
            file: action.filePath,
          },
        });
        return;
      case "external-url":
        window.open(action.url, "_blank", "noopener,noreferrer");
        return;
      case "project":
        openProjectByKey(action.projectKey);
        return;
    }
  };

  const categories: ReadonlyArray<{ readonly value: OutputCategory; readonly label: string }> = [
    { value: "all", label: gt("All") },
    { value: "documents", label: gt("Documents") },
    { value: "slides", label: gt("Slides") },
    { value: "spreadsheets", label: gt("Spreadsheets") },
    { value: "pdfs", label: gt("PDFs") },
    { value: "images", label: gt("Images") },
  ];

  const selectedSpaceLabel = activeSpaceFilter
    ? (spaces.find((space) => space.routeProjectKey === activeSpaceFilter)?.group.displayName ??
      gt("All projects"))
    : gt("All projects");

  const renderProjectHeader = (
    projectGroup: OutputProjectGroup<OutputFileItem>,
    expanded: boolean,
  ) => {
    const space = spaceByKey.get(projectGroup.projectKey);
    const countLabel =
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
      <div className="group/project flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/35">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => toggleProjectCollapsed(projectGroup.projectKey)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              !expanded && "-rotate-90",
            )}
            aria-hidden
          />
          {space ? (
            <ProjectFavicon project={space.group} className="size-4 shrink-0" />
          ) : (
            <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="truncate text-sm font-medium text-foreground">
            {projectGroup.projectDisplayName}
          </span>
          <span className="shrink-0 rounded-full bg-muted/75 px-2 py-0.5 text-2xs tabular-nums text-muted-foreground">
            {countLabel}
          </span>
        </button>
        <div className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/project:opacity-100">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => openProjectByKey(projectGroup.projectKey)}
          >
            <T>Open project</T>
            <ArrowUpRightIcon className="size-3" aria-hidden />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <WorkPageShell
      label={gt("Outputs")}
      width="wide"
      extra={
        <>
          {spacesToScan.map((space) => (
            <SpaceOutputsLoader
              key={space.routeProjectKey}
              group={space.group}
              routeProjectKey={space.routeProjectKey}
              refreshTick={refreshTick}
              onResult={handleBucketResult}
            />
          ))}
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <WorkPageIntro
          title={<T>Outputs</T>}
          actions={
            <WorkPillSearch
              value={query}
              onChange={setQuery}
              placeholder={gt("Search files, chats, or projects…")}
              ariaLabel={gt("Search outputs")}
              clearLabel={gt("Clear search")}
            />
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <ToggleGroup
            variant="pill"
            aria-label={gt("Document categories")}
            value={[category]}
            onValueChange={(next) => {
              const first = next[0] as OutputCategory | undefined;
              if (first) setCategory(first);
            }}
          >
            {categories.map((tab) => (
              <Toggle key={tab.value} value={tab.value}>
                {tab.label}
              </Toggle>
            ))}
          </ToggleGroup>

          <div className="flex flex-wrap items-center gap-2">
            {spaces.length > 1 ? (
              <WorkBreadcrumbFilter
                value={activeSpaceFilter ?? ALL_SPACES_VALUE}
                label={selectedSpaceLabel}
                ariaLabel={gt("Filter by project")}
                separateFirst
                options={[
                  { value: ALL_SPACES_VALUE, label: gt("All projects") },
                  ...spaces.map((space) => ({
                    value: space.routeProjectKey,
                    label: space.group.displayName,
                  })),
                ]}
                onValueChange={setSelectedSpaceKey}
              />
            ) : null}
            <ToggleGroup
              variant="pill"
              aria-label={gt("Outputs layout")}
              value={[viewMode]}
              onValueChange={(next) => {
                const first = next[0];
                if (first === "list" || first === "grid") setViewMode(first);
              }}
            >
              <Toggle value="list" aria-label={gt("List view")}>
                <ListIcon className="size-3.5" aria-hidden />
              </Toggle>
              <Toggle value="grid" aria-label={gt("Grid view")}>
                <LayoutGridIcon className="size-3.5" aria-hidden />
              </Toggle>
            </ToggleGroup>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        {spaces.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader className="max-w-md">
              <EmptyMedia variant="icon">
                <LayersIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No projects connected yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Add a project first to browse and edit Word documents, slide decks, spreadsheets,
                  and PDFs here.
                </T>
              </EmptyDescription>
              <div className="mt-4 flex justify-center">
                <Button
                  size="pill"
                  variant="outline"
                  onClick={() => openCommandPalette({ open: "add-project" })}
                >
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>New project</T>
                </Button>
              </div>
            </EmptyHeader>
          </Empty>
        ) : visibleItems.length === 0 && !isLoading ? (
          <Empty size="compact">
            <EmptyHeader className="max-w-md">
              <EmptyMedia variant="icon">
                <LayersIcon />
              </EmptyMedia>
              <EmptyTitle>
                {isSearching || category !== "all" ? (
                  <T>No matching files</T>
                ) : (
                  <T>No documents yet</T>
                )}
              </EmptyTitle>
              <EmptyDescription>
                {isSearching || category !== "all" ? (
                  <T>Try another category or clear your search filter.</T>
                ) : (
                  <T>
                    Ask an assistant to create a document, slide deck, or spreadsheet, or import
                    files into a project.
                  </T>
                )}
              </EmptyDescription>
              {isSearching || category !== "all" ? (
                <div className="mt-4 flex justify-center">
                  <Button
                    size="pill"
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      setCategory("all");
                    }}
                  >
                    <T>Reset filters</T>
                  </Button>
                </div>
              ) : null}
            </EmptyHeader>
          </Empty>
        ) : viewMode === "list" ? (
          <div data-testid="outputs-library-list" className="@container flex flex-col gap-4">
            <OutputsListColumnHeader />
            <div className="flex flex-col gap-5">
              {projectGroups.map((projectGroup) => {
                const projectExpanded =
                  isSearching || !collapsedProjectKeys.has(projectGroup.projectKey);
                return (
                  <section
                    key={projectGroup.projectKey}
                    data-testid="outputs-project-group"
                    className="flex flex-col gap-1"
                  >
                    {renderProjectHeader(projectGroup, projectExpanded)}
                    {projectExpanded ? (
                      <div className="flex flex-col gap-2">
                        {projectGroup.sections.map((section) => {
                          const showSectionHeader =
                            section.threadId !== null || projectGroup.threadGroupCount > 0;
                          const sectionExpanded =
                            !showSectionHeader ||
                            isSearching ||
                            !collapsedSectionKeys.has(section.key);
                          return (
                            <div key={section.key} className="flex flex-col gap-0.5">
                              {showSectionHeader ? (
                                <OutputSessionSectionHeader
                                  section={section}
                                  expanded={sectionExpanded}
                                  indent="nested"
                                  onToggle={() => toggleSectionCollapsed(section.key)}
                                  onOpenThread={openThread}
                                />
                              ) : null}
                              {sectionExpanded ? (
                                <OutputSectionItemsList
                                  items={section.items}
                                  environmentId={section.environmentId}
                                  threadId={section.threadId}
                                  indent={showSectionHeader ? "deep" : "shallow"}
                                  nowMs={nowMs}
                                  canTrashItem={canTrashItem}
                                  onOpen={openOutput}
                                  onOpenThread={openThread}
                                  onOpenProject={openProjectByKey}
                                  onTrash={(item) => void handleTrashOutput(item)}
                                />
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          </div>
        ) : (
          <div data-testid="outputs-library-grid" className="flex flex-col gap-6">
            {projectGroups.map((projectGroup) => {
              const projectExpanded =
                isSearching || !collapsedProjectKeys.has(projectGroup.projectKey);
              return (
                <section
                  key={projectGroup.projectKey}
                  data-testid="outputs-project-group"
                  className="flex flex-col gap-2"
                >
                  {renderProjectHeader(projectGroup, projectExpanded)}
                  {projectExpanded ? (
                    <div className="flex flex-col gap-4">
                      {projectGroup.sections.map((section) => {
                        const showSectionHeader =
                          section.threadId !== null || projectGroup.threadGroupCount > 0;
                        const sectionExpanded =
                          !showSectionHeader ||
                          isSearching ||
                          !collapsedSectionKeys.has(section.key);
                        return (
                          <div key={section.key} className="flex flex-col gap-2">
                            {showSectionHeader ? (
                              <OutputSessionSectionHeader
                                section={section}
                                expanded={sectionExpanded}
                                indent="nested"
                                onToggle={() => toggleSectionCollapsed(section.key)}
                                onOpenThread={openThread}
                              />
                            ) : null}
                            {sectionExpanded ? (
                              <OutputSectionItemsGrid
                                items={section.items}
                                environmentId={section.environmentId}
                                threadId={section.threadId}
                                gridClassName={cn(
                                  "grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4",
                                  showSectionHeader ? "pl-6" : "pl-2",
                                )}
                                nowMs={nowMs}
                                canTrashItem={canTrashItem}
                                onOpen={openOutput}
                                onOpenThread={openThread}
                                onOpenProject={openProjectByKey}
                                onTrash={(item) => void handleTrashOutput(item)}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {remainingUnscannedSpaces > 0 ? (
        <div className="flex justify-center pt-1">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setScanLimit((limit) => Math.min(limit + INITIAL_SPACES_TO_SCAN, MAX_SPACES_TO_SCAN))
            }
          >
            {gt("Scan more projects ({count} remaining)", { count: remainingUnscannedSpaces })}
          </Button>
        </div>
      ) : null}

      {isLoading && visibleItems.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          <T>Scanning projects for documents…</T>
        </p>
      ) : null}
    </WorkPageShell>
  );
}
