import * as NodeServices from "@effect/platform-node/NodeServices";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "@effect/vitest";
import { drizzle } from "drizzle-orm/pglite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as PostgresHookInbox from "../hooks/PostgresHookInbox.ts";
import { relayEnvironmentLinks } from "../persistence/schema.ts";
import * as IrohRegistry from "./IrohRegistry.ts";

const HOST_ENDPOINT_ID = "a".repeat(64);
const CLIENT_ENDPOINT_ID = "b".repeat(64);
const GATEWAY_ENDPOINT_ID = "c".repeat(64);
const UNKNOWN_ENDPOINT_ID = "d".repeat(64);

class TestQueryError extends Schema.TaggedError<TestQueryError>()("TestQueryError", {
  cause: Schema.Defect(),
}) {}

const wrapBuilder = <T>(builder: T): T =>
  new Proxy(builder as object, {
    get(target, prop, receiver) {
      if (prop === "pipe") {
        return (...fns: ReadonlyArray<(value: unknown) => unknown>) => {
          let current: unknown = Effect.tryPromise({
            try: () => Promise.resolve(target as PromiseLike<unknown>),
            catch: (cause) => new TestQueryError({ cause }),
          });
          for (const fn of fns) current = fn(current);
          return current;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function"
        ? (...args: ReadonlyArray<unknown>) => wrapBuilder(value.apply(target, args))
        : value;
    },
  }) as T;

const makeTestLayer = () =>
  Layer.unwrap(
    Effect.gen(function* () {
      const pg = yield* Effect.acquireRelease(
        Effect.promise(() => PGlite.create()),
        (client) => Effect.promise(() => client.close()),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const migrationsDir = yield* path.fromFileUrl(
        new URL("../../migrations/postgres/", import.meta.url),
      );
      for (const name of (yield* fs.readDirectory(migrationsDir)).toSorted()) {
        const sql = yield* fs.readFileString(`${migrationsDir}${name}/migration.sql`);
        yield* Effect.promise(() => pg.exec(sql));
      }
      const pgliteDb = drizzle({ client: pg });
      const effectDb = {
        select: (fields?: Record<string, unknown>) =>
          wrapBuilder(fields ? pgliteDb.select(fields as never) : pgliteDb.select()),
        insert: (table: unknown) => wrapBuilder(pgliteDb.insert(table as never)),
        update: (table: unknown) => wrapBuilder(pgliteDb.update(table as never)),
        delete: (table: unknown) => wrapBuilder(pgliteDb.delete(table as never)),
      } as unknown as RelayDb.RelayDb["Service"];

      const now = DateTime.formatIso(yield* DateTime.now);
      yield* Effect.promise(() =>
        pgliteDb.insert(relayEnvironmentLinks).values({
          userId: "user-1",
          environmentId: "env-1",
          environmentLabel: "MacBook Pro",
          environmentPublicKey: "pub-key-1",
          endpointHttpBaseUrl: "https://0123456789abcdef.connect.anywork.im/",
          endpointWsBaseUrl: "wss://0123456789abcdef.connect.anywork.im/ws",
          endpointProviderKind: "iroh",
          endpointKey: "0123456789abcdef",
          managedTunnelsEnabled: true,
          holdWebhooksWhileOffline: true,
          createdAt: now,
          updatedAt: now,
        }),
      );

      const configLayer = RelayConfiguration.layer({
        relayIssuer: "https://api.connect.anywork.im",
        apns: null,
        apnsDeliveryJobSigningSecret: Redacted.make("secret"),
        cloudMintPrivateKey: Redacted.make("unused"),
        cloudMintPublicKey: "unused",
        managedEndpointBaseDomain: "connect.anywork.im",
        managedEndpointNamespace: "prod",
        iroh: {
          relayUrls: ["https://relay-sg.connect.anywork.im"],
          relayAuthToken: Redacted.make("relay-tok"),
          edgeGatewayPublicKeys: [GATEWAY_ENDPOINT_ID],
          edgeGatewayInternalUrl: undefined,
          controlPlaneInternalToken: Redacted.make("internal"),
          relayAccessWebhookSecret: Redacted.make("webhook-secret"),
        },
      });

      const dbLayer = Layer.succeed(RelayDb.RelayDb, effectDb);
      return Layer.mergeAll(IrohRegistry.layer, PostgresHookInbox.queueLayer).pipe(
        Layer.provide(Layer.mergeAll(dbLayer, configLayer)),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

describe("IrohRegistry & PostgresWebhookQueue", () => {
  it.effect(
    "syncs peer allowlists on heartbeat, enforces relay access, and drains held webhooks",
    () =>
      Effect.gen(function* () {
        const registry = yield* IrohRegistry.IrohRegistry;
        const queue = yield* PostgresHookInbox.PostgresWebhookQueue;

        const registered = yield* registry.registerClientPeer({
          userId: "user-1",
          deviceId: "dev-mac",
          request: {
            irohEndpointId: CLIENT_ENDPOINT_ID,
            dpopThumbprint: "jkt-1",
            label: "Work Laptop",
            platform: "desktop",
          },
        });
        expect(registered.irohEndpointId).toBe(CLIENT_ENDPOINT_ID);

        expect(yield* registry.checkRelayAccess(CLIENT_ENDPOINT_ID)).toBe(true);
        expect(yield* registry.checkRelayAccess(GATEWAY_ENDPOINT_ID)).toBe(true);
        expect(yield* registry.checkRelayAccess(UNKNOWN_ENDPOINT_ID)).toBe(false);
        expect(yield* registry.checkRelayAccess(HOST_ENDPOINT_ID)).toBe(false);

        const hb = yield* registry.recordHeartbeat({
          environmentId: "env-1",
          environmentPublicKey: "pub-key-1",
          payload: {
            irohEndpointId: HOST_ENDPOINT_ID,
            preferredRelayUrl: "https://relay-sg.connect.anywork.im",
            directAddrs: ["192.168.1.20:54321"],
            lanHints: ["http://192.168.1.20:3773/"],
            capabilities: { webhooks: true, guestLinks: true, hostedWeb: false },
          },
        });
        expect(hb.allowedDevicePeers).toEqual([CLIENT_ENDPOINT_ID]);
        expect(hb.allowedGatewayPeers).toEqual([GATEWAY_ENDPOINT_ID]);
        expect(hb.relayUrls).toEqual(["https://relay-sg.connect.anywork.im"]);
        expect(hb.hasPendingWebhooks).toBe(false);
        expect(yield* registry.checkRelayAccess(HOST_ENDPOINT_ID)).toBe(true);

        const userInfo = yield* registry.getIrohInfoForUser({
          userId: "user-1",
          environmentId: "env-1",
        });
        expect(userInfo?.directAddrs).toEqual(["192.168.1.20:54321"]);

        const route = yield* registry.resolveGatewayRoute("0123456789abcdef");
        expect(route).toEqual({
          endpointKey: "0123456789abcdef",
          environmentId: "env-1",
          irohEndpointId: HOST_ENDPOINT_ID,
          relayUrl: "https://relay-sg.connect.anywork.im",
          directAddrs: ["192.168.1.20:54321"],
          holdWebhooksWhileOffline: true,
          capabilities: { webhooks: true, guestLinks: true, hostedWeb: false },
        });

        const holdRes = yield* queue.holdRaw({
          deliveryId: "deliv-1",
          endpointKey: "0123456789abcdef",
          hookId: "hook-1",
          method: "POST",
          pathWithToken: "/api/hooks/hook-1/secret",
          headers: { "content-type": "application/json" },
          bodyBase64: Buffer.from('{"ok":true}').toString("base64"),
        });
        expect(holdRes).toBe("held");
        expect(yield* queue.wakeEndpoint("0123456789abcdef")).toBe(true);

        const seen: Array<{ deliveryId: string; body: string }> = [];
        const drained = yield* queue.drainDue({
          deliver: async (row) => {
            seen.push({
              deliveryId: row.deliveryId,
              body: Buffer.from(row.body).toString("utf8"),
            });
            return "delivered";
          },
        });
        expect(drained).toEqual({ delivered: 1, deferred: 0 });
        expect(seen).toEqual([{ deliveryId: "deliv-1", body: '{"ok":true}' }]);

        expect(yield* registry.revokeClientPeer({ userId: "user-1", deviceId: "dev-mac" })).toBe(
          true,
        );
        expect(yield* registry.checkRelayAccess(CLIENT_ENDPOINT_ID)).toBe(false);

        const hbAfter = yield* registry.recordHeartbeat({
          environmentId: "env-1",
          environmentPublicKey: "pub-key-1",
          payload: {
            irohEndpointId: HOST_ENDPOINT_ID,
            preferredRelayUrl: "https://relay-sg.connect.anywork.im",
            capabilities: { webhooks: false, guestLinks: false, hostedWeb: false },
          },
        });
        expect(hbAfter.allowedDevicePeers).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it("extracts EndpointId from iroh-relay 1.6 HTTP access headers with fallback", () => {
    expect(
      IrohRegistry.extractRelayAccessEndpointId({
        headers: {
          "x-iroh-endpoint-id": ` ${HOST_ENDPOINT_ID} `,
          "x-iroh-nodeid": CLIENT_ENDPOINT_ID,
        },
      }),
    ).toBe(HOST_ENDPOINT_ID);
    expect(
      IrohRegistry.extractRelayAccessEndpointId({
        headers: { "x-iroh-nodeid": [CLIENT_ENDPOINT_ID] },
      }),
    ).toBe(CLIENT_ENDPOINT_ID);
    expect(
      IrohRegistry.extractRelayAccessEndpointId({
        headers: {},
        searchParams: new URLSearchParams({ endpoint_id: GATEWAY_ENDPOINT_ID }),
      }),
    ).toBe(GATEWAY_ENDPOINT_ID);
    expect(
      IrohRegistry.extractRelayAccessEndpointId({
        headers: {},
        body: { node_id: HOST_ENDPOINT_ID },
      }),
    ).toBe(HOST_ENDPOINT_ID);
  });
});
