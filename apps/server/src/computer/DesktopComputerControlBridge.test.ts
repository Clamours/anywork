import {
  type ComputerRuntimeStatus,
  type ComputerWindowInfo,
  type DesktopComputerEmergencyStopEvent,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  SecretRequestError,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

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

describe("DesktopComputerControlBridge", () => {
  it.effect(
    "publishes desktop lease transitions and executes emergency stops from the desktop host",
    () =>
      Effect.gen(function* () {
        const activeEvents = yield* Queue.unbounded<{
          readonly active: boolean;
          readonly activeAppName: string | null;
        }>();
        const stopQueue = yield* Queue.unbounded<DesktopComputerEmergencyStopEvent>();
        let shutdownCount = 0;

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
                accessibilityTree: "button 'New Note' [s1:1]",
              }),
            act: () => Effect.succeed({ summary: "clicked" }),
            manageApp: () =>
              Effect.succeed({
                appName: NOTES_WINDOW.appName,
                appKey: NOTES_WINDOW.appKey,
              }),
            shutdown: Effect.sync(() => {
              shutdownCount += 1;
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

        const receiverLayer = DesktopTelemetryReceiver.layerTest({
          setComputerAutomationActive: (active, activeAppName) =>
            Queue.offer(activeEvents, { active, activeAppName: activeAppName ?? null }).pipe(
              Effect.asVoid,
            ),
          computerEmergencyStops: Stream.fromQueue(stopQueue),
        });

        const sharedBrokerLayer = brokerLayer.pipe(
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

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          Layer.mergeAll(
            sharedBrokerLayer,
            bridgeLayer.pipe(Layer.provide(sharedBrokerLayer), Layer.provide(receiverLayer)),
          ),
          scope,
        );

        const broker = yield* ComputerAutomationBroker.pipe(Effect.provide(context));
        yield* broker.act(FULL_ACCESS_CALLER, {
          action: "click",
          windowId: NOTES_WINDOW.windowId,
          elementToken: "s1:1",
        });

        const armed = yield* Queue.take(activeEvents);
        expect(armed).toEqual({ active: true, activeAppName: "Notes" });

        // Simulate global kill switch trigger arriving over desktop telemetry fd 4.
        const stoppedDeferred = yield* Deferred.make<void>();
        yield* Stream.unwrap(broker.subscribeState).pipe(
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

        const state = yield* broker.getStateSnapshot;
        expect(state.paused).toBe(true);
        expect(state.pauseReason).toBe("Global shortcut pressed");
        expect(state.activeLease).toBeNull();
        expect(shutdownCount).toBeGreaterThanOrEqual(1);

        yield* Scope.close(scope, Exit.void);
      }),
  );
});
