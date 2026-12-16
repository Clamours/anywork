import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createPluginsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    listConnectors: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:plugins:connectors-list",
      tag: WS_METHODS.pluginsConnectorsList,
    }),
    connectorsLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:plugins:connectors:live",
      tag: WS_METHODS.pluginsConnectorsSubscribe,
    }),
    upsertConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-upsert",
      tag: WS_METHODS.pluginsConnectorsUpsert,
    }),
    approveConnectorProposal: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-approve-proposal",
      tag: WS_METHODS.pluginsConnectorsApproveProposal,
    }),
    deleteConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-delete",
      tag: WS_METHODS.pluginsConnectorsDelete,
    }),
    setConnectorEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-set-enabled",
      tag: WS_METHODS.pluginsConnectorsSetEnabled,
    }),
    refreshConnectors: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-refresh",
      tag: WS_METHODS.pluginsConnectorsRefresh,
    }),
    startConnectorOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-oauth-start",
      tag: WS_METHODS.pluginsConnectorsOAuthStart,
    }),
    // Unscheduled: device-flow sign-in waits on the user in a browser and must not block other calls.
    waitConnectorOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-oauth-wait",
      tag: WS_METHODS.pluginsConnectorsOAuthWait,
    }),
    cancelConnectorOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-oauth-cancel",
      tag: WS_METHODS.pluginsConnectorsOAuthCancel,
    }),
    completeConnectorOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-oauth-complete",
      tag: WS_METHODS.pluginsConnectorsOAuthComplete,
    }),
    disconnectConnectorOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-oauth-disconnect",
      tag: WS_METHODS.pluginsConnectorsOAuthDisconnect,
    }),
    discoverLocalConnectors: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-discover-local",
      tag: WS_METHODS.pluginsConnectorsDiscoverLocal,
    }),
    importLocalConnectors: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-import-local",
      tag: WS_METHODS.pluginsConnectorsImportLocal,
    }),
    searchRegistryConnectors: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:connectors-search-registry",
      tag: WS_METHODS.pluginsConnectorsSearchRegistry,
    }),

    listSkills: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:plugins:skills-list",
      tag: WS_METHODS.pluginsSkillsList,
    }),
    getSkill: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:skills-get",
      tag: WS_METHODS.pluginsSkillsGet,
    }),
    upsertSkill: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:skills-upsert",
      tag: WS_METHODS.pluginsSkillsUpsert,
    }),
    deleteSkill: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:skills-delete",
      tag: WS_METHODS.pluginsSkillsDelete,
    }),
    setSkillEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:skills-set-enabled",
      tag: WS_METHODS.pluginsSkillsSetEnabled,
    }),

    listPackages: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:plugins:packages-list",
      tag: WS_METHODS.pluginsPackagesList,
    }),
    importPackage: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:packages-import",
      tag: WS_METHODS.pluginsPackagesImport,
    }),
    setPackageEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:packages-set-enabled",
      tag: WS_METHODS.pluginsPackagesSetEnabled,
    }),
    deletePackage: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:packages-delete",
      tag: WS_METHODS.pluginsPackagesDelete,
    }),
    refreshPackage: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:plugins:packages-refresh",
      tag: WS_METHODS.pluginsPackagesRefresh,
    }),
  };
}
