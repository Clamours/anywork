import {
  BotId,
  type ComputerRuntimeStatus,
  type ComputerWindowInfo,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  SecretRef,
  SecretRequestError,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ComputerAutomationBroker,
  type ComputerCallerContext,
  layer as brokerLayer,
} from "./ComputerAutomationBroker.ts";
import { ComputerRuntimeService } from "./ComputerRuntimeService.ts";
import { CuaDriverAdapter, type DriverActRequest } from "./CuaDriverAdapter.ts";

const SLACK_WINDOW: ComputerWindowInfo = {
  windowId: "101",
  pid: 1001,
  appName: "Slack",
  appKey: "com.tinyspeck.slackmacgap",
  bundleId: "com.tinyspeck.slackmacgap",
  title: "#engineering - Slack",
  isFrontmost: true,
};

const FINDER_WINDOW: ComputerWindowInfo = {
  windowId: "202",
  pid: 2002,
  appName: "Finder",
  appKey: "com.apple.finder",
  bundleId: "com.apple.finder",
  title: "Downloads",
  isFrontmost: false,
};

const ONE_PASSWORD_WINDOW: ComputerWindowInfo = {
  windowId: "303",
  pid: 3003,
  appName: "1Password",
  appKey: "com.1password.1password",
  bundleId: "com.1password.1password",
  title: "Vault",
  isFrontmost: false,
};

const READY_MAC_STATUS: ComputerRuntimeStatus = {
  available: true,
  platform: "darwin",
  binarySource: "bundled",
  binaryPath: "/Applications/AnyWork.app/Contents/Resources/bin/cua-driver",
  version: "0.4.2",
  permissions: {
    accessibility: true,
    screenRecording: true,
    macTccOwnerHint: "desktop-app",
    uiaReady: null,
    atSpiReady: null,
  },
  capabilities: {
    backgroundDelivery: true,
    accessibilityTree: true,
    screenshot: true,
  },
  effectiveDeliveryMode: "background",
  degradedReason: null,
  diagnostics: [],
  checkedAt: IsoDateTime.make("2026-12-16T00:00:00.000Z"),
};

function makeCaller(overrides?: {
  readonly threadId?: string;
  readonly runtimeMode?: ComputerCallerContext["runtimeMode"];
  readonly interactionMode?: ComputerCallerContext["interactionMode"];
  readonly botId?: string;
  readonly linked?: boolean;
  readonly projectId?: string;
}): ComputerCallerContext {
  const scope: McpInvocationContext.McpThreadInvocationScope = {
    environmentId: EnvironmentId.make("env-1"),
    requestNamespace: "session-1",
    thread: {
      threadId: ThreadId.make(overrides?.threadId ?? "thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("claude"),
      ...(overrides?.botId ? { botId: BotId.make(overrides.botId) } : {}),
    },
    client: overrides?.linked
      ? {
          sessionId: "peer-1",
          label: "Remote Mac",
          access: "full-access",
          linked: true,
        }
      : undefined,
    capabilities: new Set(["computer"]),
    issuedAt: 0,
  };
  return {
    scope,
    runtimeMode: overrides?.runtimeMode ?? "approval-required",
    interactionMode: overrides?.interactionMode ?? "default",
    projectId: ProjectId.make(overrides?.projectId ?? "project-1"),
  };
}

interface MockDriverTracker {
  readonly acts: Array<DriverActRequest>;
  readonly shutdownCount: Ref.Ref<number>;
  readonly consumedSecrets: Array<string>;
}

function makeTestEnv(options?: {
  readonly computerUse?: Partial<import("@t3tools/contracts").ComputerUseSettings>;
  readonly managedPolicyDenied?: boolean;
  readonly runtimeStatus?: ComputerRuntimeStatus;
  readonly windows?: ReadonlyArray<ComputerWindowInfo>;
  readonly secretValue?: string;
}) {
  return Effect.gen(function* () {
    const acts: Array<DriverActRequest> = [];
    const consumedSecrets: Array<string> = [];
    const shutdownCount = yield* Ref.make(0);
    const windows = options?.windows ?? [SLACK_WINDOW, FINDER_WINDOW, ONE_PASSWORD_WINDOW];
    const runtimeStatus = options?.runtimeStatus ?? READY_MAC_STATUS;

    const managedPolicyLayer = Layer.effect(
      ManagedPolicy.ManagedPolicy,
      ManagedPolicy.fromDocument(
        options?.managedPolicyDenied
          ? "/Library/Managed Preferences/im.anywork.desktop.plist"
          : "/missing",
        options?.managedPolicyDenied
          ? {
              schemaVersion: 1,
              organization: "Acme Corp",
              limits: { computerUse: false },
            }
          : undefined,
      ).pipe(Effect.orDie, Effect.provideService(HostProcess.Platform, "darwin")),
    );

    const layer = brokerLayer.pipe(
      Layer.provide(
        Layer.succeed(ComputerRuntimeService, {
          resolveBinary: Effect.succeed({
            source: runtimeStatus.binarySource,
            path: runtimeStatus.binaryPath,
          }),
          getStatus: () => Effect.succeed(runtimeStatus),
        }),
      ),
      Layer.provide(
        Layer.succeed(CuaDriverAdapter, {
          listWindows: () => Effect.succeed(windows),
          getWindowState: (input) =>
            Effect.succeed({
              window: windows.find((win) => win.windowId === input.windowId) ?? null,
              accessibilityTree: "button 'Send' [s00000001:4]",
              ...(input.includeScreenshot
                ? {
                    screenshot: {
                      mimeType: "image/png" as const,
                      data: Buffer.from("png-bytes").toString("base64"),
                      width: 100,
                      height: 80,
                    },
                  }
                : {}),
            }),
          act: (request) =>
            Effect.sync(() => {
              acts.push(request);
              return { summary: `executed ${request.action}` };
            }),
          manageApp: (request) =>
            Effect.succeed({
              appName: request.appName ?? "Slack",
              appKey: "com.tinyspeck.slackmacgap",
            }),
          shutdown: Ref.update(shutdownCount, (count) => count + 1),
        }),
      ),
      Layer.provide(
        ServerSettings.ServerSettingsService.layerTest({
          computerUse: {
            enabled: true,
            deliveryMode: "background",
            appPolicyMode: "blocklist",
            allowedApps: [],
            blockedApps: [],
            allowInBots: false,
            ...options?.computerUse,
          },
        }),
      ),
      Layer.provide(managedPolicyLayer),
      Layer.provide(
        Layer.succeed(SecretRequests.SecretRequests, {
          answer: () => Effect.void,
          savedRef: () => Effect.succeedNone,
          consume: ({ ref }) => {
            consumedSecrets.push(ref);
            return options?.secretValue !== undefined
              ? Effect.succeed(options.secretValue)
              : Effect.fail(new SecretRequestError({ reason: "not_found" }));
          },
          saveToFile: () => Effect.fail(new SecretRequestError({ reason: "not_found" })),
          savePasted: () => Effect.fail(new SecretRequestError({ reason: "not_found" })),
        }),
      ),
      Layer.provide(NodeCrypto.layer),
    );

    const tracker: MockDriverTracker = { acts, shutdownCount, consumedSecrets };
    return { layer, tracker };
  });
}

describe("ComputerAutomationBroker", () => {
  it.effect(
    "enforces default disabled setting, ManagedPolicy, linked callers, plan mode, and Bot allowlist",
    () =>
      Effect.gen(function* () {
        const disabledEnv = yield* makeTestEnv({ computerUse: { enabled: false } });
        const disabledErr = yield* ComputerAutomationBroker.pipe(
          Effect.flatMap((broker) => broker.listWindows(makeCaller(), {})),
          Effect.flip,
          Effect.provide(disabledEnv.layer),
        );
        expect(disabledErr._tag).toBe("ComputerAutomationDisabledError");
        if (disabledErr._tag === "ComputerAutomationDisabledError") {
          expect(disabledErr.reason).toBe("setting_disabled");
        }

        const policyEnv = yield* makeTestEnv({ managedPolicyDenied: true });
        const policyErr = yield* ComputerAutomationBroker.pipe(
          Effect.flatMap((broker) => broker.listWindows(makeCaller(), {})),
          Effect.flip,
          Effect.provide(policyEnv.layer),
        );
        expect(policyErr._tag).toBe("ComputerAutomationDisabledError");
        if (policyErr._tag === "ComputerAutomationDisabledError") {
          expect(policyErr.reason).toBe("managed_policy");
        }

        const enabledEnv = yield* makeTestEnv();
        const linkedErr = yield* ComputerAutomationBroker.pipe(
          Effect.flatMap((broker) => broker.listWindows(makeCaller({ linked: true }), {})),
          Effect.flip,
          Effect.provide(enabledEnv.layer),
        );
        expect(linkedErr._tag).toBe("ComputerAutomationDisabledError");
        if (linkedErr._tag === "ComputerAutomationDisabledError") {
          expect(linkedErr.reason).toBe("linked_caller_denied");
        }

        const planErr = yield* ComputerAutomationBroker.pipe(
          Effect.flatMap((broker) =>
            broker.act(makeCaller({ interactionMode: "plan", runtimeMode: "full-access" }), {
              action: "click",
              windowId: SLACK_WINDOW.windowId,
              elementToken: "s00000001:4",
            }),
          ),
          Effect.flip,
          Effect.provide(enabledEnv.layer),
        );
        expect(planErr._tag).toBe("ComputerAutomationPolicyError");
        if (planErr._tag === "ComputerAutomationPolicyError") {
          expect(planErr.code).toBe("plan_mode_readonly");
        }

        const botDisallowedErr = yield* ComputerAutomationBroker.pipe(
          Effect.flatMap((broker) => broker.listWindows(makeCaller({ botId: "bot-1" }), {})),
          Effect.flip,
          Effect.provide(enabledEnv.layer),
        );
        expect(botDisallowedErr._tag).toBe("ComputerAutomationDisabledError");
        if (botDisallowedErr._tag === "ComputerAutomationDisabledError") {
          expect(botDisallowedErr.reason).toBe("bots_disallowed");
        }

        const botBlocklistEnv = yield* makeTestEnv({
          computerUse: { allowInBots: true, appPolicyMode: "blocklist" },
        });
        const botAllowlistErr = yield* ComputerAutomationBroker.pipe(
          Effect.flatMap((broker) => broker.listWindows(makeCaller({ botId: "bot-1" }), {})),
          Effect.flip,
          Effect.provide(botBlocklistEnv.layer),
        );
        expect(botAllowlistErr._tag).toBe("ComputerAutomationDisabledError");
        if (botAllowlistErr._tag === "ComputerAutomationDisabledError") {
          expect(botAllowlistErr.reason).toBe("bots_require_allowlist");
        }
      }),
  );

  it.effect("hides protected apps from listWindows and hard-blocks snapshot and act on them", () =>
    Effect.gen(function* () {
      const env = yield* makeTestEnv();
      const caller = makeCaller({ runtimeMode: "full-access" });

      yield* Effect.gen(function* () {
        const broker = yield* ComputerAutomationBroker;
        const listed = yield* broker.listWindows(caller, {});
        expect(listed.windows.map((w) => w.appName)).toEqual(["Slack", "Finder"]);
        expect(listed.hiddenProtectedCount).toBe(1);

        const snapErr = yield* broker
          .snapshot(caller, { windowId: ONE_PASSWORD_WINDOW.windowId, includeImage: true })
          .pipe(Effect.flip);
        expect(snapErr._tag).toBe("ComputerAutomationPolicyError");
        if (snapErr._tag === "ComputerAutomationPolicyError") {
          expect(snapErr.code).toBe("protected_app");
        }

        const actErr = yield* broker
          .act(caller, {
            action: "click",
            windowId: ONE_PASSWORD_WINDOW.windowId,
            elementToken: "s00000001:1",
          })
          .pipe(Effect.flip);
        expect(actErr._tag).toBe("ComputerAutomationPolicyError");
      }).pipe(Effect.provide(env.layer));
    }),
  );

  it.effect("implements per-app session-level approval and revokes grants on emergency stop", () =>
    Effect.gen(function* () {
      const env = yield* makeTestEnv();
      const caller = makeCaller({ runtimeMode: "approval-required" });

      yield* Effect.gen(function* () {
        const broker = yield* ComputerAutomationBroker;

        const waitForApproval = (expectedAppKey: string) =>
          Stream.unwrap(broker.subscribeState).pipe(
            Stream.filter((snapshot) =>
              snapshot.pendingApprovals.some((entry) => entry.appKey === expectedAppKey),
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.map((snapshot) =>
              snapshot.pendingApprovals.find((entry) => entry.appKey === expectedAppKey)!,
            ),
          );

        // 1. First click on Slack -> pending approval -> approve once.
        const firstApprovalFiber = yield* Effect.forkChild(waitForApproval(SLACK_WINDOW.appKey));
        const firstActFiber = yield* Effect.forkChild(
          broker.act(caller, {
            action: "click",
            windowId: SLACK_WINDOW.windowId,
            elementToken: "s00000001:4",
          }),
        );
        const firstPending = yield* Fiber.join(firstApprovalFiber);
        yield* broker.respondApproval({
          approvalId: firstPending.approvalId,
          decision: "allow_once",
        });
        const firstResult = yield* Fiber.join(firstActFiber);
        expect(firstResult.ok).toBe(true);

        // 2. Second click on Slack STILL asks (since first was allow_once) -> grant for session.
        const secondApprovalFiber = yield* Effect.forkChild(waitForApproval(SLACK_WINDOW.appKey));
        const secondActFiber = yield* Effect.forkChild(
          broker.act(caller, {
            action: "click",
            windowId: SLACK_WINDOW.windowId,
            elementToken: "s00000001:5",
          }),
        );
        const secondPending = yield* Fiber.join(secondApprovalFiber);
        yield* broker.respondApproval({
          approvalId: secondPending.approvalId,
          decision: "allow_app_for_session",
        });
        yield* Fiber.join(secondActFiber);

        // 3. Third click on Slack runs immediately without another approval prompt!
        const thirdResult = yield* broker.act(caller, {
          action: "click",
          windowId: SLACK_WINDOW.windowId,
          elementToken: "s00000001:6",
        });
        expect(thirdResult.ok).toBe(true);

        // 4. Switching to Finder prompts again because session grants are per-app.
        const finderApprovalFiber = yield* Effect.forkChild(waitForApproval(FINDER_WINDOW.appKey));
        const finderActFiber = yield* Effect.forkChild(
          broker.act(caller, {
            action: "click",
            windowId: FINDER_WINDOW.windowId,
            elementToken: "s00000002:1",
          }),
        );
        const finderPending = yield* Fiber.join(finderApprovalFiber);

        // 5. Emergency stop interrupts pending Finder approval, shuts down driver, and clears all grants.
        const stoppedState = yield* broker.emergencyStop({ reason: "User pressed kill switch" });
        expect(stoppedState.paused).toBe(true);
        expect(stoppedState.activeLease).toBeNull();
        expect(stoppedState.sessionGrants).toEqual([]);
        expect(yield* Ref.get(env.tracker.shutdownCount)).toBe(1);

        const interruptedErr = yield* Fiber.join(finderActFiber).pipe(Effect.flip);
        expect(interruptedErr._tag).toBe("ComputerAutomationApprovalError");
        if (interruptedErr._tag === "ComputerAutomationApprovalError") {
          expect(interruptedErr.code).toBe("interrupted");
        }
        expect(finderPending.appKey).toBe(FINDER_WINDOW.appKey);

        // 6. After resume, Slack must prompt again because emergency stop cleared session grants.
        yield* broker.resume;
        const postResumeStatus = yield* broker.status(caller);
        expect(postResumeStatus.paused).toBe(false);
        expect(postResumeStatus.sessionAllowedApps).toEqual([]);
      }).pipe(Effect.provide(env.layer));
    }),
  );

  it.effect(
    "enforces exclusive desktop lease across threads and expires idle leases on TestClock",
    () =>
      Effect.gen(function* () {
        const env = yield* makeTestEnv();
        const threadA = makeCaller({ threadId: "thread-a", runtimeMode: "full-access" });
        const threadB = makeCaller({ threadId: "thread-b", runtimeMode: "full-access" });

        yield* Effect.gen(function* () {
          const broker = yield* ComputerAutomationBroker;
          yield* broker.act(threadA, {
            action: "click",
            windowId: SLACK_WINDOW.windowId,
            elementToken: "s00000001:4",
          });

          const conflict = yield* broker
            .act(threadB, {
              action: "click",
              windowId: FINDER_WINDOW.windowId,
              elementToken: "s00000002:1",
            })
            .pipe(Effect.flip);
          expect(conflict._tag).toBe("ComputerAutomationLeaseConflictError");
          if (conflict._tag === "ComputerAutomationLeaseConflictError") {
            expect(conflict.holderThreadId).toBe(ThreadId.make("thread-a"));
          }

          // Advance TestClock past 5-minute idle expiry -> thread B can take the lease cleanly.
          yield* TestClock.adjust(Duration.minutes(6));
          const afterExpiry = yield* broker.act(threadB, {
            action: "click",
            windowId: FINDER_WINDOW.windowId,
            elementToken: "s00000002:1",
          });
          expect(afterExpiry.ok).toBe(true);

          const released = yield* broker.releaseLease(ThreadId.make("thread-b"));
          expect(released.released).toBe(true);
        }).pipe(Effect.provide(env.layer));
      }),
  );

  it.effect("consumes secretRef only after approval succeeds and never echoes plaintext", () =>
    Effect.gen(function* () {
      const secretValue = "super-secret-password-9876";
      const secretRef = SecretRef.make("secret-ref:0123456789abcdef0123456789abcdef");
      const env = yield* makeTestEnv({ secretValue });
      const caller = makeCaller({ runtimeMode: "approval-required" });

      yield* Effect.gen(function* () {
        const broker = yield* ComputerAutomationBroker;
        const stateStream = yield* broker.subscribeState;

        // First attempt is denied -> secretRef must NOT be consumed!
        const denyWatcher = yield* Effect.forkChild(
          stateStream.pipe(
            Stream.filter((snapshot) => snapshot.pendingApprovals.length > 0),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          ),
        );
        const deniedFiber = yield* Effect.forkChild(
          broker.act(caller, {
            action: "type",
            windowId: SLACK_WINDOW.windowId,
            elementToken: "s00000001:9",
            secretRef,
          }),
        );
        const pendingSnapshot = yield* Fiber.join(denyWatcher);
        const pendingApproval = pendingSnapshot.pendingApprovals[0]!;
        expect(pendingApproval.summary).not.toContain(secretValue);

        yield* broker.respondApproval({
          approvalId: pendingApproval.approvalId,
          decision: "deny",
        });
        const deniedErr = yield* Fiber.join(deniedFiber).pipe(Effect.flip);
        expect(deniedErr._tag).toBe("ComputerAutomationApprovalError");
        expect(env.tracker.consumedSecrets).toEqual([]);

        // Second attempt in full-access consumes secretRef and redacts result summary.
        const approved = yield* broker.act(makeCaller({ runtimeMode: "full-access" }), {
          action: "type",
          windowId: SLACK_WINDOW.windowId,
          elementToken: "s00000001:9",
          secretRef,
        });
        expect(env.tracker.consumedSecrets).toEqual([secretRef]);
        expect(env.tracker.acts.at(-1)?.text).toBe(secretValue);
        expect(env.tracker.acts.at(-1)?.redactText).toBe(true);
        expect(approved.summary).not.toContain(secretValue);
        expect(approved.summary).toContain("redacted secret");
      }).pipe(Effect.provide(env.layer));
    }),
  );
});
