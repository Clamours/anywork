import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskId,
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  BotIcon,
  Clock3Icon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderSyncIcon,
  InboxIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  SunIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { cn } from "../../lib/utils";
import {
  getSidebarProjectSettingsKey,
  resolvePrimaryProjectGroupMember,
} from "../../sidebarProjectGrouping";
import { useProjects, useQuietThreadShell } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { isBotsFeatureEnabled } from "../../env";
import { botsEnvironment } from "../../state/bots";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  ScheduledRelativeLabel,
  ScheduledTaskEditorDialog,
  WebhookDeliveriesDialog,
  type ScheduledTaskDraftPreset,
} from "../settings/ScheduledTasksSettings";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { settingsScopeEnvironmentLabel } from "../settings/settingsScopeAxis";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkBreadcrumbFilter, WorkPageIntro, WorkPageShell } from "./WorkPageChrome";
import { isScratchSpaceGroup } from "./workOutputModel";

const ALL_SPACES_VALUE = "__all__";
const ALL_ENVIRONMENTS_VALUE = "__all_environments__";

const RUN_STATUS_LABELS: Record<ScheduledTask["lastRunStatus"], string> = {
  never: msg("Never run"),
  running: msg("Running", { $context: "scheduled task run status" }),
  succeeded: msg("Succeeded"),
  failed: msg("Failed", { $context: "scheduled task run status" }),
};

function runStatusVariant(status: ScheduledTask["lastRunStatus"]) {
  if (status === "failed") return "error";
  if (status === "succeeded") return "success";
  if (status === "running") return "info";
  return "outline";
}

interface EditorState {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly preset?: ScheduledTaskDraftPreset | undefined;
}

const workScheduledTasksListAtom = environmentAtomList(
  "web-work-scheduled-tasks-list",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

const workBotsListAtom = environmentAtomList("web-work-scheduled-bots-list", (environmentId) =>
  botsEnvironment.list({ environmentId, input: { includeArchived: true } }),
);

const workScheduledTaskWritePermissionsAtom = environmentAtomList(
  "web-work-scheduled-task-write-permissions",
  (environmentId) => serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
);

function LastRunLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: NonNullable<ScheduledTask["threadId"]>;
}) {
  const gt = useGT();
  const thread = useQuietThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  if (!thread || thread.deletedAt != null) return null;
  const title = thread.title.trim();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(scopeThreadRef(props.environmentId, props.threadId))}
      className="max-w-56 truncate text-muted-foreground underline decoration-border underline-offset-2 transition-colors hover:text-foreground"
    >
      {title || gt("Open chat")}
    </Link>
  );
}

function ScheduledTaskRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly task: ScheduledTask;
  readonly timeZone: string | null;
  readonly spaceName: string | null;
  readonly spaceRouteKey: string | null;
  readonly botName: string | null;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(props.environmentId),
  );
  const toggleTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "update scheduled task",
    reportFailure: false,
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "delete scheduled task",
    reportFailure: false,
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "run scheduled task now",
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);

  const isWebhook = props.task.schedule.type === "webhook";

  const handleToggle = async () => {
    if (busy || !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(true);
    const result = await toggleTaskEnabled({
      environmentId: props.environmentId,
      input: {
        id: props.task.id,
        enabled: !props.task.enabled,
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not update scheduled task"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt("Please try again."),
        }),
      );
    }
  };

  const handleRunNow = async () => {
    if (busy || !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(true);
    const result = await runTaskNow({
      environmentId: props.environmentId,
      input: { id: props.task.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt("Started “{title}”", { title: props.task.title }),
      });
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not run scheduled task"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt("Please try again."),
        }),
      );
    }
  };

  const handleDelete = async () => {
    if (busy || !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
    const confirmed =
      (await requestConfirmDialog(
        `${gt("Delete “{title}”?", { title: props.task.title })}\n${gt("This scheduled task will stop running immediately.")}`,
        { variant: "destructive" },
      )) ?? window.confirm(gt("Delete “{title}”?", { title: props.task.title }));
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteTask({
      environmentId: props.environmentId,
      input: { id: props.task.id },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not delete scheduled task"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt("Please try again."),
        }),
      );
    }
  };

  return (
    <div className="flex flex-col gap-2 px-4 py-4 transition-colors hover:bg-accent/35">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                props.task.blockedByPolicy !== undefined
                  ? "bg-warning"
                  : props.task.enabled
                    ? "bg-success"
                    : "bg-muted-foreground/40",
              )}
            />
            <span className="truncate text-sm font-medium text-foreground">{props.task.title}</span>
            <Badge size="sm" variant="secondary">
              <Clock3Icon className="size-3" aria-hidden />
              {scheduleLabel(
                props.task.schedule,
                props.timeZone ?? undefined,
                props.task.nextRunAt,
                messages,
                locale,
              )}
            </Badge>
            {props.task.lastRunStatus !== "never" ? (
              <Badge size="sm" variant={runStatusVariant(props.task.lastRunStatus)}>
                {messages(RUN_STATUS_LABELS[props.task.lastRunStatus])}
              </Badge>
            ) : null}
            {isBotsFeatureEnabled && props.task.botId ? (
              <Badge
                size="sm"
                variant="outline"
                render={
                  <button
                    type="button"
                    onClick={() => {
                      const targetBotId = props.task.botId;
                      if (!targetBotId) return;
                      void navigate({
                        to: "/bots",
                        search: { bot: targetBotId, env: props.environmentId },
                      });
                    }}
                  />
                }
              >
                <BotIcon aria-hidden />
                <span>{props.botName ?? gt("Bot")}</span>
              </Badge>
            ) : null}
            {props.task.silentUnlessSent ? (
              <Badge size="sm" variant="outline">
                <T>Quiet</T>
              </Badge>
            ) : null}
            {props.spaceName ? (
              props.spaceRouteKey ? (
                <Badge
                  size="sm"
                  variant="outline"
                  render={
                    <button
                      type="button"
                      onClick={() =>
                        void navigate({
                          to: "/projects/$projectKey",
                          params: { projectKey: props.spaceRouteKey! },
                        })
                      }
                    />
                  }
                >
                  {props.spaceName}
                </Badge>
              ) : (
                <Badge size="sm" variant="outline">
                  {props.spaceName}
                </Badge>
              )
            ) : null}
            {props.environmentLabel ? (
              <Badge size="sm" variant="outline">
                {props.environmentLabel}
              </Badge>
            ) : null}
          </div>
          <p className="line-clamp-2 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            {props.task.prompt}
          </p>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-0.5 text-2xs text-muted-foreground">
            {props.task.blockedByPolicy !== undefined ? (
              <span className="text-warning-foreground">{props.task.blockedByPolicy}</span>
            ) : !props.task.enabled ? (
              <span>
                <T>Paused</T>
              </span>
            ) : isWebhook ? (
              <span>
                <T>Listening for webhook</T>
              </span>
            ) : props.task.nextRunAt ? (
              <span>
                <T>Next run</T> <ScheduledRelativeLabel value={props.task.nextRunAt} />
              </span>
            ) : null}
            {props.task.lastRunAt ? (
              <>
                <span aria-hidden>·</span>
                <span>
                  <T>Last run</T> <ScheduledRelativeLabel value={props.task.lastRunAt} />
                </span>
              </>
            ) : null}
            {props.task.threadId ? (
              <>
                <span aria-hidden>·</span>
                <LastRunLink environmentId={props.environmentId} threadId={props.task.threadId} />
              </>
            ) : null}
            {props.task.lastRunError ? (
              <span className="text-destructive">{props.task.lastRunError}</span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!isWebhook ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canOperate}
              onClick={() => void handleRunNow()}
            >
              <PlayIcon className="size-3" aria-hidden />
              <T>Run now</T>
            </Button>
          ) : null}
          <Switch
            checked={props.task.enabled}
            disabled={busy || !canOperate}
            aria-label={gt("Enable {title}", { title: props.task.title })}
            onCheckedChange={() => void handleToggle()}
          />
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={busy || !canOperate}
                  aria-label={gt("Actions for {title}", { title: props.task.title })}
                >
                  <MoreHorizontalIcon className="size-4" aria-hidden />
                </Button>
              }
            />
            <MenuPopup align="end">
              <MenuItem onClick={props.onEdit}>
                <PencilIcon className="size-3.5" aria-hidden />
                <T>Edit</T>
              </MenuItem>
              {isWebhook ? (
                <MenuItem onClick={() => setDeliveriesOpen(true)}>
                  <InboxIcon className="size-3.5" aria-hidden />
                  <T>Deliveries</T>
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => void handleDelete()}>
                <Trash2Icon className="size-3.5" aria-hidden />
                <T>Delete</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
          {deliveriesOpen ? (
            <WebhookDeliveriesDialog
              environmentId={props.environmentId}
              task={props.task}
              onClose={() => setDeliveriesOpen(false)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function ScheduledWorkspacePage(props: {
  readonly initialEnvironmentId?: EnvironmentId | undefined;
  readonly initialTaskId?: ScheduledTaskId | undefined;
  readonly initialProjectId?: ProjectId | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const groups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);

  const [selectedEnvironmentFilter, setSelectedEnvironmentFilter] = useState<string>(
    props.initialEnvironmentId ?? ALL_ENVIRONMENTS_VALUE,
  );
  const [prevInitialEnvironmentId, setPrevInitialEnvironmentId] = useState(
    props.initialEnvironmentId,
  );
  if (props.initialEnvironmentId !== prevInitialEnvironmentId) {
    setPrevInitialEnvironmentId(props.initialEnvironmentId);
    setSelectedEnvironmentFilter(props.initialEnvironmentId ?? ALL_ENVIRONMENTS_VALUE);
  }

  const scopedEnvironments =
    selectedEnvironmentFilter === ALL_ENVIRONMENTS_VALUE
      ? environments
      : environments.filter((env) => env.environmentId === selectedEnvironmentFilter);
  const connectedEnvironments = scopedEnvironments.filter(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  );
  const disconnectedEnvironments = scopedEnvironments.filter(
    (env) => env.connection.phase !== "connected" || env.serverConfig === null,
  );
  const connectedEnvIds = connectedEnvironments.map((env) => env.environmentId);
  const connectedEnvKey = environmentIdsKey(connectedEnvIds);
  const taskQueries = useAtomValue(workScheduledTasksListAtom(connectedEnvKey));
  const botQueries = useAtomValue(workBotsListAtom(isBotsFeatureEnabled ? connectedEnvKey : ""));
  const writePermissions = useAtomValue(workScheduledTaskWritePermissionsAtom(connectedEnvKey));
  const botNameByKey = new Map<string, string>();
  for (let index = 0; index < connectedEnvironments.length; index += 1) {
    const env = connectedEnvironments[index];
    const queryResult = botQueries[index];
    if (!env || queryResult?._tag !== "Success") continue;
    for (const bot of queryResult.value.bots) {
      botNameByKey.set(`${env.environmentId}:${bot.id}`, bot.name);
    }
  }
  const canWriteByEnvId = new Map<EnvironmentId, boolean>(
    connectedEnvIds.map((envId, index) => [envId, writePermissions[index] === true]),
  );
  const writableEnvironments = connectedEnvironments.filter(
    (env) => canWriteByEnvId.get(env.environmentId) === true,
  );
  const primaryWritable =
    writableEnvironments.find((env) => env.environmentId === primaryEnvironmentId) ??
    writableEnvironments[0] ??
    null;

  const spaces = groups.flatMap((group) => {
    if (group.archived || isScratchSpaceGroup(group)) return [];
    const primaryProject = resolvePrimaryProjectGroupMember(group);
    if (!primaryProject) return [];
    return [
      {
        group,
        primaryProject,
        routeKey: getSidebarProjectSettingsKey(group, groupingSettings, projects),
        memberProjectIds: new Set(group.memberProjects.map((member) => member.id)),
      },
    ];
  });

  const [selectedSpaceFilter, setSelectedSpaceFilter] = useState<string>(
    props.initialProjectId ?? ALL_SPACES_VALUE,
  );
  const [prevInitialProjectId, setPrevInitialProjectId] = useState(props.initialProjectId);
  if (props.initialProjectId !== prevInitialProjectId) {
    setPrevInitialProjectId(props.initialProjectId);
    setSelectedSpaceFilter(props.initialProjectId ?? ALL_SPACES_VALUE);
  }
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [openedInitialTaskId, setOpenedInitialTaskId] = useState<ScheduledTaskId | undefined>();
  if (props.initialTaskId === undefined && openedInitialTaskId !== undefined) {
    setOpenedInitialTaskId(undefined);
  }

  const projectInfoById = new Map<
    string,
    { readonly displayName: string; readonly routeKey: string | null }
  >();
  for (const project of projects) {
    projectInfoById.set(`${project.environmentId}:${project.id}`, {
      displayName: project.title,
      routeKey: null,
    });
  }
  for (const group of groups) {
    if (isScratchSpaceGroup(group)) continue;
    const routeKey = getSidebarProjectSettingsKey(group, groupingSettings, projects);
    for (const member of group.memberProjects) {
      projectInfoById.set(`${member.environmentId}:${member.id}`, {
        displayName: group.displayName,
        routeKey,
      });
    }
  }

  const queryErrors: Array<{ readonly environmentLabel: string; readonly message: string }> = [];
  const allTaskRows = connectedEnvironments.flatMap((env, index) => {
    const queryResult = taskQueries[index];
    if (!queryResult) return [];
    if (queryResult._tag === "Failure") {
      queryErrors.push({
        environmentLabel: settingsScopeEnvironmentLabel(env, environments),
        message: formatEnvironmentQueryError(queryResult.cause, messages),
      });
      return [];
    }
    if (queryResult._tag !== "Success") return [];
    return queryResult.value.tasks
      .filter((task) => isBotsFeatureEnabled || task.botId == null)
      .map((task) => ({
        environmentId: env.environmentId,
        environmentLabel:
          environments.length > 1 ? settingsScopeEnvironmentLabel(env, environments) : null,
        timeZone: queryResult.value.timeZone ?? null,
        task,
      }));
  });

  const selectedSpace =
    selectedSpaceFilter === ALL_SPACES_VALUE
      ? null
      : (spaces.find(
          (space) =>
            space.primaryProject.id === selectedSpaceFilter ||
            space.memberProjectIds.has(selectedSpaceFilter as ProjectId),
        ) ?? null);

  const filteredTasks =
    selectedSpaceFilter === ALL_SPACES_VALUE
      ? allTaskRows
      : allTaskRows.filter((row) =>
          selectedSpace
            ? selectedSpace.memberProjectIds.has(row.task.projectId)
            : row.task.projectId === selectedSpaceFilter,
        );

  const preferredSpace =
    selectedSpace ?? spaces.find((space) => space.group.pinned) ?? spaces[0] ?? null;

  const preferredSpaceWritableEnvId =
    preferredSpace?.group.memberProjects.find(
      (member) => canWriteByEnvId.get(member.environmentId) === true,
    )?.environmentId ?? null;
  const preferredEnvironmentId =
    selectedEnvironmentFilter !== ALL_ENVIRONMENTS_VALUE
      ? canWriteByEnvId.get(selectedEnvironmentFilter as EnvironmentId) === true
        ? (selectedEnvironmentFilter as EnvironmentId)
        : null
      : (primaryWritable?.environmentId ?? preferredSpaceWritableEnvId ?? null);
  const canCreateTask =
    preferredEnvironmentId !== null && canWriteByEnvId.get(preferredEnvironmentId) === true;

  const openCreateDialog = (preset?: ScheduledTaskDraftPreset) => {
    if (!preferredEnvironmentId || !canCreateTask) return;
    const preferredProjectId =
      preset?.projectId ??
      preferredSpace?.group.memberProjects.find(
        (member) => member.environmentId === preferredEnvironmentId,
      )?.id ??
      preferredSpace?.primaryProject.id ??
      null;
    const targetSpaceForProject = preferredProjectId
      ? spaces.find((space) => space.memberProjectIds.has(preferredProjectId))
      : null;
    const targetEnvironmentId =
      selectedEnvironmentFilter !== ALL_ENVIRONMENTS_VALUE
        ? preferredEnvironmentId
        : (targetSpaceForProject?.group.memberProjects.find(
            (member) =>
              member.id === preferredProjectId &&
              canWriteByEnvId.get(member.environmentId) === true,
          )?.environmentId ?? preferredEnvironmentId);
    setEditorState({
      environmentId: targetEnvironmentId,
      task: null,
      preset: {
        ...preset,
        ...(preferredProjectId ? { projectId: preferredProjectId } : {}),
      },
    });
  };

  // A `taskId` link opens its editor once, the first time the task loads. The editor then owns
  // the session until close, so a disconnect that disables the query cannot drop unsaved edits.
  // An editor the user already opened wins: a late-loading link must not replace its draft.
  const initialTaskMatch =
    props.initialTaskId !== undefined && openedInitialTaskId !== props.initialTaskId
      ? (allTaskRows.find(
          (row) =>
            row.task.id === props.initialTaskId &&
            (props.initialEnvironmentId === undefined ||
              row.environmentId === props.initialEnvironmentId),
        ) ?? null)
      : null;
  if (initialTaskMatch !== null) {
    setOpenedInitialTaskId(props.initialTaskId);
    if (editorState === null) {
      setEditorState({
        environmentId: initialTaskMatch.environmentId,
        task: initialTaskMatch.task,
      });
    }
  }

  const closeEditor = (_createdId?: ScheduledTaskId | null) => {
    setEditorState(null);
    if (props.initialTaskId === undefined) return;
    void navigate({
      to: "/scheduled",
      search: (previous) => {
        const next = { ...previous };
        delete next.taskId;
        return next;
      },
      replace: true,
    });
  };

  const starters: ReadonlyArray<{
    readonly id: string;
    readonly icon: typeof SunIcon;
    readonly title: string;
    readonly scheduleHint: string;
    readonly description: string;
    readonly preset: ScheduledTaskDraftPreset;
  }> = [
    {
      id: "daily-briefing",
      icon: SunIcon,
      title: gt("Daily morning briefing"),
      scheduleHint: gt("Weekdays · 09:00"),
      description: gt("Summarize priorities, recent document updates, and open action items."),
      preset: {
        title: gt("Daily morning briefing"),
        scheduleMode: "fixed",
        timeOfDay: "09:00",
        weekdays: [1, 2, 3, 4, 5],
        prompt: gt(
          "Review recent documents, notes, and ongoing threads in this project, then write a concise morning briefing covering today's top priorities, pending decisions, and next actions.",
        ),
      },
    },
    {
      id: "weekly-digest",
      icon: FileTextIcon,
      title: gt("Weekly status digest"),
      scheduleHint: gt("Fridays · 17:00"),
      description: gt("Compile weekly progress, deliverables produced, risks, and next steps."),
      preset: {
        title: gt("Weekly status digest"),
        scheduleMode: "fixed",
        timeOfDay: "17:00",
        weekdays: [5],
        prompt: gt(
          "Compile a structured weekly status report from the deliverables and discussions in this project: highlights, completed work, open risks, and next week's plan.",
        ),
      },
    },
    {
      id: "budget-check",
      icon: FileSpreadsheetIcon,
      title: gt("Budget & metrics check"),
      scheduleHint: gt("Mondays · 09:30"),
      description: gt(
        "Audit spreadsheets in the project for variances, anomalies, or missing cells.",
      ),
      preset: {
        title: gt("Budget & metrics check"),
        scheduleMode: "fixed",
        timeOfDay: "09:30",
        weekdays: [1],
        prompt: gt(
          "Inspect the spreadsheets in this project, verify totals and variance formulas, flag any notable changes or anomalies, and summarize key metrics in a brief table.",
        ),
      },
    },
    {
      id: "folder-digest",
      icon: FolderSyncIcon,
      title: gt("Folder update digest"),
      scheduleHint: gt("Weekdays · 18:00"),
      description: gt("Track newly added or modified deliverables and keep memory notes fresh."),
      preset: {
        title: gt("Folder update digest"),
        scheduleMode: "fixed",
        timeOfDay: "18:00",
        weekdays: [1, 2, 3, 4, 5],
        prompt: gt(
          "Check which documents, decks, or spreadsheets were added or updated today in this project and summarize the key changes for quick review.",
        ),
      },
    },
  ];

  const isLoading =
    connectedEnvironments.length > 0 &&
    taskQueries.some((queryResult) => queryResult._tag === "Initial");
  const allLoaded =
    connectedEnvironments.length > 0 &&
    taskQueries.every((queryResult) => queryResult._tag !== "Initial");
  const linkedTaskMissing =
    props.initialTaskId !== undefined &&
    openedInitialTaskId !== props.initialTaskId &&
    allLoaded &&
    queryErrors.length === 0 &&
    !allTaskRows.some(
      (row) =>
        row.task.id === props.initialTaskId &&
        (props.initialEnvironmentId === undefined ||
          row.environmentId === props.initialEnvironmentId),
    );

  const selectedFilterLabel =
    selectedSpaceFilter === ALL_SPACES_VALUE
      ? gt("All projects")
      : (selectedSpace?.group.displayName ?? gt("All projects"));

  const selectedEnvironment =
    selectedEnvironmentFilter === ALL_ENVIRONMENTS_VALUE
      ? null
      : (environments.find((env) => env.environmentId === selectedEnvironmentFilter) ?? null);
  const selectedEnvironmentLabel =
    selectedEnvironmentFilter === ALL_ENVIRONMENTS_VALUE
      ? gt("All environments")
      : selectedEnvironment
        ? settingsScopeEnvironmentLabel(selectedEnvironment, environments)
        : gt("Unavailable environment");

  return (
    <WorkPageShell
      label={gt("Scheduled")}
      width="readable"
      extra={
        editorState ? (
          <ScheduledTaskEditorDialog
            key={`${editorState.environmentId}:${editorState.task?.id ?? "new"}`}
            initialEnvironmentId={editorState.environmentId}
            task={editorState.task}
            preset={editorState.preset}
            onClose={closeEditor}
          />
        ) : null
      }
    >
      <WorkPageIntro
        title={<T>Scheduled tasks</T>}
        description={<T>Run tasks on a schedule or whenever you need them.</T>}
        actions={
          <>
            {environments.length > 1 ? (
              <WorkBreadcrumbFilter
                value={selectedEnvironmentFilter}
                label={selectedEnvironmentLabel}
                ariaLabel={gt("Filter by environment")}
                separateFirst
                options={[
                  { value: ALL_ENVIRONMENTS_VALUE, label: gt("All environments") },
                  ...environments.map((env) => {
                    const label = settingsScopeEnvironmentLabel(env, environments);
                    return {
                      value: env.environmentId,
                      label:
                        env.connection.phase === "connected"
                          ? label
                          : `${label} (${connectionStatusTitle(env.connection, messages)})`,
                    };
                  }),
                ]}
                onValueChange={setSelectedEnvironmentFilter}
              />
            ) : null}
            {spaces.length > 0 ? (
              <WorkBreadcrumbFilter
                value={selectedSpaceFilter}
                label={selectedFilterLabel}
                ariaLabel={gt("Filter by project")}
                separateFirst
                options={[
                  { value: ALL_SPACES_VALUE, label: gt("All projects") },
                  ...spaces.map((space) => ({
                    value: space.primaryProject.id,
                    label: space.group.displayName,
                  })),
                ]}
                onValueChange={setSelectedSpaceFilter}
              />
            ) : null}
            <Button disabled={!canCreateTask} onClick={() => openCreateDialog()}>
              <T>New task</T>
            </Button>
          </>
        }
      />

      {linkedTaskMissing ? (
        <div
          role="status"
          className="rounded-2xl border border-border/60 bg-card/75 px-4 py-3 text-xs text-muted-foreground"
        >
          <p className="font-medium text-foreground">
            <T>Task unavailable</T>
          </p>
          <p className="mt-0.5">
            <T>
              This task was deleted or belongs to a different project. Check your project filter.
            </T>
          </p>
        </div>
      ) : null}

      {queryErrors.length > 0 ? (
        <Alert variant="error">
          <AlertDescription>
            {queryErrors.map((entry) => (
              <p key={entry.environmentLabel}>
                {environments.length > 1
                  ? `${entry.environmentLabel}: ${entry.message}`
                  : entry.message}
              </p>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      {environments.length === 0 ? (
        <Empty size="compact">
          <EmptyMedia variant="icon">
            <Clock3Icon />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>
              <T>No environments available</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Connect an environment to manage scheduled tasks.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : isLoading && filteredTasks.length === 0 ? (
        <div role="status" className="py-12 text-center text-sm text-muted-foreground">
          <T>Loading scheduled tasks…</T>
        </div>
      ) : filteredTasks.length === 0 ? (
        <Empty size="compact">
          <EmptyMedia variant="icon">
            <Clock3Icon />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>
              {connectedEnvironments.length === 0 && disconnectedEnvironments.length > 0 ? (
                <T>Reconnect an environment to view its scheduled tasks.</T>
              ) : (
                <T>No scheduled tasks yet</T>
              )}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div
          data-testid="scheduled-tasks-list"
          className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/60 bg-card/75"
        >
          {filteredTasks.map((row) => {
            const spaceInfo = row.task.projectId
              ? projectInfoById.get(`${row.environmentId}:${row.task.projectId}`)
              : null;
            return (
              <ScheduledTaskRow
                key={`${row.environmentId}:${row.task.id}`}
                environmentId={row.environmentId}
                environmentLabel={row.environmentLabel}
                task={row.task}
                timeZone={row.timeZone}
                spaceName={spaceInfo?.displayName ?? null}
                spaceRouteKey={spaceInfo?.routeKey ?? null}
                botName={
                  row.task.botId
                    ? (botNameByKey.get(`${row.environmentId}:${row.task.botId}`) ?? null)
                    : null
                }
                onEdit={() =>
                  setEditorState({
                    environmentId: row.environmentId,
                    task: row.task,
                  })
                }
              />
            );
          })}
        </div>
      )}

      {disconnectedEnvironments.length > 0 && connectedEnvironments.length > 0 ? (
        <p role="status" className="px-1 text-xs text-muted-foreground">
          {gt("Not connected: {environments}", {
            environments: disconnectedEnvironments
              .map(
                (env) =>
                  `${settingsScopeEnvironmentLabel(env, environments)} (${connectionStatusTitle(env.connection, messages)})`,
              )
              .join(", "),
          })}
        </p>
      ) : null}

      <section className="space-y-4 border-t border-border/50 pt-7">
        <h2 className="px-0.5 text-xs font-medium text-muted-foreground">
          <T>Templates</T>
        </h2>
        <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          {starters.map((starter) => {
            const Icon = starter.icon;
            return (
              <button
                key={starter.id}
                type="button"
                disabled={!canCreateTask}
                onClick={() => openCreateDialog(starter.preset)}
                className="group flex min-w-0 cursor-pointer items-start gap-3.5 rounded-2xl border border-transparent bg-transparent p-3.5 text-left transition-colors hover:border-border/50 hover:bg-accent/55 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/55 bg-card/85 text-muted-foreground shadow-2xs transition-colors group-hover:border-border group-hover:bg-card group-hover:text-foreground">
                  <Icon className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-medium text-foreground">{starter.title}</h3>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {starter.description}
                  </p>
                  <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground/80">
                    <Clock3Icon className="size-3 shrink-0" aria-hidden />
                    <span>{starter.scheduleHint}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </WorkPageShell>
  );
}
