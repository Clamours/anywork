import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

import {
  createMobileIrohP2pTunnelGateway,
  filterValidSocketAddrs,
  isValidIrohEndpointId,
  type NativeT3IrohTunnelModule,
} from "./irohTunnel";

const ENV_ID = EnvironmentId.make("env-mobile-1");
const CLIENT_ID = "c".repeat(64);
const HOST_ID = "d".repeat(64);

describe("mobile irohTunnel gateway", () => {
  it("validates 64-hex endpoint IDs and filters direct socket addresses", () => {
    expect(isValidIrohEndpointId(HOST_ID)).toBe(true);
    expect(isValidIrohEndpointId("bad")).toBe(false);
    expect(filterValidSocketAddrs(["10.0.0.5:41641", "[::1]:9000", "https://bad.example"])).toEqual(
      ["10.0.0.5:41641", "[::1]:9000"],
    );
  });

  it.effect("falls back cleanly when the native module is absent", () =>
    Effect.gen(function* () {
      const gateway = createMobileIrohP2pTunnelGateway(null);
      expect(yield* gateway.isAvailable).toBe(false);
      expect(Option.isNone(yield* gateway.getClientEndpointId)).toBe(true);
      const failure = yield* Effect.flip(
        gateway.ensureForward({ environmentId: ENV_ID, irohEndpointId: HOST_ID }),
      );
      expect(failure._tag).toBe("ConnectionBlockedError");
      expect(failure.reason).toBe("unsupported");
      yield* gateway.removeForward(HOST_ID);
      yield* gateway.notifyNetworkChange;
    }),
  );

  it.effect(
    "dials loopback forward when the native engine is active and rejects non-loopback addrs",
    () =>
      Effect.gen(function* () {
        const calls: Array<unknown> = [];
        const native: NativeT3IrohTunnelModule = {
          getStatus: async () => ({
            available: true,
            running: true,
            endpointId: CLIENT_ID.toUpperCase(),
          }),
          ensureForward: async (input) => {
            calls.push(input);
            return {
              endpointId: input.endpointId,
              clientEndpointId: CLIENT_ID,
              listenAddr: "127.0.0.1:50123",
            };
          },
          removeForward: async () => {
            throw new Error("ignore error");
          },
          notifyNetworkChange: async () => {
            throw new Error("ignore error");
          },
        };

        const gateway = createMobileIrohP2pTunnelGateway(native);
        expect(yield* gateway.isAvailable).toBe(true);
        expect(yield* gateway.getClientEndpointId).toEqual(Option.some(CLIENT_ID));

        const prepared = yield* gateway.ensureForward({
          environmentId: ENV_ID,
          irohEndpointId: HOST_ID.toUpperCase(),
          relayUrl: "https://sg.relay.anywork.im",
          directAddrs: ["192.168.1.9:4444", "invalid-addr"],
        });
        expect(prepared).toEqual({
          httpBaseUrl: "http://127.0.0.1:50123",
          wsBaseUrl: "ws://127.0.0.1:50123",
          clientEndpointId: CLIENT_ID,
        });
        expect(calls).toEqual([
          {
            endpointId: HOST_ID,
            relayUrl: "https://sg.relay.anywork.im",
            directAddrs: ["192.168.1.9:4444"],
          },
        ]);

        // Rejects invalid endpoint ID before calling native module.
        const badId = yield* Effect.flip(
          gateway.ensureForward({ environmentId: ENV_ID, irohEndpointId: "short" }),
        );
        expect(badId._tag).toBe("ConnectionBlockedError");
        expect(badId.reason).toBe("configuration");

        // Swallows best-effort cleanup/wakeup errors.
        yield* gateway.removeForward(HOST_ID);
        yield* gateway.notifyNetworkChange;

        // Rejects non-loopback listenAddr from native module.
        const unsafeGateway = createMobileIrohP2pTunnelGateway({
          ...native,
          ensureForward: async (input) => ({
            endpointId: input.endpointId,
            clientEndpointId: CLIENT_ID,
            listenAddr: "0.0.0.0:50123",
          }),
        });
        const badAddr = yield* Effect.flip(
          unsafeGateway.ensureForward({ environmentId: ENV_ID, irohEndpointId: HOST_ID }),
        );
        expect(badAddr._tag).toBe("ConnectionTransientError");
        expect(badAddr.reason).toBe("transport");
      }),
  );
});
