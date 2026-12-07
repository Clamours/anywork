import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as RelayDb from "../db.ts";
import { relayHeldWebhooks } from "../persistence/schema.ts";
import { HookInbox, HookInboxError } from "./HookInbox.ts";

/** Hard caps matching the Durable Object inbox semantics. */
export const MAX_HELD_WEBHOOK_BODY_BYTES = 1_048_576;
export const MAX_HELD_WEBHOOKS_PER_ENDPOINT = 250;
export const MAX_HELD_BYTES_PER_ENDPOINT = 20 * 1_048_576;
export const HELD_WEBHOOK_TTL_MS = 24 * 60 * 60 * 1_000;
const CLAIM_LEASE_MS = 30_000;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;

export interface HoldRawWebhookInput {
  readonly deliveryId: string;
  readonly endpointKey: string;
  readonly hookId: string;
  readonly method: string;
  readonly pathWithToken: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBase64: string;
}

export class PostgresWebhookQueue extends Context.Service<
  PostgresWebhookQueue,
  {
    readonly holdRaw: (
      input: HoldRawWebhookInput,
    ) => Effect.Effect<"held" | "full" | "too_large", HookInboxError>;
    readonly wakeEndpoint: (endpointKey: string) => Effect.Effect<boolean, HookInboxError>;
    readonly clearEndpoint: (endpointKey: string) => Effect.Effect<void, HookInboxError>;
    readonly drainDue: (input: {
      readonly deliver: (row: {
        readonly deliveryId: string;
        readonly endpointKey: string;
        readonly hookId: string;
        readonly method: string;
        readonly pathWithToken: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: Uint8Array;
      }) => Promise<"delivered" | "busy" | "offline">;
      readonly limit?: number;
    }) => Effect.Effect<{ readonly delivered: number; readonly deferred: number }, HookInboxError>;
    readonly pruneExpired: () => Effect.Effect<number, HookInboxError>;
  }
>()("t3code-relay/hooks/PostgresHookInbox/PostgresWebhookQueue") {}

function computeBackoffMs(attempts: number): number {
  const factor = Math.min(attempts, 10);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** factor);
}

function estimateBase64ByteLength(encoded: string): number {
  const clean = encoded.trim();
  if (clean.length === 0) return 0;
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export const queueLayer = Layer.effect(
  PostgresWebhookQueue,
  Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;

    const holdRaw: PostgresWebhookQueue["Service"]["holdRaw"] = Effect.fn(
      "relay.hooks.pg_inbox.hold_raw",
    )(function* (input) {
      const bodyBytes = estimateBase64ByteLength(input.bodyBase64);
      if (bodyBytes > MAX_HELD_WEBHOOK_BODY_BYTES) {
        return "too_large" as const;
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const expiresIso = DateTime.formatIso(
        DateTime.addDuration(now, Duration.millis(HELD_WEBHOOK_TTL_MS)),
      );

      const stats = yield* db
        .select({
          count: sql<number>`count(*)::int`,
          totalBytes: sql<number>`coalesce(sum(${relayHeldWebhooks.bodyBytes}), 0)::int`,
        })
        .from(relayHeldWebhooks)
        .where(
          and(
            eq(relayHeldWebhooks.endpointKey, input.endpointKey),
            gt(relayHeldWebhooks.expiresAt, nowIso),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new HookInboxError({ operation: "hold", endpointKey: input.endpointKey, cause }),
          ),
        );

      const currentCount = stats[0]?.count ?? 0;
      const currentBytes = stats[0]?.totalBytes ?? 0;
      if (
        currentCount >= MAX_HELD_WEBHOOKS_PER_ENDPOINT ||
        currentBytes + bodyBytes > MAX_HELD_BYTES_PER_ENDPOINT
      ) {
        return "full" as const;
      }

      yield* db
        .insert(relayHeldWebhooks)
        .values({
          deliveryId: input.deliveryId,
          endpointKey: input.endpointKey,
          hookId: input.hookId,
          method: input.method,
          pathWithToken: input.pathWithToken,
          headersJson: input.headers,
          bodyBase64: input.bodyBase64,
          bodyBytes,
          attempts: 0,
          nextAttemptAt: DateTime.formatIso(
            DateTime.addDuration(now, Duration.millis(BASE_BACKOFF_MS)),
          ),
          lockedUntil: null,
          expiresAt: expiresIso,
          createdAt: nowIso,
        })
        .onConflictDoNothing({ target: relayHeldWebhooks.deliveryId })
        .pipe(
          Effect.mapError(
            (cause) =>
              new HookInboxError({ operation: "hold", endpointKey: input.endpointKey, cause }),
          ),
        );

      return "held" as const;
    });

    const wakeEndpoint: PostgresWebhookQueue["Service"]["wakeEndpoint"] = Effect.fn(
      "relay.hooks.pg_inbox.wake",
    )(function* (endpointKey) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* db
        .update(relayHeldWebhooks)
        .set({ nextAttemptAt: nowIso, lockedUntil: null })
        .where(
          and(
            eq(relayHeldWebhooks.endpointKey, endpointKey),
            gt(relayHeldWebhooks.expiresAt, nowIso),
          ),
        )
        .returning({ deliveryId: relayHeldWebhooks.deliveryId })
        .pipe(
          Effect.mapError((cause) => new HookInboxError({ operation: "wake", endpointKey, cause })),
        );
      return rows.length > 0;
    });

    const clearEndpoint: PostgresWebhookQueue["Service"]["clearEndpoint"] = Effect.fn(
      "relay.hooks.pg_inbox.clear",
    )(function* (endpointKey) {
      yield* db
        .delete(relayHeldWebhooks)
        .where(eq(relayHeldWebhooks.endpointKey, endpointKey))
        .pipe(
          Effect.mapError(
            (cause) => new HookInboxError({ operation: "clear", endpointKey, cause }),
          ),
        );
    });

    const drainDue: PostgresWebhookQueue["Service"]["drainDue"] = Effect.fn(
      "relay.hooks.pg_inbox.drain_due",
    )(function* ({ deliver, limit = 25 }) {
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const leaseIso = DateTime.formatIso(
        DateTime.addDuration(now, Duration.millis(CLAIM_LEASE_MS)),
      );

      const candidates = yield* db
        .select()
        .from(relayHeldWebhooks)
        .where(
          and(
            lte(relayHeldWebhooks.nextAttemptAt, nowIso),
            gt(relayHeldWebhooks.expiresAt, nowIso),
            or(isNull(relayHeldWebhooks.lockedUntil), lte(relayHeldWebhooks.lockedUntil, nowIso)),
          ),
        )
        .orderBy(asc(relayHeldWebhooks.createdAt))
        .limit(limit)
        .pipe(
          Effect.mapError(
            (cause) => new HookInboxError({ operation: "wake", endpointKey: "*", cause }),
          ),
        );

      let delivered = 0;
      let deferred = 0;
      const busyHooks = new Set<string>();
      const offlineEndpoints = new Set<string>();

      for (const row of candidates) {
        const hookKey = `${row.endpointKey}:${row.hookId}`;
        if (offlineEndpoints.has(row.endpointKey) || busyHooks.has(hookKey)) {
          continue;
        }
        // Optimistically acquire short lease so multiple Control Plane replicas do not double-send.
        const claimed = yield* db
          .update(relayHeldWebhooks)
          .set({ lockedUntil: leaseIso })
          .where(
            and(
              eq(relayHeldWebhooks.deliveryId, row.deliveryId),
              or(isNull(relayHeldWebhooks.lockedUntil), lte(relayHeldWebhooks.lockedUntil, nowIso)),
            ),
          )
          .returning({ deliveryId: relayHeldWebhooks.deliveryId })
          .pipe(
            Effect.mapError(
              (cause) =>
                new HookInboxError({ operation: "wake", endpointKey: row.endpointKey, cause }),
            ),
          );
        if (claimed.length === 0) continue;

        const body = Uint8Array.from(Buffer.from(row.bodyBase64, "base64"));
        const outcome = yield* Effect.tryPromise({
          try: () =>
            deliver({
              deliveryId: row.deliveryId,
              endpointKey: row.endpointKey,
              hookId: row.hookId,
              method: row.method,
              pathWithToken: row.pathWithToken,
              headers: row.headersJson,
              body,
            }),
          catch: () => "offline" as const,
        }).pipe(Effect.orElseSucceed(() => "offline" as const));

        if (outcome === "delivered") {
          delivered += 1;
          yield* db
            .delete(relayHeldWebhooks)
            .where(eq(relayHeldWebhooks.deliveryId, row.deliveryId))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new HookInboxError({ operation: "wake", endpointKey: row.endpointKey, cause }),
              ),
            );
        } else {
          deferred += 1;
          if (outcome === "busy") busyHooks.add(hookKey);
          else offlineEndpoints.add(row.endpointKey);
          const nextAttempts = row.attempts + 1;
          const retryAtIso = DateTime.formatIso(
            DateTime.addDuration(now, Duration.millis(computeBackoffMs(nextAttempts))),
          );
          yield* db
            .update(relayHeldWebhooks)
            .set({ attempts: nextAttempts, nextAttemptAt: retryAtIso, lockedUntil: null })
            .where(eq(relayHeldWebhooks.deliveryId, row.deliveryId))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new HookInboxError({ operation: "wake", endpointKey: row.endpointKey, cause }),
              ),
            );
        }
      }

      return { delivered, deferred };
    });

    const pruneExpired: PostgresWebhookQueue["Service"]["pruneExpired"] = Effect.fn(
      "relay.hooks.pg_inbox.prune_expired",
    )(function* () {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const deleted = yield* db
        .delete(relayHeldWebhooks)
        .where(lte(relayHeldWebhooks.expiresAt, nowIso))
        .returning({ deliveryId: relayHeldWebhooks.deliveryId })
        .pipe(
          Effect.mapError(
            (cause) => new HookInboxError({ operation: "clear", endpointKey: "*", cause }),
          ),
        );
      return deleted.length;
    });

    return PostgresWebhookQueue.of({
      holdRaw,
      wakeEndpoint,
      clearEndpoint,
      drainDue,
      pruneExpired,
    });
  }),
);

/** Bridges `PostgresWebhookQueue` onto the existing `HookInbox` service contract. */
export const hookInboxLayer = Layer.effect(
  HookInbox,
  Effect.gen(function* () {
    const queue = yield* PostgresWebhookQueue;
    return HookInbox.of({
      hold: Effect.fn("HookInbox.hold")(function* ({ endpointKey, hook }) {
        const querySuffix = hook.query
          ? hook.query.startsWith("?")
            ? hook.query
            : `?${hook.query}`
          : "";
        const result = yield* queue.holdRaw({
          deliveryId: hook.id,
          endpointKey,
          hookId: hook.hookKey,
          method: hook.method,
          pathWithToken: `/api/hooks/${hook.rawHookId}/${hook.rawToken}${querySuffix}`,
          headers: hook.headers,
          bodyBase64: Buffer.from(hook.body).toString("base64"),
        });
        return result === "held";
      }),
      wake: Effect.fn("HookInbox.wake")(function* ({ endpointKey }) {
        return yield* queue.wakeEndpoint(endpointKey);
      }),
      clear: Effect.fn("HookInbox.clear")(function* ({ endpointKey }) {
        return yield* queue.clearEndpoint(endpointKey);
      }),
    });
  }),
);
