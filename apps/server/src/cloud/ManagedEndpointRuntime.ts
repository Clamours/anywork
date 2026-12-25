import type {
  RelayGatewayCapabilities,
  RelayManagedEndpointRuntimeConfig,
} from "@t3tools/contracts/relay";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { RotatingFileSink, RotatingFileSinkError } from "@t3tools/shared/logging";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  acquireIrohLoopbackProxies,
  verifyIrohRemoteIngressHeader,
  type IrohRemoteIngressChannel,
} from "./IrohLoopbackGuards.ts";
import {
  buildIrohHostArgs,
  classifyIrohSidecarStderrLine,
  decodeSidecarReady,
  isIrohHealthReady,
  isLoopbackAdminAddr,
  notifyIrohSidecarNetworkChange,
  readIrohSidecarHealth,
  redactIrohSidecarOutput,
  requestIrohSidecarShutdown,
  updateIrohSidecarPolicy,
  type IrohPolicySyncInput,
  type IrohTunnelRuntimeInfo,
  type SidecarHealthResponse,
  type SidecarReadyEvent,
} from "./IrohTunnelSidecar.ts";

const isRotatingFileSinkError = Schema.is(RotatingFileSinkError);

const RELAY_CLIENT_LOG_FILE = "relay-client.ndjson";
const DEFAULT_IROH_RELAY_URLS = ["https://relay-sg.connect.anywork.im"] as const;
const DEFAULT_GATEWAY_CAPABILITIES: RelayGatewayCapabilities = {
  webhooks: true,
  guestLinks: true,
  hostedWeb: true,
};

const SIDECAR_READY_TIMEOUT = Duration.seconds(15);
const SIDECAR_ADMIN_TIMEOUT = Duration.seconds(5);
const SIDECAR_SHUTDOWN_TIMEOUT = Duration.millis(1_500);
const SIDECAR_HEALTH_INTERVAL = Duration.seconds(30);
const SIDECAR_UNHEALTHY_CHECKS_BEFORE_RESTART = 3;
const SIDECAR_UNHEALTHY_CHECKS_MAX = 30;
const RELAY_RESTART_STABLE_UPTIME_MS = 30_000;
const RELAY_RESTART_BACKOFF_BASE_MS = 1_000;
const RELAY_RESTART_BACKOFF_MAX_MS = 60_000;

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
    readonly setLocalOrigin: (origin: {
      readonly localHttpHost: string;
      readonly localHttpPort: number;
    }) => Effect.Effect<void>;
    readonly readIrohInfo: Effect.Effect<IrohTunnelRuntimeInfo | null>;
    readonly syncIrohPolicy: (policy: IrohPolicySyncInput) => Effect.Effect<boolean>;
    /** Verifies whether an incoming loopback request arrived via the active Iroh ingress guard. */
    readonly verifyRemoteIngress: (
      headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
    ) => Effect.Effect<IrohRemoteIngressChannel | null>;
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
    relayAuthToken: config.relayAuthToken ?? null,
  });
}

function originKey(origin: {
  readonly localHttpHost: string;
  readonly localHttpPort: number;
}): string {
  return `${origin.localHttpHost}:${origin.localHttpPort}`;
}

function encodeHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

interface ActiveIrohSidecar {
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
  readonly configKey: string;
  readonly originKey: string;
  readonly config: RelayManagedEndpointRuntimeConfig;
  readonly startedAtMillis: number;
  readonly adminAddr: string;
  readonly adminToken: string;
  readonly ingressSecret: string;
  readonly deviceProxyAddr: string;
  readonly gatewayProxyAddr: string;
  readonly latestInfo: Ref.Ref<IrohTunnelRuntimeInfo>;
  readonly lastHealth: Ref.Ref<SidecarHealthResponse | null>;
  readonly setCapabilities: (capabilities: RelayGatewayCapabilities) => void;
  readonly needsInitialRelayReconnect: Ref.Ref<boolean>;
  readonly consecutiveAdminFailures: Ref.Ref<number>;
}

const stopSidecar = (sidecar: ActiveIrohSidecar | null) =>
  sidecar
    ? Scope.close(sidecar.scope, Exit.void).pipe(
        Effect.tap(() =>
          Effect.logInfo("Iroh tunnel sidecar stopped", {
            pid: Number(sidecar.child.pid),
            tunnelId: sidecar.config.tunnelId,
            tunnelName: sidecar.config.tunnelName,
          }),
        ),
        Effect.ignore,
      )
    : Effect.void;

/** @public */
export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const relayClient = yield* RelayClient.RelayClient;
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const connectAllowed = ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy);
  const env = yield* HostProcess.Environment;
  const path = yield* Path.Path;
  const { stateDir, logsDir, port: configuredPort } = yield* ServerConfig.ServerConfig;
  const runtimeScope = yield* Effect.scope;

  const localOriginRef = yield* Ref.make({
    localHttpHost: "127.0.0.1",
    localHttpPort: configuredPort,
  });
  const desiredConfigRef = yield* Ref.make<RelayManagedEndpointRuntimeConfig | null>(null);
  const activeIrohRef = yield* Ref.make<ActiveIrohSidecar | null>(null);
  const lastPolicyRef = yield* Ref.make<IrohPolicySyncInput | null>(null);
  const restartDelayRef = yield* Ref.make(0);
  const unhealthyChecksBeforeRestartRef = yield* Ref.make(SIDECAR_UNHEALTHY_CHECKS_BEFORE_RESTART);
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

  const relayClientLogPath = path.join(logsDir, RELAY_CLIENT_LOG_FILE);
  const fallbackLoggers = yield* Effect.service(Logger.CurrentLoggers);
  let writeFailureReported = false;
  const relayClientLog = yield* Effect.try({
    try: () =>
      new RotatingFileSink({
        filePath: relayClientLogPath,
        maxBytes: 1024 * 1024,
        maxFiles: 2,
        throwOnError: true,
      }),
    catch: (cause) =>
      isRotatingFileSinkError(cause)
        ? cause
        : new RotatingFileSinkError({
            operation: "initialize",
            filePath: relayClientLogPath,
            cause,
          }),
  }).pipe(
    Effect.map((sink) =>
      Logger.make((options) => {
        try {
          const entry = Logger.formatJson.log(options);
          const bytes = Buffer.byteLength(entry) + 1;
          sink.write(
            bytes <= 1024 * 1024
              ? `${entry}\n`
              : `${JSON.stringify({
                  timestamp: options.date.toISOString(),
                  level: options.logLevel.toUpperCase(),
                  message: ["Relay client log entry omitted: exceeds 1 MiB", { bytes }],
                })}\n`,
          );
        } catch {
          if (!writeFailureReported) {
            writeFailureReported = true;
            for (const logger of fallbackLoggers) {
              logger.log({
                ...options,
                logLevel: "Warn",
                message: ["Relay client log unavailable", { filePath: relayClientLogPath }],
              });
            }
          }
        }
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Relay client log unavailable", {
        filePath: relayClientLogPath,
        cause: error,
      }).pipe(Effect.as(undefined)),
    ),
  );
  const withRelayClientLog = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    relayClientLog ? Effect.withLogger(effect, relayClientLog) : effect;

  const stopActiveIroh = Effect.gen(function* () {
    const current = yield* Ref.getAndSet(activeIrohRef, null);
    if (!current) return;
    yield* stopSidecar(current);
    yield* Queue.offer(readinessChanges, undefined);
  });

  const recordAdminSuccess = (sidecar: ActiveIrohSidecar) =>
    Effect.all([
      Ref.set(sidecar.consecutiveAdminFailures, 0),
      Ref.set(unhealthyChecksBeforeRestartRef, SIDECAR_UNHEALTHY_CHECKS_BEFORE_RESTART),
    ]).pipe(Effect.asVoid);

  const recordAdminFailure = Effect.fnUntraced(function* (
    sidecar: ActiveIrohSidecar,
    operation: "health" | "update-policy",
  ) {
    const failures = yield* Ref.updateAndGet(sidecar.consecutiveAdminFailures, (n) => n + 1);
    const threshold = yield* Ref.get(unhealthyChecksBeforeRestartRef);
    if (failures < threshold) return;
    const active = yield* Ref.get(activeIrohRef);
    if (active !== sidecar) return;
    yield* Ref.set(sidecar.consecutiveAdminFailures, 0);
    yield* Ref.set(
      unhealthyChecksBeforeRestartRef,
      Math.min(threshold * 2, SIDECAR_UNHEALTHY_CHECKS_MAX),
    );
    yield* Effect.logWarning("Iroh tunnel sidecar is unresponsive; restarting it", {
      pid: Number(sidecar.child.pid),
      consecutiveFailures: failures,
      operation,
      tunnelId: sidecar.config.tunnelId,
      tunnelName: sidecar.config.tunnelName,
    });
    yield* sidecar.child.kill().pipe(Effect.ignore);
  });

  const probeSidecarHealth = Effect.fnUntraced(function* (sidecar: ActiveIrohSidecar) {
    const result = yield* readIrohSidecarHealth({
      httpClient,
      adminAddr: sidecar.adminAddr,
      adminToken: sidecar.adminToken,
      timeout: SIDECAR_ADMIN_TIMEOUT,
    }).pipe(Effect.result);
    if (Result.isFailure(result)) {
      yield* recordAdminFailure(sidecar, "health");
      return null;
    }
    const health = result.success;
    yield* recordAdminSuccess(sidecar);
    yield* Ref.set(sidecar.lastHealth, health);
    yield* Ref.update(sidecar.latestInfo, (prev) => ({
      ...prev,
      endpointId: health.endpointId,
      relayUrl: health.relayUrl,
      directAddrs: health.directAddrs,
    }));
    return health;
  });

  let reconcileConfig: (
    config: RelayManagedEndpointRuntimeConfig | null,
  ) => Effect.Effect<CloudManagedEndpointRuntimeStatus>;

  // Lives until sidecar exit and starts replacements; keep untraced to avoid lifetime spans.
  const superviseSidecar = Effect.fnUntraced(
    function* (sidecar: ActiveIrohSidecar) {
      const result = yield* Effect.result(sidecar.child.exitCode);
      const activeAtExit = yield* Ref.get(activeIrohRef);
      if (activeAtExit !== sidecar) return;

      const uptimeMillis = (yield* Clock.currentTimeMillis) - sidecar.startedAtMillis;
      // Back off outside the semaphore so config changes remain responsive; recheck config afterwards.
      const restartDelayMillis = yield* Ref.modify(restartDelayRef, (current) => {
        if (uptimeMillis >= RELAY_RESTART_STABLE_UPTIME_MS) {
          return [0, 0];
        }
        return [
          current,
          current === 0
            ? RELAY_RESTART_BACKOFF_BASE_MS
            : Math.min(current * 2, RELAY_RESTART_BACKOFF_MAX_MS),
        ];
      });
      if (restartDelayMillis > 0) {
        yield* Effect.logWarning("Iroh tunnel sidecar is crash-looping; delaying restart", {
          pid: Number(sidecar.child.pid),
          uptimeMillis,
          restartDelayMillis,
          tunnelId: sidecar.config.tunnelId,
          tunnelName: sidecar.config.tunnelName,
        });
        yield* Effect.sleep(Duration.millis(restartDelayMillis));
      }

      yield* reconcileSemaphore.withPermits(1)(
        Effect.gen(function* () {
          const active = yield* Ref.get(activeIrohRef);
          if (active !== sidecar) return;
          yield* Ref.set(activeIrohRef, null);
          yield* stopSidecar(sidecar);
          yield* Queue.offer(readinessChanges, undefined);

          const desiredConfig = yield* Ref.get(desiredConfigRef);
          if (
            shutdownSignalReceived ||
            !desiredConfig ||
            desiredConfig.providerKind !== "iroh" ||
            runtimeConfigKey(desiredConfig) !== sidecar.configKey
          ) {
            return;
          }

          yield* Effect.logWarning("Iroh tunnel sidecar exited; restarting", {
            pid: Number(sidecar.child.pid),
            ...(Result.isSuccess(result)
              ? { exitCode: Number(result.success) }
              : { cause: result.failure }),
            tunnelId: sidecar.config.tunnelId,
            tunnelName: sidecar.config.tunnelName,
          });
          yield* reconcileConfig(desiredConfig);
        }),
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("Iroh sidecar supervisor failed", { cause })),
  );

  // Readiness polling runs for the sidecar lifetime; keep this loop untraced.
  const watchSidecarReadiness = Effect.fnUntraced(function* (sidecar: ActiveIrohSidecar) {
    let lastReady: boolean | null = null;
    while (true) {
      yield* Effect.sleep(SIDECAR_HEALTH_INTERVAL);
      const active = yield* Ref.get(activeIrohRef);
      if (active !== sidecar) return;
      const health = yield* probeSidecarHealth(sidecar);
      if (health === null) {
        if (lastReady !== false) {
          lastReady = false;
          yield* Queue.offer(readinessChanges, undefined);
        }
        continue;
      }
      const ready = isIrohHealthReady(health);
      if (ready !== lastReady) {
        lastReady = ready;
        yield* Queue.offer(readinessChanges, undefined);
      }
    }
  });

  const observeSidecarStdout = (
    child: ChildProcessSpawner.ChildProcessHandle,
    config: RelayManagedEndpointRuntimeConfig,
    readyDeferred: Deferred.Deferred<Option.Option<SidecarReadyEvent>>,
    secrets: ReadonlyArray<string | null | undefined>,
  ) =>
    child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.map((line) => line.trim()),
      Stream.filter((line) => line.length > 0),
      Stream.runForEach((line) => {
        const parsed = decodeSidecarReady(line);
        if (Option.isSome(parsed)) {
          return Deferred.succeed(readyDeferred, parsed).pipe(Effect.asVoid);
        }
        return Effect.logDebug("Iroh sidecar stdout", {
          pid: Number(child.pid),
          tunnelId: config.tunnelId,
          tunnelName: config.tunnelName,
          output: redactIrohSidecarOutput(line, secrets),
        });
      }),
      Effect.ensuring(Deferred.succeed(readyDeferred, Option.none()).pipe(Effect.ignore)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Iroh sidecar stdout observer failed", {
          cause,
          pid: Number(child.pid),
          tunnelId: config.tunnelId,
          tunnelName: config.tunnelName,
        }),
      ),
    );

  const observeSidecarStderr = (
    child: ChildProcessSpawner.ChildProcessHandle,
    config: RelayManagedEndpointRuntimeConfig,
    secrets: ReadonlyArray<string | null | undefined>,
  ) =>
    child.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.map((line) => line.trim()),
      Stream.filter((line) => line.length > 0),
      Stream.runForEach((line) => {
        const attributes = {
          pid: Number(child.pid),
          tunnelId: config.tunnelId,
          tunnelName: config.tunnelName,
          output: redactIrohSidecarOutput(line, secrets),
        };
        switch (classifyIrohSidecarStderrLine(line)) {
          case "warning":
            return Effect.logWarning("Iroh sidecar reported a warning", attributes);
          case "info":
            return Effect.logInfo("Iroh sidecar output", attributes);
          case "debug":
            return Effect.logDebug("Iroh sidecar output", attributes);
        }
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Iroh sidecar stderr observer failed", {
          cause,
          pid: Number(child.pid),
          tunnelId: config.tunnelId,
          tunnelName: config.tunnelName,
        }),
      ),
    );

  reconcileConfig = Effect.fn("CloudManagedEndpointRuntime.reconcileConfig")(function* (
    config: RelayManagedEndpointRuntimeConfig | null,
  ): Effect.fn.Return<CloudManagedEndpointRuntimeStatus> {
    if (!connectAllowed || config === null) {
      yield* stopActiveIroh;
      return { status: "disabled" } satisfies CloudManagedEndpointRuntimeStatus;
    }

    if (config.providerKind !== "iroh") {
      yield* stopActiveIroh;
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

    const upstream = yield* Ref.get(localOriginRef);
    const nextConfigKey = runtimeConfigKey(config);
    const nextOriginKey = originKey(upstream);
    const current = yield* Ref.get(activeIrohRef);
    if (current?.configKey === nextConfigKey && current.originKey === nextOriginKey) {
      const isRunning = yield* current.child.isRunning.pipe(Effect.orElseSucceed(() => false));
      if (isRunning) {
        const info = yield* Ref.get(current.latestInfo);
        return {
          status: "running",
          providerKind: "iroh",
          pid: Number(current.child.pid),
          irohEndpointId: info.endpointId,
          ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
          ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
        } satisfies CloudManagedEndpointRuntimeStatus;
      }
    }

    yield* stopActiveIroh;

    const executable = yield* relayClient.resolve;
    if (executable.status !== "available") {
      return {
        status: "failed",
        providerKind: "iroh",
        failure: executable.status === "unsupported" ? "unsupported-platform" : "not-installed",
        reason:
          executable.status === "unsupported"
            ? `anywork-tunnel is unsupported on ${executable.platform}-${executable.arch}.`
            : "anywork-tunnel binary was not found. Build infra/iroh-tunnel or set ANYWORK_IROH_TUNNEL_PATH.",
        ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
        ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
      } satisfies CloudManagedEndpointRuntimeStatus;
    }

    const lastPolicy = yield* Ref.get(lastPolicyRef);
    let currentCapabilities: RelayGatewayCapabilities = {
      ...(lastPolicy?.capabilities ?? DEFAULT_GATEWAY_CAPABILITIES),
    };
    const initialDevicePeers = lastPolicy?.devicePeers ?? [];
    const initialGatewayPeers = lastPolicy?.gatewayPeers ?? config.gatewayPeers ?? [];
    const initialGatewayEnabled =
      currentCapabilities.webhooks ||
      currentCapabilities.guestLinks ||
      currentCapabilities.hostedWeb;

    const [adminTokenBytes, ingressSecretBytes] = yield* Effect.all([
      random.randomBytes(32),
      random.randomBytes(24),
    ]).pipe(Effect.orDie);
    const adminToken = encodeHex(adminTokenBytes);
    const ingressSecret = encodeHex(ingressSecretBytes);

    const connectorScope = yield* Scope.make("sequential");
    const failSpawn = (reason: string, cause?: unknown) =>
      Effect.logWarning("Failed to start anywork-tunnel Iroh sidecar", {
        reason,
        ...(cause !== undefined ? { cause } : {}),
        tunnelId: config.tunnelId,
        tunnelName: config.tunnelName,
      }).pipe(
        Effect.andThen(Scope.close(connectorScope, Exit.void).pipe(Effect.ignore)),
        Effect.as({
          status: "failed",
          providerKind: "iroh",
          failure: "spawn-failed",
          reason,
          ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
          ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
        } satisfies CloudManagedEndpointRuntimeStatus),
      );

    const proxiesResult = yield* acquireIrohLoopbackProxies({
      upstreamHost: upstream.localHttpHost,
      upstreamPort: upstream.localHttpPort,
      getCapabilities: () => currentCapabilities,
      ingressSecret,
    }).pipe(Effect.provideService(Scope.Scope, connectorScope), Effect.result);
    if (Result.isFailure(proxiesResult)) {
      return yield* failSpawn(proxiesResult.failure.message, proxiesResult.failure);
    }
    const proxies = proxiesResult.success;

    const keyFilePath = path.join(stateDir, "iroh-host.key");
    const args = buildIrohHostArgs({
      keyFilePath,
      deviceProxyAddr: proxies.deviceAddr,
      gatewayProxyAddr: proxies.gatewayAddr,
      relayUrls: config.relayUrls ?? DEFAULT_IROH_RELAY_URLS,
      initialDevicePeers,
      initialGatewayPeers,
      gatewayEnabled: initialGatewayEnabled,
    });
    const childEnv: Record<string, string | undefined> = {
      ...env,
      ANYWORK_TUNNEL_ADMIN_TOKEN: adminToken,
      ...(config.relayAuthToken ? { ANYWORK_RELAY_AUTH_TOKEN: config.relayAuthToken } : {}),
    };

    const spawnResult = yield* spawner
      .spawn(
        ChildProcess.make(executable.executablePath, [...args], {
          detached: false,
          shell: false,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          env: childEnv,
        }),
      )
      .pipe(Effect.provideService(Scope.Scope, connectorScope), Effect.result);
    if (Result.isFailure(spawnResult)) {
      return yield* failSpawn("anywork-tunnel sidecar failed to spawn.", spawnResult.failure);
    }
    const child = spawnResult.success;
    const redactedSecrets = [adminToken, config.relayAuthToken] as const;
    const readyDeferred = yield* Deferred.make<Option.Option<SidecarReadyEvent>>();

    // Start draining both stdout and stderr immediately so neither pipe can ever block startup.
    yield* Effect.forkIn(
      observeSidecarStdout(child, config, readyDeferred, redactedSecrets),
      connectorScope,
    );
    yield* Effect.forkIn(observeSidecarStderr(child, config, redactedSecrets), connectorScope);

    const readyOutcome = yield* Effect.raceFirst(
      Deferred.await(readyDeferred).pipe(
        Effect.map((event) => ({ _tag: "ready" as const, event })),
      ),
      Effect.result(child.exitCode).pipe(Effect.map((exit) => ({ _tag: "exited" as const, exit }))),
    ).pipe(Effect.timeoutOption(SIDECAR_READY_TIMEOUT));

    if (Option.isNone(readyOutcome)) {
      return yield* failSpawn(
        `anywork-tunnel did not report ready within ${Duration.toMillis(SIDECAR_READY_TIMEOUT)}ms.`,
      );
    }
    if (readyOutcome.value._tag === "exited") {
      return yield* failSpawn(
        "anywork-tunnel exited before reporting ready.",
        Result.isSuccess(readyOutcome.value.exit)
          ? { exitCode: Number(readyOutcome.value.exit.success) }
          : readyOutcome.value.exit.failure,
      );
    }
    if (Option.isNone(readyOutcome.value.event)) {
      return yield* failSpawn("anywork-tunnel closed stdout before reporting ready.");
    }
    const ready = readyOutcome.value.event.value;
    if (!isLoopbackAdminAddr(ready.adminAddr)) {
      return yield* failSpawn(`Refused non-loopback sidecar adminAddr: ${ready.adminAddr}`);
    }

    // Registered after `spawner.spawn`, so sequential LIFO cleanup sends graceful `/shutdown` before SIGTERM.
    yield* Scope.addFinalizer(
      connectorScope,
      child.isRunning.pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((running) =>
          running
            ? requestIrohSidecarShutdown({
                httpClient,
                adminAddr: ready.adminAddr,
                adminToken,
                timeout: SIDECAR_SHUTDOWN_TIMEOUT,
              })
            : Effect.void,
        ),
        Effect.ignore,
      ),
    );

    const initialInfo: IrohTunnelRuntimeInfo = {
      pid: Number(child.pid),
      endpointId: ready.endpointId,
      relayUrl: ready.relayUrl,
      directAddrs: ready.directAddrs,
      adminAddr: ready.adminAddr,
      deviceProxyAddr: proxies.deviceAddr,
      gatewayProxyAddr: proxies.gatewayAddr,
    };

    const sidecar: ActiveIrohSidecar = {
      child,
      scope: connectorScope,
      configKey: nextConfigKey,
      originKey: nextOriginKey,
      config,
      startedAtMillis: yield* Clock.currentTimeMillis,
      adminAddr: ready.adminAddr,
      adminToken,
      ingressSecret,
      deviceProxyAddr: proxies.deviceAddr,
      gatewayProxyAddr: proxies.gatewayAddr,
      latestInfo: yield* Ref.make(initialInfo),
      lastHealth: yield* Ref.make<SidecarHealthResponse | null>({
        endpointId: ready.endpointId,
        relayUrl: ready.relayUrl,
        directAddrs: ready.directAddrs,
      }),
      setCapabilities: (capabilities) => {
        currentCapabilities = { ...capabilities };
      },
      needsInitialRelayReconnect: yield* Ref.make(ready.relayUrl === null),
      consecutiveAdminFailures: yield* Ref.make(0),
    };

    // An interrupt before activeIrohRef owns the sidecar would leave it unwatched.
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* Ref.set(activeIrohRef, sidecar);
        // Supervisor lives in runtimeScope so Scope.close(sidecar.scope) never interrupts its own restart path.
        yield* Effect.forkIn(restore(superviseSidecar(sidecar)), runtimeScope);
        yield* Effect.forkIn(restore(watchSidecarReadiness(sidecar)), connectorScope);
      }),
    );

    yield* Queue.offer(tunnelConnections, undefined);
    yield* Queue.offer(readinessChanges, undefined);
    yield* Effect.logInfo("Iroh tunnel sidecar started", {
      pid: Number(child.pid),
      source: executable.source,
      endpointId: ready.endpointId,
      relayUrl: ready.relayUrl,
      tunnelId: config.tunnelId,
      tunnelName: config.tunnelName,
    });

    return {
      status: "running",
      providerKind: "iroh",
      pid: Number(child.pid),
      irohEndpointId: ready.endpointId,
      ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
      ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
    } satisfies CloudManagedEndpointRuntimeStatus;
  });

  const applyConfig: CloudManagedEndpointRuntime["Service"]["applyConfig"] = Effect.fn(
    "CloudManagedEndpointRuntime.applyConfig",
  )(
    (requested: RelayManagedEndpointRuntimeConfig | null) =>
      reconcileSemaphore.withPermits(1)(
        Effect.gen(function* () {
          const config = connectAllowed ? requested : null;
          const desired = yield* Ref.get(desiredConfigRef);
          const unchanged =
            desired !== null &&
            config !== null &&
            runtimeConfigKey(desired) === runtimeConfigKey(config);
          if (!unchanged) {
            yield* Ref.set(restartDelayRef, 0);
            yield* Ref.set(
              unhealthyChecksBeforeRestartRef,
              SIDECAR_UNHEALTHY_CHECKS_BEFORE_RESTART,
            );
            yield* Ref.set(lastPolicyRef, null);
          }
          yield* Ref.set(desiredConfigRef, config);
          return yield* reconcileConfig(config);
        }),
      ),
    withRelayClientLog,
  );

  const restartConnector: CloudManagedEndpointRuntime["Service"]["restartConnector"] = Effect.fn(
    "CloudManagedEndpointRuntime.restartConnector",
  )(function* (pid, stillDead) {
    const active = yield* Ref.get(activeIrohRef);
    if (!active || Number(active.child.pid) !== pid || !(yield* stillDead)) {
      return false;
    }
    yield* Effect.logWarning("Restarting Iroh tunnel sidecar after reachability failure", {
      pid,
      tunnelId: active.config.tunnelId,
      tunnelName: active.config.tunnelName,
    });
    return yield* active.child.kill().pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  }, reconcileSemaphore.withPermits(1));

  const inspectConnector = Effect.gen(function* () {
    const active = yield* Ref.get(activeIrohRef);
    if (!active || !(yield* active.child.isRunning.pipe(Effect.orElseSucceed(() => false)))) {
      return null;
    }
    const upstream = yield* Ref.get(localOriginRef);
    const health = yield* probeSidecarHealth(active);
    return {
      pid: Number(active.child.pid),
      readyConnections: health === null ? null : isIrohHealthReady(health) ? 1 : 0,
      hostname: active.config.tunnelName ?? null,
      origin: `http://${upstream.localHttpHost}:${upstream.localHttpPort}`,
      protocol: "iroh-quic",
    } satisfies ConnectorFacts;
  });

  const readIrohInfo = Effect.gen(function* () {
    const active = yield* Ref.get(activeIrohRef);
    if (!active || !(yield* active.child.isRunning.pipe(Effect.orElseSucceed(() => false)))) {
      return null;
    }
    yield* probeSidecarHealth(active);
    const currentInfo = yield* Ref.get(active.latestInfo);
    return currentInfo.relayUrl
      ? currentInfo
      : {
          ...currentInfo,
          relayUrl: active.config.relayUrls?.[0] ?? null,
        };
  });

  const syncIrohPolicy = Effect.fn("CloudManagedEndpointRuntime.syncIrohPolicy")(function* (
    policy: IrohPolicySyncInput,
  ) {
    const active = yield* Ref.get(activeIrohRef);
    if (!active || !(yield* active.child.isRunning.pipe(Effect.orElseSucceed(() => false)))) {
      return false;
    }
    yield* Ref.set(lastPolicyRef, policy);
    active.setCapabilities(policy.capabilities);

    const result = yield* updateIrohSidecarPolicy({
      httpClient,
      adminAddr: active.adminAddr,
      adminToken: active.adminToken,
      policy,
      timeout: SIDECAR_ADMIN_TIMEOUT,
    }).pipe(Effect.result);
    if (Result.isFailure(result)) {
      yield* Effect.logWarning("Failed to hot-update Iroh tunnel policy", {
        cause: result.failure,
      });
      yield* recordAdminFailure(active, "update-policy");
      return false;
    }

    yield* recordAdminSuccess(active);
    if (yield* Ref.getAndSet(active.needsInitialRelayReconnect, false)) {
      yield* notifyIrohSidecarNetworkChange({
        httpClient,
        adminAddr: active.adminAddr,
        adminToken: active.adminToken,
        timeout: SIDECAR_ADMIN_TIMEOUT,
      }).pipe(Effect.ignore);
    }
    return true;
  });

  // Per-request verification inside the enclosing HTTP request span; keep untraced.
  const verifyRemoteIngress = Effect.fnUntraced(function* (
    headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
  ) {
    const active = yield* Ref.get(activeIrohRef);
    if (!active) return null;
    return verifyIrohRemoteIngressHeader(headers, active.ingressSecret);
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
    readIrohInfo,
    syncIrohPolicy,
    verifyRemoteIngress,
  });

  yield* Effect.addFinalizer(() => runtime.applyConfig(null));
  return runtime;
});

export const layer = Layer.effect(CloudManagedEndpointRuntime, make);
