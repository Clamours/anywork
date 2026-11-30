import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createOfficeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    hosts: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:office:hosts",
      tag: WS_METHODS.officeAutomationSubscribeHosts,
      idleTtlMs: 0,
    }),
    listHosts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:office:list-hosts",
      tag: WS_METHODS.officeAutomationListHosts,
      staleTimeMs: 3_000,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:office:save",
      tag: WS_METHODS.officeAutomationSave,
    }),
  };
}
