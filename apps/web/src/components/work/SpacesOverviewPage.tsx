import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveXIcon,
  ArrowUpDownIcon,
  ChevronDownIcon,
  FolderKanbanIcon,
  MessageSquarePlusIcon,
  PinIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useProjectGroupUpdate, useProjectPin } from "../../hooks/useProjectGroupUpdate";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { cn } from "../../lib/utils";
import {
  getSidebarProjectSettingsKey,
  resolvePrimaryProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentsWithScope } from "../../state/session";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkExpandableSearch, WorkPageIntro, WorkPageShell } from "./WorkPageChrome";
import { filterAndSortSpaces, isScratchSpaceGroup, type SpacesSortOrder } from "./workOutputModel";

const createProjectPermissionsAtom = environmentAtomList(
  "web-spaces-create-project-permissions",
  (environmentId) => projectEnvironment.createNew.permissionAtom(environmentId),
);

export function SpacesOverviewPage() {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const connectedEnvIds = environments
    .filter((env) => env.connection.phase === "connected")
    .map((env) => env.environmentId);
  const createPermissions = useAtomValue(
    createProjectPermissionsAtom(environmentIdsKey(connectedEnvIds)),
  );
  const canAddSpace = createPermissions.some((allowed) => allowed === true);
  const projects = useProjects();
  const groups = useSidebarProjectGroups();
  const threads = useQuietThreadShells();
  const snapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  const editableEnvIds = useEnvironmentsWithScope(
    groups.flatMap((group) => group.memberProjects),
    AuthOrchestrationOperateScope,
  );
  const startNewThread = useNewThreadHandler();
  const [query, setQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<SpacesSortOrder>("pinned");
  const [showArchived, setShowArchived] = useState(false);
  const [unarchivingProjectKey, setUnarchivingProjectKey] = useState<string | null>(null);

  const threadStatsByProjectKey = new Map<string, { count: number; lastActivityAt: string }>();
  for (const thread of threads) {
    if (thread.deletedAt != null || thread.archivedAt != null) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    const existing = threadStatsByProjectKey.get(key);
    if (existing) {
      existing.count += 1;
      if (thread.updatedAt > existing.lastActivityAt) {
        existing.lastActivityAt = thread.updatedAt;
      }
    } else {
      threadStatsByProjectKey.set(key, { count: 1, lastActivityAt: thread.updatedAt });
    }
  }

  const toSpaceCard = (group: SidebarProjectSnapshot) => {
    let threadCount = 0;
    let lastActivityAt = group.updatedAt ?? group.createdAt;
    for (const member of group.memberProjects) {
      const stats = threadStatsByProjectKey.get(`${member.environmentId}:${member.id}`);
      if (stats) {
        threadCount += stats.count;
        if (stats.lastActivityAt > lastActivityAt) {
          lastActivityAt = stats.lastActivityAt;
        }
      }
    }
    return {
      group,
      projectKey: group.projectKey,
      displayName: group.displayName,
      pinned: group.pinned,
      lastActivityAt,
      threadCount,
    };
  };

  const spaceCards = groups
    .filter((group) => !group.archived && !isScratchSpaceGroup(group))
    .map(toSpaceCard);
  const archivedSpaceCards = groups
    .filter((group) => group.archived && !isScratchSpaceGroup(group))
    .map(toSpaceCard);

  const visibleSpaces = filterAndSortSpaces(spaceCards, { query, sortOrder });
  const visibleArchivedSpaces = filterAndSortSpaces(archivedSpaceCards, { query, sortOrder });
  const archivedExpanded =
    showArchived || (query.trim().length > 0 && visibleArchivedSpaces.length > 0);

  const openSpace = (group: SidebarProjectSnapshot) => {
    void navigate({
      to: "/projects/$projectKey",
      params: {
        projectKey: getSidebarProjectSettingsKey(group, groupingSettings, projects),
      },
    });
  };

  const openSpaceSettings = (group: SidebarProjectSnapshot) => {
    void navigate({
      to: "/projects/$projectKey",
      params: {
        projectKey: getSidebarProjectSettingsKey(group, groupingSettings, projects),
      },
      search: { tab: "settings" },
    });
  };

  const unarchiveSpace = async (group: SidebarProjectSnapshot) => {
    if (unarchivingProjectKey !== null) return;
    setUnarchivingProjectKey(group.projectKey);
    await updateProjectGroup(
      group.memberProjects,
      { archived: false },
      gt("Failed to unarchive project"),
    );
    setUnarchivingProjectKey(null);
  };

  const startChatInSpace = (group: SidebarProjectSnapshot) => {
    const member = resolvePrimaryProjectGroupMember(group);
    if (!member) return;
    void startNewThread(scopeProjectRef(member.environmentId, member.id));
  };

  const sortLabels: Record<SpacesSortOrder, string> = {
    pinned: gt("Pinned first"),
    recent: gt("Recent activity"),
    name: gt("Name"),
  };

  return (
    <WorkPageShell label={gt("Projects")} width="wide">
      <WorkPageIntro
        title={<T>Projects</T>}
        actions={
          <>
            <WorkExpandableSearch
              value={query}
              onChange={setQuery}
              placeholder={gt("Search projects…")}
              ariaLabel={gt("Search projects")}
              clearLabel={gt("Clear search")}
            />
            <Menu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={gt("Sort projects")}
                        >
                          <ArrowUpDownIcon className="size-4" aria-hidden />
                        </Button>
                      }
                    />
                  }
                />
                <TooltipPopup side="bottom">{sortLabels[sortOrder]}</TooltipPopup>
              </Tooltip>
              <MenuPopup align="end">
                <MenuRadioGroup
                  value={sortOrder}
                  onValueChange={(value) => {
                    if (value === "pinned" || value === "recent" || value === "name") {
                      setSortOrder(value);
                    }
                  }}
                >
                  <MenuRadioItem value="pinned">{sortLabels.pinned}</MenuRadioItem>
                  <MenuRadioItem value="recent">{sortLabels.recent}</MenuRadioItem>
                  <MenuRadioItem value="name">{sortLabels.name}</MenuRadioItem>
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
            {canAddSpace ? (
              <Button onClick={() => openCommandPalette({ open: "add-project" })}>
                <T>New project</T>
              </Button>
            ) : null}
          </>
        }
      />

      {!snapshotsReady && spaceCards.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          <T>Loading projects…</T>
        </div>
      ) : visibleSpaces.length === 0 ? (
        <Empty size="compact">
          <EmptyMedia variant="icon">
            <FolderKanbanIcon />
          </EmptyMedia>
          <EmptyHeader className="max-w-md">
            <EmptyTitle>
              {spaceCards.length === 0 ? <T>No projects yet</T> : <T>No matching projects</T>}
            </EmptyTitle>
            <EmptyDescription>
              {spaceCards.length === 0 ? (
                <T>
                  Create or add a local folder to keep your documents, instructions, and chats
                  together.
                </T>
              ) : (
                <T>Try a different search term or clear your filter.</T>
              )}
            </EmptyDescription>
          </EmptyHeader>
          {spaceCards.length === 0 ? (
            canAddSpace ? (
              <EmptyContent>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openCommandPalette({ open: "add-project" })}
                >
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>New project</T>
                </Button>
              </EmptyContent>
            ) : null
          ) : (
            <EmptyContent>
              <Button size="sm" variant="outline" onClick={() => setQuery("")}>
                <T>Clear search</T>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <div
          data-testid="spaces-overview-grid"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {visibleSpaces.map((card) => {
            const canPin = canPinProjectGroup(card.group);
            const chatLabel = gt("{count, plural, one {{count} chat} other {{count} chats}}", {
              count: card.threadCount,
            });
            const relativeTime = formatRelativeTimeLabel(card.lastActivityAt, nowMs, messages);
            const metaLine = [chatLabel, relativeTime]
              .filter((part): part is string => part.length > 0)
              .join(" · ");

            return (
              <div
                key={card.projectKey}
                className="group relative flex flex-col rounded-2xl border border-border/55 bg-card/85 shadow-2xs transition-colors hover:border-border hover:bg-card"
              >
                <button
                  type="button"
                  onClick={() => openSpace(card.group)}
                  className="flex flex-1 cursor-pointer flex-col justify-between gap-3 rounded-2xl p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-5"
                >
                  <div className="space-y-1.5 pr-14">
                    <div className="flex items-center gap-2">
                      <ProjectFavicon project={card.group} className="size-4.5 shrink-0" />
                      <span className="truncate text-sm font-medium text-foreground sm:text-base">
                        {card.displayName}
                      </span>
                      {card.pinned ? (
                        <PinIcon
                          className="size-3.5 shrink-0 text-muted-foreground/70"
                          aria-hidden
                        />
                      ) : null}
                    </div>
                  </div>
                  <p className="truncate text-xs text-muted-foreground/80">{metaLine}</p>
                </button>

                <div className="absolute top-3.5 right-3.5 flex items-center gap-0.5 rounded-lg bg-card/90 p-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt("New chat in {project}", {
                            project: card.displayName,
                          })}
                          onClick={() => startChatInSpace(card.group)}
                        >
                          <MessageSquarePlusIcon className="size-3.5" aria-hidden />
                        </Button>
                      }
                    />
                    <TooltipPopup side="top">
                      <T>New chat</T>
                    </TooltipPopup>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt("Project settings for {project}", {
                            project: card.displayName,
                          })}
                          onClick={() => openSpaceSettings(card.group)}
                        >
                          <SettingsIcon className="size-3.5" aria-hidden />
                        </Button>
                      }
                    />
                    <TooltipPopup side="top">
                      <T>Project settings</T>
                    </TooltipPopup>
                  </Tooltip>
                  {canPin ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={
                              card.pinned
                                ? gt("Unpin {project}", { project: card.displayName })
                                : gt("Pin {project}", { project: card.displayName })
                            }
                            aria-pressed={card.pinned}
                            onClick={() => toggleProjectGroupPin(card.group)}
                          >
                            <PinIcon
                              className={cn("size-3.5", card.pinned && "text-foreground")}
                              aria-hidden
                            />
                          </Button>
                        }
                      />
                      <TooltipPopup side="top">
                        {card.pinned ? <T>Unpin project</T> : <T>Pin project</T>}
                      </TooltipPopup>
                    </Tooltip>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {visibleArchivedSpaces.length > 0 ? (
        <section className="space-y-3 border-t border-border/50 pt-6">
          <button
            type="button"
            aria-expanded={archivedExpanded}
            onClick={() => setShowArchived((open) => !open)}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ArchiveIcon className="size-3.5" aria-hidden />
            <span>
              <T context="project state">Archived</T>
            </span>
            <span className="tabular-nums text-muted-foreground/75">
              {visibleArchivedSpaces.length}
            </span>
            <ChevronDownIcon
              className={cn("size-3.5 transition-transform", !archivedExpanded && "-rotate-90")}
              aria-hidden
            />
          </button>
          {archivedExpanded ? (
            <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/55 bg-card/65">
              {visibleArchivedSpaces.map((card) => {
                const canUnarchive =
                  card.group.memberProjects.every((member) =>
                    editableEnvIds.has(member.environmentId),
                  ) && canOrganizeProjectGroup(card.group.memberProjects);
                return (
                  <div
                    key={card.projectKey}
                    className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-accent/35"
                  >
                    <button
                      type="button"
                      onClick={() => openSpaceSettings(card.group)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <ProjectFavicon project={card.group} className="size-4 shrink-0 opacity-75" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">
                          {card.displayName}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {card.group.workspaceRoot}
                        </div>
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {canUnarchive ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={unarchivingProjectKey !== null}
                          onClick={() => void unarchiveSpace(card.group)}
                        >
                          <ArchiveXIcon className="size-3.5" aria-hidden />
                          <T>Unarchive</T>
                        </Button>
                      ) : null}
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt("Project settings for {project}", {
                                project: card.displayName,
                              })}
                              onClick={() => openSpaceSettings(card.group)}
                            >
                              <SettingsIcon className="size-3.5" aria-hidden />
                            </Button>
                          }
                        />
                        <TooltipPopup side="top">
                          <T>Project settings</T>
                        </TooltipPopup>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}
    </WorkPageShell>
  );
}
