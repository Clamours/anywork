import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";

const makeTestLayer = (env: Readonly<Record<string, string | undefined>> = {}) =>
  ManagedEndpointRuntime.layer.pipe(
    Layer.provide(
      ServerConfig.layerTest("/tmp/anywork-runtime-test", {
        prefix: "anywork-runtime-",
      }),
    ),
    Layer.provide(Layer.succeed(HostProcess.Environment, env)),
    Layer.provide(ManagedPolicy.layer),
    Layer.provide(NodeServices.layer),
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
      const runtime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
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
    }).pipe(Effect.provide(makeTestLayer({ PATH: "" })), Effect.scoped),
  );

  it.effect("reports not-installed when ANYWORK_IROH_TUNNEL_PATH does not exist", () =>
    Effect.gen(function* () {
      const runtime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
      const result = yield* runtime.applyConfig({
        providerKind: "iroh",
        connectorToken: "0123456789abcdef",
        endpointKey: "0123456789abcdef",
        tunnelId: "0123456789abcdef",
        tunnelName: "0123456789abcdef.connect.anywork.im",
      });
      expect(result).toMatchObject({
        status: "failed",
        providerKind: "iroh",
        failure: "not-installed",
      });
    }).pipe(
      Effect.provide(
        makeTestLayer({
          ANYWORK_IROH_TUNNEL_PATH: "/tmp/nonexistent-anywork-tunnel-binary",
          PATH: "",
        }),
      ),
      Effect.scoped,
    ),
  );
});
