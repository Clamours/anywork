import {
  ConnectionBlockedError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

export interface NativeIrohTunnelStatus {
  readonly available: boolean;
  readonly running: boolean;
  readonly endpointId: string | null;
  readonly reason?: string | null;
}

export interface NativeIrohForwardInput {
  readonly endpointId: string;
  readonly relayUrl?: string | null;
  readonly directAddrs?: readonly string[];
}

export interface NativeIrohForwardResult {
  readonly endpointId: string;
  readonly clientEndpointId: string;
  readonly listenAddr: string;
}

export interface NativeT3IrohTunnelModule {
  readonly isNativeEngineLinked?: () => boolean;
  readonly getStatus: () => Promise<NativeIrohTunnelStatus>;
  readonly start?: (options?: {
    readonly relayUrls?: readonly string[];
    readonly relayAuthToken?: string | null;
  }) => Promise<NativeIrohTunnelStatus>;
  readonly stop?: () => Promise<void>;
  readonly ensureForward: (input: NativeIrohForwardInput) => Promise<NativeIrohForwardResult>;
  readonly removeForward: (endpointId: string) => Promise<void>;
  readonly notifyNetworkChange: () => Promise<void>;
}

const IROH_ENDPOINT_ID_PATTERN = /^[0-9a-f]{64}$/i;
const SOCKET_ADDR_PATTERN = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}$/;

export function isValidIrohEndpointId(value: string): boolean {
  return IROH_ENDPOINT_ID_PATTERN.test(value.trim());
}

export function filterValidSocketAddrs(
  values: readonly string[] | undefined,
): ReadonlyArray<string> {
  if (!values || values.length === 0) return [];
  const out: Array<string> = [];
  for (let i = 0; i < values.length; i += 1) {
    const trimmed = values[i]!.trim();
    if (SOCKET_ADDR_PATTERN.test(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

function isLoopbackAddr(addr: string): boolean {
  return addr.startsWith("127.0.0.1:") || addr.startsWith("[::1]:");
}

function loadNativeIrohTunnel(): NativeT3IrohTunnelModule | null {
  if (typeof requireOptionalNativeModule !== "function") {
    return null;
  }
  try {
    return requireOptionalNativeModule<NativeT3IrohTunnelModule>("T3IrohTunnel") ?? null;
  } catch {
    return null;
  }
}

function resolveNativeModule(
  override?: NativeT3IrohTunnelModule | null,
): NativeT3IrohTunnelModule | null {
  return override !== undefined ? override : loadNativeIrohTunnel();
}

export function notifyMobileIrohNetworkChange(
  nativeOverride?: NativeT3IrohTunnelModule | null,
): void {
  const native = resolveNativeModule(nativeOverride);
  if (!native) return;
  void native.notifyNetworkChange().catch(() => undefined);
}

/**
 * Builds the mobile `IrohP2pTunnelGateway` capability backed by `T3IrohTunnel`.
 * When the native module or `iroh-ffi` engine is absent, reports unavailable cleanly
 * so `client-runtime` stays on the hosted Edge Gateway.
 */
export function createMobileIrohP2pTunnelGateway(
  nativeOverride?: NativeT3IrohTunnelModule | null,
): typeof ClientCapabilities.IrohP2pTunnelGateway.Service {
  const readActiveEndpointId = async (): Promise<string | null> => {
    const native = resolveNativeModule(nativeOverride);
    if (!native) return null;
    try {
      const status = await native.getStatus();
      if (!status.available || typeof status.endpointId !== "string") return null;
      const normalized = status.endpointId.trim().toLowerCase();
      return isValidIrohEndpointId(normalized) ? normalized : null;
    } catch {
      return null;
    }
  };

  return {
    isAvailable: Effect.tryPromise({
      try: async () => (await readActiveEndpointId()) !== null,
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false)),
    getClientEndpointId: Effect.tryPromise({
      try: readActiveEndpointId,
      catch: () => null,
    }).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(Option.fromNullishOr),
    ),
    ensureForward: Effect.fn("mobile.irohTunnel.ensureForward")(function* (target) {
      const native = resolveNativeModule(nativeOverride);
      if (!native) {
        return yield* new ConnectionBlockedError({
          reason: "unsupported",
          detail: "Native Iroh P2P tunnel module is not installed in this build.",
        });
      }
      const endpointId = target.irohEndpointId.trim().toLowerCase();
      if (!isValidIrohEndpointId(endpointId)) {
        return yield* new ConnectionBlockedError({
          reason: "configuration",
          detail: "Invalid Iroh endpointId: expected 64 hex characters.",
        });
      }
      const forward = yield* Effect.tryPromise({
        try: () =>
          native.ensureForward({
            endpointId,
            relayUrl: target.relayUrl ?? null,
            directAddrs: filterValidSocketAddrs(target.directAddrs),
          }),
        catch: (cause) =>
          new ConnectionTransientError({
            reason: "network",
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      });
      if (!isLoopbackAddr(forward.listenAddr) || !isValidIrohEndpointId(forward.clientEndpointId)) {
        return yield* new ConnectionTransientError({
          reason: "transport",
          detail: "Native Iroh tunnel returned an invalid loopback forward response.",
        });
      }
      return {
        httpBaseUrl: `http://${forward.listenAddr}`,
        wsBaseUrl: `ws://${forward.listenAddr}`,
        clientEndpointId: forward.clientEndpointId.trim().toLowerCase(),
      };
    }),
    removeForward: (irohEndpointId: string) =>
      Effect.tryPromise({
        try: async () => {
          const native = resolveNativeModule(nativeOverride);
          const normalized = irohEndpointId.trim().toLowerCase();
          if (!native || !isValidIrohEndpointId(normalized)) return;
          await native.removeForward(normalized);
        },
        catch: () => undefined,
      }).pipe(Effect.ignore),
    notifyNetworkChange: Effect.tryPromise({
      try: async () => {
        const native = resolveNativeModule(nativeOverride);
        if (!native) return;
        await native.notifyNetworkChange();
      },
      catch: () => undefined,
    }).pipe(Effect.ignore),
  };
}

export interface MobileIrohPeerRegistrar {
  readonly register: (input: {
    readonly accountId: string;
    readonly readSessionToken: () => Promise<string | null>;
    readonly deviceId: string;
    readonly label?: string;
    readonly nativeOverride?: NativeT3IrohTunnelModule | null;
  }) => Effect.Effect<
    boolean,
    ManagedRelay.ManagedRelayClientError,
    ManagedRelay.ManagedRelayClient
  >;
  readonly reset: () => void;
}

/**
 * Best-effort registration of the mobile native Iroh EndpointId (`PUT /v1/client/peers/:deviceId`).
 * Reuses the device's existing secure `deviceId` and deduplicates per `accountId:endpointId`.
 */
export function createMobileIrohPeerRegistrar(): MobileIrohPeerRegistrar {
  const registeredPeerKeys = new Set<string>();

  const register: MobileIrohPeerRegistrar["register"] = Effect.fn("mobile.irohTunnel.registerPeer")(
    function* (input) {
      const native = resolveNativeModule(input.nativeOverride);
      if (!native) return false;
      const status = yield* Effect.tryPromise({
        try: () => native.getStatus(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!status?.available || typeof status.endpointId !== "string") return false;
      const endpointId = status.endpointId.trim().toLowerCase();
      if (!isValidIrohEndpointId(endpointId)) return false;

      const dedupeKey = `${input.accountId}:${endpointId}`;
      if (registeredPeerKeys.has(dedupeKey)) return true;

      const sessionToken = yield* Effect.tryPromise({
        try: input.readSessionToken,
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!sessionToken) return false;

      const relay = yield* ManagedRelay.ManagedRelayClient;
      if (!relay.registerClientPeer) return false;
      const signerOpt = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
      const thumbprint = Option.isSome(signerOpt)
        ? yield* signerOpt.value.thumbprint.pipe(Effect.option)
        : Option.none<string>();

      const platform = Platform.OS === "ios" ? "ios" : "android";
      const label = input.label?.trim() || (platform === "ios" ? "AnyWork iOS" : "AnyWork Android");
      yield* relay.registerClientPeer({
        clerkToken: sessionToken,
        deviceId: input.deviceId,
        payload: {
          irohEndpointId: endpointId,
          label,
          platform,
          ...(Option.isSome(thumbprint) ? { dpopThumbprint: thumbprint.value } : {}),
        },
      });
      registeredPeerKeys.add(dedupeKey);
      return true;
    },
  );

  return {
    register,
    reset: () => {
      registeredPeerKeys.clear();
    },
  };
}
