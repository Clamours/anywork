import { useAtomValue } from "@effect/atom-react";
import {
  humanizeSkillDisplayName,
  reconcileCustomizeSkills,
} from "@t3tools/client-runtime/customize-skills";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  ThreadId,
  type EnvironmentId,
  type ManagedSkillSummary,
  type McpConnectorView,
  type PluginPackageView,
  type ProjectEntry,
  type ProjectTrackedOutputEntry,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import {
  classifyDeliverableCategory,
  deliverableCategoryForHostApp,
  deliverableExtensionOf,
  deliverableFileNameOf,
  type DeliverableCategory,
} from "@t3tools/shared/deliverables";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { isHttpDocumentUrl, normalizeLocalDocumentPath } from "@t3tools/shared/officeToolSummary";
import { isHostPath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT, useLocale, useMessages } from "gt-react";
import { CalendarClockIcon, PackageIcon, PlugIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { isBotsFeatureEnabled } from "../env";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { useTheme } from "../hooks/useTheme";
import { cn } from "../lib/utils";
import {
  getSidebarProjectSettingsKey,
  resolvePrimaryProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useProjects } from "../state/entities";
import { useAllEnvironmentBotTriage } from "../state/bots";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useFilesystemReadAccess } from "../state/filesystem";
import { pluginsEnvironment } from "../state/plugins";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { deliverableCategoryIcon } from "./chat/deliverablePresentation";
import {
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteCategory,
} from "./CommandPalette.logic";
import { scheduleLabel } from "./settings/scheduledTasksSettings.logic";
import { settingsScopeEnvironmentLabel } from "./settings/settingsScopeAxis";
import { BotAvatar } from "./work/BotAvatar";
import { SkillIcon } from "./work/SkillIcon";
import { isScratchSpaceGroup } from "./work/workOutputModel";

const MAX_EMPTY_FILE_SPACES = 4;
const MAX_SEARCH_FILE_SPACES = 8;
const EMPTY_FILE_ENTRIES_LIMIT = 12;
const SEARCH_FILE_ENTRIES_LIMIT = 16;
const FILE_SEARCH_DEBOUNCE_MS = 120;
const MAX_SEARCH_TERM_LENGTH = 256;
const MAX_SEARCH_ARRAY_TERMS = 24;

function truncateSearchTerm(value: string, maxLength = MAX_SEARCH_TERM_LENGTH): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

const paletteScheduledTasksAtom = environmentAtomList(
  "web-palette-scheduled-tasks",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

interface PaletteSpaceTarget {
  readonly routeProjectKey: string;
  readonly displayName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly pinned: boolean;
  readonly isCurrent: boolean;
}

interface PaletteFileRecord {
  readonly key: string;
  readonly routeProjectKey: string;
  readonly projectDisplayName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly name: string;
  readonly parentDir: string;
  readonly extension: string;
  readonly deliverableCategory: DeliverableCategory | null;
  readonly updatedAt?: string | undefined;
  readonly latestThreadId?: string | null | undefined;
  readonly hostApp?: ProjectTrackedOutputEntry["hostApp"] | undefined;
  readonly documentUrl?: string | null | undefined;
  readonly isWorkspaceFile: boolean;
  readonly isTracked: boolean;
}

interface SpaceFileBucket {
  readonly items: ReadonlyArray<PaletteFileRecord>;
  readonly loading: boolean;
}

function fileRecordCategoryRank(category: DeliverableCategory | null): number {
  switch (category) {
    case "documents":
    case "slides":
    case "spreadsheets":
    case "pdfs":
      return 0;
    case null:
      return 1;
    case "images":
      return 2;
  }
}

function compareIsoDesc(left: string | undefined, right: string | undefined): number {
  if (left && right && left !== right) {
    const leftMs = Date.parse(left);
    const rightMs = Date.parse(right);
    if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
      return rightMs - leftMs;
    }
    return right.localeCompare(left);
  }
  if (Boolean(left) !== Boolean(right)) return left ? -1 : 1;
  return 0;
}

function buildPaletteFileRecords(input: {
  readonly space: PaletteSpaceTarget;
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly trackedOutputs: ReadonlyArray<ProjectTrackedOutputEntry>;
}): PaletteFileRecord[] {
  const trackedByPath = new Map<string, ProjectTrackedOutputEntry>();
  for (const output of input.trackedOutputs) {
    if (output.isWorkspaceFile === false) continue;
    trackedByPath.set(output.relativePath, output);
  }

  const seen = new Set<string>();
  const records: PaletteFileRecord[] = [];

  const addWorkspacePath = (filePath: string, ignored: boolean) => {
    const tracked = trackedByPath.get(filePath);
    if (ignored && !tracked) return;
    const key = `file:${input.space.environmentId}:${input.space.routeProjectKey}:ws:${filePath}`;
    if (seen.has(key)) return;
    seen.add(key);
    const slash = filePath.lastIndexOf("/");
    const fallbackName = slash === -1 ? filePath : filePath.slice(slash + 1);
    const name = tracked?.title?.trim() || fallbackName;
    const parentDir = slash === -1 ? "" : filePath.slice(0, slash);
    const previewKind = filePreviewKind({ name: filePath });
    const deliverableCategory =
      tracked?.category ??
      classifyDeliverableCategory(filePath, previewKind) ??
      (tracked?.hostApp ? deliverableCategoryForHostApp(tracked.hostApp) : null);
    records.push({
      key,
      routeProjectKey: input.space.routeProjectKey,
      projectDisplayName: input.space.displayName,
      environmentId: input.space.environmentId,
      workspaceRoot: input.space.workspaceRoot,
      path: filePath,
      name,
      parentDir,
      extension: deliverableExtensionOf(filePath).toUpperCase(),
      deliverableCategory,
      isWorkspaceFile: true,
      isTracked:
        tracked !== undefined &&
        (tracked.hasAiEdit || tracked.latestThreadId !== null || tracked.source === "office"),
      ...(tracked
        ? {
            updatedAt: tracked.updatedAt,
            latestThreadId: tracked.latestThreadId,
            ...(tracked.hostApp !== undefined ? { hostApp: tracked.hostApp } : {}),
            ...(tracked.documentUrl !== undefined ? { documentUrl: tracked.documentUrl } : {}),
          }
        : {}),
    });
  };

  for (const output of input.trackedOutputs) {
    if (output.isWorkspaceFile !== false) {
      addWorkspacePath(output.relativePath, false);
      continue;
    }
    const key = `file:${input.space.environmentId}:${input.space.routeProjectKey}:ext:${output.id || output.relativePath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = output.title?.trim() || deliverableFileNameOf(output.relativePath);
    const extSource = output.title?.trim() || output.relativePath;
    const previewKind = filePreviewKind({ name: extSource });
    const deliverableCategory =
      output.category ??
      classifyDeliverableCategory(extSource, previewKind) ??
      deliverableCategoryForHostApp(output.hostApp);
    records.push({
      key,
      routeProjectKey: input.space.routeProjectKey,
      projectDisplayName: input.space.displayName,
      environmentId: input.space.environmentId,
      workspaceRoot: input.space.workspaceRoot,
      path: output.relativePath,
      name,
      parentDir: "",
      extension: deliverableExtensionOf(extSource).toUpperCase(),
      deliverableCategory,
      updatedAt: output.updatedAt,
      latestThreadId: output.latestThreadId,
      ...(output.hostApp !== undefined ? { hostApp: output.hostApp } : {}),
      ...(output.documentUrl !== undefined ? { documentUrl: output.documentUrl } : {}),
      isWorkspaceFile: false,
      isTracked: true,
    });
  }

  for (const entry of input.entries) {
    if (entry.kind !== "file") continue;
    addWorkspacePath(entry.path, entry.ignored === true);
  }

  return records;
}

function PaletteSpaceFilesLoader(props: {
  readonly space: PaletteSpaceTarget;
  readonly searchQuery: string;
  readonly limit: number;
  readonly onResult: (projectKey: string, bucket: SpaceFileBucket) => void;
}) {
  const messages = useMessages();
  const access = useFilesystemReadAccess(props.space.environmentId, messages);
  const ready = access.canReadFiles;
  const entriesQueryAtom =
    props.searchQuery.length > 0
      ? projectEnvironment.searchEntriesLive
      : projectEnvironment.searchEntries;
  const entriesQuery = useEnvironmentQuery(
    ready
      ? entriesQueryAtom({
          environmentId: props.space.environmentId,
          input: {
            cwd: props.space.workspaceRoot,
            query: props.searchQuery,
            limit: props.limit,
            kind: "file",
          },
        })
      : null,
    messages,
  );
  const trackedQuery = useEnvironmentQuery(
    ready
      ? projectEnvironment.listTrackedOutputs({
          environmentId: props.space.environmentId,
          input: { cwd: props.space.workspaceRoot },
        })
      : null,
    messages,
  );

  const rawEntries = Array.isArray(entriesQuery.data?.entries) ? entriesQuery.data.entries : [];
  const rawTracked = Array.isArray(trackedQuery.data?.outputs) ? trackedQuery.data.outputs : [];
  const items = ready
    ? buildPaletteFileRecords({
        space: props.space,
        entries: rawEntries,
        trackedOutputs: rawTracked,
      })
    : [];
  const loading = access.isPending || entriesQuery.isPending || trackedQuery.isPending;

  const reportResult = useStableCallback(props.onResult);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aggregates per-space file search results into the floating search dialog
  useEffect(() => {
    reportResult(props.space.routeProjectKey, { items, loading });
  }, [items, loading, props.space.routeProjectKey, reportResult]);

  return null;
}

export function useCommandPaletteWorkItems(input: {
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly currentProjectRef: ScopedProjectRef | null;
  readonly query: string;
  readonly category: CommandPaletteCategory;
  readonly enabled: boolean;
  readonly now: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);

  const rawQuery = input.query.startsWith(">") ? "" : input.query.trim();
  const debouncedFileQuery = useDebouncedValue(rawQuery, FILE_SEARCH_DEBOUNCE_MS);
  const loadFiles = input.enabled && (input.category === "all" || input.category === "files");

  // Prioritize current project, then pinned, then recents for fast bounded file search.
  const spaceTargets: PaletteSpaceTarget[] = input.projectGroups
    .filter((group) => !group.archived && !isScratchSpaceGroup(group))
    .flatMap((group) => {
      const member = resolvePrimaryProjectGroupMember(group);
      if (!member) return [];
      const env = environments.find(
        (candidate) => candidate.environmentId === member.environmentId,
      );
      if (!env || env.connection.phase !== "connected") return [];
      const isCurrent =
        input.currentProjectRef !== null &&
        group.memberProjectRefs.some(
          (ref) =>
            ref.environmentId === input.currentProjectRef?.environmentId &&
            ref.projectId === input.currentProjectRef?.projectId,
        );
      return [
        {
          routeProjectKey: getSidebarProjectSettingsKey(group, groupingSettings, projects),
          displayName: group.displayName,
          environmentId: member.environmentId,
          workspaceRoot: member.workspaceRoot,
          pinned: group.pinned,
          isCurrent,
        },
      ];
    })
    .toSorted((left, right) => {
      if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
      return 0;
    });

  const maxSpaces =
    input.category === "files" || debouncedFileQuery.length > 0
      ? MAX_SEARCH_FILE_SPACES
      : MAX_EMPTY_FILE_SPACES;
  const scannedSpaces = loadFiles ? spaceTargets.slice(0, maxSpaces) : [];
  const fileEntriesLimit =
    debouncedFileQuery.length > 0 ? SEARCH_FILE_ENTRIES_LIMIT : EMPTY_FILE_ENTRIES_LIMIT;

  const [fileBucketsByKey, setFileBucketsByKey] = useState<
    Readonly<Record<string, SpaceFileBucket>>
  >({});

  const handleFileBucketResult = (projectKey: string, bucket: SpaceFileBucket) => {
    setFileBucketsByKey((previous) => {
      const existing = previous[projectKey];
      if (
        existing &&
        existing.loading === bucket.loading &&
        existing.items.length === bucket.items.length &&
        existing.items.every(
          (item, index) =>
            item.key === bucket.items[index]?.key &&
            item.name === bucket.items[index]?.name &&
            item.updatedAt === bucket.items[index]?.updatedAt,
        )
      ) {
        return previous;
      }
      return { ...previous, [projectKey]: bucket };
    });
  };

  const fileLoaders: ReactNode =
    scannedSpaces.length > 0 ? (
      <>
        {scannedSpaces.map((space) => (
          <PaletteSpaceFilesLoader
            key={space.routeProjectKey}
            space={space}
            searchQuery={debouncedFileQuery}
            limit={fileEntriesLimit}
            onResult={handleFileBucketResult}
          />
        ))}
      </>
    ) : null;

  const openFileRecord = async (record: PaletteFileRecord) => {
    if (record.isWorkspaceFile) {
      await navigate({
        to: "/projects/$projectKey",
        params: { projectKey: record.routeProjectKey },
        search: { file: record.path },
      });
      return;
    }
    const localPath =
      normalizeLocalDocumentPath(record.documentUrl) ??
      (isHostPath(record.path) ? record.path : null);
    if (localPath && filePreviewKind({ name: localPath }) !== "unsupported") {
      await navigate({
        to: "/projects/$projectKey",
        params: { projectKey: record.routeProjectKey },
        search: { file: localPath },
      });
      return;
    }
    if (isHttpDocumentUrl(record.documentUrl)) {
      window.open(record.documentUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (record.latestThreadId) {
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          scopeThreadRef(record.environmentId, ThreadId.make(record.latestThreadId)),
        ),
      });
      return;
    }
    await navigate({
      to: "/projects/$projectKey",
      params: { projectKey: record.routeProjectKey },
    });
  };

  const spaceRankByKey = new Map(
    scannedSpaces.map((space, index) => [space.routeProjectKey, index] as const),
  );

  const allFileRecords = scannedSpaces
    .flatMap((space) => fileBucketsByKey[space.routeProjectKey]?.items ?? [])
    .toSorted((left, right) => {
      if (left.isTracked !== right.isTracked) return left.isTracked ? -1 : 1;
      const timeOrder = compareIsoDesc(left.updatedAt, right.updatedAt);
      if (timeOrder !== 0) return timeOrder;
      const categoryOrder =
        fileRecordCategoryRank(left.deliverableCategory) -
        fileRecordCategoryRank(right.deliverableCategory);
      if (categoryOrder !== 0) return categoryOrder;
      const spaceOrder =
        (spaceRankByKey.get(left.routeProjectKey) ?? Number.MAX_SAFE_INTEGER) -
        (spaceRankByKey.get(right.routeProjectKey) ?? Number.MAX_SAFE_INTEGER);
      if (spaceOrder !== 0) return spaceOrder;
      return left.name.localeCompare(right.name);
    });

  const isFilesPending =
    loadFiles &&
    scannedSpaces.length > 0 &&
    (rawQuery !== debouncedFileQuery ||
      scannedSpaces.some((space) => fileBucketsByKey[space.routeProjectKey]?.loading ?? true));

  const fileSearchItems: CommandPaletteActionItem[] = allFileRecords.map((record) => {
    const deliverableIcon = record.deliverableCategory
      ? deliverableCategoryIcon(record.deliverableCategory)
      : null;
    const DeliverableIcon = deliverableIcon?.Icon ?? null;
    const icon = DeliverableIcon ? (
      <DeliverableIcon className={cn("size-4 shrink-0", deliverableIcon?.className)} aria-hidden />
    ) : (
      <PierreEntryIcon
        pathValue={record.path}
        kind="file"
        theme={resolvedTheme}
        className="size-4 shrink-0"
      />
    );
    const description = record.parentDir
      ? `${record.projectDisplayName} / ${record.parentDir}`
      : record.projectDisplayName;

    return {
      kind: "action",
      value: record.key,
      searchTerms: [
        record.name,
        record.path,
        record.projectDisplayName,
        record.extension,
        record.hostApp ?? "",
      ].filter((term) => term.length > 0),
      title: record.name,
      description,
      ...(record.updatedAt
        ? { timestamp: formatRelativeTimeLabel(record.updatedAt, input.now, messages) }
        : {}),
      icon,
      run: () => openFileRecord(record),
    };
  });

  // Scheduled tasks across all connected environments.
  // Empty "all" view does not display tasks, so load lazily on search or tasks tab.
  const loadTasks =
    input.enabled &&
    (input.category === "tasks" || (input.category === "all" && debouncedFileQuery.length > 0));
  const connectedEnvironments = environments.filter(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  );
  const taskEnvIds = loadTasks ? connectedEnvironments.map((env) => env.environmentId) : [];
  const taskQueries = useAtomValue(paletteScheduledTasksAtom(environmentIdsKey(taskEnvIds)));

  const projectNameByKey = new Map<string, string>();
  for (const project of projects) {
    projectNameByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }
  for (const group of input.projectGroups) {
    if (isScratchSpaceGroup(group)) continue;
    for (const member of group.memberProjects) {
      projectNameByKey.set(`${member.environmentId}:${member.id}`, group.displayName);
    }
  }

  const taskSearchItems: CommandPaletteActionItem[] = loadTasks
    ? connectedEnvironments.flatMap((env, index) => {
        const result = taskQueries[index];
        if (!result || !AsyncResult.isSuccess(result) || !Array.isArray(result.value?.tasks)) {
          return [];
        }
        const envLabel =
          environments.length > 1 ? settingsScopeEnvironmentLabel(env, environments) : null;
        const timeZone = result.value.timeZone ?? undefined;
        return result.value.tasks
          .filter((task) => isBotsFeatureEnabled || task.botId == null)
          .map((task): CommandPaletteActionItem => {
            const spaceName =
              projectNameByKey.get(`${env.environmentId}:${task.projectId}`) ?? null;
            const scheduleText = scheduleLabel(
              task.schedule,
              timeZone,
              task.nextRunAt,
              messages,
              locale,
            );
            const statusLabel = !task.enabled ? gt("Paused") : null;
            const description = [spaceName, scheduleText, statusLabel, envLabel]
              .filter((part): part is string => Boolean(part))
              .join(" · ");
            const timestampSource = task.lastRunAt ?? task.nextRunAt;
            return {
              kind: "action",
              value: `scheduled-task:${env.environmentId}:${task.id}`,
              searchTerms: [
                task.title,
                truncateSearchTerm(task.prompt),
                spaceName ?? "",
                scheduleText,
                envLabel ?? "",
              ].filter((term) => term.length > 0),
              title: task.title,
              description,
              ...(timestampSource
                ? { timestamp: formatRelativeTimeLabel(timestampSource, input.now, messages) }
                : {}),
              icon: <CalendarClockIcon className={ITEM_ICON_CLASS} aria-hidden />,
              run: async () => {
                await navigate({
                  to: "/scheduled",
                  search: {
                    environmentId: env.environmentId,
                    taskId: task.id,
                  },
                });
              },
            };
          });
      })
    : [];

  // Skills, MCP connectors, and installed plugins.
  // Empty "all" view does not display skills/connectors, so load lazily on search or skills tab.
  const loadSkills =
    input.enabled &&
    (input.category === "skills" || (input.category === "all" && debouncedFileQuery.length > 0));
  const activeEnvId =
    primaryEnvironmentId ??
    connectedEnvironments[0]?.environmentId ??
    environments.find((env) => env.serverConfig !== null)?.environmentId ??
    null;
  const activeEnvSpaceRoots = spaceTargets
    .filter((space) => space.environmentId === activeEnvId)
    .map((space) => space.workspaceRoot);

  const managedSkillsQuery = useEnvironmentQuery(
    loadSkills && activeEnvId
      ? pluginsEnvironment.listSkills({
          environmentId: activeEnvId,
          input: { spaceRoots: activeEnvSpaceRoots },
        })
      : null,
  );
  const connectorsQuery = useEnvironmentQuery(
    loadSkills && activeEnvId
      ? pluginsEnvironment.listConnectors({
          environmentId: activeEnvId,
          input: {},
        })
      : null,
  );
  const packagesQuery = useEnvironmentQuery(
    loadSkills && activeEnvId
      ? pluginsEnvironment.listPackages({
          environmentId: activeEnvId,
          input: { spaceRoots: activeEnvSpaceRoots },
        })
      : null,
  );

  const managedSkills: ReadonlyArray<ManagedSkillSummary> = Array.isArray(
    managedSkillsQuery.data?.skills,
  )
    ? managedSkillsQuery.data.skills
    : [];

  const reconciledSkills = loadSkills
    ? reconcileCustomizeSkills({
        managedSkills,
        managedEnvironmentId: activeEnvId,
        environments: environments
          .filter((entry) => entry.serverConfig !== null)
          .map((entry) => ({
            environmentId: entry.environmentId,
            environmentLabel: entry.label,
            providers: providersByEnvironment.get(entry.environmentId) ?? [],
          })),
        resolveProviderDisplayName: resolveProviderInstanceDisplayName,
      })
    : null;

  const skillSearchItems: CommandPaletteActionItem[] = reconciledSkills
    ? [
        ...[...reconciledSkills.anywork, ...reconciledSkills.userManaged].map(
          ({ skill }): CommandPaletteActionItem => {
            const isAnyWork = skill.origin === "anywork";
            return {
              kind: "action",
              value: `skill:managed:${skill.id}`,
              searchTerms: [
                skill.displayName,
                skill.slug,
                `$${skill.slug}`,
                `/${skill.slug}`,
                isAnyWork ? "AnyWork" : "",
                truncateSearchTerm(skill.description),
                skill.pluginId ?? "",
              ].filter((term) => term.length > 0),
              title: skill.displayName,
              description: [
                `$${skill.slug}`,
                isAnyWork ? gt("AnyWork") : null,
                skill.description || null,
              ]
                .filter((part): part is string => Boolean(part))
                .join(" · "),
              icon: (
                <SkillIcon
                  skill={{
                    name: skill.slug,
                    displayName: skill.displayName,
                    description: skill.description,
                    path: skill.filePath,
                    icon: skill.icon,
                    brandColor: skill.brandColor,
                    iconPath: skill.iconPath,
                    iconUrl: skill.iconUrl,
                  }}
                  environmentId={activeEnvId}
                  size="sm"
                />
              ),
              run: async () => {
                await navigate({
                  to: "/customize",
                  search: {
                    tab: "skills",
                    q: skill.slug,
                    ...(activeEnvId ? { env: activeEnvId } : {}),
                  },
                });
              },
            };
          },
        ),
        ...[...reconciledSkills.userDiscovered, ...reconciledSkills.providerExclusive].map(
          (entry): CommandPaletteActionItem => {
            const displayName = humanizeSkillDisplayName(entry.skill);
            const desc =
              entry.skill.shortDescription?.trim() || entry.skill.description?.trim() || "";
            return {
              kind: "action",
              value: `skill:discovered:${entry.id}`,
              searchTerms: [
                displayName,
                entry.skill.name,
                `$${entry.skill.name}`,
                `/${entry.skill.name}`,
                truncateSearchTerm(desc),
                ...entry.providers.map((provider) => provider.providerDisplayName),
              ].filter((term) => term.length > 0),
              title: displayName,
              description: [
                `$${entry.skill.name}`,
                entry.exclusiveProvider
                  ? gt("{provider} only", {
                      provider: entry.exclusiveProvider.providerDisplayName,
                    })
                  : null,
                desc || null,
              ]
                .filter((part): part is string => Boolean(part))
                .join(" · "),
              icon: <SkillIcon skill={entry.skill} environmentId={entry.environmentId} size="sm" />,
              run: async () => {
                await navigate({
                  to: "/customize",
                  search: {
                    tab: "skills",
                    q: entry.skill.name,
                    env: entry.environmentId,
                  },
                });
              },
            };
          },
        ),
      ]
    : [];

  const connectors: ReadonlyArray<McpConnectorView> = Array.isArray(
    connectorsQuery.data?.connectors,
  )
    ? connectorsQuery.data.connectors
    : [];
  const packages: ReadonlyArray<PluginPackageView> = Array.isArray(packagesQuery.data?.packages)
    ? packagesQuery.data.packages
    : [];

  const connectorSearchItems: CommandPaletteActionItem[] = loadSkills
    ? [
        ...connectors.map((connector): CommandPaletteActionItem => {
          const status = !connector.enabled
            ? gt("Disabled")
            : connector.status === "connected"
              ? gt("{count, plural, one {{count} tool} other {{count} tools}}", {
                  count: connector.toolCount,
                })
              : connector.status === "auth_required"
                ? gt("Sign-in required")
                : gt("MCP connector");
          return {
            kind: "action",
            value: `connector:${connector.id}`,
            searchTerms: [
              connector.name,
              connector.id,
              truncateSearchTerm(connector.description ?? ""),
              ...connector.tools.slice(0, MAX_SEARCH_ARRAY_TERMS).map((tool) => tool.name),
            ].filter((term) => term.length > 0),
            title: connector.name,
            description: [status, connector.description ?? null]
              .filter((part): part is string => Boolean(part))
              .join(" · "),
            icon: <PlugIcon className={ITEM_ICON_CLASS} aria-hidden />,
            run: async () => {
              await navigate({
                to: "/customize",
                search: {
                  tab: "connectors",
                  q: connector.name,
                  ...(activeEnvId ? { env: activeEnvId } : {}),
                },
              });
            },
          };
        }),
        ...packages.map((pkg): CommandPaletteActionItem => {
          const summary = gt("{skills} skills · {connectors} connectors", {
            skills: pkg.skills.length,
            connectors: pkg.connectorIds.length,
          });
          return {
            kind: "action",
            value: `plugin:${pkg.id}`,
            searchTerms: [
              pkg.name,
              pkg.id,
              truncateSearchTerm(pkg.description),
              ...pkg.skills.slice(0, MAX_SEARCH_ARRAY_TERMS).map((skill) => skill.slug),
            ].filter((term) => term.length > 0),
            title: pkg.name,
            description: [summary, pkg.description || null]
              .filter((part): part is string => Boolean(part))
              .join(" · "),
            icon: <PackageIcon className={ITEM_ICON_CLASS} aria-hidden />,
            run: async () => {
              await navigate({
                to: "/customize",
                search: {
                  tab: pkg.skills.length > 0 ? "skills" : "connectors",
                  pkg: pkg.id,
                  ...(activeEnvId ? { env: activeEnvId } : {}),
                },
              });
            },
          };
        }),
      ]
    : [];

  const botTriage = useAllEnvironmentBotTriage();
  const environmentLabelById = new Map<EnvironmentId, string>();
  if (environments.length > 1) {
    for (const env of environments) {
      environmentLabelById.set(env.environmentId, settingsScopeEnvironmentLabel(env, environments));
    }
  }
  const allBotEntries = isBotsFeatureEnabled
    ? [...botTriage.active, ...botTriage.paused, ...botTriage.archived]
    : [];
  const botSearchItems: CommandPaletteActionItem[] = allBotEntries.map(
    (entry): CommandPaletteActionItem => {
      const envLabel = environmentLabelById.get(entry.environmentId) ?? null;
      const statusLabel =
        entry.bot.status === "archived"
          ? gt("Archived")
          : entry.bot.status === "paused"
            ? gt("Paused")
            : entry.needsAttention
              ? gt("Needs attention")
              : entry.isRunning
                ? gt("Working…")
                : entry.isUnread
                  ? gt("Unread")
                  : null;
      const description = [
        `@${entry.bot.slug}`,
        statusLabel,
        entry.bot.description.trim() || null,
        envLabel,
      ]
        .filter((part): part is string => Boolean(part))
        .join(" · ");
      return {
        kind: "action",
        value: `bot:${entry.environmentId}:${entry.bot.id}`,
        searchTerms: [
          entry.bot.name,
          entry.bot.slug,
          `@${entry.bot.slug}`,
          truncateSearchTerm(entry.bot.description),
          envLabel ?? "",
          "bot",
        ].filter((term) => term.length > 0),
        title: entry.bot.name,
        description,
        icon: (
          <BotAvatar avatar={entry.bot.avatar} size="xs" dimmed={entry.bot.status !== "active"} />
        ),
        run: async () => {
          await navigate({
            to: "/bots",
            search: {
              bot: entry.bot.id,
              env: entry.environmentId,
            },
          });
        },
      };
    },
  );

  return {
    fileLoaders,
    fileSearchItems,
    isFilesPending,
    botSearchItems,
    taskSearchItems,
    skillSearchItems,
    connectorSearchItems,
  };
}
