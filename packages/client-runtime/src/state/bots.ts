import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createBotsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:list",
      tag: WS_METHODS.botsList,
    }),
    listLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:bots:live",
      tag: WS_METHODS.botsSubscribe,
    }),
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:get",
      tag: WS_METHODS.botsGet,
    }),
    upsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:upsert",
      tag: WS_METHODS.botsUpsert,
    }),
    setStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:set-status",
      tag: WS_METHODS.botsSetStatus,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:delete",
      tag: WS_METHODS.botsDelete,
    }),
    openPrimaryThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:open-primary-thread",
      tag: WS_METHODS.botsOpenPrimaryThread,
    }),
    markRead: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:mark-read",
      tag: WS_METHODS.botsMarkRead,
    }),
    listMemory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:memory-list",
      tag: WS_METHODS.botsMemoryList,
    }),
    writeMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:memory-write",
      tag: WS_METHODS.botsMemoryWrite,
    }),
    deleteMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:memory-delete",
      tag: WS_METHODS.botsMemoryDelete,
    }),
    listWatches: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:watches-list",
      tag: WS_METHODS.botsWatchesList,
    }),
    cancelWatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:watches-cancel",
      tag: WS_METHODS.botsWatchesCancel,
    }),
    listChannels: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:channels-list",
      tag: WS_METHODS.botsChannelsList,
    }),
    upsertChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:channels-upsert",
      tag: WS_METHODS.botsChannelsUpsert,
    }),
    deleteChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:channels-delete",
      tag: WS_METHODS.botsChannelsDelete,
    }),
    testChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:channels-test",
      tag: WS_METHODS.botsChannelsTest,
    }),
  };
}
