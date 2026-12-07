import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { runtime } from "../lib/runtime";
import { randomUUID } from "../lib/utils";

const IROH_PEER_DEVICE_ID_KEY = "anywork.connect.irohDeviceId.v1";

const registeredPeerKeys = new Set<string>();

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

export function resetDesktopIrohPeerRegistration(): void {
  registeredPeerKeys.clear();
}

/**
 * Registers the local Electron `anywork-tunnel dial` EndpointId with the Control Plane
 * (`PUT /v1/client/peers/:deviceId`) so linked hosts include it in their `ALPN_DEVICE` allowlist.
 * Best-effort: silently no-ops in plain browsers or when the native sidecar binary is absent.
 */
export async function syncDesktopIrohClientPeer(
  accountId: string,
  readSessionToken: () => Promise<string | null>,
): Promise<void> {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.irohDial;
  if (!bridge) return;

  try {
    const status = await bridge.getStatus();
    if (!status.available || !status.endpointId) return;
    const dedupeKey = `${accountId}:${status.endpointId}`;
    if (registeredPeerKeys.has(dedupeKey)) return;

    const clerkToken = await readSessionToken();
    if (!clerkToken) return;

    const deviceId = getOrCreateDesktopPeerDeviceId();
    const endpointId = status.endpointId;

    const ok = await runtime.runPromise(
      Effect.gen(function* () {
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
        yield* relay.registerClientPeer({
          clerkToken,
          deviceId,
          payload: {
            irohEndpointId: endpointId,
            label,
            platform: "desktop",
            ...(Option.isSome(thumbprint) ? { dpopThumbprint: thumbprint.value } : {}),
          },
        });
        return true;
      }).pipe(Effect.orElseSucceed(() => false)),
    );
    if (ok) {
      registeredPeerKeys.add(dedupeKey);
    }
  } catch {
    // Non-fatal: clients seamlessly fall back to the hosted Edge Gateway until registered.
  }
}
