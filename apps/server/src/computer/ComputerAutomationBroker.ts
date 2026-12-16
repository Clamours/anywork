import {
  COMPUTER_APPROVAL_TIMEOUT_MS,
  COMPUTER_SNAPSHOT_MAX_TEXT_CHARS,
  type ComputerActInput,
  type ComputerActResult,
  type ComputerAppIdentityKey,
  type ComputerAppInput,
  type ComputerAppResult,
  ComputerApprovalId,
  ComputerAutomationApprovalError,
  ComputerAutomationDisabledError,
  ComputerAutomationDriverError,
  type ComputerAutomationError,
  ComputerAutomationInvalidInputError,
  ComputerAutomationLeaseConflictError,
  ComputerAutomationPolicyError,
  type ComputerAutomationStateSnapshot,
  type ComputerDeliveryMode,
  type ComputerEmergencyStopInput,
  type ComputerListWindowsInput,
  type ComputerListWindowsResult,
  type ComputerPendingApproval,
  type ComputerReleaseResult,
  type ComputerRespondApprovalInput,
  type ComputerRevokeSessionGrantsInput,
  type ComputerRuntimeStatus,
  type ComputerRuntimeStatusInput,
  type ComputerSnapshotInput,
  type ComputerSnapshotResult,
  type ComputerStatusToolResult,
  type ComputerWaitInput,
  type ComputerWaitResult,
  type ComputerWindowInfo,
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ComputerRuntimeService from "./ComputerRuntimeService.ts";
import * as CuaDriverAdapter from "./CuaDriverAdapter.ts";
import {
  evaluateAppPolicy,
  isProtectedSensitiveApp,
  normalizeAppIdentityKey,
} from "./sensitiveApps.ts";

const LEASE_IDLE_EXPIRY_MS = 5 * 60_000;
const WAIT_POLL_INTERVAL = Duration.millis(250);

export interface ComputerCallerContext {
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly projectId?: ProjectId | undefined;
}

interface ActiveLeaseRecord {
  readonly threadId: ThreadId;
  readonly appName: string | null;
  readonly appKey: ComputerAppIdentityKey | null;
  readonly acquiredAtMs: number;
  readonly lastActionAtMs: number;
}

interface PendingApprovalRecord {
  readonly view: ComputerPendingApproval;
  readonly deferred: Deferred.Deferred<
    "allow_once" | "allow_app_for_session",
    ComputerAutomationApprovalError
  >;
}

interface BrokerState {
  readonly paused: boolean;
  readonly pauseReason: string | null;
  readonly activeLease: ActiveLeaseRecord | null;
  readonly pendingApprovals: ReadonlyMap<ComputerApprovalId, PendingApprovalRecord>;
  readonly sessionAppGrants: ReadonlyMap<ThreadId, ReadonlySet<ComputerAppIdentityKey>>;
  readonly subscribers: ReadonlySet<Queue.Queue<ComputerAutomationStateSnapshot, Cause.Done>>;
}

export class ComputerAutomationBroker extends Context.Service<
  ComputerAutomationBroker,
  {
    readonly getStateSnapshot: Effect.Effect<ComputerAutomationStateSnapshot>;
    readonly subscribeState: Effect.Effect<Stream.Stream<ComputerAutomationStateSnapshot>>;
    readonly getRuntimeStatus: (
      input?: ComputerRuntimeStatusInput,
    ) => Effect.Effect<ComputerRuntimeStatus, ComputerAutomationError>;
    readonly emergencyStop: (
      input?: ComputerEmergencyStopInput,
    ) => Effect.Effect<ComputerAutomationStateSnapshot>;
    readonly resume: Effect.Effect<ComputerAutomationStateSnapshot>;
    readonly respondApproval: (
      input: ComputerRespondApprovalInput,
    ) => Effect.Effect<ComputerAutomationStateSnapshot, ComputerAutomationApprovalError>;
    readonly revokeSessionGrants: (
      input?: ComputerRevokeSessionGrantsInput,
    ) => Effect.Effect<ComputerAutomationStateSnapshot>;
    readonly releaseLease: (
      threadId: ThreadId,
      options?: { readonly revokeSessionGrants?: boolean | undefined },
    ) => Effect.Effect<ComputerReleaseResult>;
    readonly releaseThreadResources: (threadId: ThreadId) => Effect.Effect<void>;
    readonly status: (
      caller: ComputerCallerContext,
      options?: { readonly refresh?: boolean | undefined },
    ) => Effect.Effect<ComputerStatusToolResult, ComputerAutomationError>;
    readonly listWindows: (
      caller: ComputerCallerContext,
      input: ComputerListWindowsInput,
    ) => Effect.Effect<ComputerListWindowsResult, ComputerAutomationError>;
    readonly snapshot: (
      caller: ComputerCallerContext,
      input: ComputerSnapshotInput,
    ) => Effect.Effect<ComputerSnapshotResult, ComputerAutomationError>;
    readonly act: (
      caller: ComputerCallerContext,
      input: ComputerActInput,
    ) => Effect.Effect<ComputerActResult, ComputerAutomationError>;
    readonly wait: (
      caller: ComputerCallerContext,
      input: ComputerWaitInput,
    ) => Effect.Effect<ComputerWaitResult, ComputerAutomationError>;
    readonly manageApp: (
      caller: ComputerCallerContext,
      input: ComputerAppInput,
    ) => Effect.Effect<ComputerAppResult, ComputerAutomationError>;
  }
>()("t3/computer/ComputerAutomationBroker") {}

function toIsoDateTime(ms: number): IsoDateTime {
  return IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));
}

function expireLeaseIfStale(
  lease: ActiveLeaseRecord | null,
  nowMs: number,
): ActiveLeaseRecord | null {
  if (lease === null) return null;
  return nowMs - lease.lastActionAtMs > LEASE_IDLE_EXPIRY_MS ? null : lease;
}

function validateActInput(
  input: ComputerActInput,
): Effect.Effect<void, ComputerAutomationInvalidInputError> {
  if (input.action === "type") {
    const hasText = input.text !== undefined;
    const hasSecretRef = input.secretRef !== undefined;
    if (hasText === hasSecretRef) {
      return Effect.fail(
        new ComputerAutomationInvalidInputError({
          detail: "Provide exactly one of `text` or `secretRef` for action='type'.",
        }),
      );
    }
    return Effect.void;
  }
  if (input.secretRef !== undefined) {
    return Effect.fail(
      new ComputerAutomationInvalidInputError({
        detail: "`secretRef` is only supported for action='type'.",
      }),
    );
  }
  if (input.action === "press" && !input.key) {
    return Effect.fail(
      new ComputerAutomationInvalidInputError({
        detail: "`key` is required for action='press'.",
      }),
    );
  }
  if (input.action === "hotkey" && (!input.keys || input.keys.length === 0)) {
    return Effect.fail(
      new ComputerAutomationInvalidInputError({
        detail: "Non-empty `keys` array is required for action='hotkey'.",
      }),
    );
  }
  if (
    input.action === "drag" &&
    (input.x === undefined ||
      input.y === undefined ||
      input.toX === undefined ||
      input.toY === undefined)
  ) {
    return Effect.fail(
      new ComputerAutomationInvalidInputError({
        detail: "`x`, `y`, `toX`, and `toY` are required for action='drag'.",
      }),
    );
  }
  if (
    (input.action === "click" ||
      input.action === "double_click" ||
      input.action === "right_click" ||
      input.action === "move") &&
    !input.elementToken &&
    (input.x === undefined || input.y === undefined)
  ) {
    return Effect.fail(
      new ComputerAutomationInvalidInputError({
        detail: `Provide either \`elementToken\` or both \`x\` and \`y\` for action='${input.action}'.`,
      }),
    );
  }
  if (input.action === "scroll" && input.deltaX === undefined && input.deltaY === undefined) {
    return Effect.fail(
      new ComputerAutomationInvalidInputError({
        detail: "Provide `deltaX` or `deltaY` for action='scroll'.",
      }),
    );
  }
  return Effect.void;
}

function summarizePendingAct(input: ComputerActInput, appName: string): string {
  if (input.action === "type") {
    return input.secretRef !== undefined
      ? `Type a secret into ${appName}`
      : `Type text (${(input.text ?? "").length} chars) into ${appName}`;
  }
  if (input.action === "hotkey") {
    return `Send hotkey ${(input.keys ?? []).join("+")} to ${appName}`;
  }
  if (input.action === "press") {
    return `Press ${input.key ?? "key"} in ${appName}`;
  }
  return `Perform ${input.action.replace("_", " ")} in ${appName}`;
}

function boundAccessibilityTree(raw: string): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (raw.length <= COMPUTER_SNAPSHOT_MAX_TEXT_CHARS) {
    return { text: raw, truncated: false };
  }
  return {
    text: `${raw.slice(0, COMPUTER_SNAPSHOT_MAX_TEXT_CHARS)}\n... [truncated]`,
    truncated: true,
  };
}

const make = Effect.fn("ComputerAutomationBroker.make")(function* () {
  const runtime = yield* ComputerRuntimeService.ComputerRuntimeService;
  const driver = yield* CuaDriverAdapter.CuaDriverAdapter;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const random = yield* SecureRandom.SecureRandom;
  const secretRequestsOption = yield* Effect.serviceOption(SecretRequests.SecretRequests);

  const stateRef = yield* SynchronizedRef.make<BrokerState>({
    paused: false,
    pauseReason: null,
    activeLease: null,
    pendingApprovals: new Map(),
    sessionAppGrants: new Map(),
    subscribers: new Set(),
  });

  const readSettingsSafe = serverSettings.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
  );

  const buildSnapshotFromState = Effect.fn("ComputerAutomationBroker.buildSnapshotFromState")(
    function* (current: BrokerState): Effect.fn.Return<ComputerAutomationStateSnapshot> {
      const nowMs = yield* Clock.currentTimeMillis;
      const settings = yield* readSettingsSafe;
      const managedDeniedBy = ManagedPolicy.deniedBy(managedPolicy, "computerUse") ?? null;
      const runtimeStatus = yield* runtime.getStatus().pipe(
        Effect.map((status) => status.effectiveDeliveryMode),
        Effect.orElseSucceed(() => settings.computerUse.deliveryMode),
      );
      const activeLease = expireLeaseIfStale(current.activeLease, nowMs);
      return {
        enabled: managedDeniedBy === null && settings.computerUse.enabled,
        managedDeniedBy,
        paused: current.paused,
        pauseReason: current.pauseReason,
        activeLease:
          activeLease === null
            ? null
            : {
                threadId: activeLease.threadId,
                appName: activeLease.appName,
                appKey: activeLease.appKey,
                acquiredAt: toIsoDateTime(activeLease.acquiredAtMs),
                lastActionAt: toIsoDateTime(activeLease.lastActionAtMs),
              },
        pendingApprovals: Array.from(current.pendingApprovals.values(), (entry) => entry.view),
        sessionGrants: Array.from(current.sessionAppGrants.entries())
          .filter(([, appKeys]) => appKeys.size > 0)
          .map(([threadId, appKeys]) => ({
            threadId,
            appKeys: Array.from(appKeys).sort((left, right) => left.localeCompare(right)),
          })),
        effectiveDeliveryMode: runtimeStatus,
        updatedAt: toIsoDateTime(nowMs),
      };
    },
  );

  const publishState = Effect.fn("ComputerAutomationBroker.publishState")(function* () {
    const current = yield* SynchronizedRef.get(stateRef);
    const snapshot = yield* buildSnapshotFromState(current);
    yield* Effect.forEach(
      current.subscribers,
      (queue) => Queue.offer(queue, snapshot).pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    );
    return snapshot;
  });

  const getStateSnapshot = Effect.gen(function* () {
    const current = yield* SynchronizedRef.get(stateRef);
    return yield* buildSnapshotFromState(current);
  }).pipe(Effect.withSpan("ComputerAutomationBroker.getStateSnapshot"));

  const subscribeState: ComputerAutomationBroker["Service"]["subscribeState"] = Effect.gen(
    function* () {
      const queue = yield* Queue.unbounded<ComputerAutomationStateSnapshot, Cause.Done>();
      const current = yield* SynchronizedRef.modify(stateRef, (state) => {
        const subscribers = new Set(state.subscribers);
        subscribers.add(queue);
        return [state, { ...state, subscribers }] as const;
      });
      const initial = yield* buildSnapshotFromState(current);
      yield* Queue.offer(queue, initial).pipe(Effect.ignore);

      return Stream.fromQueue(queue).pipe(
        Stream.ensuring(
          SynchronizedRef.update(stateRef, (state) => {
            const subscribers = new Set(state.subscribers);
            subscribers.delete(queue);
            return { ...state, subscribers };
          }).pipe(Effect.andThen(Queue.shutdown(queue).pipe(Effect.ignore))),
        ),
      );
    },
  ).pipe(Effect.withSpan("ComputerAutomationBroker.subscribeState"));

  const assertPreconditions = Effect.fn("ComputerAutomationBroker.assertPreconditions")(function* (
    caller: ComputerCallerContext,
    options: { readonly requiresWrite: boolean },
  ) {
    const deniedOrg = ManagedPolicy.deniedBy(managedPolicy, "computerUse");
    if (deniedOrg !== undefined) {
      return yield* new ComputerAutomationDisabledError({
        reason: "managed_policy",
        detail: `${deniedOrg}'s policy does not allow native desktop Computer Use.`,
      });
    }
    if (caller.scope.client?.linked === true) {
      return yield* new ComputerAutomationDisabledError({
        reason: "linked_caller_denied",
        detail: "Linked remote environments cannot control this machine's desktop.",
      });
    }
    const settings = yield* readSettingsSafe;
    if (!settings.computerUse.enabled) {
      return yield* new ComputerAutomationDisabledError({
        reason: "setting_disabled",
        detail:
          "Computer Use is disabled. Turn it on in Settings -> Integrations to use desktop tools.",
      });
    }
    if (caller.scope.thread.botId !== undefined) {
      if (!settings.computerUse.allowInBots) {
        return yield* new ComputerAutomationDisabledError({
          reason: "bots_disallowed",
          detail: "Computer Use is disabled for Bot sessions.",
        });
      }
      if (
        settings.computerUse.appPolicyMode !== "allowlist" ||
        settings.computerUse.allowedApps.length === 0
      ) {
        return yield* new ComputerAutomationDisabledError({
          reason: "bots_require_allowlist",
          detail:
            "Bot sessions require Computer Use app policy mode 'allowlist' with at least one allowed app.",
        });
      }
    }
    const brokerState = yield* SynchronizedRef.get(stateRef);
    if (brokerState.paused) {
      return yield* new ComputerAutomationDisabledError({
        reason: "paused",
        detail: brokerState.pauseReason
          ? `Computer Use is paused (${brokerState.pauseReason}). Resume it from AnyWork to continue.`
          : "Computer Use is paused by an emergency stop. Resume it from AnyWork to continue.",
      });
    }
    if (options.requiresWrite && caller.interactionMode === "plan") {
      return yield* new ComputerAutomationPolicyError({
        code: "plan_mode_readonly",
        detail:
          "Computer Use write actions are disabled in Plan mode. Only observation tools are allowed.",
      });
    }
    return settings.computerUse;
  });

  const acquireLeaseAndApprove = Effect.fn("ComputerAutomationBroker.acquireLeaseAndApprove")(
    function* (input: {
      readonly caller: ComputerCallerContext;
      readonly appName: string;
      readonly appKey: ComputerAppIdentityKey;
      readonly windowTitle: string | null;
      readonly action: string;
      readonly summary: string;
    }): Effect.fn.Return<void, ComputerAutomationError> {
      const threadId = input.caller.scope.thread.threadId;
      const nowMs = yield* Clock.currentTimeMillis;

      const phase = yield* SynchronizedRef.modifyEffect(
        stateRef,
        (
          current,
        ): Effect.Effect<
          readonly [
            (
              | { readonly _tag: "Approved" }
              | {
                  readonly _tag: "Wait";
                  readonly approvalId: ComputerApprovalId;
                  readonly deferred: PendingApprovalRecord["deferred"];
                }
            ),
            BrokerState,
          ],
          ComputerAutomationError
        > =>
          Effect.gen(function* () {
            if (current.paused) {
              return yield* new ComputerAutomationDisabledError({
                reason: "paused",
                detail: current.pauseReason
                  ? `Computer Use is paused (${current.pauseReason}).`
                  : "Computer Use is paused by an emergency stop.",
              });
            }
            const activeLease = expireLeaseIfStale(current.activeLease, nowMs);
            if (activeLease !== null && activeLease.threadId !== threadId) {
              return yield* new ComputerAutomationLeaseConflictError({
                holderThreadId: activeLease.threadId,
                appName: activeLease.appName,
              });
            }
            const nextLease: ActiveLeaseRecord = {
              threadId,
              appName: input.appName,
              appKey: input.appKey,
              acquiredAtMs: activeLease?.acquiredAtMs ?? nowMs,
              lastActionAtMs: nowMs,
            };

            const hasSessionGrant =
              current.sessionAppGrants.get(threadId)?.has(input.appKey) === true;
            if (input.caller.runtimeMode === "full-access" || hasSessionGrant) {
              return [
                { _tag: "Approved" } as const,
                { ...current, activeLease: nextLease },
              ] as const;
            }

            const approvalId = ComputerApprovalId.make(yield* random.uuidV4());
            const deferred = yield* Deferred.make<
              "allow_once" | "allow_app_for_session",
              ComputerAutomationApprovalError
            >();
            const pending = new Map(current.pendingApprovals);
            pending.set(approvalId, {
              view: {
                approvalId,
                threadId,
                appName: input.appName,
                appKey: input.appKey,
                windowTitle: input.windowTitle,
                action: input.action,
                summary: input.summary,
                createdAt: toIsoDateTime(nowMs),
              },
              deferred,
            });
            return [
              { _tag: "Wait", approvalId, deferred } as const,
              { ...current, activeLease: nextLease, pendingApprovals: pending },
            ] as const;
          }),
      );

      yield* publishState();

      if (phase._tag === "Approved") {
        return;
      }

      const cleanupPending = SynchronizedRef.update(stateRef, (current) => {
        if (!current.pendingApprovals.has(phase.approvalId)) return current;
        const pending = new Map(current.pendingApprovals);
        pending.delete(phase.approvalId);
        return { ...current, pendingApprovals: pending };
      }).pipe(Effect.andThen(publishState().pipe(Effect.asVoid)));

      yield* Deferred.await(phase.deferred).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(COMPUTER_APPROVAL_TIMEOUT_MS),
          orElse: () =>
            cleanupPending.pipe(
              Effect.andThen(
                Effect.fail(
                  new ComputerAutomationApprovalError({
                    code: "timeout",
                    detail: `Timed out waiting for user approval to control ${input.appName}.`,
                  }),
                ),
              ),
            ),
        }),
        Effect.onInterrupt(() => cleanupPending.pipe(Effect.ignore)),
      );

      const postState = yield* SynchronizedRef.get(stateRef);
      if (postState.paused) {
        return yield* new ComputerAutomationDisabledError({
          reason: "paused",
          detail: "Computer Use was stopped before the approved action ran.",
        });
      }
    },
  );

  const resolveTargetWindow = Effect.fn("ComputerAutomationBroker.resolveTargetWindow")(
    function* (input: {
      readonly windowId?: string | undefined;
      readonly pid?: number | undefined;
    }): Effect.fn.Return<ComputerWindowInfo | null, ComputerAutomationError> {
      if (input.windowId === undefined && input.pid === undefined) {
        return null;
      }
      const windows = yield* driver.listWindows(
        input.pid !== undefined ? { pid: input.pid } : undefined,
      );
      const exact = windows.find(
        (candidate) =>
          (input.windowId === undefined || candidate.windowId === input.windowId) &&
          (input.pid === undefined || candidate.pid === input.pid),
      );
      if (!exact) {
        return yield* new ComputerAutomationDriverError({
          code: "execution_failed",
          detail: `Target window (${input.windowId ?? `pid:${input.pid}`}) was not found. Call computer_list_windows to refresh window IDs.`,
        });
      }
      return exact;
    },
  );

  const touchLease = Effect.fn("ComputerAutomationBroker.touchLease")(function* (
    threadId: ThreadId,
    appName: string,
    appKey: ComputerAppIdentityKey,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* SynchronizedRef.update(stateRef, (current) => {
      if (current.activeLease?.threadId !== threadId) return current;
      return {
        ...current,
        activeLease: {
          ...current.activeLease,
          appName,
          appKey,
          lastActionAtMs: nowMs,
        },
      };
    });
  });

  const emergencyStop: ComputerAutomationBroker["Service"]["emergencyStop"] = Effect.fn(
    "ComputerAutomationBroker.emergencyStop",
  )(function* (input) {
    const reason = input?.reason ?? "Stopped by user";
    const pendingToFail = yield* SynchronizedRef.modify(stateRef, (current) => {
      const pending = Array.from(current.pendingApprovals.values());
      return [
        pending,
        {
          ...current,
          paused: true,
          pauseReason: reason,
          activeLease: null,
          pendingApprovals: new Map(),
          // Emergency stop revokes all session-level app grants so resumption starts clean.
          sessionAppGrants: new Map(),
        },
      ] as const;
    });

    const interruptedError = new ComputerAutomationApprovalError({
      code: "interrupted",
      detail: `Computer Use stopped: ${reason}.`,
    });
    yield* Effect.forEach(
      pendingToFail,
      (entry) => Deferred.fail(entry.deferred, interruptedError).pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    );
    yield* driver.shutdown;
    return yield* publishState();
  });

  const resume: ComputerAutomationBroker["Service"]["resume"] = Effect.gen(function* () {
    yield* SynchronizedRef.update(stateRef, (current) => ({
      ...current,
      paused: false,
      pauseReason: null,
    }));
    return yield* publishState();
  }).pipe(Effect.withSpan("ComputerAutomationBroker.resume"));

  const respondApproval: ComputerAutomationBroker["Service"]["respondApproval"] = Effect.fn(
    "ComputerAutomationBroker.respondApproval",
  )(function* (input) {
    const resolved = yield* SynchronizedRef.modifyEffect(stateRef, (current) => {
      const entry = current.pendingApprovals.get(input.approvalId);
      if (!entry) {
        return Effect.fail(
          new ComputerAutomationApprovalError({
            code: "not_found",
            detail: `Approval request '${input.approvalId}' was not found or already resolved.`,
          }),
        );
      }
      const pendingApprovals = new Map(current.pendingApprovals);
      pendingApprovals.delete(input.approvalId);

      let sessionAppGrants = current.sessionAppGrants;
      if (input.decision === "allow_app_for_session") {
        const nextGrants = new Map(current.sessionAppGrants);
        const existing = new Set(nextGrants.get(entry.view.threadId) ?? []);
        existing.add(entry.view.appKey);
        nextGrants.set(entry.view.threadId, existing);
        sessionAppGrants = nextGrants;
      }

      return Effect.succeed([
        entry,
        {
          ...current,
          pendingApprovals,
          sessionAppGrants,
        },
      ] as const);
    });

    if (input.decision === "deny") {
      yield* Deferred.fail(
        resolved.deferred,
        new ComputerAutomationApprovalError({
          code: "denied",
          detail: `User denied desktop control for ${resolved.view.appName}.`,
        }),
      ).pipe(Effect.ignore);
    } else {
      yield* Deferred.succeed(resolved.deferred, input.decision).pipe(Effect.ignore);
    }
    return yield* publishState();
  });

  const revokeSessionGrants: ComputerAutomationBroker["Service"]["revokeSessionGrants"] = Effect.fn(
    "ComputerAutomationBroker.revokeSessionGrants",
  )(function* (input) {
    yield* SynchronizedRef.update(stateRef, (current) => {
      if (input?.threadId === undefined && input?.appKey === undefined) {
        return { ...current, sessionAppGrants: new Map() };
      }
      const nextGrants = new Map(current.sessionAppGrants);
      if (input.threadId !== undefined) {
        if (input.appKey === undefined) {
          nextGrants.delete(input.threadId);
        } else {
          const existing = nextGrants.get(input.threadId);
          if (existing) {
            const updated = new Set(existing);
            updated.delete(input.appKey);
            if (updated.size === 0) nextGrants.delete(input.threadId);
            else nextGrants.set(input.threadId, updated);
          }
        }
      } else if (input.appKey !== undefined) {
        for (const [threadId, appKeys] of current.sessionAppGrants) {
          if (!appKeys.has(input.appKey)) continue;
          const updated = new Set(appKeys);
          updated.delete(input.appKey);
          if (updated.size === 0) nextGrants.delete(threadId);
          else nextGrants.set(threadId, updated);
        }
      }
      return { ...current, sessionAppGrants: nextGrants };
    });
    return yield* publishState();
  });

  const releaseLease: ComputerAutomationBroker["Service"]["releaseLease"] = Effect.fn(
    "ComputerAutomationBroker.releaseLease",
  )(function* (threadId, options) {
    const outcome = yield* SynchronizedRef.modify<
      BrokerState,
      { readonly released: boolean; readonly changed: boolean }
    >(stateRef, (current) => {
      const ownsLease = current.activeLease?.threadId === threadId;
      const shouldRevoke =
        options?.revokeSessionGrants === true && current.sessionAppGrants.has(threadId);
      if (!ownsLease && !shouldRevoke) {
        return [{ released: false, changed: false }, current];
      }
      let nextGrants = current.sessionAppGrants;
      if (shouldRevoke) {
        const updated = new Map(current.sessionAppGrants);
        updated.delete(threadId);
        nextGrants = updated;
      }
      return [
        { released: ownsLease, changed: true },
        {
          ...current,
          activeLease: ownsLease ? null : current.activeLease,
          sessionAppGrants: nextGrants,
        },
      ];
    });
    if (outcome.changed) {
      yield* publishState();
    }
    return { released: outcome.released };
  });

  const releaseThreadResources: ComputerAutomationBroker["Service"]["releaseThreadResources"] =
    Effect.fn("ComputerAutomationBroker.releaseThreadResources")(function* (threadId) {
      const pendingToFail = yield* SynchronizedRef.modify(stateRef, (current) => {
        const failed: Array<PendingApprovalRecord> = [];
        const pendingApprovals = new Map(current.pendingApprovals);
        for (const [id, entry] of current.pendingApprovals) {
          if (entry.view.threadId === threadId) {
            pendingApprovals.delete(id);
            failed.push(entry);
          }
        }
        const activeLease = current.activeLease?.threadId === threadId ? null : current.activeLease;
        const sessionAppGrants = new Map(current.sessionAppGrants);
        sessionAppGrants.delete(threadId);
        return [
          failed,
          {
            ...current,
            activeLease,
            pendingApprovals,
            sessionAppGrants,
          },
        ] as const;
      });
      if (pendingToFail.length > 0) {
        const error = new ComputerAutomationApprovalError({
          code: "interrupted",
          detail: "Thread ended before desktop approval completed.",
        });
        yield* Effect.forEach(
          pendingToFail,
          (entry) => Deferred.fail(entry.deferred, error).pipe(Effect.ignore),
          { concurrency: "unbounded", discard: true },
        );
      }
      yield* publishState();
    });

  const getRuntimeStatus: ComputerAutomationBroker["Service"]["getRuntimeStatus"] = Effect.fn(
    "ComputerAutomationBroker.getRuntimeStatus",
  )(function* (input) {
    return yield* runtime.getStatus({ refresh: input?.refresh });
  });

  const status: ComputerAutomationBroker["Service"]["status"] = Effect.fn(
    "ComputerAutomationBroker.status",
  )(function* (caller, options) {
    const settings = yield* readSettingsSafe;
    const managedDeniedBy = ManagedPolicy.deniedBy(managedPolicy, "computerUse");
    const runtimeStatus = yield* runtime.getStatus({ refresh: options?.refresh });
    const current = yield* SynchronizedRef.get(stateRef);
    const nowMs = yield* Clock.currentTimeMillis;
    const activeLease = expireLeaseIfStale(current.activeLease, nowMs);
    const threadId = caller.scope.thread.threadId;
    const grants = current.sessionAppGrants.get(threadId);
    return {
      enabled: managedDeniedBy === undefined && settings.computerUse.enabled,
      paused: current.paused,
      pauseReason: current.pauseReason,
      runtime: runtimeStatus,
      activeLease:
        activeLease === null
          ? null
          : {
              threadId: activeLease.threadId,
              appName: activeLease.appName,
              appKey: activeLease.appKey,
              acquiredAt: toIsoDateTime(activeLease.acquiredAtMs),
              lastActionAt: toIsoDateTime(activeLease.lastActionAtMs),
            },
      ownedByCaller: activeLease?.threadId === threadId,
      sessionAllowedApps: grants ? Array.from(grants).sort((a, b) => a.localeCompare(b)) : [],
    };
  });

  const listWindows: ComputerAutomationBroker["Service"]["listWindows"] = Effect.fn(
    "ComputerAutomationBroker.listWindows",
  )(function* (caller, input) {
    yield* assertPreconditions(caller, { requiresWrite: false });
    const allWindows = yield* driver.listWindows(
      input.pid !== undefined ? { pid: input.pid } : undefined,
    );
    const appFilter = input.appName?.trim().toLowerCase();
    const visible: Array<ComputerWindowInfo> = [];
    let hiddenProtectedCount = 0;
    for (const win of allWindows) {
      if (isProtectedSensitiveApp(win)) {
        hiddenProtectedCount += 1;
        continue;
      }
      if (
        appFilter &&
        !win.appName.toLowerCase().includes(appFilter) &&
        !win.appKey.toLowerCase().includes(appFilter)
      ) {
        continue;
      }
      visible.push(win);
    }
    return { windows: visible, hiddenProtectedCount };
  });

  const snapshot: ComputerAutomationBroker["Service"]["snapshot"] = Effect.fn(
    "ComputerAutomationBroker.snapshot",
  )(function* (caller, input) {
    const settings = yield* assertPreconditions(caller, { requiresWrite: false });
    const targetWindow = yield* resolveTargetWindow({
      windowId: input.windowId,
      pid: input.pid,
    });
    if (targetWindow !== null) {
      const verdict = evaluateAppPolicy({
        appKey: targetWindow.appKey,
        appName: targetWindow.appName,
        bundleId: targetWindow.bundleId,
        settings,
      });
      if (!verdict.allowed) {
        return yield* verdict.error;
      }
    } else {
      // Desktop-wide screenshot refuses if any frontmost window is a protected sensitive app.
      const windows = yield* driver.listWindows();
      const frontmostProtected = windows.find(
        (win) => win.isFrontmost === true && isProtectedSensitiveApp(win),
      );
      if (frontmostProtected) {
        return yield* new ComputerAutomationPolicyError({
          code: "protected_app",
          appName: frontmostProtected.appName,
          appKey: frontmostProtected.appKey,
          detail: `Desktop snapshot blocked because protected app ${frontmostProtected.appName} is frontmost.`,
        });
      }
    }

    const needsPixels = input.includeImage === true || input.save === true;
    const state = yield* driver.getWindowState({
      windowId: targetWindow?.windowId ?? input.windowId,
      pid: targetWindow?.pid ?? input.pid,
      query: input.query,
      maxElements: input.maxElements,
      includeScreenshot: needsPixels,
    });
    const resolvedWindow = targetWindow ?? state.window;
    if (resolvedWindow !== null && isProtectedSensitiveApp(resolvedWindow)) {
      return yield* new ComputerAutomationPolicyError({
        code: "protected_app",
        appName: resolvedWindow.appName,
        appKey: resolvedWindow.appKey,
        detail: `${resolvedWindow.appName} is protected by AnyWork's built-in sensitive app policy.`,
      });
    }
    const bounded = boundAccessibilityTree(state.accessibilityTree);
    return {
      window: resolvedWindow,
      accessibilityTree: bounded.text,
      truncated: bounded.truncated,
      ...(state.screenshot ? { screenshot: state.screenshot } : {}),
    };
  });

  const act: ComputerAutomationBroker["Service"]["act"] = Effect.fn("ComputerAutomationBroker.act")(
    function* (caller, input) {
      const settings = yield* assertPreconditions(caller, { requiresWrite: true });
      yield* validateActInput(input);

      const targetWindow = yield* resolveTargetWindow({
        windowId: input.windowId,
        pid: input.pid,
      });
      const resolvedWindow =
        targetWindow ??
        (yield* driver
          .listWindows()
          .pipe(Effect.map((windows) => windows.find((win) => win.isFrontmost === true) ?? null)));

      const appName = resolvedWindow?.appName ?? "Desktop";
      const appKey = resolvedWindow?.appKey ?? "desktop";
      const verdict = evaluateAppPolicy({
        appKey,
        appName,
        bundleId: resolvedWindow?.bundleId,
        settings,
      });
      if (!verdict.allowed) {
        return yield* verdict.error;
      }

      const runtimeStatus = yield* runtime.getStatus();
      const requestedMode = input.deliveryMode ?? settings.deliveryMode;
      const effectiveMode: ComputerDeliveryMode =
        requestedMode === "background" && !runtimeStatus.capabilities.backgroundDelivery
          ? "foreground"
          : requestedMode;

      const summary = summarizePendingAct(input, appName);
      yield* acquireLeaseAndApprove({
        caller,
        appName,
        appKey,
        windowTitle: resolvedWindow?.title ?? null,
        action: input.action,
        summary,
      });

      let resolvedText = input.text;
      const redactText = input.secretRef !== undefined;
      if (input.secretRef !== undefined) {
        if (Option.isNone(secretRequestsOption)) {
          return yield* new ComputerAutomationDriverError({
            code: "execution_failed",
            detail: "Secret resolution service is unavailable.",
          });
        }
        if (caller.projectId === undefined) {
          return yield* new ComputerAutomationInvalidInputError({
            detail: "Thread project could not be resolved for secretRef.",
          });
        }
        resolvedText = yield* secretRequestsOption.value
          .consume({ ref: input.secretRef, projectId: caller.projectId })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ComputerAutomationInvalidInputError({
                  detail: cause.message,
                }),
            ),
          );
      }

      const result = yield* driver.act({
        action: input.action,
        window: resolvedWindow,
        elementToken: input.elementToken,
        x: input.x,
        y: input.y,
        toX: input.toX,
        toY: input.toY,
        deltaX: input.deltaX,
        deltaY: input.deltaY,
        text: resolvedText,
        redactText,
        key: input.key,
        keys: input.keys,
        deliveryMode: effectiveMode,
        sessionLabel: caller.scope.thread.threadId,
      });

      yield* touchLease(caller.scope.thread.threadId, appName, appKey);

      return {
        ok: true as const,
        action: input.action,
        appName,
        appKey,
        deliveryMode: effectiveMode,
        summary: redactText ? `Typed redacted secret in ${appName}` : result.summary,
      };
    },
  );

  const wait: ComputerAutomationBroker["Service"]["wait"] = Effect.fn(
    "ComputerAutomationBroker.wait",
  )(function* (caller, input) {
    yield* assertPreconditions(caller, { requiresWrite: false });
    const hasCondition =
      input.windowId !== undefined ||
      input.pid !== undefined ||
      input.appName !== undefined ||
      input.titleContains !== undefined ||
      input.query !== undefined;
    if (!hasCondition) {
      const delayMs = input.waitMs ?? 1_000;
      yield* Effect.sleep(Duration.millis(delayMs));
      return {
        matched: true,
        window: null,
        detail: `Waited ${delayMs}ms.`,
      };
    }

    const timeoutMs = input.timeoutMs ?? 10_000;
    const startMs = yield* Clock.currentTimeMillis;
    const deadlineMs = startMs + timeoutMs;
    const appNeedle = input.appName?.trim().toLowerCase();
    const titleNeedle = input.titleContains?.trim().toLowerCase();
    const queryNeedle = input.query?.trim().toLowerCase();

    while (true) {
      const windows = yield* driver.listWindows(
        input.pid !== undefined ? { pid: input.pid } : undefined,
      );
      const matchedWindow = windows.find((win) => {
        if (isProtectedSensitiveApp(win)) return false;
        if (input.windowId !== undefined && win.windowId !== input.windowId) return false;
        if (input.pid !== undefined && win.pid !== input.pid) return false;
        if (
          appNeedle &&
          !win.appName.toLowerCase().includes(appNeedle) &&
          !win.appKey.toLowerCase().includes(appNeedle)
        ) {
          return false;
        }
        if (titleNeedle && !win.title.toLowerCase().includes(titleNeedle)) return false;
        return true;
      });

      if (matchedWindow !== undefined) {
        if (!queryNeedle) {
          return {
            matched: true,
            window: matchedWindow,
            detail: `Matched window "${matchedWindow.title || matchedWindow.appName}" (${matchedWindow.appName}).`,
          };
        }
        const snapshotResult = yield* driver.getWindowState({
          windowId: matchedWindow.windowId,
          pid: matchedWindow.pid,
          query: input.query,
          includeScreenshot: false,
        });
        if (snapshotResult.accessibilityTree.toLowerCase().includes(queryNeedle)) {
          return {
            matched: true,
            window: matchedWindow,
            detail: `Matched "${input.query}" in ${matchedWindow.appName}.`,
          };
        }
      }

      const nowMs = yield* Clock.currentTimeMillis;
      if (nowMs >= deadlineMs) {
        return {
          matched: false,
          window: null,
          detail: `Timed out after ${timeoutMs}ms waiting for desktop condition.`,
        };
      }
      yield* Effect.sleep(WAIT_POLL_INTERVAL);
    }
  });

  const manageApp: ComputerAutomationBroker["Service"]["manageApp"] = Effect.fn(
    "ComputerAutomationBroker.manageApp",
  )(function* (caller, input) {
    const settings = yield* assertPreconditions(caller, { requiresWrite: true });
    if (
      !input.appName &&
      !input.bundleId &&
      input.windowId === undefined &&
      input.pid === undefined
    ) {
      return yield* new ComputerAutomationInvalidInputError({
        detail: "Provide `appName`, `bundleId`, `windowId`, or `pid` for computer_app.",
      });
    }

    const resolvedWindow =
      input.windowId !== undefined || input.pid !== undefined
        ? yield* resolveTargetWindow({ windowId: input.windowId, pid: input.pid })
        : null;
    const appName = input.appName ?? resolvedWindow?.appName ?? input.bundleId ?? "Application";
    const bundleId = input.bundleId ?? resolvedWindow?.bundleId ?? null;
    const appKey = normalizeAppIdentityKey({ bundleId, appName });

    const verdict = evaluateAppPolicy({
      appKey,
      appName,
      bundleId,
      settings,
    });
    if (!verdict.allowed) {
      return yield* verdict.error;
    }

    yield* acquireLeaseAndApprove({
      caller,
      appName,
      appKey,
      windowTitle: resolvedWindow?.title ?? null,
      action: `app:${input.action}`,
      summary: `${input.action} application ${appName}`,
    });

    const outcome = yield* driver.manageApp({
      action: input.action,
      appName,
      bundleId: bundleId ?? undefined,
      windowId: resolvedWindow?.windowId ?? input.windowId,
      pid: resolvedWindow?.pid ?? input.pid,
    });

    yield* touchLease(caller.scope.thread.threadId, outcome.appName, outcome.appKey);

    return {
      ok: true as const,
      action: input.action,
      appName: outcome.appName,
      appKey: outcome.appKey,
    };
  });

  return ComputerAutomationBroker.of({
    getStateSnapshot,
    subscribeState,
    getRuntimeStatus,
    emergencyStop,
    resume,
    respondApproval,
    revokeSessionGrants,
    releaseLease,
    releaseThreadResources,
    status,
    listWindows,
    snapshot,
    act,
    wait,
    manageApp,
  });
});

export const layer = Layer.effect(ComputerAutomationBroker, make());
