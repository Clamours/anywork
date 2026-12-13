import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  clampManagedRuntimeMode,
  type EnvironmentId,
  type ScheduledTaskProposal,
} from "@t3tools/contracts";
import { scheduledTaskProposalToUpsertInput } from "@t3tools/shared/scheduledTaskProposal";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { isBotsFeatureEnabled } from "../../env";
import { m } from "../../i18n/messages";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import {
  ScheduledRelativeLabel,
  ScheduledTaskEditorDialog,
} from "../settings/ScheduledTasksSettings";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  resolveScheduledTaskProposalState,
  scheduledTaskProposalToDraftPreset,
} from "./scheduledTaskProposalCard.logic";

export const ScheduledTaskProposalCard = memo(function ScheduledTaskProposalCard({
  proposal,
  environmentId,
  className,
}: {
  readonly proposal: ScheduledTaskProposal;
  readonly environmentId: EnvironmentId;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const environment = useEnvironment(environmentId);
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    messages,
  );
  const projects = useProjects();
  const canOperate =
    useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(environmentId)) === true;
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "activate proposed scheduled task",
    reportFailure: false,
  });
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "toggle proposed scheduled task",
    reportFailure: false,
  });

  const [submitting, setSubmitting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);

  const proposalState = resolveScheduledTaskProposalState(proposal, tasksQuery.data?.tasks);
  const liveTask = proposalState.task;
  const displayTitle = liveTask?.title ?? proposal.title;
  const displayPrompt = liveTask?.prompt ?? proposal.prompt;
  const displaySchedule = liveTask?.schedule ?? proposal.schedule;
  const timeZone = tasksQuery.data?.timeZone;
  const cadenceText = scheduleLabel(
    displaySchedule,
    timeZone,
    liveTask?.nextRunAt,
    messages,
    locale,
  );
  const liveProject = projects.find(
    (project) =>
      project.environmentId === environmentId &&
      project.id === (liveTask?.projectId ?? proposal.projectId),
  );
  const projectLabel = liveProject?.title ?? proposal.projectName ?? null;
  const isBotRoutine = isBotsFeatureEnabled && (liveTask?.botId ?? proposal.botId) != null;
  const promptLines = displayPrompt.split("\n").length;
  const canCollapsePrompt = displayPrompt.length > 180 || promptLines > 3;

  const handleActivate = () => {
    if (!canOperate || submitting) return;
    setSubmitting(true);
    void (async () => {
      const baseInput = scheduledTaskProposalToUpsertInput(proposal, {
        enabled: true,
        creationSource: "web",
      });
      const input = {
        ...baseInput,
        runtimeMode:
          clampManagedRuntimeMode(
            environment?.serverConfig?.managedPolicy,
            baseInput.runtimeMode,
          ) ?? baseInput.runtimeMode,
      };
      const result = await upsertTask({ environmentId, input });
      setSubmitting(false);
      if (result._tag === "Success") {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt("Scheduled task enabled"),
            description: result.value.task.title,
          }),
        );
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not enable scheduled task"),
            description:
              thrownErrorMessage(error, m) ?? gt("Check the schedule settings or edit first."),
          }),
        );
      }
    })();
  };

  const handleToggleEnabled = (enabled: boolean) => {
    if (!canOperate || toggling || liveTask === null) return;
    setToggling(true);
    void (async () => {
      const result = await setTaskEnabled({
        environmentId,
        input: { id: liveTask.id, enabled },
      });
      setToggling(false);
      if (result._tag === "Success") {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: enabled ? gt("Scheduled task enabled") : gt("Scheduled task paused"),
            description: result.value.task.title,
          }),
        );
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: enabled
              ? gt("Could not enable scheduled task")
              : gt("Could not pause scheduled task"),
            description: thrownErrorMessage(error, m) ?? gt("Please try again."),
          }),
        );
      }
    })();
  };

  return (
    <>
      <div
        data-scheduled-task-proposal-card="true"
        data-proposal-status={proposalState.status}
        className={cn("rounded-2xl border border-border/80 bg-card/70 p-4", className)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <CalendarClockIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <Badge variant="secondary" size="sm">
              {isBotRoutine ? <T>Suggested routine</T> : <T>Suggested schedule</T>}
            </Badge>
            <span className="truncate text-xs text-muted-foreground">{cadenceText}</span>
          </div>
          {proposalState.status === "active" ? (
            <Badge variant="success" size="sm">
              <CheckIcon aria-hidden="true" className="size-3" />
              <T>Active</T>
            </Badge>
          ) : proposalState.status === "paused" ? (
            <Badge variant="outline" size="sm">
              <T>Paused</T>
            </Badge>
          ) : null}
        </div>

        <h3
          data-thread-find-text="true"
          className="mt-2.5 text-sm font-medium leading-snug text-foreground"
        >
          {displayTitle}
        </h3>

        {proposal.rationale ? (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{proposal.rationale}</p>
        ) : null}

        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-2xs text-muted-foreground">
          {isBotsFeatureEnabled && proposal.botName ? (
            <span>
              <T>
                Bot: <Var>{proposal.botName}</Var>
              </T>
            </span>
          ) : projectLabel ? (
            <span>
              <T>
                Project: <Var>{projectLabel}</Var>
              </T>
            </span>
          ) : null}
          {liveTask?.silentUnlessSent || (liveTask === null && proposal.silentUnlessSent) ? (
            <span>
              <T>Quiet unless it notifies you</T>
            </span>
          ) : null}
          {liveTask?.enabled && liveTask.nextRunAt ? (
            <span>
              <T>
                Next run{" "}
                <Var>
                  <ScheduledRelativeLabel value={liveTask.nextRunAt} />
                </Var>
              </T>
            </span>
          ) : null}
        </div>

        <div className="mt-3 rounded-lg border border-border/60 bg-background/50 px-3 py-2">
          <p
            data-thread-find-text="true"
            className={cn(
              "whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90",
              canCollapsePrompt && !promptExpanded ? "line-clamp-3" : null,
            )}
          >
            {displayPrompt}
          </p>
          {canCollapsePrompt ? (
            <div className="mt-1.5 -ml-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setPromptExpanded((expanded) => !expanded)}
              >
                {promptExpanded ? (
                  <>
                    <ChevronUpIcon aria-hidden="true" className="size-3.5" />
                    <T>Hide instructions</T>
                  </>
                ) : (
                  <>
                    <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                    <T>Show full instructions</T>
                  </>
                )}
              </Button>
            </div>
          ) : null}
        </div>

        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
          {proposalState.status === "pending" ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={!canOperate || submitting}
                onClick={handleActivate}
              >
                <CheckIcon aria-hidden="true" className="size-3.5" />
                {submitting ? <T>Enabling...</T> : <T>Create & enable</T>}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canOperate || submitting}
                onClick={() => setEditorOpen(true)}
              >
                <PencilIcon aria-hidden="true" className="size-3.5" />
                <T>Edit first</T>
              </Button>
            </div>
          ) : proposalState.status === "active" ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canOperate || toggling}
                onClick={() => handleToggleEnabled(false)}
              >
                <PauseIcon aria-hidden="true" className="size-3.5" />
                {toggling ? <T>Pausing...</T> : <T>Pause</T>}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!canOperate || toggling}
                onClick={() => setEditorOpen(true)}
              >
                <PencilIcon aria-hidden="true" className="size-3.5" />
                <T>Edit</T>
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={!canOperate || toggling}
                onClick={() => handleToggleEnabled(true)}
              >
                <PlayIcon aria-hidden="true" className="size-3.5" />
                {toggling ? <T>Enabling...</T> : <T>Enable</T>}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!canOperate || toggling}
                onClick={() => setEditorOpen(true)}
              >
                <PencilIcon aria-hidden="true" className="size-3.5" />
                <T>Edit</T>
              </Button>
            </div>
          )}

          {!canOperate ? (
            <span className="text-2xs text-muted-foreground">
              <T>Schedule permission required</T>
            </span>
          ) : null}
        </div>
      </div>

      {editorOpen ? (
        <ScheduledTaskEditorDialog
          initialEnvironmentId={environmentId}
          task={liveTask}
          preset={liveTask === null ? scheduledTaskProposalToDraftPreset(proposal) : undefined}
          onClose={() => setEditorOpen(false)}
        />
      ) : null}
    </>
  );
});
