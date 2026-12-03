import { useAtomValue } from "@effect/atom-react";
import { createBotsEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { BotRecord, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { environmentShell } from "./shell";

export const botsEnvironment = createBotsEnvironmentAtoms(connectionAtomRuntime);

export interface MobileEnvironmentBotEntry {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
}

const allEnvironmentBotsAtom = Atom.make((get): ReadonlyArray<MobileEnvironmentBotEntry> => {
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

export function useBotForThread(
  threadRef: ScopedThreadRef | null | undefined,
): MobileEnvironmentBotEntry | null {
  const bots = useAtomValue(allEnvironmentBotsAtom);
  if (threadRef == null) return null;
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
