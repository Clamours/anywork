import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import { resolveTailscaleAdvertisedEndpoints } from "./tailscaleEndpointProvider.ts";

const layerUnusedTailscaleExternalServices = Layer.mergeAll(
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("unexpected Tailscale HTTPS probe")),
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("unexpected tailscale status process")),
  ),
);

describe("tailscale endpoint provider", () => {
  it.effect(
    "never advertises plain HTTP Tailscale IP endpoints for loopback desktop backends",
    () =>
      Effect.gen(function* () {
        const endpoints = yield* resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          statusJson: `{"Self":{"TailscaleIPs":["100.74.126.34"]}}`,
        });
        assert.deepEqual(endpoints, []);
      }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  it.effect("offers Tailscale HTTPS only when Serve reaches this desktop's backend", () =>
    Effect.gen(function* () {
      const magicDnsStatus = (servedEnvironmentId: string) =>
        resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          serveEnabled: true,
          statusJson: `{"Self":{"DNSName":"desktop.example.ts.net.","TailscaleIPs":["100.74.126.34"]}}`,
        }).pipe(
          Effect.map((endpoints) =>
            endpoints.map((endpoint) => [endpoint.httpBaseUrl, endpoint.status]),
          ),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json({
                    environmentId:
                      new URL(request.url).hostname === "127.0.0.1"
                        ? "desktop-backend"
                        : servedEnvironmentId,
                    label: "T3 server",
                    platform: { os: "linux", arch: "x64" },
                    serverVersion: "0.1.9",
                    capabilities: { repositoryIdentity: true },
                  }),
                ),
              ),
            ),
          ),
        );

      assert.deepEqual(yield* magicDnsStatus("desktop-backend"), [
        ["https://desktop.example.ts.net/", "available"],
      ]);
      assert.deepEqual(yield* magicDnsStatus("another-server"), [
        ["https://desktop.example.ts.net/", "unavailable"],
      ]);
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );
});
