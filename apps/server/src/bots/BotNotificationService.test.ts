import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  IsoDateTime,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotNotificationService from "./BotNotificationService.ts";
import * as BotStore from "./BotStore.ts";

const makeBotRecord = (id: string, slug: string, name: string) => ({
  id: BotId.make(id),
  slug: BotSlug.make(slug),
  name,
  description: "Monitors repo",
  avatar: DEFAULT_BOT_AVATAR,
  status: "active" as const,
  homeProjectId: null,
  managedWorkspaceProjectId: null,
  primaryThreadId: ThreadId.make(`thread:${id}`),
  lastReadAt: null,
  modelSelection: null,
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
  toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
  isolateNativeMcp: true,
  autoMemory: true,
  browserProfileId: `bot:${id}`,
  createdAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
});

describe("BotNotificationService", () => {
  it("masks webhook tokens and formats native Slack, Discord, Feishu, Telegram, and Generic payloads", () => {
    const syntheticSlackWebhookPrefix = [
      "https://hooks.slack.com/services",
      "T00000000",
      "B00000000",
    ].join("/");
    expect(
      BotNotificationService.maskNotificationEndpoint({
        kind: "slack",
        endpointUrl: `${syntheticSlackWebhookPrefix}/${"X".repeat(24)}`,
        chatId: null,
      }),
    ).toBe(`${syntheticSlackWebhookPrefix}/XXXX…•••`);

    expect(
      BotNotificationService.maskNotificationEndpoint({
        kind: "telegram",
        endpointUrl: "https://api.telegram.org",
        chatId: "-100998877",
      }),
    ).toBe("Telegram chat -100998877");

    const bot = { id: BotId.make("bot_1"), slug: BotSlug.make("scout"), name: "Upstream Scout" };
    const slack = BotNotificationService.buildNotificationPayload({
      kind: "slack",
      endpointUrl: "https://hooks.slack.com/services/a/b/c",
      chatId: null,
      secretToken: null,
      bot,
      event: "routine_report",
      title: "Daily Digest",
      message: "2 new releases",
      timestamp: "2026-11-30T10:00:00.000Z",
    });
    expect(slack.body).toEqual({ text: "*Upstream Scout* (Daily Digest)\n2 new releases" });

    const discord = BotNotificationService.buildNotificationPayload({
      kind: "discord",
      endpointUrl: "https://discord.com/api/webhooks/1/tok",
      chatId: null,
      secretToken: null,
      bot,
      event: "routine_report",
      title: "Daily Digest",
      message: "2 new releases",
      timestamp: "2026-11-30T10:00:00.000Z",
    });
    expect(discord.body).toEqual({
      username: "Upstream Scout",
      content: "**Daily Digest**\n2 new releases",
    });

    const feishu = BotNotificationService.buildNotificationPayload({
      kind: "feishu",
      endpointUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/abc",
      chatId: null,
      secretToken: "my-secret",
      feishuSign: { timestamp: "1700000000", sign: "signed==" },
      bot,
      event: "routine_report",
      title: "Daily Digest",
      message: "2 new releases",
      timestamp: "2026-11-30T10:00:00.000Z",
    });
    expect(feishu.body).toEqual({
      msg_type: "text",
      content: { text: "[Upstream Scout] Daily Digest\n2 new releases" },
      timestamp: "1700000000",
      sign: "signed==",
    });

    const telegram = BotNotificationService.buildNotificationPayload({
      kind: "telegram",
      endpointUrl: "https://api.telegram.org",
      chatId: "424242",
      secretToken: "123456:TOKEN",
      bot,
      event: "needs_attention",
      title: "Approval needed",
      message: "Ready to merge",
      timestamp: "2026-11-30T10:00:00.000Z",
    });
    expect(telegram.url).toBe("https://api.telegram.org/bot123456%3ATOKEN/sendMessage");
    expect(telegram.body).toEqual({
      chat_id: "424242",
      text: "[Upstream Scout] Approval needed\n\nReady to merge",
      disable_web_page_preview: true,
    });

    const generic = BotNotificationService.buildNotificationPayload({
      kind: "generic",
      endpointUrl: "https://hooks.internal.local/bot",
      chatId: null,
      secretToken: "bearer-xyz",
      bot,
      event: "routine_report",
      title: "Digest",
      message: "All green",
      threadId: ThreadId.make("thread:1"),
      timestamp: "2026-11-30T10:00:00.000Z",
    });
    expect(generic.headers.authorization).toBe("Bearer bearer-xyz");
    expect(generic.body).toMatchObject({
      event: "routine_report",
      title: "Digest",
      message: "All green",
      threadId: "thread:1",
    });
  });

  it.effect(
    "stores masked channels, runs test deliveries, and dispatches only matching enabled events",
    () =>
      Effect.gen(function* () {
        const sentRequests: Array<{ readonly url: string; readonly body: string }> = [];
        const mockHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            const body =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            sentRequests.push({ url: request.url, body });
            return HttpClientResponse.fromWeb(
              request,
              new Response('{"ok":true}', { status: 200 }),
            );
          }),
        );

        const secrets = new Map<string, Uint8Array>();
        const mockSecretStore = Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: (name) => Effect.succeed(Option.fromUndefinedOr(secrets.get(name))),
            set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            getOrCreateRandom: () => Effect.die("unused"),
            remove: (name) => Effect.sync(() => void secrets.delete(name)),
          }),
        );

        const layer = BotNotificationService.layer.pipe(
          Layer.provideMerge(BotStore.layer),
          Layer.provideMerge(mockSecretStore),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, mockHttp)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const store = yield* BotStore.BotStore;
          const sql = yield* SqlClient.SqlClient;
          const notifications = yield* BotNotificationService.BotNotificationService;
          const bot = yield* store.upsert(makeBotRecord("bot_notify", "notify-bot", "Notify Bot"));

          // Rejects non-HTTPS and SSRF loopback/private/metadata URLs.
          for (const blockedUrl of [
            "http://hooks.slack.com/services/a/b/c",
            "https://localhost/hook",
            "https://127.0.0.1:8080/hook",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.5/hook",
            "https://192.168.1.10/hook",
            "https://[::1]/hook",
            "https://hooks.internal/bot",
          ]) {
            expect(BotNotificationService.validateNotificationEndpointUrl(blockedUrl)).toBeNull();
          }

          const { channel: slack } = yield* notifications.upsertChannel({
            botId: bot.id,
            name: "Ops Slack",
            kind: "slack",
            endpointUrl: "https://hooks.slack.com/services/T111/B222/secretToken999999",
            events: ["routine_report"],
            enabled: true,
          });
          expect(slack.endpointPreview).not.toContain("secretToken999999");

          const { channel: tg } = yield* notifications.upsertChannel({
            botId: bot.id,
            name: "Personal Telegram",
            kind: "telegram",
            chatId: "998877",
            secretToken: "111:SECRET_BOT_TOKEN",
            events: ["needs_attention"],
            enabled: true,
          });
          expect(tg.hasSecret).toBe(true);
          expect(tg.endpointPreview).toBe("Telegram chat 998877");

          // Verify raw webhook tokens and Telegram bot tokens are never persisted in SQLite.
          const rawRows = yield* sql<{
            readonly endpoint_url: string;
            readonly secret_token: string | null;
          }>`SELECT endpoint_url, secret_token FROM bot_notification_channels`;
          expect(JSON.stringify(rawRows)).not.toContain("secretToken999999");
          expect(JSON.stringify(rawRows)).not.toContain("111:SECRET_BOT_TOKEN");
          expect(secrets.size).toBe(2);

          // Test delivery hits the configured Slack endpoint and updates lastDeliveredAt.
          const testResult = yield* notifications.testChannel({
            botId: bot.id,
            channelId: slack.id,
          });
          expect(testResult.ok).toBe(true);
          expect(testResult.deliveredAt).not.toBeNull();
          expect(sentRequests).toHaveLength(1);
          expect(sentRequests[0]?.url).toContain("hooks.slack.com");

          // Dispatching routine_report hits only Slack (not Telegram which listens to needs_attention).
          yield* notifications.dispatchEvent({
            botId: bot.id,
            event: "routine_report",
            title: "Morning check",
            message: "1 new release found",
            threadId: bot.primaryThreadId,
          });
          expect(sentRequests).toHaveLength(2);
          expect(sentRequests[1]?.url).toContain("hooks.slack.com");

          // Dispatching needs_attention hits Telegram (not Slack).
          yield* notifications.dispatchEvent({
            botId: bot.id,
            event: "needs_attention",
            title: "Approval needed",
            message: "Needs your review",
            threadId: bot.primaryThreadId,
          });
          expect(sentRequests).toHaveLength(3);
          expect(sentRequests[2]?.url).toContain("api.telegram.org/bot111%3ASECRET_BOT_TOKEN");

          // Deleting a channel removes its row and secret cleanly; deleteChannelsForBot wipes the rest.
          const removed = yield* notifications.deleteChannel({
            botId: bot.id,
            channelId: tg.id,
          });
          expect(removed.deleted).toBe(true);
          expect(secrets.size).toBe(1);
          const listed = yield* notifications.listChannels({ botId: bot.id });
          expect(listed.channels).toHaveLength(1);
          expect(listed.channels[0]?.id).toBe(slack.id);
          expect(yield* notifications.deleteChannelsForBot(bot.id)).toBe(1);
          expect(secrets.size).toBe(0);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "validates, encrypts, and tests bidirectional Feishu and Slack IM channels without leaking tokens",
    () =>
      Effect.gen(function* () {
        const sentRequests: Array<{ readonly url: string; readonly body: string }> = [];
        const mockHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            const body =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            sentRequests.push({ url: request.url, body });
            if (request.url.includes("tenant_access_token")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({ code: 0, msg: "ok", tenant_access_token: "t-feishu-token" }),
                  { status: 200 },
                ),
              );
            }
            if (request.url.includes("/open-apis/im/v1/messages")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ code: 0, msg: "ok" }), { status: 200 }),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ ok: true }), { status: 200 }),
            );
          }),
        );

        const secrets = new Map<string, Uint8Array>();
        const mockSecretStore = Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: (name) => Effect.succeed(Option.fromUndefinedOr(secrets.get(name))),
            set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            getOrCreateRandom: () => Effect.die("unused"),
            remove: (name) => Effect.sync(() => void secrets.delete(name)),
          }),
        );

        const layer = BotNotificationService.layer.pipe(
          Layer.provideMerge(BotStore.layer),
          Layer.provideMerge(mockSecretStore),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, mockHttp)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const store = yield* BotStore.BotStore;
          const sql = yield* SqlClient.SqlClient;
          const notifications = yield* BotNotificationService.BotNotificationService;
          const bot = yield* store.upsert(makeBotRecord("bot_im", "im-bot", "IM Bot"));

          // Rejects bidirectional mode for unsupported platforms and open channels with no allowlist.
          const unsupported = yield* notifications
            .upsertChannel({
              botId: bot.id,
              name: "Bad Discord",
              kind: "discord",
              mode: "bidirectional",
              endpointUrl: "https://discord.com/api/webhooks/1/2",
              chatId: "c1",
            })
            .pipe(Effect.flip);
          expect(unsupported.code).toBe("invalid_input");

          const unguarded = yield* notifications
            .upsertChannel({
              botId: bot.id,
              name: "Unguarded Feishu",
              kind: "feishu",
              mode: "bidirectional",
              appId: "cli_123",
              secretToken: "feishu-secret",
            })
            .pipe(Effect.flip);
          expect(unguarded.code).toBe("invalid_input");

          const { channel: feishu } = yield* notifications.upsertChannel({
            botId: bot.id,
            name: "Feishu Assistant",
            kind: "feishu",
            mode: "bidirectional",
            appId: "cli_abc123",
            secretToken: "feishu-super-secret",
            chatId: "oc_team_chat",
            allowedSenderIds: ["ou_owner_1"],
          });
          expect(feishu.mode).toBe("bidirectional");
          expect(feishu.appId).toBe("cli_abc123");
          expect(feishu.hasSecret).toBe(true);
          expect(feishu.allowedSenderIds).toEqual(["ou_owner_1"]);

          const { channel: slack } = yield* notifications.upsertChannel({
            botId: bot.id,
            name: "Slack Socket",
            kind: "slack",
            mode: "bidirectional",
            chatId: "C012345",
            secretToken: "xoxb-secret-bot",
            appToken: "xapp-secret-app",
          });
          expect(slack.mode).toBe("bidirectional");
          expect(slack.hasSecret).toBe(true);
          expect(slack.hasAppToken).toBe(true);

          // Confirm secrets stay out of SQLite columns.
          const rawRows = yield* sql<{
            readonly endpoint_url: string;
            readonly secret_token: string | null;
          }>`SELECT endpoint_url, secret_token FROM bot_notification_channels`;
          expect(JSON.stringify(rawRows)).not.toContain("feishu-super-secret");
          expect(JSON.stringify(rawRows)).not.toContain("xoxb-secret-bot");
          expect(JSON.stringify(rawRows)).not.toContain("xapp-secret-app");

          const configs = yield* notifications.listBidirectionalConfigs();
          expect(configs).toHaveLength(2);
          expect(configs.find((cfg) => cfg.channelId === slack.id)?.appToken).toBe(
            "xapp-secret-app",
          );

          yield* notifications.setConnectionState({
            channelId: feishu.id,
            state: "connected",
            error: null,
          });
          const listed = yield* notifications.listChannels({ botId: bot.id });
          expect(listed.channels.find((c) => c.id === feishu.id)?.connectionState).toBe(
            "connected",
          );

          const feishuTest = yield* notifications.testChannel({
            botId: bot.id,
            channelId: feishu.id,
          });
          expect(feishuTest.ok).toBe(true);
          expect(sentRequests.some((r) => r.url.includes("tenant_access_token"))).toBe(true);
          expect(sentRequests.some((r) => r.url.includes("/open-apis/im/v1/messages"))).toBe(true);

          const slackTest = yield* notifications.testChannel({
            botId: bot.id,
            channelId: slack.id,
          });
          expect(slackTest.ok).toBe(true);
          expect(sentRequests.some((r) => r.url.includes("/api/chat.postMessage"))).toBe(true);
        }).pipe(Effect.provide(layer));
      }),
  );
});
