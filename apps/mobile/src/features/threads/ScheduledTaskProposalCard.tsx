import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  clampManagedRuntimeMode,
  type EnvironmentId,
  type ScheduledTaskProposal,
  type ScheduledTaskSchedule,
} from "@t3tools/contracts";
import {
  scheduledTaskIdForProposal,
  scheduledTaskProposalToUpsertInput,
} from "@t3tools/shared/scheduledTaskProposal";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { isBotsFeatureEnabled } from "../../env";
import { m, type MessageResolver } from "../../i18n/messages";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatScheduledTaskInterval } from "../settings/scheduledTaskPresentation";

function formatWeekdayShort(day: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 7 + day)),
  );
}

function describeProposalSchedule(
  schedule: ScheduledTaskSchedule,
  timeZone: string | undefined,
  nextRunAt: string | null | undefined,
  resolve: MessageResolver,
  locale: string,
): string {
  if (schedule.type === "webhook") return resolve(msg("On webhook"));
  if (schedule.type === "once") {
    const date = new Date(schedule.runAt);
    const formattedDate = date.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const formattedTime = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return resolve(msg("Once, {date} at {time}", { date: formattedDate, time: formattedTime }));
  }
  if (schedule.type === "interval") {
    return formatScheduledTaskInterval(schedule.everyMs, resolve);
  }
  const weekdays = schedule.weekdays ?? [];
  const zone = scheduleTimeZoneLabel(timeZone, nextRunAt);
  const time = schedule.timeOfDay;
  if (weekdays.length === 0) {
    return zone === undefined
      ? resolve(msg("Daily at {time}", { time }))
      : resolve(msg("Daily at {time} {zone}", { time, zone }));
  }
  if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) {
    return zone === undefined
      ? resolve(msg("Weekdays at {time}", { time }))
      : resolve(msg("Weekdays at {time} {zone}", { time, zone }));
  }
  const days = weekdays
    .map((day) => (day >= 0 && day <= 6 ? formatWeekdayShort(day, locale) : ""))
    .filter((label) => label.length > 0)
    .join(", ");
  return zone === undefined
    ? resolve(msg("{days} at {time}", { days, time }))
    : resolve(msg("{days} at {time} {zone}", { days, time, zone }));
}

export function ScheduledTaskProposalCard(props: {
  readonly environmentId: EnvironmentId;
  readonly proposal: ScheduledTaskProposal;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const navigation = useNavigation<{
    readonly navigate: (route: "SettingsScheduledTasks") => void;
  }>();
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
  );
  const canOperate =
    useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(props.environmentId)) ===
    true;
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
  const [expanded, setExpanded] = useState(false);

  const targetId = scheduledTaskIdForProposal(props.proposal.proposalId);
  const liveTask = tasksQuery.data?.tasks.find((candidate) => candidate.id === targetId) ?? null;
  const status: "pending" | "active" | "paused" =
    liveTask === null ? "pending" : liveTask.enabled ? "active" : "paused";

  const displayTitle = liveTask?.title ?? props.proposal.title;
  const displayPrompt = liveTask?.prompt ?? props.proposal.prompt;
  const displaySchedule = liveTask?.schedule ?? props.proposal.schedule;
  const cadenceLabel = describeProposalSchedule(
    displaySchedule,
    tasksQuery.data?.timeZone,
    liveTask?.nextRunAt,
    messages,
    locale,
  );
  const isBotRoutine = isBotsFeatureEnabled && (liveTask?.botId ?? props.proposal.botId) != null;
  const canCollapsePrompt = displayPrompt.length > 160 || displayPrompt.split("\n").length > 3;

  const activate = async () => {
    if (!canOperate || submitting) return;
    setSubmitting(true);
    const baseInput = scheduledTaskProposalToUpsertInput(props.proposal, {
      enabled: true,
      creationSource: "mobile",
    });
    const input = {
      ...baseInput,
      runtimeMode:
        clampManagedRuntimeMode(serverConfig?.managedPolicy, baseInput.runtimeMode) ??
        baseInput.runtimeMode,
    };
    const result = await upsertTask({ environmentId: props.environmentId, input });
    setSubmitting(false);
    if (result._tag === "Success") {
      Dialog.alert(gt("Scheduled task enabled"), result.value.task.title);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt("Could not enable scheduled task"),
        errorDisplayMessage(error, m) ?? String(error),
      );
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    if (!canOperate || toggling || liveTask === null) return;
    setToggling(true);
    const result = await setTaskEnabled({
      environmentId: props.environmentId,
      input: { id: liveTask.id, enabled },
    });
    setToggling(false);
    if (result._tag === "Success") {
      Dialog.alert(
        enabled ? gt("Scheduled task enabled") : gt("Scheduled task paused"),
        result.value.task.title,
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        enabled ? gt("Could not enable scheduled task") : gt("Could not pause scheduled task"),
        errorDisplayMessage(error, m) ?? String(error),
      );
    }
  };

  return (
    <View className="mb-3 gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-1 flex-row flex-wrap items-center gap-2">
          <View className="rounded-full bg-secondary px-2.5 py-0.5">
            <Text className="font-t3-medium text-xs text-secondary-foreground">
              {isBotRoutine ? <T>Suggested routine</T> : <T>Suggested schedule</T>}
            </Text>
          </View>
          <Text className="text-xs text-foreground-muted">{cadenceLabel}</Text>
        </View>
        {status === "active" ? (
          <View className="rounded-full bg-success/15 px-2.5 py-0.5">
            <Text className="font-t3-medium text-xs text-success">
              <T>Active</T>
            </Text>
          </View>
        ) : status === "paused" ? (
          <View className="rounded-full border border-border px-2.5 py-0.5">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              <T>Paused</T>
            </Text>
          </View>
        ) : null}
      </View>

      <Text accessibilityRole="header" className="font-t3-bold text-base text-foreground">
        {displayTitle}
      </Text>

      {props.proposal.rationale ? (
        <Text className="text-sm leading-5 text-foreground-muted">{props.proposal.rationale}</Text>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        {isBotsFeatureEnabled && props.proposal.botName ? (
          <Text className="text-xs text-foreground-muted">
            <T>
              Bot: <Var>{props.proposal.botName}</Var>
            </T>
          </Text>
        ) : props.proposal.projectName ? (
          <Text className="text-xs text-foreground-muted">
            <T>
              Project: <Var>{props.proposal.projectName}</Var>
            </T>
          </Text>
        ) : null}
        {liveTask?.silentUnlessSent || (liveTask === null && props.proposal.silentUnlessSent) ? (
          <Text className="text-xs text-foreground-muted">
            <T>Quiet unless it notifies you</T>
          </Text>
        ) : null}
      </View>

      <View className="rounded-xl border border-border bg-card px-3 py-2.5">
        <Text
          numberOfLines={canCollapsePrompt && !expanded ? 3 : undefined}
          className="text-sm leading-5 text-foreground"
        >
          {displayPrompt}
        </Text>
        {canCollapsePrompt ? (
          <Pressable
            accessibilityRole="button"
            className="mt-1.5 self-start py-0.5"
            onPress={() => setExpanded((current) => !current)}
          >
            <Text className="font-t3-medium text-xs text-primary-text">
              {expanded ? gt("Hide instructions") : gt("Show full instructions")}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
        {status === "pending" ? (
          <Button
            label={submitting ? gt("Enabling...") : gt("Create & enable")}
            tone="primary"
            size="compact"
            disabled={!canOperate || submitting}
            loading={submitting}
            onPress={() => void activate()}
          />
        ) : status === "active" ? (
          <>
            <Button
              label={toggling ? gt("Pausing...") : gt("Pause")}
              tone="secondary"
              size="compact"
              disabled={!canOperate || toggling}
              loading={toggling}
              onPress={() => void toggleEnabled(false)}
            />
            <Button
              label={gt("Manage")}
              tone="text"
              size="compact"
              onPress={() => navigation.navigate("SettingsScheduledTasks")}
            />
          </>
        ) : (
          <>
            <Button
              label={toggling ? gt("Enabling...") : gt("Enable")}
              tone="primary"
              size="compact"
              disabled={!canOperate || toggling}
              loading={toggling}
              onPress={() => void toggleEnabled(true)}
            />
            <Button
              label={gt("Manage")}
              tone="text"
              size="compact"
              onPress={() => navigation.navigate("SettingsScheduledTasks")}
            />
          </>
        )}
      </View>

      {!canOperate ? (
        <Text className="text-xs text-foreground-muted">
          <T>Schedule permission required</T>
        </Text>
      ) : null}
    </View>
  );
}
