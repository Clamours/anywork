import { useAtomValue } from "@effect/atom-react";
import { classifyBotTriage, type BotTriageEntry } from "@t3tools/client-runtime/state/bot-triage";
import { createBotsEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  BotRecord,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { isBotsFeatureEnabled } from "../env";
import { appAtomRegistry } from "./atom-registry";
import { useAllQuietThreadShells } from "./entities";
import { environmentShell } from "./shell";

export const botsEnvironment = createBotsEnvironmentAtoms(connectionAtomRuntime);

export interface MobileEnvironmentBotEntry {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
}

export interface MobileActiveBotItem {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
  readonly triage: BotTriageEntry;
  readonly statusDot: "attention" | "running" | "unread" | "paused" | null;
}

export const allEnvironmentBotsAtom = Atom.make((get): ReadonlyArray<MobileEnvironmentBotEntry> => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return [];
  const entries: MobileEnvironmentBotEntry[] = [];
  for (const [environmentId, entry] of catalog.entries.entries()) {
    if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
    if (get(environmentShell.statusAtom(environmentId)) !== "live") continue;
    const result = get(
      botsEnvironment.listLive({
        environmentId,
        input: { includeArchived: true },
      }),
    );
    if (AsyncResult.isSuccess(result)) {
      for (const bot of result.value.bots) {
        entries.push({ environmentId, bot });
      }
    }
  }
  return entries;
}).pipe(Atom.withLabel("mobile-bots:all-environments"));

export const hiddenBotWorkspaceProjectKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const bots = get(allEnvironmentBotsAtom);
  const hidden = new Set<string>();
  for (const { environmentId, bot } of bots) {
    if (bot.managedWorkspaceProjectId !== null) {
      hidden.add(projectKey({ environmentId, projectId: bot.managedWorkspaceProjectId }));
    }
  }
  return hidden;
}).pipe(Atom.withLabel("mobile-bots:hidden-workspace-project-keys"));

export const botPrimaryThreadKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const bots = get(allEnvironmentBotsAtom);
  const keys = new Set<string>();
  for (const { environmentId, bot } of bots) {
    if (bot.primaryThreadId !== null) {
      keys.add(threadKey({ environmentId, threadId: bot.primaryThreadId }));
    }
  }
  return keys;
}).pipe(Atom.withLabel("mobile-bots:primary-thread-keys"));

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
