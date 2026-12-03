import { useAtomValue } from "@effect/atom-react";
import type { BotRecord, EnvironmentId, ScheduledTask } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  BrainIcon,
  CalendarClockIcon,
  FileTextIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { botsEnvironment } from "../../state/bots";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  ScheduledTaskEditorDialog,
  type ScheduledTaskDraftPreset,
} from "../settings/ScheduledTasksSettings";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BotAvatar } from "./BotAvatar";
import { BotInspectorCapabilitiesTab } from "./bots/BotInspectorCapabilitiesTab";
import { BotInspectorMemoryTab } from "./bots/BotInspectorMemoryTab";
import { BotInspectorProfileTab } from "./bots/BotInspectorProfileTab";
import { BotInspectorRoutinesTab } from "./bots/BotInspectorRoutinesTab";
import { formatBotFailure, type BotsDetailTab } from "./bots/botInspectorShared";

export { formatBotFailure, type BotsDetailTab };

export function BotInspectorDrawer(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
  readonly tab: BotsDetailTab;
  readonly onTabChange: (tab: BotsDetailTab) => void;
  readonly onClose: () => void;
  readonly onBotMutated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  const detailQuery = useEnvironmentQuery(
    botsEnvironment.get({ environmentId: props.environmentId, input: { id: props.bot.id } }),
    messages,
  );
  const watchesQuery = useEnvironmentQuery(
    botsEnvironment.listWatches({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
    messages,
  );
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
    messages,
  );

  // When the server pushes an updated Bot record via bots.subscribe (e.g. after bot_soul_update,
  // bot_memory_update, or t3_thread_watch), refresh the open inspector queries automatically.
  const refreshDetail = detailQuery.refresh;
  const refreshWatches = watchesQuery.refresh;
  const lastObservedUpdateRef = useRef<string>(`${props.bot.id}:${props.bot.updatedAt}`);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-fetches server-side Bot detail and watches when bots.subscribe pushes a newer revision
  useEffect(() => {
    const key = `${props.bot.id}:${props.bot.updatedAt}`;
    if (lastObservedUpdateRef.current === key) return;
    lastObservedUpdateRef.current = key;
    refreshDetail();
    refreshWatches();
  }, [props.bot.id, props.bot.updatedAt, refreshDetail, refreshWatches]);

  const canManageBot =
    useAtomValue(botsEnvironment.upsert.permissionAtom(props.environmentId)) === true;
  const canWriteMemory =
    useAtomValue(botsEnvironment.writeMemory.permissionAtom(props.environmentId)) === true;
  const canCancelWatch =
    useAtomValue(botsEnvironment.cancelWatch.permissionAtom(props.environmentId)) === true;
  const canOperateTasks =
    useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(props.environmentId)) ===
    true;

  const [routineEditor, setRoutineEditor] = useState<{
    readonly task: ScheduledTask | null;
    readonly preset?: ScheduledTaskDraftPreset;
  } | null>(null);

  const detail = detailQuery.data;
  const activeBot = detail?.bot ?? props.bot;
  const watches = watchesQuery.data?.watches ?? [];
  const linkedTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.botId === activeBot.id);
  const totalMemoryCount = detail
    ? detail.memoryCounts.profile +
      detail.memoryCounts.log +
      detail.memoryCounts.userOwn +
      detail.memoryCounts.userOtherBots
    : 0;

  return (
    <aside
      aria-label={gt("Bot inspector")}
      className="flex h-full w-full flex-col border-l border-border/60 bg-background"
    >
      {routineEditor !== null ? (
        <ScheduledTaskEditorDialog
          initialEnvironmentId={props.environmentId}
          task={routineEditor.task}
          preset={routineEditor.preset}
          onClose={() => {
            setRoutineEditor(null);
            tasksQuery.refresh();
          }}
        />
      ) : null}

      <div className="flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <BotAvatar avatar={activeBot.avatar} size="xs" />
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">{activeBot.name}</div>
            <div className="truncate font-mono text-2xs text-muted-foreground">
              @{activeBot.slug}
            </div>
          </div>
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt("Close inspector")}
          onClick={props.onClose}
        >
          <XIcon className="size-3.5" aria-hidden />
        </Button>
      </div>

      <div className="shrink-0 border-b border-border/50 px-3 py-2">
        <ToggleGroup
          value={[props.tab]}
          onValueChange={(values) => {
            const next = values[0];
            if (
              next === "activity" ||
              next === "memory" ||
              next === "profile" ||
              next === "capabilities"
            ) {
              props.onTabChange(next);
            }
          }}
        >
          <Toggle value="activity">
            <CalendarClockIcon className="size-3" aria-hidden />
            <T>Routines</T>
            {linkedTasks.length + watches.length > 0 ? (
              <span className="text-2xs opacity-70">{linkedTasks.length + watches.length}</span>
            ) : null}
          </Toggle>
          <Toggle value="memory">
            <BrainIcon className="size-3" aria-hidden />
            <T context="bot persistent memory tab">Memory</T>
            {totalMemoryCount > 0 ? (
              <span className="text-2xs opacity-70">{totalMemoryCount}</span>
            ) : null}
          </Toggle>
          <Toggle value="profile">
            <FileTextIcon className="size-3" aria-hidden />
            <T>SOUL</T>
          </Toggle>
          <Toggle value="capabilities">
            <SlidersHorizontalIcon className="size-3" aria-hidden />
            <T>Access</T>
          </Toggle>
        </ToggleGroup>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 py-4">
        {props.tab === "activity" ? (
          <BotInspectorRoutinesTab
            environmentId={props.environmentId}
            bot={activeBot}
            tasks={linkedTasks}
            timeZone={tasksQuery.data?.timeZone ?? null}
            watches={watches}
            canOperateTasks={canOperateTasks}
            canCancelWatch={canCancelWatch}
            onWatchesMutated={() => watchesQuery.refresh()}
            onOpenCreateRoutine={() =>
              setRoutineEditor({
                task: null,
                preset: {
                  botId: activeBot.id,
                  ...(activeBot.homeProjectId ? { projectId: activeBot.homeProjectId } : {}),
                  ...(activeBot.modelSelection ? { modelSelection: activeBot.modelSelection } : {}),
                  threadMode: "new_thread" as const,
                  silentUnlessSent: true,
                },
              })
            }
            onEditRoutine={(task) => setRoutineEditor({ task })}
          />
        ) : props.tab === "memory" ? (
          <BotInspectorMemoryTab
            key={activeBot.id}
            environmentId={props.environmentId}
            bot={activeBot}
            canWriteMemory={canWriteMemory}
            onMemoryMutated={() => detailQuery.refresh()}
          />
        ) : detail === null ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            <T>Loading bot details…</T>
          </div>
        ) : props.tab === "profile" ? (
          <BotInspectorProfileTab
            key={`${detail.bot.id}:${detail.bot.updatedAt}:${detail.soulUpdatedAt ?? ""}`}
            environmentId={props.environmentId}
            detail={detail}
            canEdit={canManageBot}
            onSaved={() => {
              detailQuery.refresh();
              props.onBotMutated();
            }}
          />
        ) : (
          <BotInspectorCapabilitiesTab
            key={`${detail.bot.id}:${detail.bot.updatedAt}:cap`}
            environmentId={props.environmentId}
            detail={detail}
            canEdit={canManageBot}
            onSaved={() => {
              detailQuery.refresh();
              props.onBotMutated();
            }}
          />
        )}
      </div>
    </aside>
  );
}
