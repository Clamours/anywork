import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  INTERNAL_REMOTE_CHANNEL_HEADER,
  INTERNAL_REMOTE_INGRESS_HEADER,
} from "./IrohLoopbackGuards.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";

const HOST_ENDPOINT_ID = "a".repeat(64);
const DEVICE_PEER_ID = "b".repeat(64);
const GATEWAY_PEER_ID = "c".repeat(64);

const BASE_IROH_CONFIG: RelayManagedEndpointRuntimeConfig = {
  providerKind: "iroh",
  connectorToken: "0123456789abcdef",
  endpointKey: "0123456789abcdef",
  tunnelId: "0123456789abcdef",
  tunnelName: "0123456789abcdef.connect.anywork.im",
  relayUrls: ["https://relay-sg.connect.anywork.im"],
  relayAuthToken: "relay-secret-token-1",
  gatewayPeers: [GATEWAY_PEER_ID],
};

const layerRelayClientAvailable = Layer.succeed(
  RelayClient.RelayClient,
  RelayClient.RelayClient.of({
    resolve: Effect.succeed({
      status: "available",
      executablePath: "/mock/bin/anywork-tunnel",
      source: "managed",
      version: RelayClient.ANYWORK_TUNNEL_VERSION,
    }),
    install: Effect.die("unused"),
    installWithProgress: () => Effect.die("unused"),
    pruneManagedVersions: Effect.void,
  }),
);

const layerRelayClientMissing = Layer.succeed(
  RelayClient.RelayClient,
  RelayClient.RelayClient.of({
    resolve: Effect.succeed({
      status: "missing",
      version: RelayClient.ANYWORK_TUNNEL_VERSION,
    }),
    install: Effect.die("unused"),
    installWithProgress: () => Effect.die("unused"),
    pruneManagedVersions: Effect.void,
  }),
);

const unusedHttpClient = HttpClient.make(() => Effect.die("unexpected http request"));

const encodeLine = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);

const decodeLogEntry = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      level: Schema.String,
      message: Schema.Tuple([Schema.String, Schema.Unknown]),
    }),
  ),
);

function readCommandInfo(command: ChildProcess.Command): {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
} {
  if (!ChildProcess.isStandardCommand(command)) {
    return { command: "", args: [], env: {} };
  }
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(command.options.env ?? {})) {
    env[key] = Redacted.isRedacted(value) ? String(Redacted.value(value)) : value;
  }
  return {
    command: command.command,
    args: command.args.map((arg) => (typeof arg === "string" ? arg : String(arg))),
    env,
  };
}

interface SpawnedMockProcess {
  readonly pid: number;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exit: (code?: number) => Effect.Effect<void>;
  readonly pushStderr: (line: string) => Effect.Effect<void>;
  readonly endStderr: () => Effect.Effect<void>;
  readonly killed: Deferred.Deferred<void>;
}

const makeMockProcess = (input: {
  readonly pid: number;
  readonly command: ChildProcess.Command;
  readonly readyEvent?: Record<string, unknown> | null;
  readonly initialStderrLines?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const info = readCommandInfo(input.command);
    let running = true;
    const exitDeferred = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
    const killedDeferred = yield* Deferred.make<void>();
    const stderrQueue = yield* Queue.unbounded<Uint8Array, Cause.Done>();

    for (const line of input.initialStderrLines ?? []) {
      yield* Queue.offer(stderrQueue, new TextEncoder().encode(`${line}\n`));
    }

    const finish = (code = 0) =>
      Effect.gen(function* () {
        running = false;
        yield* Queue.end(stderrQueue).pipe(Effect.ignore);
        yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(code)).pipe(
          Effect.ignore,
        );
      });

    const handle = ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(input.pid),
      exitCode: Deferred.await(exitDeferred),
      isRunning: Effect.sync(() => running),
      kill: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(killedDeferred, undefined).pipe(Effect.ignore);
          yield* finish(0);
        }),
      unref: Effect.succeed(Effect.void),
      stdin: Sink.drain,
      stdout:
        input.readyEvent === null
          ? Stream.empty
          : Stream.make(
              encodeLine(
                input.readyEvent ?? {
                  event: "ready",
                  mode: "host",
                  endpointId: HOST_ENDPOINT_ID,
                  relayUrl: "https://relay-sg.connect.anywork.im",
                  directAddrs: ["127.0.0.1:41641"],
                  adminAddr: "127.0.0.1:45555",
                },
              ),
            ),
      stderr: Stream.fromQueue(stderrQueue),
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
    });

    const proc: SpawnedMockProcess = {
      pid: input.pid,
      command: info.command,
      args: info.args,
      env: info.env,
      exit: finish,
      pushStderr: (line) =>
        Queue.offer(stderrQueue, new TextEncoder().encode(`${line}\n`)).pipe(Effect.asVoid),
      endStderr: () => Queue.end(stderrQueue).pipe(Effect.asVoid),
      killed: killedDeferred,
    };
    return { handle, proc } as const;
  });

const buildRuntime = (options: {
  readonly spawner: ReturnType<typeof ChildProcessSpawner.make>;
  readonly httpClient?: HttpClient.HttpClient;
  readonly relayClientLayer?: Layer.Layer<RelayClient.RelayClient>;
  readonly env?: Readonly<Record<string, string | undefined>>;
}) =>
  Effect.gen(function* () {
    const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "anywork-runtime-" });
    const deps = Layer.mergeAll(
      ManagedPolicy.layerTest(),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, options.spawner),
      Layer.succeed(HttpClient.HttpClient, options.httpClient ?? unusedHttpClient),
      options.relayClientLayer ?? layerRelayClientAvailable,
      Layer.succeed(HostProcess.Environment, options.env ?? {}),
      configLayer,
    ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
    const context = yield* Layer.build(
      Layer.merge(ManagedEndpointRuntime.layer, configLayer).pipe(Layer.provide(deps)),
    );
    const runtime = yield* Effect.service(ManagedEndpointRuntime.CloudManagedEndpointRuntime).pipe(
      Effect.provide(context),
    );
    const config = yield* Effect.service(ServerConfig.ServerConfig).pipe(Effect.provide(context));
    return { runtime, config } as const;
  });

const jsonResponse = (request: HttpClientRequest.HttpClientRequest, body: unknown, status = 200) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

describe("CloudManagedEndpointRuntime (Iroh)", () => {
  it("classifies retryable runtime failures", () => {
    expect(
      ManagedEndpointRuntime.isRetryableManagedEndpointRuntimeStatus({
        status: "failed",
        failure: "not-installed",
      }),
    ).toBe(true);
    expect(
      ManagedEndpointRuntime.isRetryableManagedEndpointRuntimeStatus({
        status: "failed",
        failure: "spawn-failed",
      }),
    ).toBe(true);
    expect(
      ManagedEndpointRuntime.isRetryableManagedEndpointRuntimeStatus({
        status: "failed",
        failure: "unsupported-platform",
      }),
    ).toBe(false);
    expect(
      ManagedEndpointRuntime.isRetryableManagedEndpointRuntimeStatus({ status: "disabled" }),
    ).toBe(false);
  });

  it.effect("returns disabled when cleared and rejects legacy cloudflared configs", () =>
    Effect.gen(function* () {
      const spawner = ChildProcessSpawner.make(() => Effect.die("unused"));
      const { runtime } = yield* buildRuntime({
        spawner,
        relayClientLayer: layerRelayClientMissing,
      });
      expect(yield* runtime.applyConfig(null)).toEqual({ status: "disabled" });
      expect(yield* runtime.inspectConnector).toBeNull();

      const legacy = yield* runtime.applyConfig({
        providerKind: "cloudflare_tunnel",
        connectorToken: "legacy-token",
        tunnelId: "legacy-id",
      });
      expect(legacy).toMatchObject({
        status: "failed",
        providerKind: "cloudflare_tunnel",
        failure: "unsupported-platform",
        tunnelId: "legacy-id",
      });
    }),
  );

  it.effect("reports not-installed when RelayClient reports missing", () =>
    Effect.gen(function* () {
      const spawner = ChildProcessSpawner.make(() => Effect.die("unused"));
      const { runtime } = yield* buildRuntime({
        spawner,
        relayClientLayer: layerRelayClientMissing,
      });
      const result = yield* runtime.applyConfig(BASE_IROH_CONFIG);
      expect(result).toMatchObject({
        status: "failed",
        providerKind: "iroh",
        failure: "not-installed",
      });
    }),
  );

  it.effect("rejects non-loopback adminAddr reported by the sidecar", () =>
    Effect.gen(function* () {
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          const { handle } = yield* makeMockProcess({
            pid: 101,
            command,
            readyEvent: {
              event: "ready",
              mode: "host",
              endpointId: HOST_ENDPOINT_ID,
              relayUrl: "https://relay-sg.connect.anywork.im",
              directAddrs: [],
              adminAddr: "0.0.0.0:45555",
            },
          });
          yield* Effect.addFinalizer(() => handle.kill().pipe(Effect.ignore));
          return handle;
        }),
      );
      const { runtime } = yield* buildRuntime({ spawner });
      const result = yield* runtime.applyConfig(BASE_IROH_CONFIG);
      expect(result).toMatchObject({
        status: "failed",
        providerKind: "iroh",
        failure: "spawn-failed",
      });
      expect(yield* runtime.inspectConnector).toBeNull();
    }),
  );

  it.effect(
    "drains stderr into relay-client.ndjson with secret redaction, reports real /health readiness, and requests graceful shutdown",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawned = yield* Queue.unbounded<SpawnedMockProcess>();
        const shutdownCalled = yield* Deferred.make<void>();
        const stderrDrained = yield* Deferred.make<void>();
        let healthPayload: { relayUrl: string | null; directAddrs: Array<string> } = {
          relayUrl: null,
          directAddrs: [],
        };

        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const info = readCommandInfo(command);
            const adminToken = info.env.ANYWORK_TUNNEL_ADMIN_TOKEN ?? "";
            const { handle, proc } = yield* makeMockProcess({
              pid: 201,
              command,
              readyEvent: {
                event: "ready",
                mode: "host",
                endpointId: HOST_ENDPOINT_ID,
                relayUrl: null,
                directAddrs: [],
                adminAddr: "127.0.0.1:45556",
              },
              initialStderrLines: [
                JSON.stringify({
                  level: "WARN",
                  fields: {
                    message: `leaked ${adminToken} and ${BASE_IROH_CONFIG.relayAuthToken}`,
                  },
                }),
              ],
            });
            // Wrap stderr stream with an onEnd signal so we deterministically wait for drain before asserting disk contents.
            const trackedHandle = ChildProcessSpawner.makeHandle({
              ...handle,
              stderr: handle.stderr.pipe(
                Stream.onEnd(Deferred.succeed(stderrDrained, undefined).pipe(Effect.asVoid)),
              ),
            });
            yield* Effect.addFinalizer(() => trackedHandle.kill().pipe(Effect.ignore));
            yield* Queue.offer(spawned, proc);
            return trackedHandle;
          }),
        );

        const httpClient = HttpClient.make((request) => {
          if (request.url.endsWith("/health")) {
            return Effect.succeed(
              jsonResponse(request, {
                endpointId: HOST_ENDPOINT_ID,
                relayUrl: healthPayload.relayUrl,
                directAddrs: healthPayload.directAddrs,
              }),
            );
          }
          if (request.url.endsWith("/shutdown")) {
            return Deferred.succeed(shutdownCalled, undefined).pipe(
              Effect.as(HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }))),
            );
          }
          return Effect.succeed(jsonResponse(request, { ok: true }));
        });

        const { runtime, config } = yield* buildRuntime({
          spawner,
          httpClient,
          env: { CUSTOM_INJECTED_ENV: "kept" },
        });
        const status = yield* runtime.applyConfig(BASE_IROH_CONFIG);
        expect(status).toMatchObject({
          status: "running",
          providerKind: "iroh",
          pid: 201,
          irohEndpointId: HOST_ENDPOINT_ID,
        });

        const proc = yield* Queue.take(spawned);
        expect(proc.env.CUSTOM_INJECTED_ENV).toBe("kept");
        const adminToken = proc.env.ANYWORK_TUNNEL_ADMIN_TOKEN;
        expect(adminToken).toBeTruthy();

        // /health reports not ready -> inspectConnector reflects readyConnections: 0 (not hardcoded 1).
        expect(yield* runtime.inspectConnector).toMatchObject({
          pid: 201,
          readyConnections: 0,
          protocol: "iroh-quic",
        });

        // Once /health reports a relay URL, inspectConnector reports readyConnections: 1.
        healthPayload = {
          relayUrl: "https://relay-sg.connect.anywork.im",
          directAddrs: ["192.168.1.5:41641"],
        };
        expect(yield* runtime.inspectConnector).toMatchObject({
          pid: 201,
          readyConnections: 1,
        });

        // Close stderr stream and wait until observer finishes processing the warning line.
        yield* proc.endStderr();
        yield* Deferred.await(stderrDrained);

        // Shutting down sends POST /shutdown and cleanly stops the sidecar.
        expect(yield* runtime.applyConfig(null)).toEqual({ status: "disabled" });
        yield* Deferred.await(shutdownCalled);

        const logPath = path.join(config.logsDir, "relay-client.ndjson");
        const contents = yield* fs.readFileString(logPath);
        const entries = contents
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => decodeLogEntry(line));
        const warningEntry = entries.find(
          (entry) => entry.message[0] === "Iroh sidecar reported a warning",
        );
        expect(warningEntry).toBeDefined();
        const serializedWarning = JSON.stringify(warningEntry);
        expect(serializedWarning).not.toContain(adminToken!);
        expect(serializedWarning).not.toContain(BASE_IROH_CONFIG.relayAuthToken!);
        expect(serializedWarning).toContain("<redacted>");

        // Once stopped, verifyRemoteIngress rejects any secret.
        expect(
          yield* runtime.verifyRemoteIngress({
            [INTERNAL_REMOTE_INGRESS_HEADER]: "anything",
            [INTERNAL_REMOTE_CHANNEL_HEADER]: "device",
          }),
        ).toBeNull();
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "hot-updates policy, nudges network-change once after initial null relayUrl, and preserves policy on restart",
    () =>
      Effect.gen(function* () {
        let nextPid = 300;
        const spawned = yield* Queue.unbounded<SpawnedMockProcess>();
        const adminCalls: Array<{
          readonly method: string;
          readonly path: string;
          readonly auth: string | undefined;
        }> = [];

        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            nextPid += 1;
            const { handle, proc } = yield* makeMockProcess({
              pid: nextPid,
              command,
              readyEvent: {
                event: "ready",
                mode: "host",
                endpointId: HOST_ENDPOINT_ID,
                relayUrl: null,
                directAddrs: [],
                adminAddr: "127.0.0.1:45557",
              },
            });
            yield* Effect.addFinalizer(() => handle.kill().pipe(Effect.ignore));
            yield* Queue.offer(spawned, proc);
            return handle;
          }),
        );

        const httpClient = HttpClient.make((request) => {
          const url = new URL(request.url);
          adminCalls.push({
            method: request.method,
            path: url.pathname,
            auth: request.headers.authorization,
          });
          if (url.pathname === "/network-change") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
            );
          }
          return Effect.succeed(jsonResponse(request, { ok: true }));
        });

        const { runtime } = yield* buildRuntime({ spawner, httpClient });
        const connected = yield* Queue.unbounded<void>();
        yield* runtime.tunnelConnected.pipe(
          Stream.runForEach(() => Queue.offer(connected, undefined)),
          Effect.forkScoped,
        );

        expect(yield* runtime.applyConfig(BASE_IROH_CONFIG)).toMatchObject({
          status: "running",
          pid: 301,
        });
        const first = yield* Queue.take(spawned);
        yield* Queue.take(connected);

        const policy = {
          devicePeers: [DEVICE_PEER_ID],
          gatewayPeers: [GATEWAY_PEER_ID],
          capabilities: { webhooks: false, guestLinks: true, hostedWeb: false },
        } as const;

        expect(yield* runtime.syncIrohPolicy(policy)).toBe(true);
        expect(adminCalls).toEqual([
          {
            method: "PUT",
            path: "/policy",
            auth: `Bearer ${first.env.ANYWORK_TUNNEL_ADMIN_TOKEN}`,
          },
          {
            method: "POST",
            path: "/network-change",
            auth: `Bearer ${first.env.ANYWORK_TUNNEL_ADMIN_TOKEN}`,
          },
        ]);

        // Second sync does not repeat /network-change.
        expect(yield* runtime.syncIrohPolicy(policy)).toBe(true);
        expect(adminCalls.filter((c) => c.path === "/network-change")).toHaveLength(1);

        // Simulate crash -> replacement spawns immediately with preserved allowlist flags.
        yield* first.exit(1);
        const second = yield* Queue.take(spawned);
        yield* Queue.take(connected);
        expect(second.pid).toBe(302);
        expect(second.args).toContain("--allow-device");
        expect(second.args).toContain(DEVICE_PEER_ID);
        expect(second.args).toContain("--allow-gateway");
        expect(second.args).toContain(GATEWAY_PEER_ID);
        expect(second.args).toContain("--gateway-enabled");
      }),
  );

  it.effect(
    "restarts a frozen sidecar automatically after consecutive admin timeouts (watchdog self-healing)",
    () =>
      Effect.gen(function* () {
        let nextPid = 400;
        const spawned = yield* Queue.unbounded<SpawnedMockProcess>();
        const hungRequests = yield* Queue.unbounded<string>();

        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            nextPid += 1;
            const { handle, proc } = yield* makeMockProcess({
              pid: nextPid,
              command,
              readyEvent: {
                event: "ready",
                mode: "host",
                endpointId: HOST_ENDPOINT_ID,
                relayUrl: "https://relay-sg.connect.anywork.im",
                directAddrs: [],
                adminAddr: "127.0.0.1:45558",
              },
            });
            yield* Effect.addFinalizer(() => handle.kill().pipe(Effect.ignore));
            yield* Queue.offer(spawned, proc);
            return handle;
          }),
        );

        // Simulate a deadlocked sidecar whose /policy and /health endpoints never respond.
        const hungHttpClient = HttpClient.make((request) => {
          const urlPath = new URL(request.url).pathname;
          if (urlPath === "/shutdown") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: 202 })),
            );
          }
          return Queue.offer(hungRequests, urlPath).pipe(Effect.andThen(Effect.never));
        });

        const { runtime } = yield* buildRuntime({ spawner, httpClient: hungHttpClient });
        expect(yield* runtime.applyConfig(BASE_IROH_CONFIG)).toMatchObject({
          status: "running",
          pid: 401,
        });
        const first = yield* Queue.take(spawned);

        const policy = {
          devicePeers: [DEVICE_PEER_ID],
          gatewayPeers: [GATEWAY_PEER_ID],
          capabilities: { webhooks: true, guestLinks: true, hostedWeb: true },
        } as const;

        // Three consecutive 5s policy timeouts cross the self-healing threshold and restart the sidecar.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const syncFiber = yield* Effect.forkChild(runtime.syncIrohPolicy(policy));
          expect(yield* Queue.take(hungRequests)).toBe("/policy");
          yield* TestClock.adjust(Duration.seconds(5));
          expect(yield* Fiber.join(syncFiber)).toBe(false);
        }

        yield* Deferred.await(first.killed);
        const replacement = yield* Queue.take(spawned);
        expect(replacement.pid).toBe(402);
      }),
  );

  it.effect(
    "backs off crash loops exponentially, resets backoff only after 30s uptime, and restarts on relayAuthToken rotation",
    () =>
      Effect.gen(function* () {
        let nextPid = 500;
        const spawned = yield* Queue.unbounded<SpawnedMockProcess>();

        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            nextPid += 1;
            const { handle, proc } = yield* makeMockProcess({
              pid: nextPid,
              command,
            });
            yield* Effect.addFinalizer(() => handle.kill().pipe(Effect.ignore));
            yield* Queue.offer(spawned, proc);
            return handle;
          }),
        );

        const httpClient = HttpClient.make((request) =>
          Effect.succeed(
            jsonResponse(request, {
              endpointId: HOST_ENDPOINT_ID,
              relayUrl: "https://relay-sg.connect.anywork.im",
              directAddrs: [],
            }),
          ),
        );

        const { runtime } = yield* buildRuntime({ spawner, httpClient });
        const connected = yield* Queue.unbounded<void>();
        yield* runtime.tunnelConnected.pipe(
          Stream.runForEach(() => Queue.offer(connected, undefined)),
          Effect.forkScoped,
        );

        yield* runtime.applyConfig(BASE_IROH_CONFIG);
        const first = yield* Queue.take(spawned);
        yield* Queue.take(connected);
        expect(first.pid).toBe(501);

        // 1st fast crash: immediate restart (delay 0, next delay becomes 1s).
        yield* first.exit(1);
        const second = yield* Queue.take(spawned);
        yield* Queue.take(connected);
        expect(second.pid).toBe(502);

        // 2nd fast crash: must wait 1s before spawning replacement.
        yield* second.exit(1);
        yield* TestClock.adjust(Duration.millis(999));
        expect(yield* Queue.size(spawned)).toBe(0);
        yield* TestClock.adjust(Duration.millis(1));
        const third = yield* Queue.take(spawned);
        yield* Queue.take(connected);
        expect(third.pid).toBe(503);

        // 3rd fast crash: backoff doubles to 2s.
        yield* third.exit(1);
        yield* TestClock.adjust(Duration.millis(1_999));
        expect(yield* Queue.size(spawned)).toBe(0);
        yield* TestClock.adjust(Duration.millis(1));
        const fourth = yield* Queue.take(spawned);
        yield* Queue.take(connected);
        expect(fourth.pid).toBe(504);

        // Stable uptime >= 30s resets backoff to 0 (next crash restarts immediately).
        yield* TestClock.adjust(Duration.seconds(30));
        yield* fourth.exit(1);
        const fifth = yield* Queue.take(spawned);
        yield* Queue.take(connected);
        expect(fifth.pid).toBe(505);

        // Rotating relayAuthToken changes runtimeConfigKey and restarts with the new env secret.
        const rotatedConfig: RelayManagedEndpointRuntimeConfig = {
          ...BASE_IROH_CONFIG,
          relayAuthToken: "relay-secret-token-2",
        };
        const rotated = yield* runtime.applyConfig(rotatedConfig);
        expect(rotated).toMatchObject({ status: "running", pid: 506 });
        const sixth = yield* Queue.take(spawned);
        expect(sixth.env.ANYWORK_RELAY_AUTH_TOKEN).toBe("relay-secret-token-2");
      }),
  );
});
