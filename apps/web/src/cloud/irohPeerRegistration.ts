import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { randomUUID } from "../lib/utils";

const IROH_PEER_DEVICE_ID_KEY = "anywork.connect.irohDeviceId.v1";

function getOrCreateDesktopPeerDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(IROH_PEER_DEVICE_ID_KEY)?.trim();
    if (existing) return existing;
    const created = `desktop-${randomUUID()}`;
    window.localStorage.setItem(IROH_PEER_DEVICE_ID_KEY, created);
    return created;
  } catch {
    return `desktop-${randomUUID()}`;
  }
}

export interface DesktopIrohPeerRegistrar {
  readonly register: (input: {
    readonly accountId: string;
    readonly readSessionToken: () => Promise<string | null>;
  }) => Effect.Effect<boolean, never, ManagedRelay.ManagedRelayClient>;
  readonly reset: () => void;
}

/**
 * Registers the local Electron `anywork-tunnel dial` EndpointId with the Control Plane
 * (`PUT /v1/client/peers/:deviceId`) so linked hosts include it in their `ALPN_DEVICE` allowlist.
 * Best-effort: silently no-ops in plain browsers or when the native sidecar binary is absent.
 */
export function createDesktopIrohPeerRegistrar(): DesktopIrohPeerRegistrar {
  const registeredPeerKeys = new Set<string>();

  const register: DesktopIrohPeerRegistrar["register"] = Effect.fn(
    "web.irohPeerRegistration.register",
  )(function* (input) {
    const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.irohDial;
    if (!bridge) return false;

    const status = yield* Effect.tryPromise({
      try: () => bridge.getStatus(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!status?.available || !status.endpointId) return false;

    const dedupeKey = `${input.accountId}:${status.endpointId}`;
    if (registeredPeerKeys.has(dedupeKey)) return true;

    const sessionToken = yield* Effect.tryPromise({
      try: input.readSessionToken,
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!sessionToken) return false;

    const relay = yield* ManagedRelay.ManagedRelayClient;
    if (!relay.registerClientPeer) return false;

    const presentationOpt = yield* Effect.serviceOption(ClientCapabilities.ClientPresentation);
    const label = Option.isSome(presentationOpt)
      ? presentationOpt.value.metadata.label?.trim() || "AnyWork Desktop"
      : "AnyWork Desktop";
    const signerOpt = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
    const thumbprint = Option.isSome(signerOpt)
      ? yield* signerOpt.value.thumbprint.pipe(Effect.option)
      : Option.none<string>();

    const deviceId = getOrCreateDesktopPeerDeviceId();
    const ok = yield* relay
      .registerClientPeer({
        clerkToken: sessionToken,
        deviceId,
        payload: {
          irohEndpointId: status.endpointId,
          label,
          platform: "desktop",
          ...(Option.isSome(thumbprint) ? { dpopThumbprint: thumbprint.value } : {}),
        },
      })
      .pipe(
        Effect.as(true),
        // Non-fatal: clients seamlessly fall back to the hosted Edge Gateway until registered.
        Effect.orElseSucceed(() => false),
      );
    if (ok) {
      registeredPeerKeys.add(dedupeKey);
    }
    return ok;
  });

  return {
    register,
    reset: () => {
      registeredPeerKeys.clear();
    },
  };
}
