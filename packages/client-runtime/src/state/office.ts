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
    runtimeStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:office:runtime-status",
      tag: WS_METHODS.officeRuntimeStatus,
      staleTimeMs: 5_000,
    }),
    prepareRuntime: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:office:runtime-prepare",
      tag: WS_METHODS.officeRuntimePrepare,
    }),
    installSkills: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:office:runtime-install-skills",
      tag: WS_METHODS.officeRuntimeInstallSkills,
    }),
    removeSkills: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:office:runtime-remove-skills",
      tag: WS_METHODS.officeRuntimeRemoveSkills,
    }),
    setupSandbox: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:office:runtime-setup-sandbox",
      tag: WS_METHODS.officeRuntimeSetupSandbox,
    }),
    listSystemFonts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:office:list-system-fonts",
      tag: WS_METHODS.officeListSystemFonts,
      staleTimeMs: 5 * 60_000,
    }),
  };
}
