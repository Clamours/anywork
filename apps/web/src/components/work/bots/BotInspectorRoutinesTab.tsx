import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BotRecord,
  EnvironmentId,
  ScheduledTask,
  ScheduledTaskRunRecord,
  ThreadWatchRecord,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { CalendarClockIcon, EyeIcon, HistoryIcon, PlayIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { botsEnvironment } from "../../../state/bots";
import { useQuietThreadShell } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { ScheduledRelativeLabel } from "../../settings/ScheduledTasksSettings";
import { SettingsGroup } from "../../settings/SettingsGroup";
import { scheduleLabel } from "../../settings/scheduledTasksSettings.logic";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { formatBotFailure } from "./botInspectorShared";

function WatchRow(props: {
  readonly environmentId: EnvironmentId;
  readonly watch: ThreadWatchRecord;
  readonly canCancel: boolean;
  readonly cancelling: boolean;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const watchedRef = scopeThreadRef(props.environmentId, props.watch.watchedThreadId);
  const shell = useQuietThreadShell(watchedRef);

  return (
    <div className="flex items-start justify-between gap-3 px-3.5 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(watchedRef)}
          className="block truncate text-xs font-medium text-foreground hover:underline"
        >
          {shell?.title || props.watch.watchedThreadId}
        </Link>
        {props.watch.note ? (
          <p className="line-clamp-2 text-2xs text-muted-foreground">{props.watch.note}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-1">
          {props.watch.triggers.map((trigger) => (
            <Badge key={trigger} variant="outline" size="sm">
              {trigger === "completed"
                ? gt("Completed")
                : trigger === "failed"
                  ? gt("Failed")
                  : gt("Needs input")}
            </Badge>
          ))}
        </div>
      </div>
      {props.canCancel ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Cancel watch")}
          disabled={props.cancelling}
          onClick={props.onCancel}
        >
          <XIcon className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

export function BotInspectorRoutinesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly timeZone: string | null;
  readonly watches: ReadonlyArray<ThreadWatchRecord>;
  readonly canOperateTasks: boolean;
  readonly canCancelWatch: boolean;
  readonly onOpenCreateRoutine: () => void;
  readonly onEditRoutine: (task: ScheduledTask) => void;
  readonly onWatchesMutated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const cancelWatch = useAtomCommand(botsEnvironment.cancelWatch, {
    label: "cancel thread watch",
    reportFailure: false,
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "run bot routine now",
    reportFailure: false,
  });
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "toggle bot routine",
    reportFailure: false,
  });
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [togglingTaskId, setTogglingTaskId] = useState<string | null>(null);

  const runsQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTaskRuns({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, limit: 25 },
    }),
    messages,
  );
  const refreshRuns = runsQuery.refresh;
  const taskRunStamp = props.tasks
    .map((task) => `${task.id}:${task.lastRunAt ?? ""}:${task.lastRunStatus}:${task.runCount}`)
    .join("|");
  const lastTaskRunStampRef = useRef(taskRunStamp);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes run history when scheduledTasks.subscribe pushes a routine run update
  useEffect(() => {
    if (lastTaskRunStampRef.current === taskRunStamp) return;
    lastTaskRunStampRef.current = taskRunStamp;
    refreshRuns();
  }, [taskRunStamp, refreshRuns]);

  const runs: ReadonlyArray<ScheduledTaskRunRecord> = runsQuery.data?.runs ?? [];
  const taskTitleById = new Map(props.tasks.map((task) => [task.id, task.title]));

  const handleCancelWatch = async (watch: ThreadWatchRecord) => {
    if (!props.canCancelWatch || cancellingId !== null) return;
    setCancellingId(watch.id);
    const result = await cancelWatch({
      environmentId: props.environmentId,
      input: { watchId: watch.id },
    });
    setCancellingId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not cancel thread watch"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    props.onWatchesMutated();
  };

  const handleRunNow = async (task: ScheduledTask) => {
    if (!props.canOperateTasks || runningTaskId !== null) return;
    setRunningTaskId(task.id);
    const result = await runTaskNow({
      environmentId: props.environmentId,
      input: { id: task.id },
    });
    setRunningTaskId(null);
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

  const handleToggleEnabled = async (task: ScheduledTask, enabled: boolean) => {
    if (!props.canOperateTasks || togglingTaskId !== null) return;
    setTogglingTaskId(task.id);
    const result = await setTaskEnabled({
      environmentId: props.environmentId,
      input: { id: task.id, enabled },
    });
    setTogglingTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt("Could not update routine"),
        description: formatBotFailure(
          squashAtomCommandFailure(result),
          gt("Please try again."),
          messages,
        ),
      });
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <CalendarClockIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <span>
              <T>Routines</T>
            </span>
            <Badge variant="outline" size="sm">
              {props.tasks.length}
            </Badge>
          </div>
          {props.canOperateTasks ? (
            <Button size="xs" variant="outline" onClick={props.onOpenCreateRoutine}>
              <PlusIcon className="size-3" aria-hidden />
              <T>New routine</T>
            </Button>
          ) : null}
        </div>

        <SettingsGroup>
          {props.tasks.length === 0 ? (
            <div className="px-3.5 py-4 text-xs text-muted-foreground">
              <T>
                No routines yet. Ask this bot in chat to schedule recurring checks, or create one
                here.
              </T>
            </div>
          ) : (
            props.tasks.map((task) => (
              <div key={task.id} className="space-y-2 px-3.5 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">
                        {task.title}
                      </span>
                      {task.lastRunStatus === "failed" ? (
                        <Badge variant="error" size="sm">
                          <T>Failed</T>
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                      <span>
                        {scheduleLabel(
                          task.schedule,
                          props.timeZone ?? undefined,
                          task.nextRunAt,
                          messages,
                          locale,
                        )}
                      </span>
                      {task.silentUnlessSent ? (
                        <>
                          <span>·</span>
                          <span>
                            <T>Quiet</T>
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <Switch
                    checked={task.enabled}
                    disabled={!props.canOperateTasks || togglingTaskId === task.id}
                    aria-label={task.title}
                    onCheckedChange={(checked) => void handleToggleEnabled(task, checked)}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <div className="min-w-0 truncate">
                    {task.nextRunAt && task.enabled ? (
                      <span>
                        <T>Next run</T> <ScheduledRelativeLabel value={task.nextRunAt} />
                      </span>
                    ) : task.lastRunAt ? (
                      <span>
                        <T>Last run</T> <ScheduledRelativeLabel value={task.lastRunAt} />
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {props.canOperateTasks ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt("Run routine now")}
                        disabled={runningTaskId === task.id || task.lastRunStatus === "running"}
                        onClick={() => void handleRunNow(task)}
                      >
                        <PlayIcon className="size-3" aria-hidden />
                      </Button>
                    ) : null}
                    <Button size="xs" variant="ghost" onClick={() => props.onEditRoutine(task)}>
                      <T>Edit</T>
                    </Button>
                  </div>
                </div>
              </div>
            ))
          )}
        </SettingsGroup>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center gap-1.5 px-0.5 text-xs font-medium text-foreground">
          <HistoryIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <span>
            <T>Recent runs</T>
          </span>
          {runs.length > 0 ? (
            <Badge variant="outline" size="sm">
              {runs.length}
            </Badge>
          ) : null}
        </div>

        <SettingsGroup>
          {runs.length === 0 ? (
            <div className="px-3.5 py-4 text-xs text-muted-foreground">
              <T>
                No background runs recorded yet. Quiet checks and delivered briefings appear here
                with links to their transcripts.
              </T>
            </div>
          ) : (
            runs.map((run) => {
              const title = taskTitleById.get(run.taskId) ?? gt("Routine");
              const outcomeBadge =
                run.status === "running" ? (
                  <Badge variant="info" size="sm">
                    <T>Running</T>
                  </Badge>
                ) : run.status === "failed" ? (
                  <Badge variant="error" size="sm">
                    <T>Failed</T>
                  </Badge>
                ) : run.delivered ? (
                  <Badge variant="success" size="sm">
                    <T>Delivered</T>
                  </Badge>
                ) : (
                  <Badge variant="outline" size="sm">
                    <T>Quiet</T>
                  </Badge>
                );

              return (
                <div key={run.id} className="space-y-1.5 px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">{title}</span>
                      {outcomeBadge}
                    </div>
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      <ScheduledRelativeLabel value={run.completedAt ?? run.startedAt} />
                    </span>
                  </div>
                  {run.error ? (
                    <p className="line-clamp-2 text-2xs text-destructive-foreground">{run.error}</p>
                  ) : run.deliveredSummary ? (
                    <p className="line-clamp-2 text-2xs text-muted-foreground">
                      {run.deliveredSummary}
                    </p>
                  ) : null}
                  {run.threadId !== null ? (
                    <div className="flex items-center justify-end">
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams(
                          scopeThreadRef(props.environmentId, run.threadId),
                        )}
                        className="text-2xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                      >
                        <T>View transcript</T>
                      </Link>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </SettingsGroup>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center gap-1.5 px-0.5 text-xs font-medium text-foreground">
          <EyeIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <span>
            <T>Active thread watches</T>
          </span>
          <Badge variant="outline" size="sm">
            {props.watches.length}
          </Badge>
        </div>

        <SettingsGroup>
          {props.watches.length === 0 ? (
            <div className="px-3.5 py-4 text-xs text-muted-foreground">
              <T>
                No active thread watches. When this bot watches another thread via t3_thread_watch,
                it wakes automatically on completion, failure, or approval prompts.
              </T>
            </div>
          ) : (
            props.watches.map((watch) => (
              <WatchRow
                key={watch.id}
                environmentId={props.environmentId}
                watch={watch}
                canCancel={props.canCancelWatch}
                cancelling={cancellingId === watch.id}
                onCancel={() => void handleCancelWatch(watch)}
              />
            ))
          )}
        </SettingsGroup>
      </div>
    </div>
  );
}
