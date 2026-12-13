import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ScheduledTask } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, Clock3Icon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { isBotsFeatureEnabled } from "../../env";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ScheduledTaskEditorDialog } from "../settings/ScheduledTasksSettings";
import { Button } from "../ui/button";

function scheduleBadgeLabel(task: ScheduledTask, gt: ReturnType<typeof useGT>): string {
  switch (task.schedule.type) {
    case "interval": {
      const minutes = Math.max(1, Math.round(task.schedule.everyMs / 60_000));
      if (minutes >= 60 && minutes % 60 === 0) {
        return gt("Every {hours}h", { hours: minutes / 60 });
      }
      return gt("Every {minutes}m", { minutes });
    }
    case "fixed_time":
      return task.schedule.timeOfDay;
    case "once":
      return gt("Once");
    case "webhook":
      return gt("Webhook");
  }
}

export function SpaceScheduledPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly primaryProjectId: ProjectId;
  readonly projectIds: ReadonlyArray<ProjectId>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(props.environmentId),
  );
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({
      environmentId: props.environmentId,
      input: {},
    }),
    messages,
  );
  const [editorTask, setEditorTask] = useState<{ readonly task: ScheduledTask | null } | null>(
    null,
  );

  const projectIdSet = new Set(props.projectIds);
  const spaceTasks = (query.data?.tasks ?? []).filter(
    (task) =>
      task.projectId !== null &&
      projectIdSet.has(task.projectId) &&
      (isBotsFeatureEnabled || task.botId == null),
  );

  return (
    <section className="flex flex-col gap-2 px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">
          <T>Scheduled</T>
        </h3>
        <div className="flex items-center gap-0.5">
          {spaceTasks.length > 0 ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Open all scheduled tasks")}
              onClick={() =>
                void navigate({
                  to: "/scheduled",
                  search: { spaceId: props.primaryProjectId },
                })
              }
            >
              <ArrowUpRightIcon className="size-3.5" aria-hidden />
            </Button>
          ) : null}
          {canOperate ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Add scheduled task")}
              onClick={() => setEditorTask({ task: null })}
            >
              <PlusIcon className="size-3.5" aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      {spaceTasks.length === 0 ? (
        canOperate ? (
          <button
            type="button"
            onClick={() => setEditorTask({ task: null })}
            className="cursor-pointer rounded-lg py-0.5 text-left text-xs leading-relaxed text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <T>Set up recurring tasks for this project.</T>
          </button>
        ) : (
          <p className="py-0.5 text-xs leading-relaxed text-muted-foreground">
            <T>No scheduled tasks for this project.</T>
          </p>
        )
      ) : (
        <ul className="flex flex-col gap-1">
          {spaceTasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                disabled={!canOperate}
                onClick={() => {
                  if (canOperate) setEditorTask({ task });
                }}
                className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    task.enabled ? "bg-success" : "bg-muted-foreground/40",
                  )}
                />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                  {task.title}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-2xs tabular-nums text-muted-foreground/80">
                  <Clock3Icon className="size-2.5" aria-hidden />
                  {scheduleBadgeLabel(task, gt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {editorTask !== null ? (
        <ScheduledTaskEditorDialog
          initialEnvironmentId={props.environmentId}
          task={editorTask.task}
          preset={editorTask.task === null ? { projectId: props.primaryProjectId } : undefined}
          onClose={() => setEditorTask(null)}
        />
      ) : null}
    </section>
  );
}
