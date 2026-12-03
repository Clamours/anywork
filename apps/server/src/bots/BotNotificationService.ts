import {
  BotChannelMode,
  BotError,
  BotId,
  BotNotificationChannelId,
  BotNotificationChannelKind,
  BotNotificationEvent,
  DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS,
  DEFAULT_BOT_NOTIFICATION_EVENTS,
  IsoDateTime,
  botChannelSupportsBidirectional,
  type BotChannelConnectionState,
  type BotNotificationChannel,
  type BotNotificationChannelDeleteInput,
  type BotNotificationChannelDeleteResult,
  type BotNotificationChannelListInput,
  type BotNotificationChannelListResult,
  type BotNotificationChannelTestInput,
  type BotNotificationChannelTestResult,
  type BotNotificationChannelUpsertInput,
  type BotNotificationChannelUpsertResult,
  type BotRecord,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as BotStore from "./BotStore.ts";
import {
  FEISHU_API_DEFAULT_ORIGIN,
  SLACK_API_DEFAULT_ORIGIN,
  TELEGRAM_API_DEFAULT_ORIGIN,
  feishuReceiveIdType,
} from "./im/ImProtocolHelpers.ts";

const DELIVERY_TIMEOUT = Duration.seconds(10);
const MAX_CHANNELS_PER_BOT = 12;
const MAX_MESSAGE_CHARS = 3_500;
const MAX_DEDUPE_EVENT_KEYS = 512;
const TELEGRAM_API_ORIGIN = TELEGRAM_API_DEFAULT_ORIGIN;
const STORED_PREVIEW_PREFIX = "preview:";
const SECRET_STORE_SENTINEL = "__secret_store__";
const CHANNEL_SECRET_PREFIX = "bot-notification-channel-";

const ChannelSecretPayload = Schema.Struct({
  endpointUrl: Schema.String,
  secretToken: Schema.NullOr(Schema.String),
  appToken: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeChannelSecretJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(ChannelSecretPayload),
);
const encodeChannelSecretJson = Schema.encodeSync(Schema.fromJsonString(ChannelSecretPayload));

function channelSecretName(channelId: string): string {
  return `${CHANNEL_SECRET_PREFIX}${channelId.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
}

interface ChannelRow {
  readonly channel_id: string;
  readonly bot_id: string;
  readonly name: string;
  readonly kind: string;
  readonly mode: string;
  readonly endpoint_url: string;
  readonly app_id: string | null;
  readonly chat_id: string | null;
  readonly secret_token: string | null;
  readonly has_app_token: number;
  readonly allowed_sender_ids_json: string;
  readonly events_json: string;
  readonly enabled: number;
  readonly last_delivered_at: string | null;
  readonly last_inbound_at: string | null;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const decodeChannelKind = Schema.decodeUnknownOption(BotNotificationChannelKind);
const decodeChannelMode = Schema.decodeUnknownOption(BotChannelMode);
const decodeEventsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(BotNotificationEvent)),
);
const encodeEventsJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(BotNotificationEvent)),
);
const decodeStringArrayJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeStringArrayJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodePayloadJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function asJsonRecord(raw: string): Record<string, unknown> | null {
  const decoded = decodeJsonUnknown(raw);
  if (Option.isNone(decoded)) return null;
  const val = decoded.value;
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export interface BidirectionalImChannelConfig {
  readonly channelId: BotNotificationChannelId;
  readonly botId: BotId;
  readonly name: string;
  readonly kind: "feishu" | "telegram" | "slack";
  readonly endpointUrl: string;
  readonly appId: string | null;
  readonly chatId: string | null;
  readonly secretToken: string;
  readonly appToken: string | null;
  readonly allowedSenderIds: ReadonlyArray<string>;
  readonly events: ReadonlyArray<BotNotificationEvent>;
}

function storageError(operation: string, cause: unknown): BotError {
  return new BotError({
    code: "storage_error",
    message: `Bot notification channel ${operation} failed: ${String(cause)}`,
  });
}

function invalidInput(message: string): BotError {
  return new BotError({
    code: "invalid_input",
    message,
  });
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

/**
 * Masks webhook URLs and tokens before sending channel records to clients so
 * embedded Slack/Discord/Feishu/Telegram secrets never leak back over RPC.
 */
export function maskNotificationEndpoint(input: {
  readonly kind: BotNotificationChannelKind;
  readonly mode?: BotChannelMode;
  readonly endpointUrl: string;
  readonly appId?: string | null;
  readonly chatId: string | null;
}): string {
  if (input.mode === "bidirectional") {
    if (input.kind === "telegram") {
      return input.chatId ? `Telegram IM · chat ${input.chatId}` : "Telegram IM";
    }
    if (input.kind === "feishu") {
      if (input.appId && input.chatId) return `Feishu IM · ${input.appId} (${input.chatId})`;
      return input.appId ? `Feishu IM · ${input.appId}` : "Feishu IM";
    }
    if (input.kind === "slack") {
      return input.chatId ? `Slack Socket · ${input.chatId}` : "Slack Socket Mode";
    }
  }
  if (input.kind === "telegram") {
    return input.chatId ? `Telegram chat ${input.chatId}` : "Telegram bot";
  }
  const parsed = URL.parse(input.endpointUrl);
  if (!parsed) return "Webhook endpoint";
  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return parsed.origin;
  const maskedSegments = segments.map((segment, index) => {
    const isLast = index === segments.length - 1;
    if (isLast || segment.length >= 16) {
      return segment.length > 6 ? `${segment.slice(0, 4)}…•••` : "•••";
    }
    return segment;
  });
  return `${parsed.origin}/${maskedSegments.join("/")}`;
}

function isBlockedIpv4(octets: ReadonlyArray<number>): boolean {
  const [a, b] = octets;
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function parseIpv4Octets(hostname: string): ReadonlyArray<number> | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isBlockedHost(rawHostname: string): boolean {
  const normalized = rawHostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (normalized.length === 0) return true;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  ) {
    return true;
  }
  const ipv4 = parseIpv4Octets(normalized);
  if (ipv4 !== null) {
    return isBlockedIpv4(ipv4);
  }
  if (normalized.includes(":")) {
    if (
      normalized === "::" ||
      normalized === "::1" ||
      /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(normalized)
    ) {
      return true;
    }
    const mappedV4 = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedV4?.[1] !== undefined) {
      const octets = parseIpv4Octets(mappedV4[1]);
      return octets === null || isBlockedIpv4(octets);
    }
    const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex?.[1] !== undefined && mappedHex[2] !== undefined) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      return isBlockedIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    const firstHextet = normalized.split(":")[0] ?? "";
    // Block unique local (fc00::/7), link-local (fe80::/10), and multicast (ff00::/8).
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(firstHextet)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an outbound Bot notification webhook URL: requires HTTPS, forbids embedded
 * credentials, and blocks loopback, private RFC1918/ULA, link-local/metadata, and local hosts.
 */
export function validateNotificationEndpointUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== "https:") return null;
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;
  if (isBlockedHost(parsed.hostname)) return null;
  return parsed.toString();
}

export interface OutboundNotificationRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
}

export interface BuildNotificationPayloadInput {
  readonly kind: BotNotificationChannelKind;
  readonly endpointUrl: string;
  readonly chatId: string | null;
  readonly secretToken: string | null;
  readonly feishuSign?: { readonly timestamp: string; readonly sign: string } | undefined;
  readonly bot: Pick<BotRecord, "id" | "slug" | "name">;
  readonly event: BotNotificationEvent | "test";
  readonly title: string;
  readonly message: string;
  readonly threadId?: ThreadId | null;
  readonly timestamp: string;
}

/**
 * Formats an outbound webhook/IM HTTP request payload natively for each supported channel.
 */
export function buildNotificationPayload(
  input: BuildNotificationPayloadInput,
): OutboundNotificationRequest {
  const safeMessage = truncateText(input.message, MAX_MESSAGE_CHARS);
  const safeTitle = truncateText(input.title, 180);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "AnyWork-Bot/1.0",
  };

  switch (input.kind) {
    case "slack": {
      return {
        url: input.endpointUrl,
        headers,
        body: {
          text: `*${input.bot.name}* (${safeTitle})\n${safeMessage}`,
        },
      };
    }
    case "discord": {
      const content = truncateText(`**${safeTitle}**\n${safeMessage}`, 1_900);
      return {
        url: input.endpointUrl,
        headers,
        body: {
          username: input.bot.name.slice(0, 80),
          content,
        },
      };
    }
    case "feishu": {
      const body: Record<string, unknown> = {
        msg_type: "text",
        content: {
          text: `[${input.bot.name}] ${safeTitle}\n${safeMessage}`,
        },
      };
      if (input.feishuSign !== undefined) {
        body.timestamp = input.feishuSign.timestamp;
        body.sign = input.feishuSign.sign;
      }
      return {
        url: input.endpointUrl,
        headers,
        body,
      };
    }
    case "telegram": {
      const token = (input.secretToken ?? "").trim();
      const trimmedEndpoint = input.endpointUrl.trim().replace(/\/+$/, "");
      const base =
        trimmedEndpoint.length > 0 && trimmedEndpoint !== TELEGRAM_API_ORIGIN
          ? trimmedEndpoint
          : `${TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(token)}/sendMessage`;
      return {
        url: base,
        headers,
        body: {
          chat_id: input.chatId ?? "",
          text: `[${input.bot.name}] ${safeTitle}\n\n${safeMessage}`,
          disable_web_page_preview: true,
        },
      };
    }
    case "generic": {
      if (input.secretToken !== null && input.secretToken.trim().length > 0) {
        headers.authorization = `Bearer ${input.secretToken.trim()}`;
      }
      return {
        url: input.endpointUrl,
        headers,
        body: {
          event: input.event,
          bot: {
            id: input.bot.id,
            slug: input.bot.slug,
            name: input.bot.name,
          },
          title: safeTitle,
          message: safeMessage,
          threadId: input.threadId ?? null,
          timestamp: input.timestamp,
        },
      };
    }
  }
}

function decodeChannelRow(
  row: ChannelRow,
  connectionStates: ReadonlyMap<BotNotificationChannelId, BotChannelConnectionState>,
): BotNotificationChannel {
  const id = BotNotificationChannelId.make(row.channel_id);
  const kind = Option.getOrElse(decodeChannelKind(row.kind), () => "generic" as const);
  const mode = Option.getOrElse(decodeChannelMode(row.mode), () => "outbound" as const);
  const events = Option.getOrElse(decodeEventsJson(row.events_json), () =>
    mode === "bidirectional"
      ? DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS
      : DEFAULT_BOT_NOTIFICATION_EVENTS,
  );
  const allowedSenderIds = Option.getOrElse(
    decodeStringArrayJson(row.allowed_sender_ids_json),
    () => [] as ReadonlyArray<string>,
  );
  const endpointPreview = row.endpoint_url.startsWith(STORED_PREVIEW_PREFIX)
    ? row.endpoint_url.slice(STORED_PREVIEW_PREFIX.length)
    : maskNotificationEndpoint({
        kind,
        mode,
        endpointUrl: row.endpoint_url,
        appId: row.app_id,
        chatId: row.chat_id,
      });
  const enabled = row.enabled !== 0;
  const connectionState: BotChannelConnectionState =
    mode === "bidirectional" && enabled ? (connectionStates.get(id) ?? "idle") : "idle";
  return {
    id,
    botId: BotId.make(row.bot_id),
    name: row.name,
    kind,
    mode,
    endpointPreview,
    appId: row.app_id,
    chatId: row.chat_id,
    hasSecret: row.secret_token !== null && row.secret_token.length > 0,
    hasAppToken: row.has_app_token !== 0,
    allowedSenderIds,
    events: events.length > 0 ? events : [...DEFAULT_BOT_NOTIFICATION_EVENTS],
    enabled,
    connectionState,
    lastDeliveredAt:
      row.last_delivered_at !== null ? IsoDateTime.make(row.last_delivered_at) : null,
    lastInboundAt: row.last_inbound_at !== null ? IsoDateTime.make(row.last_inbound_at) : null,
    lastError: row.last_error,
    createdAt: IsoDateTime.make(row.created_at),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
}

export class BotNotificationService extends Context.Service<
  BotNotificationService,
  {
    readonly listChannels: (
      input: BotNotificationChannelListInput,
    ) => Effect.Effect<BotNotificationChannelListResult, BotError>;
    readonly upsertChannel: (
      input: BotNotificationChannelUpsertInput,
    ) => Effect.Effect<BotNotificationChannelUpsertResult, BotError>;
    readonly deleteChannel: (
      input: BotNotificationChannelDeleteInput,
    ) => Effect.Effect<BotNotificationChannelDeleteResult, BotError>;
    readonly deleteChannelsForBot: (botId: BotId) => Effect.Effect<number, BotError>;
    readonly testChannel: (
      input: BotNotificationChannelTestInput,
    ) => Effect.Effect<BotNotificationChannelTestResult, BotError>;
    readonly dispatchEvent: (input: {
      readonly botId: BotId;
      readonly event: BotNotificationEvent;
      readonly title: string;
      readonly message: string;
      readonly threadId?: ThreadId | null;
      readonly modeFilter?: BotChannelMode;
    }) => Effect.Effect<void>;
    readonly listBidirectionalConfigs: () => Effect.Effect<
      ReadonlyArray<BidirectionalImChannelConfig>
    >;
    readonly channelChanges: Stream.Stream<void>;
    readonly notifyChannelsChanged: () => Effect.Effect<void>;
    readonly setConnectionState: (input: {
      readonly channelId: BotNotificationChannelId;
      readonly state: BotChannelConnectionState;
      readonly error?: string | null;
    }) => Effect.Effect<void>;
    readonly recordInboundActivity: (input: {
      readonly channelId: BotNotificationChannelId;
    }) => Effect.Effect<void>;
    readonly recordDeliveryOutcome: (input: {
      readonly channelId: BotNotificationChannelId;
      readonly ok: boolean;
      readonly error?: string | null;
    }) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope | Orchestrator.OrchestratorV2>;
  }
>()("t3/bots/BotNotificationService") {}

const utf8 = (value: string) => new TextEncoder().encode(value);
const decodeUtf8 = (value: Uint8Array) => new TextDecoder().decode(value);

export const layer = Layer.effect(
  BotNotificationService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const botStore = yield* BotStore.BotStore;
    const http = yield* HttpClient.HttpClient;
    const random = yield* SecureRandom.SecureRandom;
    const macOpt = yield* Effect.serviceOption(Mac.Mac);
    const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
    const notifiedEventKeys = yield* Ref.make<ReadonlySet<string>>(new Set());
    const connectionStates = yield* Ref.make<
      ReadonlyMap<BotNotificationChannelId, BotChannelConnectionState>
    >(new Map());
    // Fallback in-memory appToken map used only in test environments without ServerSecretStore.
    const fallbackAppTokens = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
    const changesPubSub = yield* PubSub.sliding<void>(1);
    const publishChannelsChanged = PubSub.publish(changesPubSub, undefined).pipe(Effect.asVoid);

    const readChannelSecret = Effect.fn("BotNotificationService.readChannelSecret")(function* (
      row: ChannelRow,
    ) {
      if (Option.isSome(secretStoreOpt)) {
        const storedOpt = yield* secretStoreOpt.value
          .get(channelSecretName(row.channel_id))
          .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
        if (Option.isSome(storedOpt)) {
          const decoded = decodeChannelSecretJson(decodeUtf8(storedOpt.value));
          if (Option.isSome(decoded)) {
            return {
              endpointUrl: decoded.value.endpointUrl,
              secretToken: decoded.value.secretToken,
              appToken: decoded.value.appToken ?? null,
            };
          }
        }
      }
      const fallbackAppToken = (yield* Ref.get(fallbackAppTokens)).get(row.channel_id) ?? null;
      return {
        endpointUrl: row.endpoint_url.startsWith(STORED_PREVIEW_PREFIX) ? "" : row.endpoint_url,
        secretToken: row.secret_token === SECRET_STORE_SENTINEL ? null : row.secret_token,
        appToken: fallbackAppToken,
      };
    });

    const writeChannelSecret = Effect.fn("BotNotificationService.writeChannelSecret")(function* (
      channelId: string,
      payload: {
        readonly endpointUrl: string;
        readonly secretToken: string | null;
        readonly appToken: string | null;
      },
    ) {
      if (Option.isNone(secretStoreOpt)) {
        yield* Ref.update(fallbackAppTokens, (current) => {
          const next = new Map(current);
          if (payload.appToken !== null && payload.appToken.length > 0) {
            next.set(channelId, payload.appToken);
          } else {
            next.delete(channelId);
          }
          return next;
        });
        return false;
      }
      yield* secretStoreOpt.value
        .set(channelSecretName(channelId), utf8(encodeChannelSecretJson(payload)))
        .pipe(Effect.mapError((cause) => storageError("writeChannelSecret", cause)));
      return true;
    });

    const removeChannelSecret = Effect.fn("BotNotificationService.removeChannelSecret")(function* (
      channelId: string,
    ) {
      yield* Ref.update(fallbackAppTokens, (current) => {
        if (!current.has(channelId)) return current;
        const next = new Map(current);
        next.delete(channelId);
        return next;
      });
      yield* Ref.update(connectionStates, (current) => {
        const id = BotNotificationChannelId.make(channelId);
        if (!current.has(id)) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      if (Option.isSome(secretStoreOpt)) {
        yield* secretStoreOpt.value.remove(channelSecretName(channelId)).pipe(Effect.ignore);
      }
    });

    const requireBot = Effect.fn("BotNotificationService.requireBot")(function* (botId: BotId) {
      const botOpt = yield* botStore.getById(botId);
      if (Option.isNone(botOpt)) {
        return yield* new BotError({
          code: "not_found",
          message: `Bot '${botId}' was not found.`,
        });
      }
      return botOpt.value;
    });

    const loadRow = Effect.fn("BotNotificationService.loadRow")(function* (
      botId: BotId,
      channelId: BotNotificationChannelId,
    ) {
      const rows = yield* sql<ChannelRow>`
        SELECT
          channel_id, bot_id, name, kind, mode, endpoint_url, app_id, chat_id, secret_token,
          has_app_token, allowed_sender_ids_json, events_json, enabled,
          last_delivered_at, last_inbound_at, last_error, created_at, updated_at
        FROM bot_notification_channels
        WHERE bot_id = ${botId} AND channel_id = ${channelId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("loadRow", cause)),
      );
      return rows[0] ?? null;
    });

    const computeFeishuSign = Effect.fn("BotNotificationService.computeFeishuSign")(function* (
      secret: string,
      now: DateTime.DateTime,
    ) {
      if (Option.isNone(macOpt)) return undefined;
      const timestamp = String(Math.floor(DateTime.toEpochMillis(now) / 1_000));
      const key = yield* Mac.key(Mac.hmacSha256, utf8(`${timestamp}\n${secret}`));
      const digest = yield* macOpt.value.sign(key, new Uint8Array(0));
      return {
        timestamp,
        sign: Base64.encode(digest),
      };
    });

    type DeliveryAttemptOutcome =
      | { readonly ok: true; readonly error: null }
      | { readonly ok: false; readonly error: string };

    const executeJsonPost = Effect.fn("BotNotificationService.executeJsonPost")(function* (input: {
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body: unknown;
    }): Effect.fn.Return<{
      readonly ok: boolean;
      readonly status: number;
      readonly text: string;
      readonly error: string | null;
    }> {
      const request = HttpClientRequest.post(input.url).pipe(
        HttpClientRequest.setHeaders({
          "content-type": "application/json",
          "user-agent": "AnyWork-Bot/1.0",
          ...input.headers,
        }),
        HttpClientRequest.setBody(HttpBody.text(encodePayloadJson(input.body), "application/json")),
      );
      return yield* http.execute(request).pipe(
        Effect.timeout(DELIVERY_TIMEOUT),
        Effect.flatMap((response) =>
          response.text.pipe(
            Effect.orElseSucceed(() => ""),
            Effect.map((bodyText) =>
              response.status >= 200 && response.status < 300
                ? { ok: true, status: response.status, text: bodyText, error: null }
                : {
                    ok: false,
                    status: response.status,
                    text: bodyText,
                    error: truncateText(
                      `HTTP ${response.status}${bodyText.trim().length > 0 ? `: ${bodyText.trim()}` : ""}`,
                      300,
                    ),
                  },
            ),
          ),
        ),
        Effect.catch((cause) =>
          Effect.succeed({
            ok: false,
            status: 0,
            text: "",
            error: truncateText(cause instanceof Error ? cause.message : String(cause), 300),
          }),
        ),
      );
    });

    const deliverViaBidirectionalPlatform = Effect.fn(
      "BotNotificationService.deliverViaBidirectionalPlatform",
    )(function* (input: {
      readonly kind: BotNotificationChannelKind;
      readonly endpointUrl: string;
      readonly appId: string | null;
      readonly chatId: string | null;
      readonly secretToken: string | null;
      readonly appToken: string | null;
      readonly bot: BotRecord;
      readonly event: BotNotificationEvent | "test";
      readonly title: string;
      readonly message: string;
    }): Effect.fn.Return<DeliveryAttemptOutcome> {
      const base = input.endpointUrl.trim().replace(/\/+$/, "");
      const safeTitle = truncateText(input.title, 180);
      const safeMessage = truncateText(input.message, MAX_MESSAGE_CHARS);

      if (input.kind === "telegram") {
        const token = (input.secretToken ?? "").trim();
        if (token.length === 0) {
          return { ok: false, error: "Telegram bot token is missing." };
        }
        if (!input.chatId) {
          if (input.event === "test") {
            const res = yield* executeJsonPost({
              url: `${base}/bot${encodeURIComponent(token)}/getMe`,
              body: {},
            });
            return res.ok ? { ok: true, error: null } : { ok: false, error: res.error ?? "Failed" };
          }
          return { ok: false, error: "Telegram chat ID is required for outbound delivery." };
        }
        const res = yield* executeJsonPost({
          url: `${base}/bot${encodeURIComponent(token)}/sendMessage`,
          body: {
            chat_id: input.chatId,
            text: `[${input.bot.name}] ${safeTitle}\n\n${safeMessage}`,
            disable_web_page_preview: true,
          },
        });
        return res.ok ? { ok: true, error: null } : { ok: false, error: res.error ?? "Failed" };
      }

      if (input.kind === "feishu") {
        const appId = (input.appId ?? "").trim();
        const appSecret = (input.secretToken ?? "").trim();
        if (!appId || !appSecret) {
          return { ok: false, error: "Feishu App ID and App Secret are required." };
        }
        const tokenRes = yield* executeJsonPost({
          url: `${base}/open-apis/auth/v3/tenant_access_token/internal`,
          body: { app_id: appId, app_secret: appSecret },
        });
        if (!tokenRes.ok) {
          return { ok: false, error: tokenRes.error ?? "Failed to authenticate with Feishu." };
        }
        const tokenJson = asJsonRecord(tokenRes.text);
        if (
          tokenJson === null ||
          tokenJson.code !== 0 ||
          typeof tokenJson.tenant_access_token !== "string" ||
          tokenJson.tenant_access_token.length === 0
        ) {
          const msg = typeof tokenJson?.msg === "string" ? tokenJson.msg : null;
          return {
            ok: false,
            error:
              tokenJson === null
                ? "Unexpected Feishu token response."
                : truncateText(
                    `Feishu auth error${msg ? `: ${msg}` : ` (code ${String(tokenJson.code ?? "unknown")})`}`,
                    300,
                  ),
          };
        }
        const tenantToken = tokenJson.tenant_access_token;

        if (!input.chatId) {
          return input.event === "test"
            ? { ok: true, error: null }
            : { ok: false, error: "Feishu chat_id or open_id is required for proactive alerts." };
        }

        const receiveIdType = feishuReceiveIdType(input.chatId);
        const sendRes = yield* executeJsonPost({
          url: `${base}/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
          headers: { authorization: `Bearer ${tenantToken}` },
          body: {
            receive_id: input.chatId,
            msg_type: "text",
            content: encodePayloadJson({
              text: `[${input.bot.name}] ${safeTitle}\n${safeMessage}`,
            }),
          },
        });
        if (!sendRes.ok) {
          return { ok: false, error: sendRes.error ?? "Failed to send Feishu message." };
        }
        const sendJson = asJsonRecord(sendRes.text);
        if (sendJson !== null && sendJson.code !== undefined && sendJson.code !== 0) {
          const msg = typeof sendJson.msg === "string" ? sendJson.msg : String(sendJson.code);
          return {
            ok: false,
            error: truncateText(`Feishu API error: ${msg}`, 300),
          };
        }
        return { ok: true, error: null };
      }

      if (input.kind === "slack") {
        const botToken = (input.secretToken ?? "").trim();
        if (!botToken) {
          return { ok: false, error: "Slack Bot Token (xoxb-) is required." };
        }
        if (!input.chatId) {
          if (input.event === "test") {
            const res = yield* executeJsonPost({
              url: `${base}/api/auth.test`,
              headers: { authorization: `Bearer ${botToken}` },
              body: {},
            });
            if (!res.ok) return { ok: false, error: res.error ?? "Slack auth.test failed." };
            const parsed = asJsonRecord(res.text);
            if (parsed === null) return { ok: true, error: null };
            return parsed.ok === true
              ? { ok: true, error: null }
              : {
                  ok: false,
                  error: `Slack API error: ${typeof parsed.error === "string" ? parsed.error : "invalid_auth"}`,
                };
          }
          return { ok: false, error: "Slack channel ID is required for outbound delivery." };
        }
        const postRes = yield* executeJsonPost({
          url: `${base}/api/chat.postMessage`,
          headers: { authorization: `Bearer ${botToken}` },
          body: {
            channel: input.chatId,
            text: `*${input.bot.name}* (${safeTitle})\n${safeMessage}`,
          },
        });
        if (!postRes.ok) {
          return { ok: false, error: postRes.error ?? "Failed to post Slack message." };
        }
        const postJson = asJsonRecord(postRes.text);
        if (postJson !== null && postJson.ok === false) {
          return {
            ok: false,
            error: `Slack API error: ${typeof postJson.error === "string" ? postJson.error : "unknown_error"}`,
          };
        }
        return { ok: true, error: null };
      }

      return { ok: false, error: `Bidirectional delivery is not supported for '${input.kind}'.` };
    });

    const deliverToRow = Effect.fn("BotNotificationService.deliverToRow")(function* (input: {
      readonly row: ChannelRow;
      readonly bot: BotRecord;
      readonly event: BotNotificationEvent | "test";
      readonly title: string;
      readonly message: string;
      readonly threadId?: ThreadId | null;
    }): Effect.fn.Return<{
      readonly ok: boolean;
      readonly deliveredAt: IsoDateTime | null;
      readonly error: string | null;
    }> {
      const now = yield* DateTime.now;
      const nowIso = IsoDateTime.make(DateTime.formatIso(now));
      const kind = Option.getOrElse(decodeChannelKind(input.row.kind), () => "generic" as const);
      const mode = Option.getOrElse(decodeChannelMode(input.row.mode), () => "outbound" as const);
      const credentials = yield* readChannelSecret(input.row);
      const validatedEndpoint = validateNotificationEndpointUrl(credentials.endpointUrl);
      if (validatedEndpoint === null) {
        const error = "Blocked notification endpoint URL (must be a public HTTPS URL).";
        yield* sql`
          UPDATE bot_notification_channels
          SET last_error = ${error}, updated_at = ${nowIso}
          WHERE channel_id = ${input.row.channel_id}
        `.pipe(Effect.ignore);
        return { ok: false, deliveredAt: null, error };
      }

      let outcome: DeliveryAttemptOutcome;
      if (mode === "bidirectional") {
        outcome = yield* deliverViaBidirectionalPlatform({
          kind,
          endpointUrl: validatedEndpoint,
          appId: input.row.app_id,
          chatId: input.row.chat_id,
          secretToken: credentials.secretToken,
          appToken: credentials.appToken,
          bot: input.bot,
          event: input.event,
          title: input.title,
          message: input.message,
        });
      } else {
        const feishuSign =
          kind === "feishu" &&
          credentials.secretToken !== null &&
          credentials.secretToken.trim().length > 0
            ? yield* computeFeishuSign(credentials.secretToken.trim(), now).pipe(
                Effect.orElseSucceed(() => undefined),
              )
            : undefined;
        const built = buildNotificationPayload({
          kind,
          endpointUrl: validatedEndpoint,
          chatId: input.row.chat_id,
          secretToken: credentials.secretToken,
          feishuSign,
          bot: input.bot,
          event: input.event,
          title: input.title,
          message: input.message,
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          timestamp: nowIso,
        });
        const response = yield* executeJsonPost({
          url: built.url,
          headers: built.headers,
          body: built.body,
        });
        outcome = response.ok
          ? { ok: true, error: null }
          : { ok: false, error: response.error ?? "Delivery failed." };
      }

      if (outcome.ok) {
        yield* sql`
          UPDATE bot_notification_channels
          SET last_delivered_at = ${nowIso}, last_error = NULL, updated_at = ${nowIso}
          WHERE channel_id = ${input.row.channel_id}
        `.pipe(Effect.ignore);
        return { ok: true, deliveredAt: nowIso, error: null };
      }

      yield* sql`
        UPDATE bot_notification_channels
        SET last_error = ${outcome.error}, updated_at = ${nowIso}
        WHERE channel_id = ${input.row.channel_id}
      `.pipe(Effect.ignore);
      return { ok: false, deliveredAt: null, error: outcome.error };
    });

    const listChannels: BotNotificationService["Service"]["listChannels"] = Effect.fn(
      "BotNotificationService.listChannels",
    )(function* (input) {
      yield* requireBot(input.botId);
      const rows = yield* sql<ChannelRow>`
        SELECT
          channel_id, bot_id, name, kind, mode, endpoint_url, app_id, chat_id, secret_token,
          has_app_token, allowed_sender_ids_json, events_json, enabled,
          last_delivered_at, last_inbound_at, last_error, created_at, updated_at
        FROM bot_notification_channels
        WHERE bot_id = ${input.botId}
        ORDER BY created_at ASC, channel_id ASC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => storageError("listChannels", cause)),
      );
      const states = yield* Ref.get(connectionStates);
      return {
        channels: rows.map((row) => decodeChannelRow(row, states)),
      } satisfies BotNotificationChannelListResult;
    });

    const upsertChannel: BotNotificationService["Service"]["upsertChannel"] = Effect.fn(
      "BotNotificationService.upsertChannel",
    )(function* (input) {
      yield* requireBot(input.botId);
      const existing = input.id !== undefined ? yield* loadRow(input.botId, input.id) : null;

      if (existing === null) {
        const countRows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM bot_notification_channels
          WHERE bot_id = ${input.botId}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) => storageError("countChannels", cause)),
        );
        if ((countRows[0]?.count ?? 0) >= MAX_CHANNELS_PER_BOT) {
          return yield* invalidInput(
            `A bot can have at most ${MAX_CHANNELS_PER_BOT} notification channels.`,
          );
        }
      }

      const existingSecret = existing !== null ? yield* readChannelSecret(existing) : null;
      const kind = input.kind;
      const mode: BotChannelMode =
        input.mode ??
        (existing !== null
          ? Option.getOrElse(decodeChannelMode(existing.mode), () => "outbound" as const)
          : "outbound");

      if (mode === "bidirectional" && !botChannelSupportsBidirectional(kind)) {
        return yield* invalidInput(
          "Two-way IM mode is supported for Feishu, Telegram, and Slack channels.",
        );
      }

      const appId =
        input.appId !== undefined
          ? input.appId !== null && input.appId.trim().length > 0
            ? input.appId.trim()
            : null
          : (existing?.app_id ?? null);
      const chatId =
        input.chatId !== undefined
          ? input.chatId !== null && input.chatId.trim().length > 0
            ? input.chatId.trim()
            : null
          : (existing?.chat_id ?? null);
      const secretToken =
        input.secretToken !== undefined
          ? input.secretToken !== null && input.secretToken.trim().length > 0
            ? input.secretToken.trim()
            : null
          : (existingSecret?.secretToken ?? null);
      const appToken =
        input.appToken !== undefined
          ? input.appToken !== null && input.appToken.trim().length > 0
            ? input.appToken.trim()
            : null
          : (existingSecret?.appToken ?? null);
      const allowedSenderIds =
        input.allowedSenderIds !== undefined
          ? Array.from(
              new Set(input.allowedSenderIds.map((id) => id.trim()).filter((id) => id.length > 0)),
            )
          : existing !== null
            ? Option.getOrElse(
                decodeStringArrayJson(existing.allowed_sender_ids_json),
                () => [] as ReadonlyArray<string>,
              )
            : [];

      let endpointUrl: string;
      if (mode === "bidirectional") {
        if (!chatId && allowedSenderIds.length === 0) {
          return yield* invalidInput(
            "Two-way IM channels require a Chat / Channel ID or at least one allowed sender ID.",
          );
        }
        const defaultOrigin =
          kind === "feishu"
            ? FEISHU_API_DEFAULT_ORIGIN
            : kind === "slack"
              ? SLACK_API_DEFAULT_ORIGIN
              : TELEGRAM_API_ORIGIN;
        if (kind === "feishu") {
          if (!appId) {
            return yield* invalidInput("Two-way Feishu channels require an App ID.");
          }
          if (!secretToken) {
            return yield* invalidInput("Two-way Feishu channels require an App Secret.");
          }
        } else if (kind === "telegram") {
          if (!secretToken) {
            return yield* invalidInput("Telegram channels require a bot token.");
          }
        } else if (kind === "slack") {
          if (!secretToken) {
            return yield* invalidInput("Two-way Slack channels require a Bot Token (xoxb-…).");
          }
          if (!appToken) {
            return yield* invalidInput(
              "Two-way Slack channels require an App-Level Token (xapp-…) for Socket Mode.",
            );
          }
        }
        if (input.endpointUrl !== undefined) {
          const validated = validateNotificationEndpointUrl(input.endpointUrl);
          if (validated === null) {
            return yield* invalidInput(
              "API base URL must be a public HTTPS URL (local/private addresses are blocked).",
            );
          }
          endpointUrl = validated;
        } else {
          const prevEndpoint =
            existing !== null && existing.kind === kind && existing.mode === mode
              ? (existingSecret?.endpointUrl ?? "")
              : "";
          endpointUrl =
            prevEndpoint.length > 0 && validateNotificationEndpointUrl(prevEndpoint) !== null
              ? prevEndpoint
              : defaultOrigin;
        }
      } else if (kind === "telegram") {
        if (!chatId || chatId.trim().length === 0) {
          return yield* invalidInput("Telegram channels require a chat ID.");
        }
        if (!secretToken || secretToken.trim().length === 0) {
          return yield* invalidInput("Telegram channels require a bot token.");
        }
        if (input.endpointUrl !== undefined) {
          const validated = validateNotificationEndpointUrl(input.endpointUrl);
          if (validated === null) {
            return yield* invalidInput(
              "Endpoint URL must be a public HTTPS URL (local/private addresses are blocked).",
            );
          }
          endpointUrl = validated;
        } else {
          endpointUrl = existingSecret?.endpointUrl || TELEGRAM_API_ORIGIN;
        }
      } else {
        const rawUrl = input.endpointUrl ?? existingSecret?.endpointUrl ?? "";
        const validated = validateNotificationEndpointUrl(rawUrl);
        if (validated === null) {
          return yield* invalidInput(
            "Webhook URL must be a public HTTPS URL (local/private addresses are blocked).",
          );
        }
        endpointUrl = validated;
      }

      const defaultEvents =
        mode === "bidirectional"
          ? DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS
          : DEFAULT_BOT_NOTIFICATION_EVENTS;
      const events =
        input.events !== undefined
          ? Array.from(new Set(input.events))
          : existing !== null
            ? Option.getOrElse(decodeEventsJson(existing.events_json), () => [...defaultEvents])
            : [...defaultEvents];
      const enabled = input.enabled ?? (existing !== null ? existing.enabled !== 0 : true);
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const channelId =
        existing !== null
          ? BotNotificationChannelId.make(existing.channel_id)
          : (input.id ??
            BotNotificationChannelId.make(
              `bch_${(yield* random.uuidV4()).replace(/-/g, "").slice(0, 12)}`,
            ));
      const createdAt = existing?.created_at ?? nowIso;
      const eventsJson = encodeEventsJson(events);
      const allowedSenderIdsJson = encodeStringArrayJson(allowedSenderIds);
      const hasAppToken = appToken !== null && appToken.length > 0;

      const storedInSecretStore = yield* writeChannelSecret(channelId, {
        endpointUrl,
        secretToken,
        appToken,
      });
      const persistedEndpointColumn = storedInSecretStore
        ? `${STORED_PREVIEW_PREFIX}${maskNotificationEndpoint({ kind, mode, endpointUrl, appId, chatId })}`
        : endpointUrl;
      const persistedSecretColumn = storedInSecretStore
        ? secretToken !== null
          ? SECRET_STORE_SENTINEL
          : null
        : secretToken;

      yield* sql`
        INSERT INTO bot_notification_channels (
          channel_id, bot_id, name, kind, mode, endpoint_url, app_id, chat_id, secret_token,
          has_app_token, allowed_sender_ids_json, events_json, enabled,
          last_delivered_at, last_inbound_at, last_error, created_at, updated_at
        )
        VALUES (
          ${channelId},
          ${input.botId},
          ${input.name},
          ${kind},
          ${mode},
          ${persistedEndpointColumn},
          ${appId},
          ${chatId},
          ${persistedSecretColumn},
          ${hasAppToken ? 1 : 0},
          ${allowedSenderIdsJson},
          ${eventsJson},
          ${enabled ? 1 : 0},
          ${existing?.last_delivered_at ?? null},
          ${existing?.last_inbound_at ?? null},
          ${existing?.last_error ?? null},
          ${createdAt},
          ${nowIso}
        )
        ON CONFLICT(channel_id) DO UPDATE SET
          name = excluded.name,
          kind = excluded.kind,
          mode = excluded.mode,
          endpoint_url = excluded.endpoint_url,
          app_id = excluded.app_id,
          chat_id = excluded.chat_id,
          secret_token = excluded.secret_token,
          has_app_token = excluded.has_app_token,
          allowed_sender_ids_json = excluded.allowed_sender_ids_json,
          events_json = excluded.events_json,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError((cause) => storageError("upsertChannel", cause)));

      yield* publishChannelsChanged;

      const saved = yield* loadRow(input.botId, channelId);
      if (saved === null) {
        return yield* storageError("upsertChannel", "Saved channel could not be reloaded.");
      }
      const states = yield* Ref.get(connectionStates);
      return {
        channel: decodeChannelRow(saved, states),
      } satisfies BotNotificationChannelUpsertResult;
    });

    const deleteChannel: BotNotificationService["Service"]["deleteChannel"] = Effect.fn(
      "BotNotificationService.deleteChannel",
    )(function* (input) {
      const rows = yield* sql<{ readonly channel_id: string }>`
        DELETE FROM bot_notification_channels
        WHERE bot_id = ${input.botId} AND channel_id = ${input.channelId}
        RETURNING channel_id
      `.pipe(Effect.mapError((cause) => storageError("deleteChannel", cause)));
      for (const row of rows) {
        yield* removeChannelSecret(row.channel_id);
      }
      if (rows.length > 0) {
        yield* publishChannelsChanged;
      }
      return { deleted: rows.length > 0 } satisfies BotNotificationChannelDeleteResult;
    });

    const deleteChannelsForBot: BotNotificationService["Service"]["deleteChannelsForBot"] =
      Effect.fn("BotNotificationService.deleteChannelsForBot")(function* (botId: BotId) {
        const rows = yield* sql<{ readonly channel_id: string }>`
          DELETE FROM bot_notification_channels
          WHERE bot_id = ${botId}
          RETURNING channel_id
        `.pipe(Effect.mapError((cause) => storageError("deleteChannelsForBot", cause)));
        for (const row of rows) {
          yield* removeChannelSecret(row.channel_id);
        }
        if (rows.length > 0) {
          yield* publishChannelsChanged;
        }
        return rows.length;
      });

    const testChannel: BotNotificationService["Service"]["testChannel"] = Effect.fn(
      "BotNotificationService.testChannel",
    )(function* (input) {
      const bot = yield* requireBot(input.botId);
      const row = yield* loadRow(input.botId, input.channelId);
      if (row === null) {
        return yield* new BotError({
          code: "not_found",
          message: `Notification channel '${input.channelId}' was not found.`,
        });
      }
      return (yield* deliverToRow({
        row,
        bot,
        event: "test",
        title: "Test notification",
        message: `Connected to ${bot.name} (@${bot.slug}) from AnyWork.`,
        threadId: bot.primaryThreadId,
      })) satisfies BotNotificationChannelTestResult;
    });

    const dispatchEvent: BotNotificationService["Service"]["dispatchEvent"] = Effect.fn(
      "BotNotificationService.dispatchEvent",
    )(function* (input) {
      const botOpt = yield* botStore
        .getById(input.botId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(botOpt) || botOpt.value.status !== "active") return;
      const bot = botOpt.value;

      const rows = yield* sql<ChannelRow>`
        SELECT
          channel_id, bot_id, name, kind, mode, endpoint_url, app_id, chat_id, secret_token,
          has_app_token, allowed_sender_ids_json, events_json, enabled,
          last_delivered_at, last_inbound_at, last_error, created_at, updated_at
        FROM bot_notification_channels
        WHERE bot_id = ${input.botId} AND enabled = 1
        ORDER BY created_at ASC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed(() => [] as ReadonlyArray<ChannelRow>),
      );

      for (const row of rows) {
        const mode = Option.getOrElse(decodeChannelMode(row.mode), () => "outbound" as const);
        if (input.modeFilter !== undefined && mode !== input.modeFilter) continue;
        const events = Option.getOrElse(
          decodeEventsJson(row.events_json),
          () => DEFAULT_BOT_NOTIFICATION_EVENTS,
        );
        if (!events.includes(input.event)) continue;
        yield* deliverToRow({
          row,
          bot,
          event: input.event,
          title: input.title,
          message: input.message,
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        }).pipe(Effect.ignore);
      }
    });

    const listBidirectionalConfigs: BotNotificationService["Service"]["listBidirectionalConfigs"] =
      Effect.fn("BotNotificationService.listBidirectionalConfigs")(function* () {
        const rows = yield* sql<ChannelRow>`
          SELECT
            c.channel_id, c.bot_id, c.name, c.kind, c.mode, c.endpoint_url, c.app_id, c.chat_id,
            c.secret_token, c.has_app_token, c.allowed_sender_ids_json, c.events_json, c.enabled,
            c.last_delivered_at, c.last_inbound_at, c.last_error, c.created_at, c.updated_at
          FROM bot_notification_channels c
          INNER JOIN bots b ON b.bot_id = c.bot_id
          WHERE c.enabled = 1
            AND c.mode = 'bidirectional'
            AND b.status = 'active'
          ORDER BY c.created_at ASC, c.channel_id ASC
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.orElseSucceed(() => [] as ReadonlyArray<ChannelRow>),
        );

        const configs: BidirectionalImChannelConfig[] = [];
        for (const row of rows) {
          const kind = Option.getOrElse(decodeChannelKind(row.kind), () => "generic" as const);
          if (kind !== "feishu" && kind !== "telegram" && kind !== "slack") continue;
          const secret = yield* readChannelSecret(row);
          if (!secret.secretToken || secret.secretToken.trim().length === 0) continue;
          const validatedEndpoint = validateNotificationEndpointUrl(secret.endpointUrl);
          if (validatedEndpoint === null) continue;
          const allowedSenderIds = Option.getOrElse(
            decodeStringArrayJson(row.allowed_sender_ids_json),
            () => [] as ReadonlyArray<string>,
          );
          const events = Option.getOrElse(
            decodeEventsJson(row.events_json),
            () => DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS,
          );
          configs.push({
            channelId: BotNotificationChannelId.make(row.channel_id),
            botId: BotId.make(row.bot_id),
            name: row.name,
            kind,
            endpointUrl: validatedEndpoint,
            appId: row.app_id,
            chatId: row.chat_id,
            secretToken: secret.secretToken.trim(),
            appToken: secret.appToken ? secret.appToken.trim() : null,
            allowedSenderIds,
            events,
          });
        }
        return configs;
      });

    const channelChanges: BotNotificationService["Service"]["channelChanges"] = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changesPubSub);
        return Stream.fromSubscription(subscription);
      }),
    );

    const notifyChannelsChanged: BotNotificationService["Service"]["notifyChannelsChanged"] = () =>
      publishChannelsChanged;

    const setConnectionState: BotNotificationService["Service"]["setConnectionState"] = Effect.fn(
      "BotNotificationService.setConnectionState",
    )(function* (input) {
      yield* Ref.update(connectionStates, (current) => {
        const next = new Map(current);
        if (input.state === "idle") {
          next.delete(input.channelId);
        } else {
          next.set(input.channelId, input.state);
        }
        return next;
      });
      if (input.error !== undefined) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* sql`
          UPDATE bot_notification_channels
          SET last_error = ${input.error}, updated_at = ${nowIso}
          WHERE channel_id = ${input.channelId}
        `.pipe(Effect.ignore);
      }
    });

    const recordInboundActivity: BotNotificationService["Service"]["recordInboundActivity"] =
      Effect.fn("BotNotificationService.recordInboundActivity")(function* (input) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* sql`
          UPDATE bot_notification_channels
          SET last_inbound_at = ${nowIso}, last_error = NULL, updated_at = ${nowIso}
          WHERE channel_id = ${input.channelId}
        `.pipe(Effect.ignore);
      });

    const recordDeliveryOutcome: BotNotificationService["Service"]["recordDeliveryOutcome"] =
      Effect.fn("BotNotificationService.recordDeliveryOutcome")(function* (input) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        if (input.ok) {
          yield* sql`
            UPDATE bot_notification_channels
            SET last_delivered_at = ${nowIso}, last_error = NULL, updated_at = ${nowIso}
            WHERE channel_id = ${input.channelId}
          `.pipe(Effect.ignore);
        } else {
          yield* sql`
            UPDATE bot_notification_channels
            SET last_error = ${input.error ?? "Delivery failed."}, updated_at = ${nowIso}
            WHERE channel_id = ${input.channelId}
          `.pipe(Effect.ignore);
        }
      });

    const claimDomainEventKey = (eventKey: string) =>
      Ref.modify(notifiedEventKeys, (current): [boolean, ReadonlySet<string>] => {
        if (current.has(eventKey)) {
          return [false, current];
        }
        const next = new Set(current);
        next.add(eventKey);
        if (next.size > MAX_DEDUPE_EVENT_KEYS) {
          const oldest = next.values().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        return [true, next];
      });

    const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
      if (
        event.type !== "runtime-request.updated" &&
        !(event.type === "run.updated" && event.payload.status === "failed")
      ) {
        return;
      }
      if (event.type === "runtime-request.updated" && event.payload.status !== "pending") {
        return;
      }

      const eventKey =
        event.type === "runtime-request.updated"
          ? `request:${event.payload.id}`
          : `run:${event.payload.id}:failed`;

      const botOpt = yield* botStore
        .resolveBotForThread(event.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(botOpt)) return;
      const bot = botOpt.value;
      if (bot.status !== "active" || bot.primaryThreadId !== event.threadId) return;

      const claimed = yield* claimDomainEventKey(eventKey);
      if (!claimed) return;

      if (event.type === "runtime-request.updated") {
        const kindLabel =
          event.payload.kind === "permission" ||
          event.payload.kind === "command" ||
          event.payload.kind === "file-change" ||
          event.payload.kind === "file-read"
            ? "Approval needed"
            : event.payload.kind === "user_input"
              ? "Input needed"
              : "Attention needed";
        // Bidirectional IM channels receive rich interactive approval cards via BotImBridgeService.
        yield* dispatchEvent({
          botId: bot.id,
          event: "needs_attention",
          title: kindLabel,
          message: `${bot.name} is waiting for your response in AnyWork.`,
          threadId: event.threadId,
          modeFilter: "outbound",
        });
      } else {
        yield* dispatchEvent({
          botId: bot.id,
          event: "needs_attention",
          title: "Run failed",
          message: `${bot.name} encountered an error during its latest run.`,
          threadId: event.threadId,
        });
      }
    });

    const start: BotNotificationService["Service"]["start"] = Effect.fn(
      "BotNotificationService.start",
    )(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const runners = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
          runners.run(
            event.threadId,
            handleDomainEvent(event).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("BotNotificationService failed to process domain event", {
                  eventType: event.type,
                  threadId: event.threadId,
                  cause,
                }),
              ),
            ),
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotNotificationService domain event stream failed", { cause }),
          ),
        ),
      );
    });

    return BotNotificationService.of({
      listChannels,
      upsertChannel,
      deleteChannel,
      deleteChannelsForBot,
      testChannel,
      dispatchEvent,
      listBidirectionalConfigs,
      channelChanges,
      notifyChannelsChanged,
      setConnectionState,
      recordInboundActivity,
      recordDeliveryOutcome,
      start,
    });
  }),
);
