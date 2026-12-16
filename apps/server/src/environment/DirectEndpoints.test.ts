import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import type * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect, it } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as DirectEndpoints from "./DirectEndpoints.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";
import { resolveBoundEndpoints } from "./DirectEndpoints.ts";

const INTERFACES: ReturnType<typeof NodeOS.networkInterfaces> = {
  lo0: [
    {
      address: "127.0.0.1",
      netmask: "255.0.0.0",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: true,
      cidr: "127.0.0.1/8",
    },
  ],
  en0: [
    {
      address: "192.168.1.10",
      netmask: "255.255.255.0",
      family: "IPv4",
      mac: "aa:bb:cc:dd:ee:ff",
      internal: false,
      cidr: "192.168.1.10/24",
    },
    {
      address: "fe80::1",
      netmask: "ffff:ffff:ffff:ffff::",
      family: "IPv6",
      mac: "aa:bb:cc:dd:ee:ff",
      internal: false,
      cidr: "fe80::1/64",
      scopeid: 4,
    },
  ],
  en1: [
    {
      address: "203.0.113.20",
      netmask: "255.255.255.0",
      family: "IPv4",
      mac: "aa:bb:cc:dd:ee:00",
      internal: false,
      cidr: "203.0.113.20/24",
    },
  ],
  utun4: [
    {
      address: "100.101.102.103",
      netmask: "255.255.255.255",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: "100.101.102.103/32",
    },
    {
      address: "fd7a:115c:a1e0::1",
      netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
      family: "IPv6",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: "fd7a:115c:a1e0::1/128",
      scopeid: 0,
    },
  ],
};

const vpnInterface = (address: string) => [
  {
    address,
    netmask: "255.255.255.255",
    family: "IPv4" as const,
    mac: "00:00:00:00:00:00",
    internal: false,
    cidr: `${address}/32`,
  },
];

describe("resolveBoundEndpoints", () => {
  it("lists only Tailscale addresses for a wildcard bind and never advertises LAN IPs", () => {
    expect(
      resolveBoundEndpoints({
        host: "0.0.0.0",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([{ kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" }]);
  });

  it("advertises only Tailscale's interface as tailnet, ignoring LAN and other VPNs in its range", () => {
    const interfaces = {
      en0: INTERFACES.en0,
      tailscale0: vpnInterface("100.70.1.2"),
      CloudflareWARP: vpnInterface("100.96.0.1"),
      utun7: vpnInterface("100.85.0.1"),
    };
    expect(resolveBoundEndpoints({ host: "0.0.0.0", port: 3773, interfaces })).toEqual([
      { kind: "tailnet", httpBaseUrl: "http://100.70.1.2:3773/" },
    ]);
  });

  it("never reports a loopback, LAN, public, or hostname bind", () => {
    for (const host of [
      undefined,
      "127.0.0.1",
      "::1",
      "192.168.1.10",
      "203.0.113.20",
      "server.local",
      "devbox",
      "devbox.home.arpa",
      "::ffff:127.0.0.1",
    ]) {
      expect(resolveBoundEndpoints({ host, port: 3773, interfaces: INTERFACES })).toEqual([]);
    }
  });

  it("reports an explicit bind to Tailscale's IPv4 or IPv6 address as the tailnet route", () => {
    expect(
      resolveBoundEndpoints({
        host: "100.101.102.103",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([{ kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" }]);
    expect(
      resolveBoundEndpoints({
        host: "fd7a:115c:a1e0::1",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([{ kind: "tailnet", httpBaseUrl: "http://[fd7a:115c:a1e0::1]:3773/" }]);
  });
});

const TAILSCALE_STATUS_JSON = JSON.stringify({
  Self: { DNSName: "bb-1.tail1234.ts.net.", TailscaleIPs: ["100.64.1.2"] },
});

const layerTailscaleUp = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(() =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(TAILSCALE_STATUS_JSON)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    ),
  ),
);

const T3_DESCRIPTOR_BODY = JSON.stringify({
  environmentId: "serve-test",
  label: "Serve test",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.0.0-test",
  capabilities: { repositoryIdentity: true },
});

const serveProbeResponse = (request: HttpClientRequest.HttpClientRequest, status: number) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(status === 200 ? T3_DESCRIPTOR_BODY : null, { status }),
  );

const layerServeProbe = (status: number) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => Effect.succeed(serveProbeResponse(request, status))),
  );

const layerServeConfig = (host = "127.0.0.1") =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({
      ...config,
      host,
      port: 3773,
      tailscaleServeEnabled: true,
      tailscaleServePort: 443,
    })),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-direct-" })),
    Layer.provide(NodeServices.layer),
    Layer.merge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("serve-test")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
  );

const resolveWithServe = (probeStatus: number) =>
  Effect.flatMap(DirectEndpoints.DirectEndpoints, (service) => service.resolve()).pipe(
    Effect.provide(
      DirectEndpoints.layer.pipe(
        Layer.provide(
          Layer.mergeAll(layerServeConfig(), layerTailscaleUp, layerServeProbe(probeStatus)),
        ),
      ),
    ),
  );

describe("DirectEndpoints Tailscale Serve", () => {
  effectIt.effect("lists the tailnet name once Serve answers for this server", () =>
    Effect.gen(function* () {
      expect(yield* resolveWithServe(200)).toEqual([
        { kind: "tailnet", httpBaseUrl: "https://bb-1.tail1234.ts.net/" },
      ]);
    }),
  );

  effectIt.effect(
    "returns bound endpoints during validation and reuses only a completed Serve result",
    () =>
      Effect.gen(function* () {
        const status = yield* Ref.make(200);
        const finishProbe = yield* Deferred.make<void>();
        const probeStarted = yield* Deferred.make<void>();
        const revalidationStarted = yield* Deferred.make<void>();
        const finishRevalidation = yield* Deferred.make<void>();
        const service = yield* DirectEndpoints.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              layerServeConfig("127.0.0.1"),
              layerTailscaleUp,
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) =>
                  Deferred.succeed(probeStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(finishProbe)),
                    Effect.andThen(Ref.get(status)),
                    Effect.tap((status) =>
                      status === 502
                        ? Deferred.succeed(revalidationStarted, undefined).pipe(
                            Effect.andThen(Deferred.await(finishRevalidation)),
                          )
                        : Effect.void,
                    ),
                    Effect.map((status) => serveProbeResponse(request, status)),
                  ),
                ),
              ),
            ),
          ),
        );
        const resolving = yield* Effect.forkScoped(service.resolve());
        yield* Deferred.await(probeStarted);
        expect(yield* service.resolveAvailable()).toEqual([]);
        yield* Deferred.succeed(finishProbe, undefined);
        const validated = yield* Fiber.join(resolving);
        expect(validated).toEqual([
          { kind: "tailnet", httpBaseUrl: "https://bb-1.tail1234.ts.net/" },
        ]);
        expect(yield* service.resolveAvailable()).toEqual(validated);
        yield* Ref.set(status, 502);
        const revalidating = yield* Effect.forkScoped(service.resolve());
        yield* Deferred.await(revalidationStarted);
        expect(yield* service.resolveAvailable()).toEqual(validated);
        yield* Deferred.succeed(finishRevalidation, undefined);
        expect(yield* Fiber.join(revalidating)).toEqual([]);
        expect(yield* service.resolveAvailable()).toEqual([]);
      }),
  );

  effectIt.effect("leaves the tailnet name out when Serve is not forwarding", () =>
    Effect.gen(function* () {
      expect(yield* resolveWithServe(502)).toEqual([]);
    }),
  );
});
