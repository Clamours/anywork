import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo, type MouseEvent as ReactMouseEvent } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg(", needs you", { $context: "project folder status, read after its name" }),
  failed: msg(", failed", { $context: "project folder status, read after its name" }),
  working: msg(", working", { $context: "project folder status, read after its name" }),
} as const;

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/**
 * A project row in the project-centric sidebar: icon and title open the Project
 * overview, hover reveals quick "+" (new chat) and "..." (options), and a subtle
 * chevron collapses or expands nested project conversations.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  isActive?: boolean | undefined;
  navigationParent?: string | undefined;
  revealRef?: ((row: HTMLElement, rowKey: string) => (() => void) | undefined) | undefined;
  hasThreads: boolean;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onOpen: (group: SidebarProjectSnapshot) => void;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, isActive = false, revealRef, hasThreads, collapsed, hiddenThreads } = props;
  const rowId = sidebarFolderRowId(group.projectKey);
  const attachRowRef = (row: HTMLLIElement | null) =>
    row === null ? undefined : revealRef?.(row, rowId);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const rawDot =
    collapsed && hasThreads
      ? resolveSidebarFolderDot(
          hiddenThreads.map((thread) => ({
            ...thread,
            lastVisitedAt: resolveThreadLastVisitedAt(
              thread.lastVisitedAt,
              localLastVisitedAtById[
                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
              ],
            ),
          })),
        )
      : null;
  // Project-centric sidebar only flags genuinely active/attention states, never unread "done".
  const dot = rawDot === "unread" ? null : rawDot;

  const openMenuFromButton = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    props.onContextMenu(group, { x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };

  return (
    <li
      ref={revealRef ? attachRowRef : undefined}
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-1 list-none scroll-mt-2 first:mt-0"
    >
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={rowId}
        data-sidebar-parent={props.navigationParent}
        aria-expanded={hasThreads ? !collapsed : undefined}
        onClick={() => (hasThreads ? props.onToggle(group) : props.onOpen(group))}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (hasThreads) props.onToggle(group);
            else props.onOpen(group);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          "flex h-8.5 w-full cursor-pointer items-center gap-1 rounded-(--control-radius) px-(--sidebar-row-content-inset) outline-none select-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground/90 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <button
          type="button"
          aria-current={isActive ? "page" : undefined}
          onClick={(event) => {
            event.stopPropagation();
            props.onOpen(group);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onContextMenu(
              group,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none"
        >
          <ProjectFavicon project={group} className="size-4 shrink-0" />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm font-medium",
              isActive ? "text-sidebar-foreground" : "text-sidebar-foreground/90",
            )}
          >
            {group.displayName}
          </span>
          {dot ? (
            <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
              <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
            </span>
          ) : null}
        </button>

        {collapsed && hiddenThreads.length > 0 ? (
          <span className="shrink-0 px-0.5 text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:hidden group-focus-within/project-folder:hidden pointer-coarse:hidden">
            {hiddenThreads.length}
          </span>
        ) : null}

        <span className="hidden shrink-0 items-center gap-0.5 group-hover/project-folder:flex group-focus-within/project-folder:flex pointer-coarse:flex">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  data-sidebar-action-for={rowId}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("New chat in {project}", { project: group.displayName })}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onNewThread(group);
                  }}
                />
              }
            >
              <PlusIcon className="size-3.5" aria-hidden />
            </TooltipTrigger>
            <TooltipPopup side="top">
              <T>
                New chat in <Var>{group.displayName}</Var>
              </T>
            </TooltipPopup>
          </Tooltip>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Project options for {project}", { project: group.displayName })}
            onClick={openMenuFromButton}
          >
            <MoreHorizontalIcon className="size-3.5" aria-hidden />
          </Button>
        </span>

        {hasThreads ? (
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-sm text-sidebar-muted-foreground/75"
          >
            <ChevronDownIcon
              className={cn("size-3.5 transition-transform", collapsed && "-rotate-90")}
            />
          </span>
        ) : null}
      </div>
    </li>
  );
});
