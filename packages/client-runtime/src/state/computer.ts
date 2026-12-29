import {
  type ComputerAutomationStateSnapshot,
  type ComputerPendingApproval,
  type ComputerRuntimePlatform,
  type EnvironmentId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createComputerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:computer:state",
    tag: WS_METHODS.computerSubscribeState,
    idleTtlMs: 0,
  });
  type StateAtom = ReturnType<typeof state>;
  const idleState = Atom.make(AsyncResult.initial()) as StateAtom;

  return {
    state,
    stateForEnvironment: (environmentId: EnvironmentId | null): StateAtom =>
      environmentId !== null ? state({ environmentId, input: {} }) : idleState,
    runtimeStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:computer:runtime-status",
      tag: WS_METHODS.computerRuntimeStatus,
      staleTimeMs: 5_000,
    }),
    refreshRuntimeStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer:runtime-status-refresh",
      tag: WS_METHODS.computerRuntimeStatus,
    }),
    prepareRuntime: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer:runtime-prepare",
      tag: WS_METHODS.computerRuntimePrepare,
    }),
    emergencyStop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer:emergency-stop",
      tag: WS_METHODS.computerEmergencyStop,
    }),
    resume: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer:resume",
      tag: WS_METHODS.computerResume,
    }),
    respondApproval: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer:respond-approval",
      tag: WS_METHODS.computerRespondApproval,
    }),
    revokeSessionGrants: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer:revoke-session-grants",
      tag: WS_METHODS.computerRevokeSessionGrants,
    }),
  };
}

export function computerApprovalsForThread(
  state: ComputerAutomationStateSnapshot | null | undefined,
  threadId: ThreadId | null | undefined,
): ReadonlyArray<ComputerPendingApproval> {
  if (!state || state.pendingApprovals.length === 0) return [];
  if (!threadId) return state.pendingApprovals;
  return state.pendingApprovals.filter((approval) => approval.threadId === threadId);
}

export function computerSessionGrantsForThread(
  state: ComputerAutomationStateSnapshot | null | undefined,
  threadId: ThreadId | null | undefined,
): ReadonlyArray<string> {
  if (!state || !threadId) return [];
  const entry = state.sessionGrants.find((grant) => grant.threadId === threadId);
  return entry ? entry.appKeys : [];
}

export function totalComputerSessionGrantCount(
  state: ComputerAutomationStateSnapshot | null | undefined,
): number {
  if (!state) return 0;
  let total = 0;
  for (const entry of state.sessionGrants) {
    total += entry.appKeys.length;
  }
  return total;
}

export function parseComputerAppListInput(raw: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const part of raw.split(/[\n,]+/u)) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function formatComputerAppListInput(apps: ReadonlyArray<string>): string {
  return apps.join("\n");
}

export function desktopKillSwitchShortcutLabel(
  platform: ComputerRuntimePlatform | string | null | undefined,
): string {
  return platform === "darwin" ? "⌘⇧Esc" : "Ctrl+Alt+Shift+Esc";
}
