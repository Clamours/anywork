import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type {
  RelayManagedEndpoint,
  RelayManagedEndpointOrigin,
  RelayManagedEndpointRuntimeConfig,
} from "@t3tools/contracts/relay";

import * as RelayConfiguration from "../Config.ts";
import type * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as IrohRegistry from "./IrohRegistry.ts";

export class ManagedEndpointProvisioningNotConfigured extends Schema.TaggedError<ManagedEndpointProvisioningNotConfigured>()(
  "ManagedEndpointProvisioningNotConfigured",
  {
    userId: Schema.String,
    environmentId: Schema.String,
    missingSettings: Schema.Array(
      Schema.Literals(["managedEndpointBaseDomain", "managedEndpointNamespace"]),
    ),
  },
) {
  override get message(): string {
    return `Managed endpoint provisioning is not configured for user '${this.userId}', environment '${this.environmentId}': missing ${this.missingSettings.join(", ")}`;
  }
}

const ManagedEndpointProvisioningStage = Schema.Literals([
  "derive-environment-hash",
  "reserve-allocation",
  "ensure-tunnel",
  "validate-tunnel-response",
  "record-tunnel",
  "configure-tunnel",
  "ensure-dns-record",
  "record-dns",
  "get-tunnel-token",
  "mark-allocation-ready",
  "load-allocation",
  "verify-endpoint",
  "verify-tunnel",
  "sync-origin",
]);

const ManagedEndpointProvisioningFailureReason = Schema.Literals([
  "claim-lost",
  "endpoint-mismatch",
  "invalid-tunnel-response",
]);

export class ManagedEndpointProvisioningFailed extends Schema.TaggedError<ManagedEndpointProvisioningFailed>()(
  "ManagedEndpointProvisioningFailed",
  {
    stage: ManagedEndpointProvisioningStage,
    reason: Schema.optionalKey(ManagedEndpointProvisioningFailureReason),
    userId: Schema.String,
    environmentId: Schema.String,
    hostname: Schema.optionalKey(Schema.String),
    tunnelName: Schema.optionalKey(Schema.String),
    tunnelId: Schema.optionalKey(Schema.String),
    dnsRecordId: Schema.optionalKey(Schema.String),
    returnedTunnelName: Schema.optionalKey(Schema.String),
    returnedTunnelId: Schema.optionalKey(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Managed endpoint provisioning failed during '${this.stage}' for user '${this.userId}', environment '${this.environmentId}'`;
  }
}

const ManagedEndpointDeprovisioningStage = Schema.Literals([
  "load-allocation",
  "load-tunnel",
  "claim-release",
  "claim-deprovision",
  "delete-dns-record",
  "delete-tunnel",
  "remove-allocation",
]);

export class ManagedEndpointDeprovisioningFailed extends Schema.TaggedError<ManagedEndpointDeprovisioningFailed>()(
  "ManagedEndpointDeprovisioningFailed",
  {
    stage: ManagedEndpointDeprovisioningStage,
    userId: Schema.String,
    environmentId: Schema.String,
    tunnelId: Schema.optionalKey(Schema.String),
    dnsRecordId: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Managed endpoint deprovisioning failed during '${this.stage}' for user '${this.userId}', environment '${this.environmentId}'`;
  }
}

export class ManagedEndpointOriginNotAllowed extends Schema.TaggedError<ManagedEndpointOriginNotAllowed>()(
  "ManagedEndpointOriginNotAllowed",
  {
    userId: Schema.String,
    environmentId: Schema.String,
    host: Schema.String,
    port: Schema.Number,
  },
) {
  override get message(): string {
    return `Managed endpoint origin '${this.host}:${this.port}' is not allowed for user '${this.userId}', environment '${this.environmentId}'`;
  }
}

export type ManagedEndpointProviderError =
  | ManagedEndpointProvisioningNotConfigured
  | ManagedEndpointProvisioningFailed
  | ManagedEndpointOriginNotAllowed;

export interface ManagedEndpointProvisioningResult {
  readonly endpoint: RelayManagedEndpoint;
  readonly runtime: RelayManagedEndpointRuntimeConfig;
}

export type ManagedEndpointOriginSyncResult = "ready" | "recovery_required";

export type ManagedEndpointDeprovisionTarget = ManagedEndpointAllocations.ManagedEndpointAllocation;

export class ManagedEndpointProvider extends Context.Service<
  ManagedEndpointProvider,
  {
    readonly provision: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly origin: RelayManagedEndpointOrigin;
      readonly reuseReadyTunnel?: boolean;
    }) => Effect.Effect<ManagedEndpointProvisioningResult, ManagedEndpointProviderError>;
    readonly reconcileOrigin: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly tunnelId: string;
      readonly origin: RelayManagedEndpointOrigin;
      readonly endpoint: RelayManagedEndpoint;
    }) => Effect.Effect<ManagedEndpointOriginSyncResult, ManagedEndpointProviderError>;
    readonly prepareDeprovision: (input: {
      readonly userId: string;
      readonly environmentId: string;
    }) => Effect.Effect<
      ManagedEndpointDeprovisionTarget | null,
      ManagedEndpointDeprovisioningFailed
    >;
    readonly deprovision: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly target?: ManagedEndpointDeprovisionTarget | null;
    }) => Effect.Effect<boolean, ManagedEndpointDeprovisioningFailed>;
    readonly release: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly expectedTunnelId?: string;
      readonly expectedInactiveBefore?: string;
      readonly expectedStatus?: "inactive" | "down";
      readonly markReleased?: boolean;
    }) => Effect.Effect<boolean, ManagedEndpointDeprovisioningFailed>;
  }
>()("t3code-relay/iroh/IrohManagedEndpointProvider/ManagedEndpointProvider") {}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function isLoopbackHost(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1");
  return LOOPBACK_HOSTS.has(normalized);
}

/**
 * `ManagedEndpointProvider` backed by self-hosted Iroh 1.0 + static wildcard DNS
 * (`*.connect.anywork.im`). Zero per-tunnel API calls, billing caps, or idle reaping.
 */
export const layer = Layer.effect(
  ManagedEndpointProvider,
  Effect.gen(function* () {
    const config = yield* RelayConfiguration.RelayConfiguration;
    const registry = yield* IrohRegistry.IrohRegistry;
    const digest = yield* Digest.Digest;
    const httpClient = yield* HttpClient.HttpClient;

    const notifyGatewayInvalidate = Effect.fn("relay.iroh.notify_gateway_invalidate")(function* (
      endpointKey: string,
    ) {
      const gatewayUrl = config.iroh?.edgeGatewayInternalUrl?.trim().replace(/\/+$/u, "");
      const internalToken = config.iroh?.controlPlaneInternalToken
        ? Redacted.value(config.iroh.controlPlaneInternalToken)
        : undefined;
      if (!gatewayUrl || !internalToken) return;
      const request = HttpClientRequest.post(`${gatewayUrl}/internal/cache/invalidate`).pipe(
        HttpClientRequest.bearerToken(internalToken),
        HttpClientRequest.bodyJsonUnsafe({ endpointKey }),
      );
      yield* httpClient.execute(request).pipe(Effect.timeout("2500 millis"), Effect.ignore);
    });

    return ManagedEndpointProvider.of({
      provision: Effect.fn("relay.iroh.provider.provision")(function* ({
        userId,
        environmentId,
        origin,
      }) {
        const missingSettings: Array<"managedEndpointBaseDomain" | "managedEndpointNamespace"> = [];
        const baseDomain = config.managedEndpointBaseDomain?.trim().toLowerCase();
        const namespace = config.managedEndpointNamespace?.trim().toLowerCase();
        if (!baseDomain) missingSettings.push("managedEndpointBaseDomain");
        if (!namespace) missingSettings.push("managedEndpointNamespace");
        if (missingSettings.length > 0 || !baseDomain || !namespace) {
          return yield* new ManagedEndpointProvisioningNotConfigured({
            userId,
            environmentId,
            missingSettings,
          });
        }

        if (!isLoopbackHost(origin.localHttpHost)) {
          return yield* new ManagedEndpointOriginNotAllowed({
            userId,
            environmentId,
            host: origin.localHttpHost,
            port: origin.localHttpPort,
          });
        }

        const endpointKey = yield* IrohRegistry.deriveIrohEndpointKey({
          namespace,
          userId,
          environmentId,
        }).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.mapError(
            (cause) =>
              new ManagedEndpointProvisioningFailed({
                stage: "derive-environment-hash",
                userId,
                environmentId,
                cause,
              }),
          ),
        );
        const hostname = `${endpointKey}.${baseDomain}`;
        const gatewayPeers = yield* registry
          .listActiveGatewayKeys()
          .pipe(Effect.orElseSucceed(() => config.iroh?.edgeGatewayPublicKeys ?? []));

        return {
          endpoint: {
            httpBaseUrl: `https://${hostname}/`,
            wsBaseUrl: `wss://${hostname}/ws`,
            providerKind: "iroh" as const,
          },
          runtime: {
            providerKind: "iroh" as const,
            connectorToken: endpointKey,
            endpointKey,
            tunnelId: endpointKey,
            tunnelName: hostname,
            relayUrls: [...(config.iroh?.relayUrls ?? [])],
            relayAuthToken: config.iroh?.relayAuthToken
              ? Redacted.value(config.iroh.relayAuthToken)
              : null,
            gatewayPeers: [...gatewayPeers],
          },
        };
      }),

      reconcileOrigin: Effect.fn("relay.iroh.provider.reconcile_origin")(() =>
        Effect.succeed("ready" as const),
      ),

      prepareDeprovision: Effect.fn("relay.iroh.provider.prepare_deprovision")(() =>
        Effect.succeed(null),
      ),

      deprovision: Effect.fn("relay.iroh.provider.deprovision")(function* ({
        userId,
        environmentId,
      }) {
        const namespace = config.managedEndpointNamespace?.trim().toLowerCase();
        if (namespace) {
          const endpointKey = yield* IrohRegistry.deriveIrohEndpointKey({
            namespace,
            userId,
            environmentId,
          }).pipe(
            Effect.provideService(Digest.Digest, digest),
            Effect.mapError(
              (cause) =>
                new ManagedEndpointDeprovisioningFailed({
                  stage: "remove-allocation",
                  userId,
                  environmentId,
                  cause,
                }),
            ),
          );
          yield* notifyGatewayInvalidate(endpointKey);
        }
        return true;
      }),

      release: Effect.fn("relay.iroh.provider.release")(() => Effect.succeed(true)),
    });
  }),
);
