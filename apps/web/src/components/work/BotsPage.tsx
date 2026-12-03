import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { classifyBotTriage, type BotTriageEntry } from "@t3tools/client-runtime/state/bot-triage";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BotId,
  BotStatus,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { botsEnvironment, refreshEnvironmentBots } from "../../state/bots";
import { useAllQuietThreadShells, useQuietThreadShell } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import ChatView from "../ChatView";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { settingsScopeEnvironmentLabel } from "../settings/settingsScopeAxis";
import { BotAvatar, type BotAvatarStatusDot } from "./BotAvatar";
import { BotInspectorDrawer, formatBotFailure, type BotsDetailTab } from "./BotInspectorDrawer";
import { BOT_STARTER_TEMPLATES, type BotStarterTemplate } from "./bots/botStarterTemplates";
import { CreateBotDialog } from "./bots/CreateBotDialog";
import { WorkPageShell } from "./WorkPageChrome";

export type { BotsDetailTab };

export interface BotsRouteSearch {
  readonly bot?: BotId;
  readonly env?: EnvironmentId;
  readonly tab?: BotsDetailTab;
  readonly inspector?: "1";
  readonly create?: "1";
  readonly q?: string;
}

function statusDotForEntry(entry: BotTriageEntry): BotAvatarStatusDot {
  if (entry.bot.status === "paused" || entry.bot.status === "archived") return "paused";
  if (entry.needsAttention) return "attention";
  if (entry.isRunning) return "running";
  if (entry.isUnread) return "unread";
  return null;
}

function BotChatStage(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly entry: BotTriageEntry;
  readonly unreadBeforeIso: string | null;
  readonly inspectorOpen: boolean;
  readonly canCreateBot: boolean;
  readonly onOpenCreateBot: () => void;
  readonly onToggleInspector: (tab?: BotsDetailTab) => void;
  readonly onBotMutated: () => void;
  readonly onBotDeleted: () => void;
  readonly onMarkReadIfNeeded: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { bot } = props.entry;

  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
    messages,
  );
  const linkedTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.botId === bot.id);
  const enabledTasks = linkedTasks.filter((task) => task.enabled);

  const canOperateBot =
    useAtomValue(botsEnvironment.openPrimaryThread.permissionAtom(props.environmentId)) === true;
  const canDeleteBot =
    useAtomValue(botsEnvironment.delete.permissionAtom(props.environmentId)) === true;
  const canRunTask =
    useAtomValue(serverEnvironment.runScheduledTaskNow.permissionAtom(props.environmentId)) ===
    true;

  const openPrimaryThread = useAtomCommand(botsEnvironment.openPrimaryThread, {
    label: "open bot primary thread",
    reportFailure: false,
  });
  const setBotStatus = useAtomCommand(botsEnvironment.setStatus, {
    label: "set bot status",
    reportFailure: false,
  });
  const deleteBot = useAtomCommand(botsEnvironment.delete, {
    label: "delete bot",
    reportFailure: false,
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "run bot routine now",
    reportFailure: false,
  });

  const [openingChat, setOpeningChat] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [runningCheck, setRunningCheck] = useState(false);

  const handleStatusChange = async (status: BotStatus) => {
    if (!canOperateBot || updatingStatus) return;
    setUpdatingStatus(true);
    const result = await setBotStatus({
      environmentId: props.environmentId,
      input: { id: bot.id, status },
    });
    setUpdatingStatus(false);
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
    refreshEnvironmentBots(props.environmentId);
    props.onBotMutated();
  };

  const handleDelete = async () => {
    if (!canDeleteBot) return;
    const confirmed = await requestConfirmDialog(
      `${gt("Delete bot “{name}”?", { name: bot.name })}\n\n${gt(
        "This permanently deletes this bot, its conversation, scheduled routines, active watches, SOUL.md, bot-specific memory, and private isolated workspace. Shared user memory stays intact.",
      )}`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const result = await deleteBot({
      environmentId: props.environmentId,
      input: { id: bot.id },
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
    toastManager.add({
      type: "success",
      title: gt("Deleted bot {name}", { name: bot.name }),
    });
    refreshEnvironmentBots(props.environmentId);
    props.onBotDeleted();
  };

  const handleStartConversation = async () => {
    if (!canOperateBot || openingChat || bot.status === "archived") return;
    setOpeningChat(true);
    const result = await openPrimaryThread({
      environmentId: props.environmentId,
      input: { id: bot.id },
    });
    setOpeningChat(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not start bot conversation"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    refreshEnvironmentBots(props.environmentId);
    props.onBotMutated();
  };

  const handleQuickRunCheck = async () => {
    if (!canRunTask || runningCheck) return;
    if (enabledTasks.length !== 1) {
      props.onToggleInspector("activity");
      return;
    }
    const task = enabledTasks[0];
    if (!task) return;
    setRunningCheck(true);
    const result = await runTaskNow({
      environmentId: props.environmentId,
      input: { id: task.id },
    });
    setRunningCheck(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not run routine"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Routine started"),
      description: task.title,
    });
  };

  const primaryThreadShell = useQuietThreadShell(
    bot.primaryThreadId !== null ? scopeThreadRef(props.environmentId, bot.primaryThreadId) : null,
  );
  const activeModelSlug =
    bot.modelSelection?.model ?? primaryThreadShell?.modelSelection.model ?? null;
  const activeModelLabel = activeModelSlug !== null ? formatModelSlugName(activeModelSlug) : null;

  const headerStatusText = (() => {
    if (bot.status === "paused") return gt("Paused");
    if (props.entry.needsAttention) return gt("Needs attention");
    if (props.entry.isRunning) return gt("Working…");
    if (enabledTasks.length > 0) {
      return enabledTasks.length === 1
        ? gt("1 routine active")
        : gt("{count} routines active", { count: enabledTasks.length });
    }
    return gt("Ready");
  })();

  const headerNode = (
    <div className="grid min-w-0 flex-1 grid-cols-[1fr_auto_1fr] items-center gap-2 [-webkit-app-region:no-drag]">
      <div className="min-w-0" />
      <button
        type="button"
        onClick={() => props.onToggleInspector()}
        aria-expanded={props.inspectorOpen}
        aria-label={gt("Open {name} inspector", { name: bot.name })}
        data-bot-identity-pill="true"
        className="group inline-flex h-8 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-card/75 pr-2.5 pl-1.5 text-left transition-colors hover:border-border hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-7"
      >
        <BotAvatar
          avatar={bot.avatar}
          size="xs"
          statusDot={statusDotForEntry(props.entry)}
          dimmed={bot.status !== "active"}
        />
        <span className="truncate text-xs font-medium text-foreground">{bot.name}</span>
        {props.environmentLabel !== null ? (
          <Badge variant="outline" size="sm" className="hidden sm:inline-flex">
            {props.environmentLabel}
          </Badge>
        ) : null}
        {bot.status === "paused" ? (
          <Badge variant="warning" size="sm">
            <T>Paused</T>
          </Badge>
        ) : (
          <>
            <span aria-hidden="true" className="hidden text-2xs text-muted-foreground/50 sm:inline">
              ·
            </span>
            <span className="hidden truncate text-2xs text-muted-foreground sm:inline">
              {headerStatusText}
            </span>
          </>
        )}
        <ChevronDownIcon
          className={cn(
            "size-3 shrink-0 text-muted-foreground/70 transition-transform",
            props.inspectorOpen && "rotate-180",
          )}
          aria-hidden
        />
      </button>

      <div className="flex shrink-0 items-center justify-end gap-1.5">
        {activeModelLabel !== null ? (
          <span className="hidden sm:inline-flex">
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt("Change bot model ({model})", { model: activeModelLabel })}
              onClick={() => props.onToggleInspector("capabilities")}
            >
              <span className="max-w-36 truncate">{activeModelLabel}</span>
            </Button>
          </span>
        ) : null}
        {enabledTasks.length > 0 && canRunTask ? (
          <Button
            size="sm"
            variant="outline"
            disabled={runningCheck}
            onClick={() => void handleQuickRunCheck()}
          >
            <PlayIcon className="size-3" aria-hidden />
            <T>Run check</T>
          </Button>
        ) : null}

        <Button
          size="icon-sm"
          variant={props.inspectorOpen ? "secondary" : "ghost"}
          aria-label={gt("Toggle bot inspector")}
          aria-pressed={props.inspectorOpen}
          onClick={() => props.onToggleInspector()}
        >
          <PanelRightIcon className="size-4" aria-hidden />
        </Button>

        <Menu>
          <MenuTrigger
            render={
              <Button size="icon-sm" variant="ghost" aria-label={gt("More bot actions")}>
                <MoreHorizontalIcon className="size-4" aria-hidden />
              </Button>
            }
          />
          <MenuPopup align="end">
            {props.canCreateBot ? (
              <>
                <MenuItem onClick={props.onOpenCreateBot}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>New bot</T>
                </MenuItem>
                <MenuSeparator />
              </>
            ) : null}
            {bot.primaryThreadId !== null ? (
              <>
                <MenuItem
                  onClick={() => {
                    if (bot.primaryThreadId === null) return;
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(
                        scopeThreadRef(props.environmentId, bot.primaryThreadId),
                      ),
                    });
                  }}
                >
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <T>Open standalone thread</T>
                </MenuItem>
                <MenuSeparator />
              </>
            ) : null}
            {canOperateBot && bot.status === "active" ? (
              <MenuItem onClick={() => void handleStatusChange("paused")}>
                <PauseIcon className="size-3.5" aria-hidden />
                <T>Pause bot</T>
              </MenuItem>
            ) : null}
            {canOperateBot && bot.status === "paused" ? (
              <MenuItem onClick={() => void handleStatusChange("active")}>
                <PlayIcon className="size-3.5" aria-hidden />
                <T>Resume bot</T>
              </MenuItem>
            ) : null}
            {canOperateBot && bot.status !== "archived" ? (
              <MenuItem onClick={() => void handleStatusChange("archived")}>
                <ArchiveIcon className="size-3.5" aria-hidden />
                <T>Archive bot</T>
              </MenuItem>
            ) : null}
            {canOperateBot && bot.status === "archived" ? (
              <MenuItem onClick={() => void handleStatusChange("active")}>
                <ArchiveRestoreIcon className="size-3.5" aria-hidden />
                <T>Restore bot</T>
              </MenuItem>
            ) : null}
            {canDeleteBot ? (
              <>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => void handleDelete()}>
                  <Trash2Icon className="size-3.5" aria-hidden />
                  <T>Delete bot</T>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );

  if (bot.status === "archived") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          className={cn(
            "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center border-b border-border/50 px-4 [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          {headerNode}
        </header>
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <BotAvatar avatar={bot.avatar} size="xl" dimmed />
          <div className="max-w-sm space-y-1">
            <h2 className="text-base font-medium text-foreground">{bot.name}</h2>
            <p className="text-xs text-muted-foreground">
              <T>This bot is archived. Restore it to resume conversations and routines.</T>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {canOperateBot ? (
              <Button
                size="sm"
                disabled={updatingStatus}
                onClick={() => void handleStatusChange("active")}
              >
                <ArchiveRestoreIcon className="size-3.5" aria-hidden />
                <T>Restore bot</T>
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={() => props.onToggleInspector("memory")}>
              <T>Inspect memory</T>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (bot.primaryThreadId === null) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          className={cn(
            "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center border-b border-border/50 px-4 [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          {headerNode}
        </header>
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <BotAvatar avatar={bot.avatar} size="xl" />
          <div className="max-w-sm space-y-1">
            <h2 className="text-base font-medium text-foreground">{bot.name}</h2>
            <p className="text-xs text-muted-foreground">
              {bot.description || (
                <T>
                  Start this bot's persistent direct message stream to collaborate and set up
                  routines.
                </T>
              )}
            </p>
          </div>
          {canOperateBot ? (
            <Button size="sm" disabled={openingChat} onClick={() => void handleStartConversation()}>
              <MessageSquareIcon className="size-3.5" aria-hidden />
              {openingChat ? <T>Opening…</T> : <T>Start conversation</T>}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const primaryThreadRef = scopeThreadRef(props.environmentId, bot.primaryThreadId);
  const starterPrompts = [
    {
      id: "routine",
      label: gt("Set up a daily check routine"),
      prompt: gt(
        "Set up a recurring routine to check my main project every weekday at 9:00 AM and brief me via send_to_user only when something important changes.",
      ),
    },
    {
      id: "soul",
      label: gt("Teach preferences & update SOUL.md"),
      prompt: gt(
        "Update your SOUL.md to remember how I like to work: keep reports concise with clear next steps, verify facts against live files before reporting, and ask before risky actions.",
      ),
    },
    {
      id: "scan",
      label: gt("Review my projects & active threads"),
      prompt: gt(
        "List my active projects and ongoing threads in AnyWork, and tell me what currently needs attention.",
      ),
    },
  ];

  const emptyStateNode = (
    <div className="flex flex-col items-center gap-5 text-center">
      <BotAvatar avatar={bot.avatar} size="xl" />
      <div className="space-y-1.5">
        <h2 className="text-lg font-medium tracking-tight text-foreground">{bot.name}</h2>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          {bot.description.trim().length > 0 ? (
            bot.description
          ) : (
            <T>
              Tell me what to watch, remember, or check on a schedule. I can update my own rules,
              save preferences, and report back here.
            </T>
          )}
        </p>
      </div>
      <div className="flex w-full max-w-md flex-col gap-2">
        {starterPrompts.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              useComposerDraftStore.getState().setPrompt(primaryThreadRef, item.prompt);
            }}
            className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border/60 bg-muted/30 px-3.5 py-2.5 text-left text-xs text-foreground/90 outline-none transition-colors hover:border-border hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <CornerDownRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" onPointerDown={props.onMarkReadIfNeeded}>
      <ChatView
        key={`${props.environmentId}:${bot.primaryThreadId}`}
        routeKind="server"
        environmentId={props.environmentId}
        threadId={bot.primaryThreadId}
        botSurface={{
          header: headerNode,
          bot: {
            name: bot.name,
            avatar: bot.avatar,
            unreadBeforeIso: props.unreadBeforeIso,
          },
          composerPlaceholder: gt("Message {name}…", { name: bot.name }),
          emptyState: emptyStateNode,
        }}
      />
    </div>
  );
}

export function BotsPage(props?: {
  readonly search?: BotsRouteSearch;
  readonly onSearchChange?: (next: BotsRouteSearch) => void;
}) {
  const search = props?.search ?? {};
  const onSearchChange = props?.onSearchChange;
  const gt = useGT();
  const messages = useMessages();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allThreadShells = useAllQuietThreadShells();

  const [uncontrolledEnvId, setUncontrolledEnvId] = useState<EnvironmentId | null>(
    search.env ?? null,
  );
  const [uncontrolledBotId, setUncontrolledBotId] = useState<BotId | null>(search.bot ?? null);
  const [uncontrolledTab, setUncontrolledTab] = useState<BotsDetailTab>(search.tab ?? "activity");
  const [uncontrolledInspector, setUncontrolledInspector] = useState<boolean>(
    search.inspector === "1" || search.tab !== undefined,
  );
  const [createDialog, setCreateDialog] = useState<{
    readonly open: boolean;
    readonly template: BotStarterTemplate | null;
  }>({ open: search.create === "1", template: null });
  const [prevSearchCreate, setPrevSearchCreate] = useState(search.create);
  if (search.create !== prevSearchCreate) {
    setPrevSearchCreate(search.create);
    if (search.create === "1") {
      setCreateDialog({ open: true, template: null });
    }
  }

  const connectedEnvironments = environments.filter(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  );
  const requestedEnvId = onSearchChange ? (search.env ?? null) : uncontrolledEnvId;
  const activeEnvironment =
    connectedEnvironments.find((env) => env.environmentId === requestedEnvId) ??
    connectedEnvironments.find((env) => env.environmentId === primaryEnvironmentId) ??
    connectedEnvironments[0] ??
    null;
  const activeEnvId = activeEnvironment?.environmentId ?? null;
  const activeTab: BotsDetailTab = onSearchChange ? (search.tab ?? "activity") : uncontrolledTab;
  const inspectorOpen = onSearchChange
    ? search.inspector === "1" || search.tab !== undefined
    : uncontrolledInspector;
  const requestedBotId = onSearchChange ? (search.bot ?? null) : uncontrolledBotId;

  const updateSearch = (patch: {
    readonly bot?: BotId | undefined;
    readonly env?: EnvironmentId | undefined;
    readonly tab?: BotsDetailTab | undefined;
    readonly inspector?: boolean | undefined;
    readonly create?: boolean | undefined;
  }) => {
    const nextBot = "bot" in patch ? patch.bot : search.bot;
    const nextEnv = "env" in patch ? patch.env : search.env;
    const nextInspector = "inspector" in patch ? patch.inspector : inspectorOpen;
    const nextTab = "tab" in patch ? patch.tab : activeTab;
    const nextCreate = "create" in patch ? patch.create : search.create === "1";
    if (onSearchChange) {
      onSearchChange({
        ...(nextBot ? { bot: nextBot } : {}),
        ...(nextEnv ? { env: nextEnv } : {}),
        ...(nextInspector ? { inspector: "1" as const } : {}),
        ...(nextInspector && nextTab && nextTab !== "activity" ? { tab: nextTab } : {}),
        ...(nextCreate ? { create: "1" as const } : {}),
      });
    } else {
      if ("bot" in patch) setUncontrolledBotId(patch.bot ?? null);
      if ("env" in patch) setUncontrolledEnvId(patch.env ?? null);
      if ("inspector" in patch && patch.inspector !== undefined) {
        setUncontrolledInspector(patch.inspector);
      }
      if ("tab" in patch && patch.tab !== undefined) setUncontrolledTab(patch.tab);
    }
  };

  const botsQuery = useEnvironmentQuery(
    activeEnvId
      ? botsEnvironment.listLive({
          environmentId: activeEnvId,
          input: { includeArchived: true },
        })
      : null,
    messages,
  );
  const tasksQuery = useEnvironmentQuery(
    activeEnvId
      ? serverEnvironment.scheduledTasksLive({
          environmentId: activeEnvId,
          input: {},
        })
      : null,
    messages,
  );
  const canCreateBotPermission = useAtomValue(botsEnvironment.upsert.permissionAtom(activeEnvId));
  const canCreateBot = activeEnvId !== null && canCreateBotPermission === true;
  const markReadCommand = useAtomCommand(botsEnvironment.markRead, {
    label: "mark bot read",
    reportFailure: false,
  });

  const allBots = botsQuery.data?.bots ?? [];
  const threadsById = new Map<ThreadId, OrchestrationV2ThreadShell>();
  if (activeEnvId !== null) {
    for (const shell of allThreadShells) {
      if (shell.environmentId === activeEnvId) {
        threadsById.set(shell.id, shell.source);
      }
    }
  }

  const triage = classifyBotTriage({
    bots: allBots,
    threadsById,
    tasks: tasksQuery.data?.tasks ?? [],
  });

  const allOrderedEntries = [...triage.allActive, ...triage.paused, ...triage.archived];
  const selectedEntry =
    allOrderedEntries.find((entry) => entry.bot.id === requestedBotId) ??
    allOrderedEntries[0] ??
    null;

  const selectedBotKey =
    activeEnvId !== null && selectedEntry !== null
      ? `${activeEnvId}:${selectedEntry.bot.id}`
      : null;
  const [unreadBoundary, setUnreadBoundary] = useState<{
    readonly botKey: string | null;
    readonly unreadBeforeIso: string | null;
  }>({
    botKey: selectedBotKey,
    unreadBeforeIso: selectedEntry?.isUnread ? selectedEntry.bot.lastReadAt : null,
  });
  if (unreadBoundary.botKey !== selectedBotKey) {
    setUnreadBoundary({
      botKey: selectedBotKey,
      unreadBeforeIso: selectedEntry?.isUnread ? selectedEntry.bot.lastReadAt : null,
    });
  }

  const markEntryRead = (entry: BotTriageEntry) => {
    if (activeEnvId === null || !entry.isUnread) return;
    void markReadCommand({
      environmentId: activeEnvId,
      input: { id: entry.bot.id },
    }).then(() => {
      refreshEnvironmentBots(activeEnvId);
    });
  };

  // Once unreadBoundary has frozen the pre-visit lastReadAt for the timeline divider,
  // mark the opened active Bot DM read so the sidebar unread dot clears immediately.
  const autoMarkedKeyRef = useRef<string | null>(null);
  const selectedIsUnread = selectedEntry?.isUnread === true;
  const selectedBotId = selectedEntry?.bot.id ?? null;
  const selectedHasThread = selectedEntry?.bot.primaryThreadId !== null;
  const selectedIsActive = selectedEntry?.bot.status !== "archived";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends bots.markRead RPC to clear server unread state after capturing the timeline unread boundary
  useEffect(() => {
    if (
      activeEnvId === null ||
      selectedBotKey === null ||
      selectedBotId === null ||
      !selectedIsUnread ||
      !selectedHasThread ||
      !selectedIsActive
    ) {
      return;
    }
    const readStamp = `${selectedBotKey}:${selectedEntry?.lastActivityAtMs ?? 0}`;
    if (autoMarkedKeyRef.current === readStamp) return;
    autoMarkedKeyRef.current = readStamp;
    void markReadCommand({
      environmentId: activeEnvId,
      input: { id: selectedBotId },
    });
  }, [
    activeEnvId,
    markReadCommand,
    selectedBotId,
    selectedBotKey,
    selectedEntry?.lastActivityAtMs,
    selectedHasThread,
    selectedIsActive,
    selectedIsUnread,
  ]);

  const activeEnvironmentLabel =
    activeEnvironment !== null && connectedEnvironments.length > 1
      ? settingsScopeEnvironmentLabel(activeEnvironment, environments)
      : null;

  return (
    <WorkPageShell
      label={gt("Bots")}
      body="fill"
      hideHeader
      extra={
        activeEnvId ? (
          <CreateBotDialog
            open={createDialog.open}
            onOpenChange={(open) => {
              setCreateDialog((prev) => ({ open, template: open ? prev.template : null }));
              if (!open && search.create === "1") {
                updateSearch({ create: false });
              }
            }}
            environmentId={activeEnvId}
            initialTemplate={createDialog.template}
            onCreated={(bot) => {
              botsQuery.refresh();
              updateSearch({ bot: bot.id, env: activeEnvId, inspector: false, create: false });
            }}
          />
        ) : null
      }
    >
      {activeEnvId === null ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          <div className="max-w-sm space-y-2">
            <h2 className="text-base font-medium text-foreground">
              <T>No connected environment</T>
            </h2>
            <p className="text-xs text-muted-foreground">
              <T>Connect an AnyWork environment to chat with and manage persistent bots.</T>
            </p>
          </div>
        </div>
      ) : (
        <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {/* Full-width Live Bot DM Stage (Bot list now lives directly in the main left sidebar) */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            {selectedEntry !== null ? (
              <BotChatStage
                environmentId={activeEnvId}
                environmentLabel={activeEnvironmentLabel}
                entry={selectedEntry}
                unreadBeforeIso={unreadBoundary.unreadBeforeIso}
                inspectorOpen={inspectorOpen}
                canCreateBot={canCreateBot}
                onOpenCreateBot={() => setCreateDialog({ open: true, template: null })}
                onToggleInspector={(requestedTab) => {
                  if (requestedTab !== undefined) {
                    updateSearch({ inspector: true, tab: requestedTab });
                  } else {
                    updateSearch({ inspector: !inspectorOpen });
                  }
                }}
                onBotMutated={() => botsQuery.refresh()}
                onBotDeleted={() => {
                  botsQuery.refresh();
                  updateSearch({ bot: undefined, inspector: false });
                }}
                onMarkReadIfNeeded={() => markEntryRead(selectedEntry)}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
                <div className="flex items-center gap-2">
                  <BotAvatar avatar={{ shape: "hex", tone: "blue" }} size="md" />
                  <BotAvatar avatar={{ shape: "circle", tone: "amber" }} size="lg" />
                  <BotAvatar avatar={{ shape: "blob", tone: "emerald" }} size="md" />
                </div>
                <div className="mt-5 max-w-md space-y-1.5">
                  <h2 className="text-lg font-medium tracking-tight text-foreground">
                    <T>Meet your persistent bots</T>
                  </h2>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <T>
                      Each bot has its own ongoing direct chat, persistent Markdown memory, and
                      silent scheduled routines powered by your BYOS CLI providers.
                    </T>
                  </p>
                </div>
                {canCreateBot ? (
                  <>
                    <div className="mt-5">
                      <Button onClick={() => setCreateDialog({ open: true, template: null })}>
                        <PlusIcon className="size-3.5" aria-hidden />
                        <T>Create your first bot</T>
                      </Button>
                    </div>
                    <div className="mt-6 grid w-full max-w-2xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {BOT_STARTER_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setCreateDialog({ open: true, template: tpl })}
                          className="flex cursor-pointer flex-col items-start gap-2.5 rounded-xl border border-border/60 bg-card/75 p-3.5 text-left shadow-xs/5 outline-none transition-colors hover:border-border hover:bg-card focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <BotAvatar avatar={tpl.avatar} size="sm" />
                            {tpl.defaultPatrolEnabled ? (
                              <Badge variant="outline" size="sm">
                                <T>Auto patrol</T>
                              </Badge>
                            ) : null}
                          </div>
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-foreground">
                              {messages(tpl.defaultName)}
                            </div>
                            <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                              {messages(tpl.description)}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            )}
          </div>

          {/* Right Collapsible Bot Brain Inspector Drawer (inline on xl+, overlay scrim below xl) */}
          {selectedEntry !== null && inspectorOpen ? (
            <>
              <button
                type="button"
                aria-label={gt("Close inspector")}
                onClick={() => updateSearch({ inspector: false })}
                className="absolute inset-0 z-20 bg-background/40 xl:hidden"
              />
              <div className="absolute inset-y-0 right-0 z-30 flex h-full w-full max-w-sm shadow-lg xl:static xl:z-auto xl:w-96 xl:max-w-none xl:shrink-0 xl:shadow-none">
                <BotInspectorDrawer
                  environmentId={activeEnvId}
                  bot={selectedEntry.bot}
                  tab={activeTab}
                  onTabChange={(nextTab) => updateSearch({ inspector: true, tab: nextTab })}
                  onClose={() => updateSearch({ inspector: false })}
                  onBotMutated={() => botsQuery.refresh()}
                />
              </div>
            </>
          ) : null}
        </div>
      )}
    </WorkPageShell>
  );
}
