import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type BotStatus, type EnvironmentId } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { memo, useState, type MouseEvent as ReactMouseEvent } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import {
  botsEnvironment,
  refreshEnvironmentBots,
  useAllEnvironmentBotTriage,
  useBotSidebarBadge,
  type ScopedBotTriageEntry,
} from "../../state/bots";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { settingsScopeEnvironmentLabel } from "../settings/settingsScopeAxis";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { useSidebar } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BotAvatar } from "../work/BotAvatar";
import { formatBotFailure } from "../work/BotInspectorDrawer";

const BOTS_SECTION_ROW_ID = "section:bots";
const BOTS_INACTIVE_ROW_ID = "section:bots:inactive";

function SidebarBotRow(props: {
  readonly entry: ScopedBotTriageEntry;
  readonly selected: boolean;
  readonly envLabel: string | null;
  readonly navigationParent: string;
  readonly onOpen: (entry: ScopedBotTriageEntry) => void;
  readonly onInspect: (entry: ScopedBotTriageEntry) => void;
  readonly onStatusChange: (entry: ScopedBotTriageEntry, status: BotStatus) => Promise<void>;
  readonly onDelete: (entry: ScopedBotTriageEntry) => Promise<void>;
}) {
  const { entry, selected } = props;
  const gt = useGT();
  const rowId = `bot:${entry.environmentId}:${entry.bot.id}`;
  const statusDotClass = entry.needsAttention
    ? "bg-warning"
    : entry.isRunning
      ? "bg-success"
      : entry.isUnread
        ? "bg-info"
        : null;
  const canOperate =
    useAtomValue(botsEnvironment.setStatus.permissionAtom(entry.environmentId)) === true;
  const canDelete =
    useAtomValue(botsEnvironment.delete.permissionAtom(entry.environmentId)) === true;

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const items = [
      { id: "inspect", label: gt("Inspect bot") },
      ...(canOperate && entry.bot.status === "active"
        ? [{ id: "pause", label: gt("Pause bot") }]
        : []),
      ...(canOperate && entry.bot.status === "paused"
        ? [{ id: "resume", label: gt("Resume bot") }]
        : []),
      ...(canOperate && entry.bot.status !== "archived"
        ? [{ id: "archive", label: gt("Archive bot") }]
        : []),
      ...(canOperate && entry.bot.status === "archived"
        ? [{ id: "restore", label: gt("Restore bot") }]
        : []),
      ...(canDelete ? [{ id: "delete", label: gt("Delete bot"), destructive: true }] : []),
    ];
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(items, { x: event.clientX, y: event.clientY }, "mouse"),
      );
      if (clicked._tag === "Failure") return;
      switch (clicked.value) {
        case "inspect":
          props.onInspect(entry);
          return;
        case "pause":
          void props.onStatusChange(entry, "paused");
          return;
        case "resume":
        case "restore":
          void props.onStatusChange(entry, "active");
          return;
        case "archive":
          void props.onStatusChange(entry, "archived");
          return;
        case "delete":
          void props.onDelete(entry);
          return;
      }
    })();
  };

  return (
    <li className="list-none">
      <div
        onContextMenu={handleContextMenu}
        className={cn(
          "group/bot-row relative flex h-8.5 w-full items-center rounded-(--control-radius) select-none transition-colors",
          selected
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <button
          type="button"
          data-sidebar-row={rowId}
          data-sidebar-parent={props.navigationParent}
          onClick={() => props.onOpen(entry)}
          aria-current={selected ? "page" : undefined}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-(--control-radius) ps-(--sidebar-row-content-inset) pe-1.5 text-left text-sm outline-none focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <BotAvatar
            avatar={entry.bot.avatar}
            size="xs"
            className="size-4"
            dimmed={entry.bot.status !== "active"}
          />
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span
              className={cn(
                "min-w-0 truncate text-start text-sm transition-colors motion-reduce:transition-none",
                selected || entry.isUnread ? "font-medium text-sidebar-foreground" : "font-normal",
              )}
              dir={textDirection(entry.bot.name)}
            >
              {entry.bot.name}
            </span>
            {props.envLabel !== null ? (
              <span className="shrink-0 truncate text-2xs text-sidebar-muted-foreground/65">
                {props.envLabel}
              </span>
            ) : null}
          </span>
        </button>

        <div className="group/bot-status-slot relative flex shrink-0 items-center pe-1.5">
          {statusDotClass !== null ? (
            <span
              className={cn(
                "pointer-events-none size-1.5 shrink-0 rounded-full group-any-hover/bot-row:hidden group-has-[:focus-visible]/bot-status-slot:hidden group-has-data-popup-open/bot-status-slot:hidden pointer-coarse:hidden",
                statusDotClass,
              )}
              aria-hidden
            />
          ) : null}

          <span className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center opacity-0 group-any-hover/bot-row:pointer-events-auto group-any-hover/bot-row:static group-any-hover/bot-row:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:static has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:opacity-100">
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Bot actions for {name}", { name: entry.bot.name })}
                  >
                    <MoreHorizontalIcon className="size-3.5" aria-hidden />
                  </Button>
                }
              />
              <MenuPopup align="end">
                <MenuItem onClick={() => props.onInspect(entry)}>
                  <PanelRightIcon className="size-3.5" aria-hidden />
                  <T>Inspect bot</T>
                </MenuItem>
                {canOperate && entry.bot.status === "active" ? (
                  <MenuItem onClick={() => void props.onStatusChange(entry, "paused")}>
                    <PauseIcon className="size-3.5" aria-hidden />
                    <T>Pause bot</T>
                  </MenuItem>
                ) : null}
                {canOperate && entry.bot.status === "paused" ? (
                  <MenuItem onClick={() => void props.onStatusChange(entry, "active")}>
                    <PlayIcon className="size-3.5" aria-hidden />
                    <T>Resume bot</T>
                  </MenuItem>
                ) : null}
                {canOperate && entry.bot.status !== "archived" ? (
                  <MenuItem onClick={() => void props.onStatusChange(entry, "archived")}>
                    <ArchiveIcon className="size-3.5" aria-hidden />
                    <T>Archive bot</T>
                  </MenuItem>
                ) : null}
                {canOperate && entry.bot.status === "archived" ? (
                  <MenuItem onClick={() => void props.onStatusChange(entry, "active")}>
                    <ArchiveRestoreIcon className="size-3.5" aria-hidden />
                    <T>Restore bot</T>
                  </MenuItem>
                ) : null}
                {canDelete ? (
                  <>
                    <MenuSeparator />
                    <MenuItem variant="destructive" onClick={() => void props.onDelete(entry)}>
                      <Trash2Icon className="size-3.5" aria-hidden />
                      <T>Delete bot</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          </span>
        </div>
      </div>
    </li>
  );
}

export const SidebarBotsSection = memo(function SidebarBotsSection() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const { isMobile, setOpenMobile } = useSidebar();
  const location = useLocation({
    select: (loc) => ({
      pathname: loc.pathname,
      search: loc.search as Record<string, unknown>,
    }),
  });
  const triage = useAllEnvironmentBotTriage();
  const badge = useBotSidebarBadge();
  const [expanded, setExpanded] = useLocalStorage(
    "t3code:sidebar-bots-expanded",
    true,
    Schema.Boolean,
  );
  const [showInactive, setShowInactive] = useState(false);

  const setBotStatus = useAtomCommand(botsEnvironment.setStatus, {
    label: "update sidebar bot status",
    reportFailure: false,
  });
  const deleteBot = useAtomCommand(botsEnvironment.delete, {
    label: "delete sidebar bot",
    reportFailure: false,
  });

  const envLabelById = new Map<EnvironmentId, string>();
  const connectedCount = environments.filter(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  ).length;
  if (connectedCount > 1) {
    for (const env of environments) {
      envLabelById.set(env.environmentId, settingsScopeEnvironmentLabel(env, environments));
    }
  }

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const activeBotId =
    location.pathname === "/bots" && typeof location.search.bot === "string"
      ? location.search.bot
      : null;
  const activeEnvId =
    location.pathname === "/bots" && typeof location.search.env === "string"
      ? location.search.env
      : null;

  const isSelected = (entry: ScopedBotTriageEntry, index: number): boolean => {
    if (location.pathname === "/bots") {
      if (activeBotId !== null) {
        return (
          entry.bot.id === activeBotId &&
          (activeEnvId === null || entry.environmentId === activeEnvId)
        );
      }
      return entry.bot.status === "active" && index === 0;
    }
    if (
      entry.bot.primaryThreadId !== null &&
      location.pathname === `/${entry.environmentId}/${entry.bot.primaryThreadId}`
    ) {
      return true;
    }
    return false;
  };

  const handleOpenBot = (entry: ScopedBotTriageEntry) => {
    closeMobile();
    // Do not call markRead before navigating: BotsPage captures the unread divider boundary
    // from lastReadAt first, then marks the Bot read.
    void navigate({
      to: "/bots",
      search: {
        bot: entry.bot.id,
        env: entry.environmentId,
      },
    });
  };

  const handleInspectBot = (entry: ScopedBotTriageEntry) => {
    closeMobile();
    void navigate({
      to: "/bots",
      search: {
        bot: entry.bot.id,
        env: entry.environmentId,
        inspector: "1",
      },
    });
  };

  const handleStatusChange = async (entry: ScopedBotTriageEntry, status: BotStatus) => {
    const result = await setBotStatus({
      environmentId: entry.environmentId,
      input: { id: entry.bot.id, status },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not update bot status"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    refreshEnvironmentBots(entry.environmentId);
  };

  const handleDeleteBot = async (entry: ScopedBotTriageEntry) => {
    const confirmed = await requestConfirmDialog(
      `${gt("Delete bot “{name}”?", { name: entry.bot.name })}\n\n${gt(
        "This permanently deletes this bot, its conversation, scheduled routines, active watches, SOUL.md, bot-specific memory, and private isolated workspace. Shared user memory stays intact.",
      )}`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const result = await deleteBot({
      environmentId: entry.environmentId,
      input: { id: entry.bot.id },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not delete bot"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    refreshEnvironmentBots(entry.environmentId);
    if (activeBotId === entry.bot.id) {
      void navigate({ to: "/bots", search: {} });
    }
  };

  const handleNewBot = () => {
    closeMobile();
    void navigate({
      to: "/bots",
      search: { create: "1" },
    });
  };

  const inactiveEntries = [...triage.paused, ...triage.archived];
  const inactiveSelected =
    activeBotId !== null && inactiveEntries.some((entry) => entry.bot.id === activeBotId);
  const inactiveExpanded = showInactive || inactiveSelected;

  return (
    <li className="mb-1.5 list-none">
      <div className="flex items-center justify-between gap-1 px-(--sidebar-row-content-inset) pt-1 pb-0.5">
        <button
          type="button"
          data-sidebar-row={BOTS_SECTION_ROW_ID}
          data-testid="sidebar-bots-section-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="-ms-1 inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 text-xs font-medium text-sidebar-muted-foreground/75 outline-none transition-colors hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-8"
        >
          <span className="truncate">
            <T>Bots</T>
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
          {!expanded && badge.tone !== null ? (
            <span
              className={cn(
                "ms-0.5 size-1.5 shrink-0 rounded-full",
                badge.tone === "attention" && "bg-warning",
                badge.tone === "running" && "bg-success",
                badge.tone === "unread" && "bg-info",
              )}
              aria-hidden
            />
          ) : null}
        </button>
        <span className="opacity-65 transition-opacity hover:opacity-100 focus-within:opacity-100">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("New bot")}
                  onClick={handleNewBot}
                >
                  <PlusIcon className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipPopup side="top">
              <T>New bot</T>
            </TooltipPopup>
          </Tooltip>
        </span>
      </div>

      {expanded ? (
        <ul className="mt-0.5 flex flex-col gap-px" role="presentation">
          {triage.active.length === 0 && inactiveEntries.length === 0 ? (
            <li className="list-none px-(--sidebar-row-content-inset) py-1">
              <button
                type="button"
                data-sidebar-row="section:bots:new"
                data-sidebar-parent={BOTS_SECTION_ROW_ID}
                onClick={handleNewBot}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-sidebar-muted-foreground/75 outline-none transition-colors hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <PlusIcon className="size-3" aria-hidden />
                <span>
                  <T>New bot</T>
                </span>
              </button>
            </li>
          ) : (
            <>
              {triage.active.map((entry, index) => (
                <SidebarBotRow
                  key={`${entry.environmentId}:${entry.bot.id}`}
                  entry={entry}
                  selected={isSelected(entry, index)}
                  envLabel={envLabelById.get(entry.environmentId) ?? null}
                  navigationParent={BOTS_SECTION_ROW_ID}
                  onOpen={handleOpenBot}
                  onInspect={handleInspectBot}
                  onStatusChange={handleStatusChange}
                  onDelete={handleDeleteBot}
                />
              ))}
              {inactiveEntries.length > 0 ? (
                <li className="list-none pt-0.5">
                  <button
                    type="button"
                    data-sidebar-row={BOTS_INACTIVE_ROW_ID}
                    data-sidebar-parent={BOTS_SECTION_ROW_ID}
                    aria-expanded={inactiveExpanded}
                    onClick={() => setShowInactive((open) => !open)}
                    className="flex w-full cursor-pointer items-center gap-1 rounded-(--control-radius) px-(--sidebar-row-content-inset) py-1 text-2xs text-sidebar-muted-foreground/70 outline-none transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <ChevronDownIcon
                      className={cn(
                        "size-3 shrink-0 transition-transform",
                        !inactiveExpanded && "-rotate-90",
                      )}
                      aria-hidden
                    />
                    <span className="truncate">
                      <T>Paused & archived</T>
                    </span>
                    <span className="tabular-nums opacity-70">{inactiveEntries.length}</span>
                  </button>
                  {inactiveExpanded ? (
                    <ul className="mt-0.5 flex flex-col gap-px" role="presentation">
                      {inactiveEntries.map((entry) => (
                        <SidebarBotRow
                          key={`${entry.environmentId}:${entry.bot.id}`}
                          entry={entry}
                          selected={isSelected(entry, -1)}
                          envLabel={envLabelById.get(entry.environmentId) ?? null}
                          navigationParent={BOTS_INACTIVE_ROW_ID}
                          onOpen={handleOpenBot}
                          onInspect={handleInspectBot}
                          onStatusChange={handleStatusChange}
                          onDelete={handleDeleteBot}
                        />
                      ))}
                    </ul>
                  ) : null}
                </li>
              ) : null}
            </>
          )}
        </ul>
      ) : null}
    </li>
  );
});
