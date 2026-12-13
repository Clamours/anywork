import { useAtomValue } from "@effect/atom-react";
import {
  classifyBotTriage,
  type BotSidebarBadgeTone,
  type BotTriageEntry,
} from "@t3tools/client-runtime/state/bot-triage";
import type {
  BotRecord,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScheduledTask,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { isBotsFeatureEnabled } from "../env";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  allEnvironmentBotsAtom,
  botByPrimaryThreadKeyAtom,
  botsEnvironment,
  botScopeThreadKey,
  type EnvironmentBotEntry,
} from "./botCatalog";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export { botByPrimaryThreadKeyAtom, botsEnvironment, botScopeThreadKey, type EnvironmentBotEntry };

export interface ScopedBotTriageEntry extends BotTriageEntry {
  readonly environmentId: EnvironmentId;
}

export interface AllEnvironmentBotTriage {
  readonly active: ReadonlyArray<ScopedBotTriageEntry>;
  readonly paused: ReadonlyArray<ScopedBotTriageEntry>;
  readonly archived: ReadonlyArray<ScopedBotTriageEntry>;
}

export interface GlobalBotSidebarBadge {
  readonly tone: BotSidebarBadgeTone;
  readonly attentionCount: number;
  readonly runningCount: number;
  readonly unreadCount: number;
}

const EMPTY_BOT_TRIAGE: AllEnvironmentBotTriage = { active: [], paused: [], archived: [] };
const EMPTY_BOT_BY_PRIMARY_THREAD_KEY_ATOM = Atom.make<ReadonlyMap<string, EnvironmentBotEntry>>(
  new Map(),
).pipe(Atom.withLabel("web-bots:by-primary-thread-key:empty"));

const allEnvironmentBotTriageAtom = Atom.make((get): AllEnvironmentBotTriage => {
  if (!isBotsFeatureEnabled) {
    return EMPTY_BOT_TRIAGE;
  }
  const allBots = get(allEnvironmentBotsAtom);
  if (allBots.length === 0) {
    return EMPTY_BOT_TRIAGE;
  }
  const shells = get(environmentThreadShells.threadShellsAtom);
  const botsByEnv = new Map<EnvironmentId, BotRecord[]>();
  for (const { environmentId, bot } of allBots) {
    const list = botsByEnv.get(environmentId);
    if (list) list.push(bot);
    else botsByEnv.set(environmentId, [bot]);
  }
  const shellsByEnv = new Map<EnvironmentId, Map<ThreadId, OrchestrationV2ThreadShell>>();
  for (const shell of shells) {
    let map = shellsByEnv.get(shell.environmentId);
    if (!map) {
      map = new Map();
      shellsByEnv.set(shell.environmentId, map);
    }
    map.set(shell.id, shell.source);
  }

  const needsAttention: ScopedBotTriageEntry[] = [];
  const inProgress: ScopedBotTriageEntry[] = [];
  const unread: ScopedBotTriageEntry[] = [];
  const read: ScopedBotTriageEntry[] = [];
  const paused: ScopedBotTriageEntry[] = [];
  const archived: ScopedBotTriageEntry[] = [];

  for (const [environmentId, bots] of botsByEnv.entries()) {
    const tasksResult = get(
      serverEnvironment.scheduledTasksLive({
        environmentId,
        input: {},
      }),
    );
    const tasks: ReadonlyArray<ScheduledTask> = AsyncResult.isSuccess(tasksResult)
      ? tasksResult.value.tasks
      : [];
    const summary = classifyBotTriage({
      bots,
      threadsById: shellsByEnv.get(environmentId) ?? new Map(),
      tasks,
    });
    for (const entry of summary.needsAttention) needsAttention.push({ ...entry, environmentId });
    for (const entry of summary.inProgress) inProgress.push({ ...entry, environmentId });
    for (const entry of summary.unread) unread.push({ ...entry, environmentId });
    for (const entry of summary.read) read.push({ ...entry, environmentId });
    for (const entry of summary.paused) paused.push({ ...entry, environmentId });
    for (const entry of summary.archived) archived.push({ ...entry, environmentId });
  }

  const byRecency = (left: ScopedBotTriageEntry, right: ScopedBotTriageEntry) =>
    right.lastActivityAtMs !== left.lastActivityAtMs
      ? right.lastActivityAtMs - left.lastActivityAtMs
      : left.bot.name.localeCompare(right.bot.name);

  needsAttention.sort(byRecency);
  inProgress.sort(byRecency);
  unread.sort(byRecency);
  read.sort(byRecency);
  paused.sort(byRecency);
  archived.sort(byRecency);

  return {
    active: [...needsAttention, ...inProgress, ...unread, ...read],
    paused,
    archived,
  };
}).pipe(Atom.withLabel("web-bots:all-triage"));

const globalBotSidebarBadgeAtom = Atom.make((get): GlobalBotSidebarBadge => {
  const triage = get(allEnvironmentBotTriageAtom);
  let attentionCount = 0;
  let runningCount = 0;
  let unreadCount = 0;
  for (const entry of triage.active) {
    if (entry.needsAttention) attentionCount += 1;
    else if (entry.isRunning) runningCount += 1;
    else if (entry.isUnread) unreadCount += 1;
  }
  const tone: BotSidebarBadgeTone =
    attentionCount > 0
      ? "attention"
      : runningCount > 0
        ? "running"
        : unreadCount > 0
          ? "unread"
          : null;
  return { tone, attentionCount, runningCount, unreadCount };
}).pipe(Atom.withLabel("web-bots:sidebar-badge"));

export function refreshEnvironmentBots(environmentId: EnvironmentId): void {
  appAtomRegistry.refresh(
    botsEnvironment.listLive({ environmentId, input: { includeArchived: true } }),
  );
  appAtomRegistry.refresh(
    botsEnvironment.list({ environmentId, input: { includeArchived: true } }),
  );
  appAtomRegistry.refresh(
    botsEnvironment.list({ environmentId, input: { includeArchived: false } }),
  );
}

export function useBotForThread(ref: ScopedThreadRef | null): EnvironmentBotEntry | null {
  const byThreadKey = useAtomValue(
    isBotsFeatureEnabled ? botByPrimaryThreadKeyAtom : EMPTY_BOT_BY_PRIMARY_THREAD_KEY_ATOM,
  );
  if (!isBotsFeatureEnabled || ref === null) return null;
  return byThreadKey.get(botScopeThreadKey(ref.environmentId, ref.threadId)) ?? null;
}

export function useAllEnvironmentBotTriage(): AllEnvironmentBotTriage {
  return useAtomValue(allEnvironmentBotTriageAtom);
}

export function useBotSidebarBadge(): GlobalBotSidebarBadge {
  return useAtomValue(globalBotSidebarBadgeAtom);
}
