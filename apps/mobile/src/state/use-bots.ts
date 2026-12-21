import { useAtomValue } from "@effect/atom-react";
import { classifyBotTriage, type BotTriageEntry } from "@t3tools/client-runtime/state/bot-triage";
import type {
  BotRecord,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { isBotsFeatureEnabled } from "../env";
import {
  allEnvironmentBotsAtom,
  type MobileActiveBotItem,
  type MobileEnvironmentBotEntry,
} from "./bots";
import { useAllQuietThreadShells } from "./entities";

const EMPTY_MOBILE_BOTS_ATOM = Atom.make<ReadonlyArray<MobileEnvironmentBotEntry>>([]).pipe(
  Atom.withLabel("mobile-bots:empty"),
);

export function useBotForThread(
  threadRef: ScopedThreadRef | null | undefined,
): MobileEnvironmentBotEntry | null {
  const bots = useAtomValue(isBotsFeatureEnabled ? allEnvironmentBotsAtom : EMPTY_MOBILE_BOTS_ATOM);
  if (!isBotsFeatureEnabled || threadRef == null) return null;
  for (const entry of bots) {
    if (
      entry.environmentId === threadRef.environmentId &&
      entry.bot.primaryThreadId === threadRef.threadId
    ) {
      return entry;
    }
  }
  return null;
}

function statusDotForTriage(entry: BotTriageEntry): MobileActiveBotItem["statusDot"] {
  if (entry.bot.status === "paused" || entry.bot.status === "archived") return "paused";
  if (entry.needsAttention) return "attention";
  if (entry.isRunning) return "running";
  if (entry.isUnread) return "unread";
  return null;
}

function triagePriority(item: MobileActiveBotItem): number {
  if (item.triage.needsAttention) return 0;
  if (item.triage.isRunning) return 1;
  if (item.triage.isUnread) return 2;
  if (item.bot.status === "paused") return 4;
  return 3;
}

export function useMobileActiveBots(environmentId?: EnvironmentId | null): {
  readonly bots: ReadonlyArray<MobileActiveBotItem>;
  readonly badgeTone: "attention" | "running" | "unread" | null;
} {
  const allEntries = useAtomValue(
    isBotsFeatureEnabled ? allEnvironmentBotsAtom : EMPTY_MOBILE_BOTS_ATOM,
  );
  const allThreads = useAllQuietThreadShells();

  if (!isBotsFeatureEnabled) {
    return { bots: [], badgeTone: null };
  }

  const scopedEntries = allEntries.filter(
    (entry) =>
      entry.bot.status !== "archived" &&
      (environmentId == null || entry.environmentId === environmentId),
  );
  if (scopedEntries.length === 0) {
    return { bots: [], badgeTone: null };
  }

  const threadsByEnv = new Map<EnvironmentId, Map<ThreadId, OrchestrationV2ThreadShell>>();
  for (const shell of allThreads) {
    let map = threadsByEnv.get(shell.environmentId);
    if (!map) {
      map = new Map();
      threadsByEnv.set(shell.environmentId, map);
    }
    map.set(shell.id, shell.source);
  }

  const byEnv = new Map<EnvironmentId, BotRecord[]>();
  for (const entry of scopedEntries) {
    let list = byEnv.get(entry.environmentId);
    if (!list) {
      list = [];
      byEnv.set(entry.environmentId, list);
    }
    list.push(entry.bot);
  }

  const items: MobileActiveBotItem[] = [];
  for (const [envId, envBots] of byEnv) {
    const result = classifyBotTriage({
      bots: envBots,
      threadsById: threadsByEnv.get(envId) ?? new Map(),
      tasks: [],
    });
    for (const triage of [
      ...result.needsAttention,
      ...result.inProgress,
      ...result.unread,
      ...result.read,
      ...result.paused,
    ]) {
      items.push({
        environmentId: envId,
        bot: triage.bot,
        triage,
        statusDot: statusDotForTriage(triage),
      });
    }
  }

  items.sort((left, right) => {
    const prioDiff = triagePriority(left) - triagePriority(right);
    if (prioDiff !== 0) return prioDiff;
    const leftTs = Date.parse(left.bot.updatedAt) || 0;
    const rightTs = Date.parse(right.bot.updatedAt) || 0;
    if (leftTs !== rightTs) return rightTs - leftTs;
    return left.bot.name.localeCompare(right.bot.name, undefined, { sensitivity: "base" });
  });

  const badgeTone = items.some((item) => item.triage.needsAttention)
    ? "attention"
    : items.some((item) => item.triage.isRunning)
      ? "running"
      : items.some((item) => item.triage.isUnread)
        ? "unread"
        : null;

  return { bots: items, badgeTone };
}
