import { createBotsEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { BotRecord, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const botsEnvironment = createBotsEnvironmentAtoms(connectionAtomRuntime);

export interface EnvironmentBotEntry {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
}

export function botScopeThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return threadKey({ environmentId, threadId });
}

/** All bots (including archived) across live connected environments via push subscription. */
export const allEnvironmentBotsAtom = Atom.make((get): ReadonlyArray<EnvironmentBotEntry> => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return [];
  const entries: EnvironmentBotEntry[] = [];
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
}).pipe(Atom.withLabel("web-bots:all-environments"));

/** Private auto-provisioned Bot workspace project keys (`projectKey`) hidden from Projects UI. */
export const hiddenBotWorkspaceProjectKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const bots = get(allEnvironmentBotsAtom);
  const hidden = new Set<string>();
  for (const { environmentId, bot } of bots) {
    if (bot.managedWorkspaceProjectId !== null) {
      hidden.add(projectKey({ environmentId, projectId: bot.managedWorkspaceProjectId }));
    }
  }
  return hidden;
}).pipe(Atom.withLabel("web-bots:hidden-workspace-project-keys"));

/** Primary DM thread keys (`threadKey`) owned by Bots (fallback for pre-ownership servers). */
export const botPrimaryThreadKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const bots = get(allEnvironmentBotsAtom);
  const keys = new Set<string>();
  for (const { environmentId, bot } of bots) {
    if (bot.primaryThreadId !== null) {
      keys.add(botScopeThreadKey(environmentId, bot.primaryThreadId));
    }
  }
  return keys;
}).pipe(Atom.withLabel("web-bots:primary-thread-keys"));

export const botByPrimaryThreadKeyAtom = Atom.make(
  (get): ReadonlyMap<string, EnvironmentBotEntry> => {
    const bots = get(allEnvironmentBotsAtom);
    const map = new Map<string, EnvironmentBotEntry>();
    for (const entry of bots) {
      if (entry.bot.primaryThreadId !== null) {
        map.set(botScopeThreadKey(entry.environmentId, entry.bot.primaryThreadId), entry);
      }
    }
    return map;
  },
).pipe(Atom.withLabel("web-bots:by-primary-thread-key"));
