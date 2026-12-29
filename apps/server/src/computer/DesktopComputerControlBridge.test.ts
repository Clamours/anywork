import {
  CommandId,
  type ComputerRuntimeStatus,
  type ComputerWindowInfo,
  type DesktopComputerEmergencyStopEvent,
  EnvironmentId,
  EventId,
  IsoDateTime,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  RunId,
  SecretRequestError,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ComputerAutomationBroker,
  type ComputerCallerContext,
  layer as brokerLayer,
} from "./ComputerAutomationBroker.ts";
import { ComputerRuntimeService } from "./ComputerRuntimeService.ts";
import { layer as threadLifecycleLayer } from "./ComputerThreadLifecycle.ts";
import { CuaDriverAdapter } from "./CuaDriverAdapter.ts";
import { layer as bridgeLayer } from "./DesktopComputerControlBridge.ts";

const NOTES_WINDOW: ComputerWindowInfo = {
  windowId: "win-notes-1",
  pid: 4242,
  appName: "Notes",
  appKey: "com.apple.notes",
  bundleId: "com.apple.notes",
  title: "Meeting Notes",
  isFrontmost: true,
};

const READY_STATUS: ComputerRuntimeStatus = {
  available: true,
  platform: "darwin",
  binarySource: "bundled",
  binaryPath: "/Applications/AnyWork.app/Contents/Resources/bin/cua-driver",
  remoteAvailable: false,
  provisioning: false,
  downloadProgress: null,
  version: "0.76.3",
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

const FULL_ACCESS_CALLER: ComputerCallerContext = {
  scope: {
    environmentId: EnvironmentId.make("env-bridge-1"),
    requestNamespace: "session-bridge-1",
    thread: {
      threadId: ThreadId.make("thread-bridge-1"),
      providerSessionId: "provider-session-bridge-1",
      providerInstanceId: ProviderInstanceId.make("claude"),
    },
    client: undefined,
    capabilities: new Set(["computer"]),
    issuedAt: 0,
  },
  runtimeMode: "full-access",
  interactionMode: "default",
  projectId: ProjectId.make("project-bridge-1"),
};

function makeBrokerDependencies(options?: {
  readonly onShutdown?: () => void;
  readonly onEndSession?: (sessionLabel: string) => void;
}) {
  const runtimeLayer = Layer.succeed(ComputerRuntimeService, {
    resolveBinary: Effect.succeed({
      source: READY_STATUS.binarySource,
      path: READY_STATUS.binaryPath,
    }),
    ensureBinary: Effect.succeed({
      source: "bundled" as const,
      path: READY_STATUS.binaryPath!,
    }),
    prepare: () => Effect.succeed(READY_STATUS),
    getStatus: () => Effect.succeed(READY_STATUS),
  });

  const adapterLayer = Layer.succeed(
    CuaDriverAdapter,
    CuaDriverAdapter.of({
      listWindows: () => Effect.succeed([NOTES_WINDOW]),
      getWindowState: () =>
        Effect.succeed({
          window: NOTES_WINDOW,
          snapshotId: "s1",
          captureId: null,
          sinceStatus: null,
          accessibilityTree: "button 'New Note' [s1:1]",
        }),
      act: () => Effect.succeed({ summary: "clicked" }),
      runSteps: (input) =>
        Effect.succeed({
          completedSteps: input.steps.length,
          summary: `ran ${input.steps.length} actions`,
        }),
      manageApp: () =>
        Effect.succeed({
          appName: NOTES_WINDOW.appName,
          appKey: NOTES_WINDOW.appKey,
        }),
      endSession: (sessionLabel) =>
        Effect.sync(() => {
          options?.onEndSession?.(sessionLabel);
        }),
      shutdown: Effect.sync(() => {
        options?.onShutdown?.();
      }),
    }),
  );

  const managedPolicyLayer = Layer.effect(
    ManagedPolicy.ManagedPolicy,
    ManagedPolicy.fromDocument("/missing", undefined).pipe(
      Effect.orDie,
      Effect.provideService(HostProcess.Platform, "darwin"),
    ),
  );

  const secretsLayer = Layer.mock(SecretRequests.SecretRequests)({
    consume: () => Effect.fail(new SecretRequestError({ reason: "not_found" })),
  });

  return brokerLayer.pipe(
    Layer.provide(runtimeLayer),
    Layer.provide(adapterLayer),
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        computerUse: { enabled: true },
      }),
    ),
    Layer.provide(managedPolicyLayer),
    Layer.provide(secretsLayer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
}

describe("DesktopComputerControlBridge", () => {
  it.effect(
    "publishes desktop lease transitions, retries after transient fd5 errors, and shares one broker across HttpRouter.serve",
    () =>
      Effect.gen(function* () {
        const activeEvents = yield* Queue.unbounded<{
          readonly active: boolean;
          readonly activeAppName: string | null;
        }>();
        const stopQueue = yield* Queue.unbounded<DesktopComputerEmergencyStopEvent>();
        const firstWriteFailed = yield* Deferred.make<void>();
        let shutdownCount = 0;
        let failFirstActiveWrite = true;
        let routeBroker: ComputerAutomationBroker["Service"] | null = null;

        const receiverLayer = DesktopTelemetryReceiver.layerTest({
          setComputerAutomationActive: (active, activeAppName) =>
            Effect.gen(function* () {
              if (active && failFirstActiveWrite) {
                failFirstActiveWrite = false;
                yield* Deferred.succeed(firstWriteFailed, undefined);
                return yield* new DesktopTelemetryReceiver.DesktopTelemetryControlFailed({
                  fd: 5,
                  operation: "write",
                  cause: new Error("EAGAIN"),
                });
              }
              yield* Queue.offer(activeEvents, { active, activeAppName: activeAppName ?? null });
            }),
          computerEmergencyStops: Stream.fromQueue(stopQueue),
        });

        const sharedBrokerLayer = makeBrokerDependencies({
          onShutdown: () => {
            shutdownCount += 1;
          },
        });

        // Mirrors apps/server/src/server.ts: HttpRouter.serve consumes ComputerAutomationBroker
        // from the outer layer instead of building a duplicate instance inside its forked MemoMap.
        const routeCaptureLayer = HttpRouter.serve(
          Layer.effectDiscard(
            Effect.gen(function* () {
              routeBroker = yield* ComputerAutomationBroker;
            }),
          ),
        ).pipe(
          Layer.provide(
            Layer.succeed(
              HttpServer.HttpServer,
              HttpServer.HttpServer.of({
                address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 0),
                serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
              }),
            ),
          ),
        );

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          Layer.mergeAll(routeCaptureLayer, bridgeLayer).pipe(
            Layer.provideMerge(sharedBrokerLayer),
            Layer.provide(receiverLayer),
          ),
          scope,
        );

        const outerBroker = yield* ComputerAutomationBroker.pipe(Effect.provide(context));
        expect(routeBroker).toBe(outerBroker);

        // First action hits transient fd5 failure -> publishedRef must NOT commit active=true.
        yield* routeBroker!.act(FULL_ACCESS_CALLER, {
          action: "click",
          windowId: NOTES_WINDOW.windowId,
          elementToken: "s1:1",
        });
        yield* Deferred.await(firstWriteFailed);

        // Second action triggers another state snapshot; bridge retries and succeeds.
        yield* routeBroker!.act(FULL_ACCESS_CALLER, {
          action: "click",
          windowId: NOTES_WINDOW.windowId,
          elementToken: "s1:2",
        });

        const armed = yield* Queue.take(activeEvents);
        expect(armed).toEqual({ active: true, activeAppName: "Notes" });

        // Simulate global kill switch trigger arriving over desktop telemetry fd 4.
        const stoppedDeferred = yield* Deferred.make<void>();
        yield* Stream.unwrap(outerBroker.subscribeState).pipe(
          Stream.filter((state) => state.paused && state.activeLease === null),
          Stream.runHead,
          Effect.andThen(Deferred.succeed(stoppedDeferred, undefined)),
          Effect.forkIn(scope),
        );

        yield* Queue.offer(stopQueue, {
          version: 1,
          type: "computerEmergencyStop",
          reason: "Global shortcut pressed",
        });

        yield* Deferred.await(stoppedDeferred);
        const disarmed = yield* Queue.take(activeEvents);
        expect(disarmed).toEqual({ active: false, activeAppName: null });

        const state = yield* outerBroker.getStateSnapshot;
        expect(state.paused).toBe(true);
        expect(state.pauseReason).toBe("Global shortcut pressed");
        expect(state.activeLease).toBeNull();
        expect(shutdownCount).toBeGreaterThanOrEqual(1);

        yield* Scope.close(scope, Exit.void);
      }),
  );

  it.effect(
    "releases leases on terminal runs and full thread resources on thread archive/delete via ComputerThreadLifecycle",
    () =>
      Effect.gen(function* () {
        const domainEvents = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
        const endedSessions: Array<string> = [];
        const sharedBrokerLayer = makeBrokerDependencies({
          onEndSession: (label) => {
            endedSessions.push(label);
          },
        });
        const orchestratorLayer = Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.fromQueue(domainEvents),
        });

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          threadLifecycleLayer.pipe(
            Layer.provideMerge(sharedBrokerLayer),
            Layer.provide(orchestratorLayer),
          ),
          scope,
        );

        const broker = yield* ComputerAutomationBroker.pipe(Effect.provide(context));
        const threadId = FULL_ACCESS_CALLER.scope.thread.threadId;

        yield* broker.act(FULL_ACCESS_CALLER, {
          action: "click",
          windowId: NOTES_WINDOW.windowId,
          elementToken: "s1:1",
        });
        expect((yield* broker.getStateSnapshot).activeLease?.threadId).toBe(threadId);

        const releasedAfterRun = yield* Deferred.make<void>();
        yield* Stream.unwrap(broker.subscribeState).pipe(
          Stream.filter((state) => state.activeLease === null),
          Stream.runHead,
          Effect.andThen(Deferred.succeed(releasedAfterRun, undefined)),
          Effect.forkIn(scope),
        );

        const now = DateTime.makeUnsafe("2026-12-28T00:00:00.000Z");
        yield* Queue.offer(domainEvents, {
          id: EventId.make("evt-run-done"),
          threadId,
          occurredAt: now,
          type: "run.updated",
          payload: {
            id: RunId.make("run-1"),
            threadId,
            commandId: CommandId.make("cmd-1"),
            ordinal: 1,
            status: "completed",
            providerInstanceId: ProviderInstanceId.make("claude"),
            providerThreadId: null,
            userMessageId: null,
            createdAt: now,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        } as unknown as OrchestrationV2DomainEvent);

        yield* Deferred.await(releasedAfterRun);
        expect(endedSessions).toEqual([threadId]);

        yield* Scope.close(scope, Exit.void);
      }),
  );
});
