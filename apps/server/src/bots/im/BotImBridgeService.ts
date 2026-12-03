/**
 * Bidirectional IM bridge for Bots (Feishu pbbp2 WS, Telegram long polling, Slack Socket Mode).
 * Bridges authorized inbound chat, mirrors replies, and resolves approval cards via OrchestratorV2.
 */

import {
  CommandId,
  MessageId,
  type BotId,
  type BotNotificationChannelId,
  type OrchestrationV2DomainEvent,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../../serverActivation.ts";
import * as BotNotificationService from "../BotNotificationService.ts";
import type { BidirectionalImChannelConfig } from "../BotNotificationService.ts";
import * as BotService from "../BotService.ts";
import * as BotStore from "../BotStore.ts";
import {
  FEISHU_FRAME_METHOD_CONTROL,
  FEISHU_FRAME_METHOD_DATA,
  FEISHU_HEADER_MESSAGE_ID,
  FEISHU_HEADER_SEQ,
  FEISHU_HEADER_SUM,
  FEISHU_HEADER_TYPE,
  FeishuFragmentAssembler,
  buildFeishuAckFrame,
  buildFeishuPingFrame,
  decodeFeishuFrame,
  encodeFeishuFrame,
  getFeishuHeader,
} from "./FeishuProtobuf.ts";
import {
  FEISHU_MAX_MESSAGE_CHARS,
  SLACK_MAX_MESSAGE_CHARS,
  TELEGRAM_MAX_MESSAGE_CHARS,
  buildFeishuApprovalCard,
  buildFeishuResolvedCard,
  buildSlackApprovalPayload,
  buildSlackResolvedBlocks,
  buildTelegramApprovalBody,
  decodeImApprovalCallbackData,
  extractFeishuInboundText,
  feishuReceiveIdType,
  formatApprovalDecisionLabel,
  isInboundImAuthorized,
  parseImTextCommand,
  splitImMessageChunks,
  stripSlackMentions,
  type ImApprovalPromptDescriptor,
} from "./ImProtocolHelpers.ts";

const HTTP_TIMEOUT = Duration.seconds(15);
const TELEGRAM_POLL_TIMEOUT_SECONDS = 25;
const TELEGRAM_POLL_HTTP_TIMEOUT = Duration.seconds(35);
const FEISHU_DEFAULT_PING_INTERVAL_SECONDS = 120;
const FEISHU_TOKEN_REFRESH_MARGIN_MS = 120_000;
const MAX_TRACKED_ENTRIES = 256;
const MAX_DEDUPE_ENTRIES = 1_024;
const INITIAL_RECONNECT_BACKOFF_MS = 2_000;
const MAX_RECONNECT_BACKOFF_MS = 30_000;

const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function parseJsonUnknown(raw: string): unknown {
  if (raw.length === 0) return null;
  const decoded = decodeJsonUnknown(raw);
  return Option.isSome(decoded) ? decoded.value : null;
}

export type ImWebSocketEvent =
  | { readonly _tag: "open" }
  | { readonly _tag: "text"; readonly data: string }
  | { readonly _tag: "binary"; readonly data: Uint8Array }
  | { readonly _tag: "close"; readonly code: number; readonly reason: string }
  | { readonly _tag: "error"; readonly message: string };

export class ImWebSocketError extends Schema.TaggedError<ImWebSocketError>()("ImWebSocketError", {
  message: Schema.String,
}) {}

export interface ImWebSocketHandle {
  readonly sendText: (text: string) => void;
  readonly sendBinary: (bytes: Uint8Array) => void;
  readonly close: () => void;
  readonly events: Stream.Stream<ImWebSocketEvent>;
}

export class ImWebSocketFactory extends Context.Service<
  ImWebSocketFactory,
  {
    readonly connect: (url: string) => Effect.Effect<ImWebSocketHandle, ImWebSocketError>;
  }
>()("t3/bots/im/BotImBridgeService/ImWebSocketFactory") {}

function toUint8Array(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

export const defaultWebSocketFactoryLayer = Layer.succeed(
  ImWebSocketFactory,
  ImWebSocketFactory.of({
    connect: Effect.fn("ImWebSocketFactory.connect")(function* (url: string) {
      const queue = yield* Queue.unbounded<ImWebSocketEvent, Cause.Done>();
      const ws = yield* Effect.try({
        try: () => {
          const socket = new WebSocket(url);
          socket.binaryType = "arraybuffer";
          return socket;
        },
        catch: (cause) =>
          new ImWebSocketError({
            message:
              cause instanceof Error ? cause.message : `Failed to open WebSocket: ${String(cause)}`,
          }),
      });

      ws.addEventListener("open", () => {
        Queue.offerUnsafe(queue, { _tag: "open" });
      });
      ws.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          Queue.offerUnsafe(queue, { _tag: "text", data: event.data });
          return;
        }
        const bytes = toUint8Array(event.data);
        if (bytes !== null) {
          Queue.offerUnsafe(queue, { _tag: "binary", data: bytes });
          return;
        }
        if (event.data instanceof Blob) {
          void event.data.arrayBuffer().then((buf) => {
            Queue.offerUnsafe(queue, { _tag: "binary", data: new Uint8Array(buf) });
          });
        }
      });
      ws.addEventListener("error", () => {
        Queue.offerUnsafe(queue, { _tag: "error", message: "WebSocket transport error." });
      });
      ws.addEventListener("close", (event) => {
        Queue.offerUnsafe(queue, {
          _tag: "close",
          code: event.code,
          reason: event.reason || "",
        });
        Queue.endUnsafe(queue);
      });

      return {
        sendText: (text: string) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(text);
          }
        },
        sendBinary: (bytes: Uint8Array) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(bytes);
          }
        },
        close: () => {
          try {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
              ws.close();
            }
          } catch {
            // Ignore close errors during teardown.
          }
          Queue.endUnsafe(queue);
        },
        events: Stream.fromQueue(queue),
      } satisfies ImWebSocketHandle;
    }),
  }),
);

interface InboundReplyTarget {
  readonly channelId: BotNotificationChannelId;
  readonly botId: BotId;
  readonly chatId: string;
  readonly replyToMessageId?: string | undefined;
  readonly slackThreadTs?: string | undefined;
}

interface PendingImApproval {
  readonly token: string;
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly botName: string;
  readonly title: string;
  readonly summary: string;
  readonly channelId: BotNotificationChannelId;
}

interface ObservedChat {
  readonly chatId: string;
  readonly slackThreadTs?: string | undefined;
}

interface FeishuTokenCacheEntry {
  readonly token: string;
  readonly expiresAtMs: number;
}

interface WorkerEntry {
  readonly fingerprint: string;
  readonly fiber: Fiber.Fiber<void, never>;
}

function configFingerprint(config: BidirectionalImChannelConfig): string {
  return JSON.stringify([
    config.botId,
    config.kind,
    config.endpointUrl,
    config.appId,
    config.chatId,
    config.secretToken,
    config.appToken,
    config.allowedSenderIds,
    config.events,
  ]);
}

function isApprovalKind(kind: string): boolean {
  return (
    kind === "command" ||
    kind === "file-change" ||
    kind === "file-read" ||
    kind === "permission" ||
    kind === "mcp-elicitation"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function boundedSetInsert<K, V>(
  map: ReadonlyMap<K, V>,
  key: K,
  value: V,
  limit: number,
): Map<K, V> {
  const next = new Map(map);
  next.delete(key);
  next.set(key, value);
  while (next.size > limit) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

export interface BotImInboundInput {
  readonly config: BidirectionalImChannelConfig;
  readonly incomingChatId: string;
  readonly incomingSenderId: string | null;
  readonly text: string;
  readonly replyToMessageId?: string | undefined;
  readonly slackThreadTs?: string | undefined;
  readonly dedupeKey?: string | undefined;
}

export interface BotImApprovalCallbackResult {
  readonly ok: boolean;
  readonly statusMessage: string;
  readonly decision?: ProviderApprovalDecision;
  readonly pending?: PendingImApproval;
}

export class BotImBridgeService extends Context.Service<
  BotImBridgeService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly reconcile: () => Effect.Effect<void>;
    readonly handleDomainEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    readonly handleInboundMessage: (input: BotImInboundInput) => Effect.Effect<boolean>;
    readonly handleApprovalCallback: (input: {
      readonly config: BidirectionalImChannelConfig;
      readonly incomingChatId: string | null;
      readonly incomingSenderId: string | null;
      readonly rawAction: string;
    }) => Effect.Effect<BotImApprovalCallbackResult>;
  }
>()("t3/bots/im/BotImBridgeService") {}

export const layer = Layer.effect(
  BotImBridgeService,
  Effect.gen(function* () {
    const notifications = yield* BotNotificationService.BotNotificationService;
    const botStore = yield* BotStore.BotStore;
    const botService = yield* BotService.BotService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const http = yield* HttpClient.HttpClient;
    const random = yield* SecureRandom.SecureRandom;
    const wsFactoryOpt = yield* Effect.serviceOption(ImWebSocketFactory);
    const wsFactory = Option.isSome(wsFactoryOpt)
      ? wsFactoryOpt.value
      : yield* ImWebSocketFactory.pipe(Effect.provide(defaultWebSocketFactoryLayer));

    const workersRef = yield* Ref.make<ReadonlyMap<BotNotificationChannelId, WorkerEntry>>(
      new Map(),
    );
    const feishuTokensRef = yield* Ref.make<
      ReadonlyMap<BotNotificationChannelId, FeishuTokenCacheEntry>
    >(new Map());
    const inboundTargetsRef = yield* Ref.make<ReadonlyMap<MessageId, InboundReplyTarget>>(
      new Map(),
    );
    const latestChatRef = yield* Ref.make<ReadonlyMap<BotNotificationChannelId, ObservedChat>>(
      new Map(),
    );
    const pendingApprovalsRef = yield* Ref.make<ReadonlyMap<string, PendingImApproval>>(new Map());
    const dedupeKeysRef = yield* Ref.make<ReadonlySet<string>>(new Set());
    const reconcileScopeRef = yield* Ref.make<Option.Option<Scope.Scope>>(Option.none());

    const claimDedupeKey = (key: string) =>
      Ref.modify(dedupeKeysRef, (current): [boolean, ReadonlySet<string>] => {
        if (current.has(key)) return [false, current];
        const next = new Set(current);
        next.add(key);
        while (next.size > MAX_DEDUPE_ENTRIES) {
          const oldest = next.values().next().value;
          if (oldest === undefined) break;
          next.delete(oldest);
        }
        return [true, next];
      });

    const httpJsonRequest = Effect.fn("BotImBridgeService.httpJsonRequest")(function* (input: {
      readonly method: "GET" | "POST";
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly timeout?: Duration.Duration;
    }) {
      const baseRequest =
        input.method === "GET"
          ? HttpClientRequest.get(input.url)
          : HttpClientRequest.post(input.url).pipe(
              HttpClientRequest.setBody(
                HttpBody.text(encodeJsonUnknown(input.body ?? {}), "application/json"),
              ),
            );
      const request = baseRequest.pipe(
        HttpClientRequest.setHeaders({
          "user-agent": "AnyWork-Bot/1.0",
          ...(input.method === "POST" ? { "content-type": "application/json" } : {}),
          ...input.headers,
        }),
      );
      return yield* http.execute(request).pipe(
        Effect.timeout(input.timeout ?? HTTP_TIMEOUT),
        Effect.flatMap((response) =>
          response.text.pipe(
            Effect.orElseSucceed(() => ""),
            Effect.map((text) => ({
              ok: response.status >= 200 && response.status < 300,
              status: response.status,
              text,
              json: parseJsonUnknown(text),
            })),
          ),
        ),
        Effect.catch((cause) =>
          Effect.succeed({
            ok: false,
            status: 0,
            text: cause instanceof Error ? cause.message : String(cause),
            json: null as unknown,
          }),
        ),
      );
    });

    const getFeishuTenantToken = Effect.fn("BotImBridgeService.getFeishuTenantToken")(function* (
      config: BidirectionalImChannelConfig,
    ): Effect.fn.Return<string | null> {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const cached = (yield* Ref.get(feishuTokensRef)).get(config.channelId);
      if (cached && cached.expiresAtMs - FEISHU_TOKEN_REFRESH_MARGIN_MS > nowMs) {
        return cached.token;
      }
      if (!config.appId) return null;
      const base = config.endpointUrl.replace(/\/+$/, "");
      const res = yield* httpJsonRequest({
        method: "POST",
        url: `${base}/open-apis/auth/v3/tenant_access_token/internal`,
        body: { app_id: config.appId, app_secret: config.secretToken },
      });
      if (!res.ok || !isRecord(res.json)) return null;
      if (res.json.code !== 0) return null;
      const token = readString(res.json, "tenant_access_token");
      if (!token) return null;
      const expireSeconds = typeof res.json.expire === "number" ? res.json.expire : 7_200;
      yield* Ref.update(feishuTokensRef, (current) =>
        boundedSetInsert(
          current,
          config.channelId,
          { token, expiresAtMs: nowMs + expireSeconds * 1_000 },
          MAX_TRACKED_ENTRIES,
        ),
      );
      return token;
    });

    const sendImText = Effect.fn("BotImBridgeService.sendImText")(function* (input: {
      readonly config: BidirectionalImChannelConfig;
      readonly chatId: string;
      readonly text: string;
      readonly replyToMessageId?: string | undefined;
      readonly slackThreadTs?: string | undefined;
    }) {
      const base = input.config.endpointUrl.replace(/\/+$/, "");
      const maxChars =
        input.config.kind === "telegram"
          ? TELEGRAM_MAX_MESSAGE_CHARS
          : input.config.kind === "feishu"
            ? FEISHU_MAX_MESSAGE_CHARS
            : SLACK_MAX_MESSAGE_CHARS;
      const chunks = splitImMessageChunks(input.text, maxChars);
      if (chunks.length === 0) return true;

      let allOk = true;
      let lastError: string | null = null;
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index]!;
        if (input.config.kind === "telegram") {
          const res = yield* httpJsonRequest({
            method: "POST",
            url: `${base}/bot${encodeURIComponent(input.config.secretToken)}/sendMessage`,
            body: {
              chat_id: input.chatId,
              text: chunk,
              disable_web_page_preview: true,
              ...(index === 0 && input.replyToMessageId
                ? { reply_to_message_id: Number(input.replyToMessageId) || undefined }
                : {}),
            },
          });
          if (!res.ok) {
            allOk = false;
            lastError = `Telegram sendMessage failed (${res.status}): ${res.text.slice(0, 200)}`;
            break;
          }
        } else if (input.config.kind === "feishu") {
          const tenantToken = yield* getFeishuTenantToken(input.config);
          if (!tenantToken) {
            allOk = false;
            lastError = "Could not obtain Feishu tenant_access_token.";
            break;
          }
          const isReply = index === 0 && Boolean(input.replyToMessageId);
          const url = isReply
            ? `${base}/open-apis/im/v1/messages/${encodeURIComponent(input.replyToMessageId!)}/reply`
            : `${base}/open-apis/im/v1/messages?receive_id_type=${feishuReceiveIdType(input.chatId)}`;
          const body = isReply
            ? { msg_type: "text", content: encodeJsonUnknown({ text: chunk }) }
            : {
                receive_id: input.chatId,
                msg_type: "text",
                content: encodeJsonUnknown({ text: chunk }),
              };
          const res = yield* httpJsonRequest({
            method: "POST",
            url,
            headers: { authorization: `Bearer ${tenantToken}` },
            body,
          });
          const apiErr = isRecord(res.json) && res.json.code !== undefined && res.json.code !== 0;
          if (!res.ok || apiErr) {
            allOk = false;
            lastError = `Feishu send failed (${res.status}): ${res.text.slice(0, 200)}`;
            break;
          }
        } else if (input.config.kind === "slack") {
          const res = yield* httpJsonRequest({
            method: "POST",
            url: `${base}/api/chat.postMessage`,
            headers: { authorization: `Bearer ${input.config.secretToken}` },
            body: {
              channel: input.chatId,
              text: chunk,
              ...(input.slackThreadTs ? { thread_ts: input.slackThreadTs } : {}),
            },
          });
          const apiErr = isRecord(res.json) && res.json.ok === false;
          if (!res.ok || apiErr) {
            allOk = false;
            lastError = `Slack chat.postMessage failed (${res.status}): ${res.text.slice(0, 200)}`;
            break;
          }
        }
      }

      yield* notifications.recordDeliveryOutcome({
        channelId: input.config.channelId,
        ok: allOk,
        error: lastError,
      });
      return allOk;
    });

    const sendImApprovalCard = Effect.fn("BotImBridgeService.sendImApprovalCard")(
      function* (input: {
        readonly config: BidirectionalImChannelConfig;
        readonly chatId: string;
        readonly slackThreadTs?: string | undefined;
        readonly prompt: ImApprovalPromptDescriptor;
      }) {
        const base = input.config.endpointUrl.replace(/\/+$/, "");
        let ok = false;
        let error: string | null = null;

        if (input.config.kind === "telegram") {
          const res = yield* httpJsonRequest({
            method: "POST",
            url: `${base}/bot${encodeURIComponent(input.config.secretToken)}/sendMessage`,
            body: buildTelegramApprovalBody({ chatId: input.chatId, prompt: input.prompt }),
          });
          ok = res.ok;
          if (!ok)
            error = `Telegram approval send failed (${res.status}): ${res.text.slice(0, 200)}`;
        } else if (input.config.kind === "feishu") {
          const tenantToken = yield* getFeishuTenantToken(input.config);
          if (!tenantToken) {
            error = "Could not obtain Feishu tenant_access_token.";
          } else {
            const res = yield* httpJsonRequest({
              method: "POST",
              url: `${base}/open-apis/im/v1/messages?receive_id_type=${feishuReceiveIdType(input.chatId)}`,
              headers: { authorization: `Bearer ${tenantToken}` },
              body: {
                receive_id: input.chatId,
                msg_type: "interactive",
                content: encodeJsonUnknown(buildFeishuApprovalCard(input.prompt)),
              },
            });
            const apiErr = isRecord(res.json) && res.json.code !== undefined && res.json.code !== 0;
            ok = res.ok && !apiErr;
            if (!ok)
              error = `Feishu approval card failed (${res.status}): ${res.text.slice(0, 200)}`;
          }
        } else if (input.config.kind === "slack") {
          const res = yield* httpJsonRequest({
            method: "POST",
            url: `${base}/api/chat.postMessage`,
            headers: { authorization: `Bearer ${input.config.secretToken}` },
            body: buildSlackApprovalPayload({
              channel: input.chatId,
              ...(input.slackThreadTs !== undefined ? { threadTs: input.slackThreadTs } : {}),
              prompt: input.prompt,
            }),
          });
          const apiErr = isRecord(res.json) && res.json.ok === false;
          ok = res.ok && !apiErr;
          if (!ok) error = `Slack approval block failed (${res.status}): ${res.text.slice(0, 200)}`;
        }

        yield* notifications.recordDeliveryOutcome({
          channelId: input.config.channelId,
          ok,
          error,
        });
        return ok;
      },
    );

    const handleApprovalCallback: BotImBridgeService["Service"]["handleApprovalCallback"] =
      Effect.fn("BotImBridgeService.handleApprovalCallback")(function* (input) {
        if (
          !isInboundImAuthorized({
            allowedChatId: input.config.chatId,
            allowedSenderIds: input.config.allowedSenderIds,
            incomingChatId: input.incomingChatId,
            incomingSenderId: input.incomingSenderId,
          })
        ) {
          return { ok: false, statusMessage: "Unauthorized sender or chat." };
        }

        const decoded = decodeImApprovalCallbackData(input.rawAction);
        if (decoded === null) {
          return { ok: false, statusMessage: "Invalid approval action." };
        }

        const pending = (yield* Ref.get(pendingApprovalsRef)).get(decoded.token);
        if (
          pending === undefined ||
          pending.channelId !== input.config.channelId ||
          pending.botId !== input.config.botId
        ) {
          return { ok: false, statusMessage: "Approval request already handled or expired." };
        }

        yield* notifications.recordInboundActivity({ channelId: input.config.channelId });

        const commandId = CommandId.make(
          `im-approval:${input.config.channelId}:${yield* random.uuidV4()}`,
        );
        const dispatched = yield* orchestrator
          .dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId: pending.threadId,
            requestId: pending.requestId,
            decision: decoded.decision,
          })
          .pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Effect.logWarning("BotImBridgeService failed to dispatch approval response", {
                channelId: input.config.channelId,
                requestId: pending.requestId,
                cause,
              }).pipe(Effect.as(false)),
            ),
          );

        if (!dispatched) {
          return { ok: false, statusMessage: "Could not apply approval decision." };
        }

        yield* Ref.update(pendingApprovalsRef, (current) => {
          const next = new Map(current);
          next.delete(decoded.token);
          return next;
        });

        return {
          ok: true,
          statusMessage: formatApprovalDecisionLabel(decoded.decision),
          decision: decoded.decision,
          pending,
        };
      });

    const handleInboundMessage: BotImBridgeService["Service"]["handleInboundMessage"] = Effect.fn(
      "BotImBridgeService.handleInboundMessage",
    )(function* (input) {
      if (
        !isInboundImAuthorized({
          allowedChatId: input.config.chatId,
          allowedSenderIds: input.config.allowedSenderIds,
          incomingChatId: input.incomingChatId,
          incomingSenderId: input.incomingSenderId,
        })
      ) {
        return false;
      }

      if (input.dedupeKey !== undefined) {
        const claimed = yield* claimDedupeKey(`in:${input.config.channelId}:${input.dedupeKey}`);
        if (!claimed) return false;
      }

      const trimmed = input.text.trim();
      if (trimmed.length === 0) return false;

      yield* notifications.recordInboundActivity({ channelId: input.config.channelId });
      yield* Ref.update(latestChatRef, (current) =>
        boundedSetInsert(
          current,
          input.config.channelId,
          { chatId: input.incomingChatId, slackThreadTs: input.slackThreadTs },
          MAX_TRACKED_ENTRIES,
        ),
      );

      const botOpt = yield* botStore
        .getById(input.config.botId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(botOpt) || botOpt.value.status !== "active") {
        return false;
      }
      const bot = botOpt.value;

      let threadId = bot.primaryThreadId;
      if (threadId === null) {
        const opened = yield* botService
          .openPrimaryThread({ id: bot.id })
          .pipe(Effect.orElseSucceed(() => null));
        if (opened === null) return false;
        threadId = opened.threadId;
      }

      const parsedCommand = parseImTextCommand(trimmed);
      if (parsedCommand.kind === "approval") {
        const records = yield* projections
          .getThreadRecords(threadId, ["runtimeRequests"])
          .pipe(Effect.orElseSucceed(() => null));
        const pendingApproval = records?.runtimeRequests
          .filter((req) => req.status === "pending" && isApprovalKind(req.kind))
          .at(-1);
        if (!pendingApproval) {
          yield* sendImText({
            config: input.config,
            chatId: input.incomingChatId,
            text: `[${bot.name}] No pending approval request.`,
            replyToMessageId: input.replyToMessageId,
            slackThreadTs: input.slackThreadTs,
          }).pipe(Effect.ignore);
          return true;
        }
        yield* orchestrator
          .dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(`im-cmd-approval:${yield* random.uuidV4()}`),
            threadId,
            requestId: pendingApproval.id,
            decision: parsedCommand.decision,
          })
          .pipe(Effect.ignore);
        yield* sendImText({
          config: input.config,
          chatId: input.incomingChatId,
          text: `[${bot.name}] ${formatApprovalDecisionLabel(parsedCommand.decision)}.`,
          replyToMessageId: input.replyToMessageId,
          slackThreadTs: input.slackThreadTs,
        }).pipe(Effect.ignore);
        return true;
      }

      // If the thread is waiting on a single-question user_input request, route the IM reply directly.
      const pendingRecords = yield* projections
        .getThreadRecords(threadId, ["runtimeRequests", "turnItems"])
        .pipe(Effect.orElseSucceed(() => null));
      const pendingInput = pendingRecords?.runtimeRequests
        .filter((req) => req.status === "pending" && req.kind === "user_input")
        .at(-1);
      if (pendingInput && pendingRecords) {
        const inputItem = pendingRecords.turnItems.find(
          (item) => item.type === "user_input_request" && item.requestId === pendingInput.id,
        );
        if (inputItem?.type === "user_input_request" && inputItem.questions.length === 1) {
          const question = inputItem.questions[0]!;
          yield* orchestrator
            .dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make(`im-user-input:${yield* random.uuidV4()}`),
              threadId,
              requestId: pendingInput.id,
              answers: { [question.id]: parsedCommand.text },
            })
            .pipe(Effect.ignore);
          return true;
        }
      }

      const messageId = MessageId.make(`im:${input.config.channelId}:${yield* random.uuidV4()}`);
      yield* Ref.update(inboundTargetsRef, (current) =>
        boundedSetInsert(
          current,
          messageId,
          {
            channelId: input.config.channelId,
            botId: bot.id,
            chatId: input.incomingChatId,
            replyToMessageId: input.replyToMessageId,
            slackThreadTs: input.slackThreadTs,
          },
          MAX_TRACKED_ENTRIES,
        ),
      );

      yield* orchestrator
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`im-msg:${yield* random.uuidV4()}`),
          threadId,
          messageId,
          text: parsedCommand.text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotImBridgeService failed to dispatch inbound IM message", {
              channelId: input.config.channelId,
              threadId,
              cause,
            }),
          ),
        );

      return true;
    });

    const handleDomainEvent: BotImBridgeService["Service"]["handleDomainEvent"] = Effect.fnUntraced(
      function* (event) {
        if (
          !(event.type === "runtime-request.updated" && event.payload.status === "pending") &&
          !(event.type === "run.updated" && event.payload.status === "completed")
        ) {
          return;
        }

        const botOpt = yield* botStore
          .resolveBotForThread(event.threadId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(botOpt)) return;
        const bot = botOpt.value;
        if (bot.status !== "active" || bot.primaryThreadId !== event.threadId) return;

        const allBidirectional = yield* notifications.listBidirectionalConfigs();
        const botChannels = allBidirectional.filter((cfg) => cfg.botId === bot.id);
        if (botChannels.length === 0) return;

        const latestChats = yield* Ref.get(latestChatRef);

        if (event.type === "runtime-request.updated") {
          const claimed = yield* claimDedupeKey(`im-req:${event.payload.id}`);
          if (!claimed) return;

          const records = yield* projections
            .getThreadRecords(event.threadId, ["turnItems"])
            .pipe(Effect.orElseSucceed(() => null));
          const turnItems = records?.turnItems ?? [];

          if (isApprovalKind(event.payload.kind)) {
            const approvalItem = turnItems.find(
              (item) => item.type === "approval_request" && item.requestId === event.payload.id,
            );
            const title =
              event.payload.kind === "command"
                ? "Command approval needed"
                : event.payload.kind === "file-change"
                  ? "File edit approval needed"
                  : event.payload.kind === "file-read"
                    ? "File access approval needed"
                    : "Approval needed";
            const summaryParts: string[] = [];
            if (approvalItem?.type === "approval_request") {
              if (approvalItem.prompt) summaryParts.push(approvalItem.prompt.trim());
              if (approvalItem.reason) summaryParts.push(`Reason: ${approvalItem.reason.trim()}`);
            }
            const summary =
              summaryParts.length > 0
                ? summaryParts.join("\n")
                : `${bot.name} requested ${event.payload.kind} approval.`;

            for (const config of botChannels) {
              if (!config.events.includes("needs_attention")) continue;
              const observed = latestChats.get(config.channelId);
              const targetChatId = observed?.chatId ?? config.chatId;
              if (!targetChatId) continue;

              const token = (yield* random.uuidV4()).replace(/-/g, "").slice(0, 16);
              const pending: PendingImApproval = {
                token,
                botId: bot.id,
                threadId: event.threadId,
                requestId: event.payload.id,
                botName: bot.name,
                title,
                summary,
                channelId: config.channelId,
              };
              yield* Ref.update(pendingApprovalsRef, (current) =>
                boundedSetInsert(current, token, pending, MAX_TRACKED_ENTRIES),
              );
              yield* sendImApprovalCard({
                config,
                chatId: targetChatId,
                slackThreadTs: observed?.slackThreadTs,
                prompt: {
                  botName: bot.name,
                  title,
                  summary,
                  requestId: event.payload.id,
                  token,
                },
              }).pipe(Effect.ignore);
            }
          } else if (event.payload.kind === "user_input") {
            const inputItem = turnItems.find(
              (item) => item.type === "user_input_request" && item.requestId === event.payload.id,
            );
            const lines: string[] = [`[${bot.name}] Input needed`];
            if (inputItem?.type === "user_input_request") {
              for (const q of inputItem.questions) {
                lines.push("", q.question);
                if (q.options.length > 0) {
                  for (const opt of q.options) {
                    lines.push(`- ${opt.label}${opt.description ? `: ${opt.description}` : ""}`);
                  }
                }
              }
              if (inputItem.questions.length === 1) {
                lines.push("", "Reply directly in this chat to answer.");
              }
            }
            const promptText = lines.join("\n");
            for (const config of botChannels) {
              if (!config.events.includes("needs_attention")) continue;
              const observed = latestChats.get(config.channelId);
              const targetChatId = observed?.chatId ?? config.chatId;
              if (!targetChatId) continue;
              yield* sendImText({
                config,
                chatId: targetChatId,
                text: promptText,
                slackThreadTs: observed?.slackThreadTs,
              }).pipe(Effect.ignore);
            }
          }
          return;
        }

        // Completed run on Bot's primary thread: deliver assistant reply to originating IM channel
        // and any bidirectional channel subscribed to `chat_replies`.
        const claimed = yield* claimDedupeKey(`im-run:${event.payload.id}`);
        if (!claimed) return;

        const records = yield* projections
          .getThreadRecords(event.threadId, ["runs", "messages"])
          .pipe(Effect.orElseSucceed(() => null));
        if (records === null) return;

        const run = records.runs.find((candidate) => candidate.id === event.payload.id);
        if (run === undefined || run.status !== "completed") return;

        const assistantText = records.messages
          .filter(
            (message) =>
              message.runId === run.id &&
              message.role === "assistant" &&
              message.text.trim().length > 0,
          )
          .map((message) => message.text.trim())
          .join("\n\n")
          .trim();
        if (assistantText.length === 0) return;

        const originatingTarget =
          run.userMessageId !== null
            ? (yield* Ref.get(inboundTargetsRef)).get(run.userMessageId)
            : undefined;
        if (run.userMessageId !== null && originatingTarget !== undefined) {
          yield* Ref.update(inboundTargetsRef, (current) => {
            const next = new Map(current);
            next.delete(run.userMessageId!);
            return next;
          });
        }

        const deliveredChannelIds = new Set<BotNotificationChannelId>();
        if (originatingTarget !== undefined) {
          const originConfig = botChannels.find(
            (cfg) => cfg.channelId === originatingTarget.channelId,
          );
          if (originConfig !== undefined) {
            deliveredChannelIds.add(originConfig.channelId);
            yield* sendImText({
              config: originConfig,
              chatId: originatingTarget.chatId,
              text: assistantText,
              replyToMessageId: originatingTarget.replyToMessageId,
              slackThreadTs: originatingTarget.slackThreadTs,
            }).pipe(Effect.ignore);
          }
        }

        for (const config of botChannels) {
          if (deliveredChannelIds.has(config.channelId)) continue;
          if (!config.events.includes("chat_replies")) continue;
          const observed = latestChats.get(config.channelId);
          const targetChatId = observed?.chatId ?? config.chatId;
          if (!targetChatId) continue;
          yield* sendImText({
            config,
            chatId: targetChatId,
            text: assistantText,
            slackThreadTs: observed?.slackThreadTs,
          }).pipe(Effect.ignore);
        }
      },
    );

    const runTelegramWorker = Effect.fn("BotImBridgeService.runTelegramWorker")(function* (
      config: BidirectionalImChannelConfig,
    ) {
      const base = config.endpointUrl.replace(/\/+$/, "");
      const tokenPath = `${base}/bot${encodeURIComponent(config.secretToken)}`;
      let offset = 0;
      let backoffMs = INITIAL_RECONNECT_BACKOFF_MS;

      yield* notifications.setConnectionState({
        channelId: config.channelId,
        state: "connecting",
      });

      while (true) {
        const res = yield* httpJsonRequest({
          method: "GET",
          url: `${tokenPath}/getUpdates?timeout=${TELEGRAM_POLL_TIMEOUT_SECONDS}&offset=${offset}&allowed_updates=${encodeURIComponent(encodeJsonUnknown(["message", "callback_query"]))}`,
          timeout: TELEGRAM_POLL_HTTP_TIMEOUT,
        });

        if (
          !res.ok ||
          !isRecord(res.json) ||
          res.json.ok !== true ||
          !Array.isArray(res.json.result)
        ) {
          const errMsg =
            isRecord(res.json) && typeof res.json.description === "string"
              ? res.json.description
              : `Telegram polling failed (${res.status}).`;
          yield* notifications.setConnectionState({
            channelId: config.channelId,
            state: "error",
            error: errMsg,
          });
          yield* Effect.sleep(Duration.millis(backoffMs));
          backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
          continue;
        }

        backoffMs = INITIAL_RECONNECT_BACKOFF_MS;
        yield* notifications.setConnectionState({
          channelId: config.channelId,
          state: "connected",
          error: null,
        });

        for (const update of res.json.result) {
          if (!isRecord(update)) continue;
          const updateId = typeof update.update_id === "number" ? update.update_id : null;
          if (updateId !== null && updateId >= offset) {
            offset = updateId + 1;
          }

          if (isRecord(update.message)) {
            const msg = update.message;
            const chat = isRecord(msg.chat) ? msg.chat : null;
            const from = isRecord(msg.from) ? msg.from : null;
            if (from?.is_bot === true) continue;
            const chatId =
              chat && (typeof chat.id === "number" || typeof chat.id === "string")
                ? String(chat.id)
                : null;
            const senderId =
              from && (typeof from.id === "number" || typeof from.id === "string")
                ? String(from.id)
                : null;
            const text =
              typeof msg.text === "string"
                ? msg.text
                : typeof msg.caption === "string"
                  ? msg.caption
                  : "";
            const messageId =
              typeof msg.message_id === "number" || typeof msg.message_id === "string"
                ? String(msg.message_id)
                : undefined;
            if (chatId && text.trim().length > 0) {
              yield* handleInboundMessage({
                config,
                incomingChatId: chatId,
                incomingSenderId: senderId,
                text,
                replyToMessageId: messageId,
                dedupeKey: updateId !== null ? `tg:${updateId}` : messageId,
              }).pipe(Effect.ignore);
            }
          } else if (isRecord(update.callback_query)) {
            const cb = update.callback_query;
            const callbackId = readString(cb, "id");
            const data = readString(cb, "data");
            const from = isRecord(cb.from) ? cb.from : null;
            const message = isRecord(cb.message) ? cb.message : null;
            const chat = message && isRecord(message.chat) ? message.chat : null;
            const chatId =
              chat && (typeof chat.id === "number" || typeof chat.id === "string")
                ? String(chat.id)
                : null;
            const senderId =
              from && (typeof from.id === "number" || typeof from.id === "string")
                ? String(from.id)
                : null;
            const messageId =
              message && typeof message.message_id === "number" ? message.message_id : null;

            if (data) {
              const outcome = yield* handleApprovalCallback({
                config,
                incomingChatId: chatId,
                incomingSenderId: senderId,
                rawAction: data,
              });
              if (callbackId) {
                yield* httpJsonRequest({
                  method: "POST",
                  url: `${tokenPath}/answerCallbackQuery`,
                  body: {
                    callback_query_id: callbackId,
                    text: outcome.statusMessage,
                  },
                }).pipe(Effect.ignore);
              }
              if (outcome.ok && chatId && messageId !== null) {
                yield* httpJsonRequest({
                  method: "POST",
                  url: `${tokenPath}/editMessageReplyMarkup`,
                  body: {
                    chat_id: chatId,
                    message_id: messageId,
                    reply_markup: { inline_keyboard: [] },
                  },
                }).pipe(Effect.ignore);
              }
            }
          }
        }
      }
    });

    const runFeishuWorker = Effect.fn("BotImBridgeService.runFeishuWorker")(function* (
      config: BidirectionalImChannelConfig,
    ) {
      const base = config.endpointUrl.replace(/\/+$/, "");
      let backoffMs = INITIAL_RECONNECT_BACKOFF_MS;

      while (true) {
        yield* notifications.setConnectionState({
          channelId: config.channelId,
          state: "connecting",
        });

        if (!config.appId) {
          yield* notifications.setConnectionState({
            channelId: config.channelId,
            state: "error",
            error: "Feishu App ID is required for long connection.",
          });
          return;
        }

        const endpointRes = yield* httpJsonRequest({
          method: "POST",
          url: `${base}/callback/ws/endpoint`,
          headers: { locale: "zh" },
          body: { AppID: config.appId, AppSecret: config.secretToken },
        });
        const endpointData =
          isRecord(endpointRes.json) && isRecord(endpointRes.json.data)
            ? endpointRes.json.data
            : null;
        const wsUrl = endpointData ? readString(endpointData, "URL") : null;
        if (
          !endpointRes.ok ||
          !isRecord(endpointRes.json) ||
          endpointRes.json.code !== 0 ||
          !wsUrl
        ) {
          const msg =
            isRecord(endpointRes.json) && typeof endpointRes.json.msg === "string"
              ? endpointRes.json.msg
              : `Feishu WS endpoint handshake failed (${endpointRes.status}).`;
          yield* notifications.setConnectionState({
            channelId: config.channelId,
            state: "error",
            error: msg,
          });
          yield* Effect.sleep(Duration.millis(backoffMs));
          backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
          continue;
        }

        const parsedWsUrl = URL.parse(wsUrl);
        const serviceId = Number(parsedWsUrl?.searchParams.get("service_id") ?? "0") || 0;
        const clientConfig = isRecord(endpointData?.ClientConfig)
          ? endpointData.ClientConfig
          : null;
        const pingIntervalRef = yield* Ref.make(
          typeof clientConfig?.PingInterval === "number" && clientConfig.PingInterval >= 15
            ? clientConfig.PingInterval
            : FEISHU_DEFAULT_PING_INTERVAL_SECONDS,
        );

        const socketOpt = yield* wsFactory.connect(wsUrl).pipe(
          Effect.asSome,
          Effect.catch((error) =>
            notifications
              .setConnectionState({
                channelId: config.channelId,
                state: "error",
                error: error.message,
              })
              .pipe(Effect.as(Option.none<ImWebSocketHandle>())),
          ),
        );
        if (Option.isNone(socketOpt)) {
          yield* Effect.sleep(Duration.millis(backoffMs));
          backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
          continue;
        }

        const socket = socketOpt.value;
        const assembler = new FeishuFragmentAssembler();
        let pingSeq = 0n;
        const pingStop = yield* Deferred.make<void>();

        const pingFiber = yield* Effect.forkChild(
          Effect.gen(function* () {
            while (true) {
              const seconds = yield* Ref.get(pingIntervalRef);
              const stopped = yield* Effect.raceFirst(
                Effect.sleep(Duration.seconds(seconds)).pipe(Effect.as(false)),
                Deferred.await(pingStop).pipe(Effect.as(true)),
              );
              if (stopped) return;
              pingSeq += 1n;
              socket.sendBinary(encodeFeishuFrame(buildFeishuPingFrame(serviceId, pingSeq)));
            }
          }),
        );

        yield* Stream.runForEach(socket.events, (ev) =>
          Effect.gen(function* () {
            if (ev._tag === "open") {
              backoffMs = INITIAL_RECONNECT_BACKOFF_MS;
              yield* notifications.setConnectionState({
                channelId: config.channelId,
                state: "connected",
                error: null,
              });
              pingSeq += 1n;
              socket.sendBinary(encodeFeishuFrame(buildFeishuPingFrame(serviceId, pingSeq)));
              return;
            }
            if (ev._tag === "error") {
              yield* notifications.setConnectionState({
                channelId: config.channelId,
                state: "error",
                error: ev.message,
              });
              return;
            }
            if (ev._tag === "close") {
              return;
            }
            if (ev._tag !== "binary") return;

            const frameOpt = yield* Effect.try({
              try: () => decodeFeishuFrame(ev.data),
              catch: (cause) =>
                new ImWebSocketError({
                  message: cause instanceof Error ? cause.message : String(cause),
                }),
            }).pipe(
              Effect.asSome,
              Effect.orElseSucceed(() => Option.none()),
            );
            if (Option.isNone(frameOpt)) return;
            const frame = frameOpt.value;

            const frameType = getFeishuHeader(frame, FEISHU_HEADER_TYPE) ?? "";
            if (frame.method === FEISHU_FRAME_METHOD_CONTROL) {
              if (frameType === "pong" && frame.payload && frame.payload.byteLength > 0) {
                const cfg = parseJsonUnknown(new TextDecoder().decode(frame.payload));
                if (
                  isRecord(cfg) &&
                  typeof cfg.PingInterval === "number" &&
                  cfg.PingInterval >= 15
                ) {
                  yield* Ref.set(pingIntervalRef, cfg.PingInterval);
                }
              }
              return;
            }

            if (frame.method !== FEISHU_FRAME_METHOD_DATA || !frame.payload) return;

            const messageId = getFeishuHeader(frame, FEISHU_HEADER_MESSAGE_ID);
            const sum = Number(getFeishuHeader(frame, FEISHU_HEADER_SUM) ?? "1") || 1;
            const seq = Number(getFeishuHeader(frame, FEISHU_HEADER_SEQ) ?? "0") || 0;
            const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
            const assembled = assembler.combine({
              messageId,
              sum,
              seq,
              payload: frame.payload,
              nowMs,
            });
            if (assembled === null) return;

            const envelope = parseJsonUnknown(new TextDecoder().decode(assembled));
            if (!isRecord(envelope)) {
              socket.sendBinary(
                encodeFeishuFrame(buildFeishuAckFrame(frame, { code: 200, bizRtMs: 0 })),
              );
              return;
            }

            const header = isRecord(envelope.header) ? envelope.header : null;
            const eventType = header ? readString(header, "event_type") : null;
            const eventId = header ? readString(header, "event_id") : null;
            const body = isRecord(envelope.event) ? envelope.event : null;

            if (eventType === "card.action.trigger" && body) {
              const action = isRecord(body.action) ? body.action : null;
              const value = action && isRecord(action.value) ? action.value : null;
              const rawAction = value ? readString(value, "t3_approval") : null;
              const operator = isRecord(body.operator) ? body.operator : null;
              const senderId =
                (operator && readString(operator, "open_id")) ??
                (operator && readString(operator, "user_id")) ??
                null;
              const context = isRecord(body.context) ? body.context : null;
              const incomingChatId =
                readString(body, "chat_id") ??
                (context ? readString(context, "open_chat_id") : null) ??
                senderId;

              const outcome = rawAction
                ? yield* handleApprovalCallback({
                    config,
                    incomingChatId,
                    incomingSenderId: senderId,
                    rawAction,
                  })
                : { ok: false, statusMessage: "Unsupported card action." };

              const responseData: Record<string, unknown> = {
                toast: {
                  type: outcome.ok ? "success" : "warning",
                  content: outcome.statusMessage,
                },
                ...(outcome.ok && outcome.pending && outcome.decision
                  ? {
                      card: {
                        type: "raw",
                        data: buildFeishuResolvedCard({
                          botName: outcome.pending.botName,
                          title: outcome.pending.title,
                          summary: outcome.pending.summary,
                          decision: outcome.decision,
                        }),
                      },
                    }
                  : {}),
              };
              socket.sendBinary(
                encodeFeishuFrame(
                  buildFeishuAckFrame(frame, { code: 200, data: responseData, bizRtMs: 5 }),
                ),
              );
              return;
            }

            // Immediately ACK standard events well inside Feishu's 3-second deadline.
            socket.sendBinary(
              encodeFeishuFrame(buildFeishuAckFrame(frame, { code: 200, bizRtMs: 1 })),
            );

            if (eventType === "im.message.receive_v1" && body) {
              const sender = isRecord(body.sender) ? body.sender : null;
              if (sender?.sender_type === "app") return;
              const senderIdObj = sender && isRecord(sender.sender_id) ? sender.sender_id : null;
              const senderId =
                (senderIdObj && readString(senderIdObj, "open_id")) ??
                (senderIdObj && readString(senderIdObj, "user_id")) ??
                null;
              const message = isRecord(body.message) ? body.message : null;
              if (!message) return;
              const chatId = readString(message, "chat_id") ?? senderId;
              const msgId = readString(message, "message_id") ?? undefined;
              const msgType = readString(message, "message_type") ?? "text";
              const contentJson = typeof message.content === "string" ? message.content : "";
              const text = extractFeishuInboundText(msgType, contentJson);
              if (chatId && text.length > 0) {
                yield* handleInboundMessage({
                  config,
                  incomingChatId: chatId,
                  incomingSenderId: senderId,
                  text,
                  replyToMessageId: msgId,
                  dedupeKey: eventId ?? msgId,
                }).pipe(Effect.ignore);
              }
            }
          }),
        ).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* Deferred.succeed(pingStop, undefined).pipe(Effect.ignore);
              yield* Fiber.interrupt(pingFiber).pipe(Effect.ignore);
              socket.close();
            }),
          ),
        );

        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
      }
    });

    const runSlackWorker = Effect.fn("BotImBridgeService.runSlackWorker")(function* (
      config: BidirectionalImChannelConfig,
    ) {
      const base = config.endpointUrl.replace(/\/+$/, "");
      let backoffMs = INITIAL_RECONNECT_BACKOFF_MS;

      while (true) {
        yield* notifications.setConnectionState({
          channelId: config.channelId,
          state: "connecting",
        });

        if (!config.appToken) {
          yield* notifications.setConnectionState({
            channelId: config.channelId,
            state: "error",
            error: "Slack App-Level Token (xapp-…) is required for Socket Mode.",
          });
          return;
        }

        const openRes = yield* httpJsonRequest({
          method: "POST",
          url: `${base}/api/apps.connections.open`,
          headers: { authorization: `Bearer ${config.appToken}` },
          body: {},
        });
        const wsUrl =
          openRes.ok && isRecord(openRes.json) && openRes.json.ok === true
            ? readString(openRes.json, "url")
            : null;
        if (!wsUrl) {
          const errMsg =
            isRecord(openRes.json) && typeof openRes.json.error === "string"
              ? `Slack Socket Mode error: ${openRes.json.error}`
              : `Slack apps.connections.open failed (${openRes.status}).`;
          yield* notifications.setConnectionState({
            channelId: config.channelId,
            state: "error",
            error: errMsg,
          });
          yield* Effect.sleep(Duration.millis(backoffMs));
          backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
          continue;
        }

        const socketOpt = yield* wsFactory.connect(wsUrl).pipe(
          Effect.asSome,
          Effect.catch((error) =>
            notifications
              .setConnectionState({
                channelId: config.channelId,
                state: "error",
                error: error.message,
              })
              .pipe(Effect.as(Option.none<ImWebSocketHandle>())),
          ),
        );
        if (Option.isNone(socketOpt)) {
          yield* Effect.sleep(Duration.millis(backoffMs));
          backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
          continue;
        }

        const socket = socketOpt.value;
        yield* Stream.runForEach(socket.events, (ev) =>
          Effect.gen(function* () {
            if (ev._tag === "open") {
              backoffMs = INITIAL_RECONNECT_BACKOFF_MS;
              yield* notifications.setConnectionState({
                channelId: config.channelId,
                state: "connected",
                error: null,
              });
              return;
            }
            if (ev._tag === "error") {
              yield* notifications.setConnectionState({
                channelId: config.channelId,
                state: "error",
                error: ev.message,
              });
              return;
            }
            if (ev._tag !== "text") return;

            const envelope = parseJsonUnknown(ev.data);
            if (!isRecord(envelope)) return;

            const envelopeId = readString(envelope, "envelope_id");
            if (envelopeId) {
              socket.sendText(encodeJsonUnknown({ envelope_id: envelopeId }));
            }

            const type = readString(envelope, "type");
            if (type === "disconnect") {
              socket.close();
              return;
            }

            const payload = isRecord(envelope.payload) ? envelope.payload : null;
            if (!payload) return;

            if (type === "events_api") {
              const event = isRecord(payload.event) ? payload.event : null;
              if (!event) return;
              const eventType = readString(event, "type");
              if (eventType !== "message" && eventType !== "app_mention") return;
              // Skip bot echoes and edited/deleted subtypes to avoid self-loops.
              if (event.bot_id !== undefined || event.subtype !== undefined) return;
              const channel = readString(event, "channel");
              const sender = readString(event, "user");
              const rawText = typeof event.text === "string" ? event.text : "";
              const text = stripSlackMentions(rawText);
              const ts = readString(event, "thread_ts") ?? readString(event, "ts") ?? undefined;
              const eventId = readString(payload, "event_id") ?? envelopeId ?? ts;
              if (channel && text.length > 0) {
                yield* handleInboundMessage({
                  config,
                  incomingChatId: channel,
                  incomingSenderId: sender,
                  text,
                  slackThreadTs: ts,
                  dedupeKey: eventId ?? undefined,
                }).pipe(Effect.ignore);
              }
            } else if (type === "interactive") {
              const actions = Array.isArray(payload.actions) ? payload.actions : [];
              const firstAction = isRecord(actions[0]) ? actions[0] : null;
              const rawValue = firstAction ? readString(firstAction, "value") : null;
              const userObj = isRecord(payload.user) ? payload.user : null;
              const channelObj = isRecord(payload.channel) ? payload.channel : null;
              const messageObj = isRecord(payload.message) ? payload.message : null;
              const senderId = userObj ? readString(userObj, "id") : null;
              const channelId = channelObj ? readString(channelObj, "id") : null;
              const messageTs = messageObj ? readString(messageObj, "ts") : null;

              if (rawValue) {
                const outcome = yield* handleApprovalCallback({
                  config,
                  incomingChatId: channelId,
                  incomingSenderId: senderId,
                  rawAction: rawValue,
                });
                if (outcome.ok && outcome.pending && outcome.decision && channelId && messageTs) {
                  yield* httpJsonRequest({
                    method: "POST",
                    url: `${base}/api/chat.update`,
                    headers: { authorization: `Bearer ${config.secretToken}` },
                    body: {
                      channel: channelId,
                      ts: messageTs,
                      text: `${outcome.pending.botName}: ${outcome.statusMessage}`,
                      blocks: buildSlackResolvedBlocks({
                        botName: outcome.pending.botName,
                        title: outcome.pending.title,
                        summary: outcome.pending.summary,
                        decision: outcome.decision,
                      }),
                    },
                  }).pipe(Effect.ignore);
                }
              }
            }
          }),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              socket.close();
            }),
          ),
        );

        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
      }
    });

    const startWorkerForConfig = (
      config: BidirectionalImChannelConfig,
      scope: Scope.Scope,
    ): Effect.Effect<Fiber.Fiber<void, never>> => {
      const effect = (
        config.kind === "telegram"
          ? runTelegramWorker(config)
          : config.kind === "feishu"
            ? runFeishuWorker(config)
            : runSlackWorker(config)
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("BotImBridgeService channel worker stopped unexpectedly", {
            channelId: config.channelId,
            kind: config.kind,
            cause,
          }),
        ),
      );
      return Effect.forkIn(effect, scope);
    };

    const reconcileLock = yield* KeyedLock.make<string>();

    const reconcile: BotImBridgeService["Service"]["reconcile"] = Effect.fn(
      "BotImBridgeService.reconcile",
    )(function* () {
      yield* reconcileLock.withLock(
        "reconcile",
        Effect.gen(function* () {
          const scopeOpt = yield* Ref.get(reconcileScopeRef);
          if (Option.isNone(scopeOpt)) return;
          const scope = scopeOpt.value;

          const desiredConfigs = yield* notifications.listBidirectionalConfigs();
          const desiredById = new Map(desiredConfigs.map((cfg) => [cfg.channelId, cfg]));
          const currentWorkers = yield* Ref.get(workersRef);

          // Stop workers whose channels were removed, disabled, paused, or changed.
          for (const [channelId, worker] of currentWorkers) {
            const desired = desiredById.get(channelId);
            if (!desired || configFingerprint(desired) !== worker.fingerprint) {
              yield* Fiber.interrupt(worker.fiber).pipe(Effect.ignore);
              yield* Ref.update(workersRef, (map) => {
                const next = new Map(map);
                next.delete(channelId);
                return next;
              });
              if (!desired) {
                yield* notifications.setConnectionState({ channelId, state: "idle" });
              }
            }
          }

          // Start workers for newly active or reconfigured channels.
          const afterStop = yield* Ref.get(workersRef);
          for (const config of desiredConfigs) {
            if (afterStop.has(config.channelId)) continue;
            const fiber = yield* startWorkerForConfig(config, scope);
            yield* Ref.update(workersRef, (map) => {
              const next = new Map(map);
              next.set(config.channelId, {
                fingerprint: configFingerprint(config),
                fiber,
              });
              return next;
            });
          }
        }),
      );
    });

    const start: BotImBridgeService["Service"]["start"] = Effect.fn("BotImBridgeService.start")(
      function* () {
        const scope = yield* Effect.scope;
        yield* Ref.set(reconcileScopeRef, Option.some(scope));

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* Ref.set(reconcileScopeRef, Option.none());
            const workers = yield* Ref.get(workersRef);
            for (const [channelId, worker] of workers) {
              yield* Fiber.interrupt(worker.fiber).pipe(Effect.ignore);
              yield* notifications.setConnectionState({ channelId, state: "idle" });
            }
            yield* Ref.set(workersRef, new Map());
          }),
        );

        // Initial sync + subscribe to live channel changes (including bot status toggles).
        yield* forkParked(
          Effect.gen(function* () {
            yield* reconcile();
            yield* Stream.runForEach(notifications.channelChanges, () =>
              reconcile().pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("BotImBridgeService reconcile failed", { cause }),
                ),
              ),
            );
          }),
        );

        // Subscribe to Orchestrator domain events for approval cards & Bot reply mirroring.
        const runners = yield* KeyedLock.makeRunner<ThreadId>();
        yield* forkParked(
          Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
            runners.run(
              event.threadId,
              handleDomainEvent(event).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("BotImBridgeService domain event handling failed", {
                    eventType: event.type,
                    threadId: event.threadId,
                    cause,
                  }),
                ),
              ),
            ),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("BotImBridgeService domain event stream failed", { cause }),
            ),
          ),
        );
      },
    );

    return BotImBridgeService.of({
      start,
      reconcile,
      handleDomainEvent,
      handleInboundMessage,
      handleApprovalCallback,
    });
  }),
);
