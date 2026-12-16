import type {
  RelayClientPeerRecord,
  RelayClientPeerRegistrationRequest,
  RelayEnvironmentHeartbeatRequest,
  RelayEnvironmentHeartbeatResponse,
  RelayGatewayCapabilities,
  RelayIrohEndpointInfo,
} from "@t3tools/contracts/relay";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import {
  relayClientPeers,
  relayEnvironmentLinks,
  relayGatewayKeys,
  relayHeldWebhooks,
} from "../persistence/schema.ts";

/** Consider an Iroh host online if it sent a heartbeat within the last 90 seconds. */
export const IROH_HEARTBEAT_ONLINE_WINDOW_MS = 90_000;

export const IROH_ENDPOINT_ID_PATTERN = /^[a-f0-9]{64}$/u;
export const IROH_ENDPOINT_KEY_PATTERN = /^[a-f0-9]{16,64}$/u;

export interface GatewayRouteRecord {
  readonly endpointKey: string;
  readonly environmentId: string;
  readonly irohEndpointId: string;
  readonly relayUrl: string | null;
  readonly directAddrs: ReadonlyArray<string>;
  readonly holdWebhooksWhileOffline: boolean;
  readonly capabilities: RelayGatewayCapabilities;
}

export class IrohRegistryPersistenceError extends Schema.TaggedError<IrohRegistryPersistenceError>()(
  "IrohRegistryPersistenceError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Iroh registry operation '${this.operation}' failed.`;
  }
}

export class IrohEndpointIdInvalidError extends Schema.TaggedError<IrohEndpointIdInvalidError>()(
  "IrohEndpointIdInvalidError",
  {
    value: Schema.String,
  },
) {
  override get message(): string {
    return "Invalid Iroh EndpointId (expected 64-character lowercase hex Ed25519 public key).";
  }
}

export function isIrohHeartbeatOnline(
  lastHeartbeatAt: string | null | undefined,
  nowMillis: number,
): boolean {
  if (!lastHeartbeatAt) return false;
  const parsed = Date.parse(lastHeartbeatAt);
  return Number.isFinite(parsed) && nowMillis - parsed <= IROH_HEARTBEAT_ONLINE_WINDOW_MS;
}

export function buildIrohEndpointInfo(
  row: {
    readonly endpointKey: string | null;
    readonly irohEndpointId: string | null;
    readonly preferredRelayUrl: string | null;
    readonly directAddrsJson?: ReadonlyArray<string> | null;
    readonly lanHintsJson: ReadonlyArray<string> | null;
    readonly gatewayWebhooksEnabled: boolean;
    readonly gatewayGuestLinksEnabled: boolean;
    readonly gatewayHostedWebEnabled: boolean;
    readonly lastHeartbeatAt: string | null;
  },
  nowMillis: number,
): RelayIrohEndpointInfo | undefined {
  if (!row.endpointKey) return undefined;
  return {
    endpointKey: row.endpointKey,
    endpointId: row.irohEndpointId,
    relayUrl: row.preferredRelayUrl,
    online: row.irohEndpointId !== null && isIrohHeartbeatOnline(row.lastHeartbeatAt, nowMillis),
    lastHeartbeatAt: row.lastHeartbeatAt,
    ...(row.directAddrsJson && row.directAddrsJson.length > 0
      ? { directAddrs: row.directAddrsJson }
      : {}),
    ...(row.lanHintsJson && row.lanHintsJson.length > 0 ? { lanHints: row.lanHintsJson } : {}),
    capabilities: {
      webhooks: row.gatewayWebhooksEnabled,
      guestLinks: row.gatewayGuestLinksEnabled,
      hostedWeb: row.gatewayHostedWebEnabled,
    },
  };
}

export const deriveIrohEndpointKey = Effect.fn("relay.iroh.derive_endpoint_key")(function* (input: {
  readonly namespace: string;
  readonly userId: string;
  readonly environmentId: string;
}) {
  const digest = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(
    `${input.namespace}:${input.userId}:${input.environmentId}`,
  );
  const hash = yield* digest.digest(Digest.sha256, bytes);
  return Hex.encode(hash).slice(0, 16).toLowerCase();
});

export class IrohRegistry extends Context.Service<
  IrohRegistry,
  {
    readonly registerClientPeer: (input: {
      readonly userId: string;
      readonly deviceId: string;
      readonly request: RelayClientPeerRegistrationRequest;
    }) => Effect.Effect<
      RelayClientPeerRecord,
      IrohRegistryPersistenceError | IrohEndpointIdInvalidError
    >;
    readonly listClientPeers: (input: {
      readonly userId: string;
    }) => Effect.Effect<ReadonlyArray<RelayClientPeerRecord>, IrohRegistryPersistenceError>;
    readonly revokeClientPeer: (input: {
      readonly userId: string;
      readonly deviceId: string;
    }) => Effect.Effect<boolean, IrohRegistryPersistenceError>;
    readonly recordHeartbeat: (input: {
      readonly environmentId: string;
      readonly environmentPublicKey: string;
      readonly payload: RelayEnvironmentHeartbeatRequest;
    }) => Effect.Effect<
      RelayEnvironmentHeartbeatResponse,
      IrohRegistryPersistenceError | IrohEndpointIdInvalidError
    >;
    readonly resolveGatewayRoute: (
      endpointKey: string,
    ) => Effect.Effect<GatewayRouteRecord | null, IrohRegistryPersistenceError>;
    readonly checkRelayAccess: (
      endpointId: string,
    ) => Effect.Effect<boolean, IrohRegistryPersistenceError>;
    readonly listActiveGatewayKeys: () => Effect.Effect<
      ReadonlyArray<string>,
      IrohRegistryPersistenceError
    >;
    readonly getIrohInfoForUser: (input: {
      readonly userId: string;
      readonly environmentId: string;
    }) => Effect.Effect<RelayIrohEndpointInfo | null, IrohRegistryPersistenceError>;
    readonly setEndpointKeyForLink: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly endpointKey: string;
    }) => Effect.Effect<void, IrohRegistryPersistenceError>;
  }
>()("t3code-relay/iroh/IrohRegistry") {}

function normalizeEndpointId(raw: string): string | null {
  const normalized = raw.trim().toLowerCase();
  return IROH_ENDPOINT_ID_PATTERN.test(normalized) ? normalized : null;
}

export const layer = Layer.effect(
  IrohRegistry,
  Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;
    const config = yield* RelayConfiguration.RelayConfiguration;

    const listActiveGatewayKeys = Effect.fn("relay.iroh.list_active_gateway_keys")(function* () {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* db
        .select({ irohEndpointId: relayGatewayKeys.irohEndpointId })
        .from(relayGatewayKeys)
        .where(
          and(
            eq(relayGatewayKeys.active, true),
            or(isNull(relayGatewayKeys.expiresAt), gt(relayGatewayKeys.expiresAt, nowIso)),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new IrohRegistryPersistenceError({ operation: "list_active_gateway_keys", cause }),
          ),
        );

      const merged = new Set<string>();
      for (const configured of config.iroh?.edgeGatewayPublicKeys ?? []) {
        const normalized = normalizeEndpointId(configured);
        if (normalized) merged.add(normalized);
      }
      for (const row of rows) {
        const normalized = normalizeEndpointId(row.irohEndpointId);
        if (normalized) merged.add(normalized);
      }
      return Array.from(merged).toSorted();
    });

    const registerClientPeer: IrohRegistry["Service"]["registerClientPeer"] = Effect.fn(
      "relay.iroh.register_client_peer",
    )(function* ({ userId, deviceId, request }) {
      const endpointId = normalizeEndpointId(request.irohEndpointId);
      if (endpointId === null) {
        return yield* new IrohEndpointIdInvalidError({ value: request.irohEndpointId });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const dpopThumbprint = request.dpopThumbprint?.trim() || null;

      yield* db
        .insert(relayClientPeers)
        .values({
          userId,
          deviceId,
          irohEndpointId: endpointId,
          dpopThumbprint,
          label: request.label,
          platform: request.platform,
          lastSeenAt: nowIso,
          revokedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: [relayClientPeers.userId, relayClientPeers.deviceId],
          set: {
            irohEndpointId: endpointId,
            dpopThumbprint,
            label: request.label,
            platform: request.platform,
            lastSeenAt: nowIso,
            revokedAt: null,
            updatedAt: nowIso,
          },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new IrohRegistryPersistenceError({ operation: "register_client_peer", cause }),
          ),
        );

      return {
        deviceId,
        irohEndpointId: endpointId,
        dpopThumbprint,
        label: request.label,
        platform: request.platform,
        lastSeenAt: nowIso,
        updatedAt: nowIso,
      };
    });

    const listClientPeers: IrohRegistry["Service"]["listClientPeers"] = Effect.fn(
      "relay.iroh.list_client_peers",
    )(function* ({ userId }) {
      const rows = yield* db
        .select({
          deviceId: relayClientPeers.deviceId,
          irohEndpointId: relayClientPeers.irohEndpointId,
          dpopThumbprint: relayClientPeers.dpopThumbprint,
          label: relayClientPeers.label,
          platform: relayClientPeers.platform,
          lastSeenAt: relayClientPeers.lastSeenAt,
          updatedAt: relayClientPeers.updatedAt,
        })
        .from(relayClientPeers)
        .where(and(eq(relayClientPeers.userId, userId), isNull(relayClientPeers.revokedAt)))
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "list_client_peers", cause }),
          ),
        );
      return rows;
    });

    const revokeClientPeer: IrohRegistry["Service"]["revokeClientPeer"] = Effect.fn(
      "relay.iroh.revoke_client_peer",
    )(function* ({ userId, deviceId }) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const updated = yield* db
        .update(relayClientPeers)
        .set({ revokedAt: nowIso, updatedAt: nowIso })
        .where(
          and(
            eq(relayClientPeers.userId, userId),
            eq(relayClientPeers.deviceId, deviceId),
            isNull(relayClientPeers.revokedAt),
          ),
        )
        .returning({ deviceId: relayClientPeers.deviceId })
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "revoke_client_peer", cause }),
          ),
        );
      return updated.length > 0;
    });

    const recordHeartbeat: IrohRegistry["Service"]["recordHeartbeat"] = Effect.fn(
      "relay.iroh.record_heartbeat",
    )(function* ({ environmentId, environmentPublicKey, payload }) {
      const endpointId = normalizeEndpointId(payload.irohEndpointId);
      if (endpointId === null) {
        return yield* new IrohEndpointIdInvalidError({ value: payload.irohEndpointId });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const updatedLinks = yield* db
        .update(relayEnvironmentLinks)
        .set({
          irohEndpointId: endpointId,
          preferredRelayUrl: payload.preferredRelayUrl,
          directAddrsJson: payload.directAddrs ?? null,
          lanHintsJson: payload.lanHints ?? null,
          gatewayWebhooksEnabled: payload.capabilities.webhooks,
          gatewayGuestLinksEnabled: payload.capabilities.guestLinks,
          gatewayHostedWebEnabled: payload.capabilities.hostedWeb,
          lastHeartbeatAt: nowIso,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(relayEnvironmentLinks.environmentId, environmentId),
            eq(relayEnvironmentLinks.environmentPublicKey, environmentPublicKey),
            isNull(relayEnvironmentLinks.revokedAt),
          ),
        )
        .returning({
          userId: relayEnvironmentLinks.userId,
          endpointKey: relayEnvironmentLinks.endpointKey,
        })
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "record_heartbeat", cause }),
          ),
        );

      const linkedUsers = Array.from(new Set(updatedLinks.map((row) => row.userId)));
      const endpointKeys = updatedLinks
        .map((row) => row.endpointKey)
        .filter((key): key is string => typeof key === "string" && key.length > 0);

      const allowedDevicePeers = new Set<string>();
      for (const userId of linkedUsers) {
        const peers = yield* listClientPeers({ userId });
        for (const peer of peers) {
          allowedDevicePeers.add(peer.irohEndpointId);
        }
      }

      let hasPendingWebhooks = false;
      for (const endpointKey of endpointKeys) {
        const countRows = yield* db
          .select({ count: sql<number>`count(*)::int` })
          .from(relayHeldWebhooks)
          .where(
            and(
              eq(relayHeldWebhooks.endpointKey, endpointKey),
              gt(relayHeldWebhooks.expiresAt, nowIso),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new IrohRegistryPersistenceError({ operation: "check_pending_webhooks", cause }),
            ),
          );
        if ((countRows[0]?.count ?? 0) > 0) {
          hasPendingWebhooks = true;
          break;
        }
      }

      const allowedGatewayPeers = yield* listActiveGatewayKeys();
      return {
        ok: true,
        serverTime: nowIso,
        relayUrls: [...(config.iroh?.relayUrls ?? [])],
        relayAuthToken: config.iroh?.relayAuthToken
          ? Redacted.value(config.iroh.relayAuthToken)
          : null,
        allowedDevicePeers: Array.from(allowedDevicePeers).toSorted(),
        allowedGatewayPeers,
        hasPendingWebhooks,
      };
    });

    const resolveGatewayRoute: IrohRegistry["Service"]["resolveGatewayRoute"] = Effect.fn(
      "relay.iroh.resolve_gateway_route",
    )(function* (endpointKey: string) {
      const normalized = endpointKey.trim().toLowerCase();
      if (!IROH_ENDPOINT_KEY_PATTERN.test(normalized)) return null;

      const rows = yield* db
        .select({
          endpointKey: relayEnvironmentLinks.endpointKey,
          environmentId: relayEnvironmentLinks.environmentId,
          irohEndpointId: relayEnvironmentLinks.irohEndpointId,
          preferredRelayUrl: relayEnvironmentLinks.preferredRelayUrl,
          directAddrsJson: relayEnvironmentLinks.directAddrsJson,
          holdWebhooksWhileOffline: relayEnvironmentLinks.holdWebhooksWhileOffline,
          gatewayWebhooksEnabled: relayEnvironmentLinks.gatewayWebhooksEnabled,
          gatewayGuestLinksEnabled: relayEnvironmentLinks.gatewayGuestLinksEnabled,
          gatewayHostedWebEnabled: relayEnvironmentLinks.gatewayHostedWebEnabled,
        })
        .from(relayEnvironmentLinks)
        .where(
          and(
            eq(relayEnvironmentLinks.endpointKey, normalized),
            isNull(relayEnvironmentLinks.revokedAt),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new IrohRegistryPersistenceError({ operation: "resolve_gateway_route", cause }),
          ),
        );

      const row = rows[0];
      if (!row || !row.endpointKey || !row.irohEndpointId) {
        return null;
      }
      return {
        endpointKey: row.endpointKey,
        environmentId: row.environmentId,
        irohEndpointId: row.irohEndpointId,
        relayUrl: row.preferredRelayUrl,
        directAddrs: row.directAddrsJson ?? [],
        holdWebhooksWhileOffline: row.holdWebhooksWhileOffline,
        capabilities: {
          webhooks: row.gatewayWebhooksEnabled,
          guestLinks: row.gatewayGuestLinksEnabled,
          hostedWeb: row.gatewayHostedWebEnabled,
        },
      };
    });

    const checkRelayAccess: IrohRegistry["Service"]["checkRelayAccess"] = Effect.fn(
      "relay.iroh.check_relay_access",
    )(function* (rawEndpointId: string) {
      const endpointId = normalizeEndpointId(rawEndpointId);
      if (endpointId === null) return false;

      const activeGateways = yield* listActiveGatewayKeys();
      if (activeGateways.includes(endpointId)) return true;

      const hostRows = yield* db
        .select({ environmentId: relayEnvironmentLinks.environmentId })
        .from(relayEnvironmentLinks)
        .where(
          and(
            eq(relayEnvironmentLinks.irohEndpointId, endpointId),
            isNull(relayEnvironmentLinks.revokedAt),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "check_relay_host", cause }),
          ),
        );
      if (hostRows.length > 0) return true;

      const clientRows = yield* db
        .select({ deviceId: relayClientPeers.deviceId })
        .from(relayClientPeers)
        .where(
          and(eq(relayClientPeers.irohEndpointId, endpointId), isNull(relayClientPeers.revokedAt)),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "check_relay_client", cause }),
          ),
        );
      return clientRows.length > 0;
    });

    const getIrohInfoForUser: IrohRegistry["Service"]["getIrohInfoForUser"] = Effect.fn(
      "relay.iroh.get_info_for_user",
    )(function* ({ userId, environmentId }) {
      const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
      const rows = yield* db
        .select({
          endpointKey: relayEnvironmentLinks.endpointKey,
          irohEndpointId: relayEnvironmentLinks.irohEndpointId,
          preferredRelayUrl: relayEnvironmentLinks.preferredRelayUrl,
          directAddrsJson: relayEnvironmentLinks.directAddrsJson,
          lanHintsJson: relayEnvironmentLinks.lanHintsJson,
          gatewayWebhooksEnabled: relayEnvironmentLinks.gatewayWebhooksEnabled,
          gatewayGuestLinksEnabled: relayEnvironmentLinks.gatewayGuestLinksEnabled,
          gatewayHostedWebEnabled: relayEnvironmentLinks.gatewayHostedWebEnabled,
          lastHeartbeatAt: relayEnvironmentLinks.lastHeartbeatAt,
        })
        .from(relayEnvironmentLinks)
        .where(
          and(
            eq(relayEnvironmentLinks.userId, userId),
            eq(relayEnvironmentLinks.environmentId, environmentId),
            isNull(relayEnvironmentLinks.revokedAt),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "get_info_for_user", cause }),
          ),
        );
      const row = rows[0];
      return row ? (buildIrohEndpointInfo(row, nowMillis) ?? null) : null;
    });

    const setEndpointKeyForLink: IrohRegistry["Service"]["setEndpointKeyForLink"] = Effect.fn(
      "relay.iroh.set_endpoint_key",
    )(function* ({ userId, environmentId, endpointKey }) {
      yield* db
        .update(relayEnvironmentLinks)
        .set({ endpointKey })
        .where(
          and(
            eq(relayEnvironmentLinks.userId, userId),
            eq(relayEnvironmentLinks.environmentId, environmentId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) => new IrohRegistryPersistenceError({ operation: "set_endpoint_key", cause }),
          ),
        );
    });

    return IrohRegistry.of({
      registerClientPeer,
      listClientPeers,
      revokeClientPeer,
      recordHeartbeat,
      resolveGatewayRoute,
      checkRelayAccess,
      listActiveGatewayKeys,
      getIrohInfoForUser,
      setEndpointKeyForLink,
    });
  }),
);

function firstHeaderValue(value: string | ReadonlyArray<string> | undefined): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
}

/**
 * Extracts the connecting EndpointId from an `iroh-relay` 1.6 `[access.http]` webhook request.
 * `iroh-relay` sends `X-Iroh-Endpoint-Id` (and deprecated `X-Iroh-NodeId`) headers with an empty POST body.
 */
export function extractRelayAccessEndpointId(input: {
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly searchParams?: URLSearchParams;
  readonly body?: Readonly<Record<string, unknown>> | null;
}): string {
  const fromHeader =
    firstHeaderValue(input.headers["x-iroh-endpoint-id"]) ||
    firstHeaderValue(input.headers["x-iroh-nodeid"]);
  if (fromHeader) return fromHeader;

  const fromQuery =
    input.searchParams?.get("endpoint_id")?.trim() ||
    input.searchParams?.get("node_id")?.trim() ||
    "";
  if (fromQuery) return fromQuery;

  const candidate =
    input.body?.endpoint_id ?? input.body?.node_id ?? input.body?.endpointId ?? input.body?.nodeId;
  return typeof candidate === "string" ? candidate.trim() : "";
}
