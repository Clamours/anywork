import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  resolveIrohTunnelBinary,
  spawnIrohTunnelSidecar,
  type ActiveIrohTunnelSidecar,
  type IrohPolicySyncInput,
  type IrohTunnelRuntimeInfo,
} from "./IrohTunnelSidecar.ts";

const RESTART_INITIAL_DELAY_MS = 1_000;
const RESTART_MAX_DELAY_MS = 30_000;

class IrohSidecarRuntimeError extends Schema.TaggedError<IrohSidecarRuntimeError>()(
  "IrohSidecarRuntimeError",
  {
    operation: Schema.Literals(["spawn", "stop", "update-policy"]),
    cause: Schema.Defect(),
  },
) {}

export type CloudManagedEndpointRuntimeStatus =
  | {
      readonly status: "disabled";
    }
  | {
      readonly status: "failed";
      readonly providerKind: RelayManagedEndpointRuntimeConfig["providerKind"];
      readonly failure: "unsupported-platform" | "not-installed" | "spawn-failed";
      readonly reason: string;
      readonly tunnelId?: string;
      readonly tunnelName?: string;
    }
  | {
      readonly status: "running";
      readonly providerKind: "cloudflare_tunnel" | "iroh";
      readonly pid: number;
      readonly tunnelId?: string;
      readonly tunnelName?: string;
      readonly irohEndpointId?: string;
    }
  | {
      readonly status: "unsupported";
      readonly providerKind: RelayManagedEndpointRuntimeConfig["providerKind"];
    };

/** Runtime facts reported by the active Iroh tunnel sidecar. `null` fields are unknown yet. */
export interface ConnectorFacts {
  readonly pid: number;
  readonly readyConnections: number | null;
  readonly hostname: string | null;
  readonly origin: string | null;
  readonly protocol: string | null;
}

export class CloudManagedEndpointRuntime extends Context.Service<
  CloudManagedEndpointRuntime,
  {
    readonly applyConfig: (
      config: RelayManagedEndpointRuntimeConfig | null,
    ) => Effect.Effect<CloudManagedEndpointRuntimeStatus>;
    /** `null` when no tunnel sidecar is running. */
    readonly inspectConnector: Effect.Effect<ConnectorFacts | null>;
    readonly readinessChanged: Stream.Stream<void>;
    readonly recoveryRequests: Stream.Stream<RelayManagedEndpointRuntimeConfig>;
    readonly requestRecovery: (config: RelayManagedEndpointRuntimeConfig) => Effect.Effect<void>;
    readonly restartConnector: (
      pid: number,
      stillDead: Effect.Effect<boolean>,
    ) => Effect.Effect<boolean>;
    readonly tunnelConnected: Stream.Stream<void>;
    readonly withLinkStateLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly setLocalOrigin?: (origin: {
      readonly localHttpHost: string;
      readonly localHttpPort: number;
    }) => Effect.Effect<void>;
    readonly readIrohInfo?: Effect.Effect<IrohTunnelRuntimeInfo | null>;
    readonly syncIrohPolicy?: (policy: IrohPolicySyncInput) => Effect.Effect<boolean>;
  }
>()("t3/cloud/ManagedEndpointRuntime/CloudManagedEndpointRuntime") {}

export function isRetryableManagedEndpointRuntimeStatus(status: unknown): boolean {
  if (typeof status !== "object" || status === null || !("status" in status)) {
    return false;
  }
  if (status.status !== "failed" || !("failure" in status)) {
    return false;
  }
  return status.failure === "not-installed" || status.failure === "spawn-failed";
}

function runtimeConfigKey(config: RelayManagedEndpointRuntimeConfig): string {
  return JSON.stringify({
    providerKind: config.providerKind,
    connectorToken: config.connectorToken,
    tunnelId: config.tunnelId ?? null,
    tunnelName: config.tunnelName ?? null,
    endpointKey: config.endpointKey ?? null,
    relayUrls: config.relayUrls ?? null,
  });
}

interface ActiveIrohEntry {
  readonly configKey: string;
  readonly sidecar: ActiveIrohTunnelSidecar;
  readonly config: RelayManagedEndpointRuntimeConfig;
  needsInitialRelayReconnect: boolean;
}

/** @public */
export const make = Effect.gen(function* () {
  const connectAllowed = ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy);
  const env = yield* HostProcess.Environment;
  const path = yield* Path.Path;
  const { stateDir, port: configuredPort } = yield* ServerConfig.ServerConfig;
  const runtimeScope = yield* Effect.scope;

  const localOriginRef = yield* Ref.make({
    localHttpHost: "127.0.0.1",
    localHttpPort: configuredPort,
  });
  const desiredConfigRef = yield* Ref.make<RelayManagedEndpointRuntimeConfig | null>(null);
  const activeIrohRef = yield* Ref.make<ActiveIrohEntry | null>(null);
  const restartDelayRef = yield* Ref.make(RESTART_INITIAL_DELAY_MS);
  const reconcileSemaphore = yield* Semaphore.make(1);
  const linkStateSemaphore = yield* Semaphore.make(1);

  const recoveryRequests = yield* Queue.sliding<RelayManagedEndpointRuntimeConfig>(1);
  const tunnelConnections = yield* Queue.sliding<void>(1);
  const readinessChanges = yield* Queue.sliding<void>(1);

  let shutdownSignalReceived = false;
  const onShutdownSignal = () => {
    shutdownSignalReceived = true;
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.on("SIGINT", onShutdownSignal);
      process.on("SIGTERM", onShutdownSignal);
    }),
    () =>
      Effect.sync(() => {
        process.off("SIGINT", onShutdownSignal);
        process.off("SIGTERM", onShutdownSignal);
      }),
  );

  const stopActiveIroh = Effect.fn("CloudManagedEndpointRuntime.stopActiveIroh")(function* () {
    const current = yield* Ref.getAndSet(activeIrohRef, null);
    if (!current) return;
    yield* Effect.tryPromise({
      try: () => current.sidecar.stop(),
      catch: (cause) => new IrohSidecarRuntimeError({ operation: "stop", cause }),
    }).pipe(Effect.ignore);
    yield* Queue.offer(readinessChanges, undefined);
  });

  const applyConfigUnlocked = Effect.fn("CloudManagedEndpointRuntime.applyConfigUnlocked")(
    function* (
      config: RelayManagedEndpointRuntimeConfig | null,
      forceRestart = false,
    ): Effect.fn.Return<CloudManagedEndpointRuntimeStatus> {
      if (!connectAllowed || config === null) {
        yield* Ref.set(desiredConfigRef, null);
        yield* stopActiveIroh();
        return { status: "disabled" } satisfies CloudManagedEndpointRuntimeStatus;
      }

      if (config.providerKind !== "iroh") {
        yield* Ref.set(desiredConfigRef, null);
        yield* stopActiveIroh();
        return {
          status: "failed",
          providerKind: config.providerKind,
          failure: "unsupported-platform",
          reason:
            "Legacy cloudflared tunnels were removed. Relink this environment to use AnyWork Connect (Iroh).",
          ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
          ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
        } satisfies CloudManagedEndpointRuntimeStatus;
      }

      yield* Ref.set(desiredConfigRef, config);
      const nextConfigKey = runtimeConfigKey(config);
      const current = yield* Ref.get(activeIrohRef);
      if (!forceRestart && current?.configKey === nextConfigKey && current.sidecar.isRunning()) {
        return {
          status: "running",
          providerKind: "iroh",
          pid: current.sidecar.info.pid,
          irohEndpointId: current.sidecar.info.endpointId,
          ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
          ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
        } satisfies CloudManagedEndpointRuntimeStatus;
      }

      yield* stopActiveIroh();

      const executablePath = resolveIrohTunnelBinary(env);
      if (!executablePath) {
        return {
          status: "failed",
          providerKind: "iroh",
          failure: "not-installed",
          reason:
            "anywork-tunnel binary was not found. Build infra/iroh-tunnel or set ANYWORK_IROH_TUNNEL_PATH.",
          ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
          ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
        } satisfies CloudManagedEndpointRuntimeStatus;
      }

      const upstream = yield* Ref.get(localOriginRef);
      const keyFilePath = path.join(stateDir, "iroh-host.key");
      const spawned = yield* Effect.tryPromise({
        try: () =>
          spawnIrohTunnelSidecar({
            executablePath,
            keyFilePath,
            upstreamHost: upstream.localHttpHost,
            upstreamPort: upstream.localHttpPort,
            relayUrls: config.relayUrls ?? ["https://relay-sg.connect.anywork.im"],
            relayAuthToken: config.relayAuthToken ?? null,
            initialGatewayPeers: config.gatewayPeers ?? [],
            initialCapabilities: {
              webhooks: true,
              guestLinks: true,
              hostedWeb: true,
            },
          }),
        catch: (cause) => new IrohSidecarRuntimeError({ operation: "spawn", cause }),
      }).pipe(Effect.result);

      if (spawned._tag === "Failure") {
        yield* Effect.logWarning("Failed to start anywork-tunnel Iroh sidecar", {
          cause: spawned.failure,
        });
        return {
          status: "failed",
          providerKind: "iroh",
          failure: "spawn-failed",
          reason:
            spawned.failure instanceof Error
              ? spawned.failure.message
              : "anywork-tunnel sidecar failed to start.",
          ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
          ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
        } satisfies CloudManagedEndpointRuntimeStatus;
      }

      const sidecar = spawned.success;
      const entry: ActiveIrohEntry = {
        configKey: nextConfigKey,
        sidecar,
        config,
        needsInitialRelayReconnect: sidecar.info.relayUrl === null,
      };
      yield* Ref.set(activeIrohRef, entry);
      yield* Ref.set(restartDelayRef, RESTART_INITIAL_DELAY_MS);
      yield* Queue.offer(tunnelConnections, undefined);
      yield* Queue.offer(readinessChanges, undefined);
      yield* Effect.logInfo("Iroh tunnel sidecar started", {
        pid: sidecar.info.pid,
        endpointId: sidecar.info.endpointId,
        relayUrl: sidecar.info.relayUrl,
        tunnelName: config.tunnelName,
      });

      // Supervise unexpected exits with bounded exponential backoff while config remains desired.
      yield* Effect.promise(() => sidecar.onExit).pipe(
        Effect.flatMap(({ code, signal }) =>
          Effect.gen(function* () {
            const live = yield* Ref.get(activeIrohRef);
            if (live !== entry) return;
            yield* Ref.set(activeIrohRef, null);
            yield* Queue.offer(readinessChanges, undefined);
            if (shutdownSignalReceived) return;
            const desired = yield* Ref.get(desiredConfigRef);
            if (!desired || runtimeConfigKey(desired) !== nextConfigKey) return;
            const delayMs = yield* Ref.getAndUpdate(restartDelayRef, (prev) =>
              Math.min(prev * 2, RESTART_MAX_DELAY_MS),
            );
            yield* Effect.logWarning(
              "Iroh tunnel sidecar exited unexpectedly; scheduling restart",
              {
                code,
                signal,
                delayMs,
              },
            );
            yield* Effect.sleep(`${delayMs} millis`);
            const stillDesired = yield* Ref.get(desiredConfigRef);
            if (
              !shutdownSignalReceived &&
              stillDesired &&
              runtimeConfigKey(stillDesired) === nextConfigKey
            ) {
              yield* reconcileSemaphore.withPermits(1)(applyConfigUnlocked(stillDesired));
            }
          }),
        ),
        Effect.ignore,
        Effect.forkIn(runtimeScope),
      );

      return {
        status: "running",
        providerKind: "iroh",
        pid: sidecar.info.pid,
        irohEndpointId: sidecar.info.endpointId,
        ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
        ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
      } satisfies CloudManagedEndpointRuntimeStatus;
    },
  );

  const applyConfig: CloudManagedEndpointRuntime["Service"]["applyConfig"] = Effect.fn(
    "CloudManagedEndpointRuntime.applyConfig",
  )(function (config) {
    return reconcileSemaphore.withPermits(1)(applyConfigUnlocked(config));
  });

  const restartConnector: CloudManagedEndpointRuntime["Service"]["restartConnector"] = Effect.fn(
    "CloudManagedEndpointRuntime.restartConnector",
  )(function (pid, stillDead) {
    return reconcileSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(activeIrohRef);
        if (!current || current.sidecar.info.pid !== pid) {
          return false;
        }
        if (!(yield* stillDead)) {
          return false;
        }
        const desired = yield* Ref.get(desiredConfigRef);
        if (!desired) return false;
        yield* applyConfigUnlocked(desired, true);
        return true;
      }),
    );
  });

  const inspectConnector = Effect.gen(function* () {
    const active = yield* Ref.get(activeIrohRef);
    if (!active || !active.sidecar.isRunning()) {
      return null;
    }
    const upstream = yield* Ref.get(localOriginRef);
    return {
      pid: active.sidecar.info.pid,
      readyConnections: 1,
      hostname: active.config.tunnelName ?? null,
      origin: `http://${upstream.localHttpHost}:${upstream.localHttpPort}`,
      protocol: "iroh-quic",
    } satisfies ConnectorFacts;
  });

  const runtime = CloudManagedEndpointRuntime.of({
    applyConfig,
    inspectConnector,
    readinessChanged: Stream.fromQueue(readinessChanges),
    recoveryRequests: Stream.fromQueue(recoveryRequests),
    requestRecovery: Effect.fn("CloudManagedEndpointRuntime.requestRecovery")(function (config) {
      return Queue.offer(recoveryRequests, config).pipe(Effect.asVoid);
    }),
    restartConnector,
    tunnelConnected: Stream.fromQueue(tunnelConnections),
    withLinkStateLock: linkStateSemaphore.withPermits(1),
    setLocalOrigin: Effect.fn("CloudManagedEndpointRuntime.setLocalOrigin")(function* (origin) {
      yield* Ref.set(localOriginRef, origin);
    }),
    readIrohInfo: Ref.get(activeIrohRef).pipe(
      Effect.flatMap((active) => {
        if (!active || !active.sidecar.isRunning()) return Effect.succeed(null);
        return Effect.tryPromise({
          try: () => active.sidecar.readHealth(),
          catch: () => active.sidecar.info,
        }).pipe(
          Effect.orElseSucceed(() => active.sidecar.info),
          Effect.map((currentInfo) =>
            currentInfo.relayUrl
              ? currentInfo
              : {
                  ...currentInfo,
                  relayUrl: active.config.relayUrls?.[0] ?? null,
                },
          ),
        );
      }),
    ),
    syncIrohPolicy: Effect.fn("CloudManagedEndpointRuntime.syncIrohPolicy")(function* (policy) {
      const active = yield* Ref.get(activeIrohRef);
      if (!active || !active.sidecar.isRunning()) return false;
      const result = yield* Effect.tryPromise({
        try: () => active.sidecar.updatePolicy(policy),
        catch: (cause) => new IrohSidecarRuntimeError({ operation: "update-policy", cause }),
      }).pipe(Effect.result);
      if (result._tag === "Failure") {
        yield* Effect.logWarning("Failed to hot-update Iroh tunnel policy", {
          cause: result.failure,
        });
        return false;
      }
      if (active.needsInitialRelayReconnect) {
        active.needsInitialRelayReconnect = false;
        yield* Effect.tryPromise({
          try: () => active.sidecar.notifyNetworkChange(),
          catch: (cause) => new IrohSidecarRuntimeError({ operation: "update-policy", cause }),
        }).pipe(Effect.ignore);
      }
      return true;
    }),
  });

  yield* Effect.addFinalizer(() => runtime.applyConfig(null));
  return runtime;
});

export const layer = Layer.effect(CloudManagedEndpointRuntime, make);
