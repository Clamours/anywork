import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  BotNotificationChannel,
  BotRecord,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  botChannelSupportsBidirectional,
} from "./bot.ts";

describe("BotRecord wire compatibility", () => {
  it("decodes legacy server payloads missing avatar, managedWorkspaceProjectId, and lastReadAt", () => {
    const decode = Schema.decodeUnknownSync(BotRecord);
    const decoded = decode({
      id: "bot_legacy123456",
      slug: "legacy-bot",
      name: "Legacy Bot",
      description: "Created by an older server",
      status: "active",
      homeProjectId: "proj_1",
      primaryThreadId: null,
      modelSelection: null,
      runtimeMode: "approval-required",
      interactionMode: "default",
      connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
      toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
      isolateNativeMcp: true,
      browserProfileId: null,
      createdAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
    });

    expect(decoded.avatar).toEqual(DEFAULT_BOT_AVATAR);
    expect(decoded.managedWorkspaceProjectId).toBeNull();
    expect(decoded.lastReadAt).toBeNull();
  });

  it("decodes legacy BotNotificationChannel payloads with outbound defaults", () => {
    const decode = Schema.decodeUnknownSync(BotNotificationChannel);
    const decoded = decode({
      id: "bch_legacy123456",
      botId: "bot_legacy123456",
      name: "Feishu alerts",
      kind: "feishu",
      endpointPreview: "https://open.feishu.cn/open-apis/bot/v2/hook/abcd…•••",
      chatId: null,
      hasSecret: true,
      events: ["routine_report", "needs_attention"],
      enabled: true,
      lastDeliveredAt: null,
      lastError: null,
      createdAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
    });

    expect(decoded.mode).toBe("outbound");
    expect(decoded.appId).toBeNull();
    expect(decoded.hasAppToken).toBe(false);
    expect(decoded.allowedSenderIds).toEqual([]);
    expect(decoded.connectionState).toBe("idle");
    expect(decoded.lastInboundAt).toBeNull();
    expect(botChannelSupportsBidirectional("feishu")).toBe(true);
    expect(botChannelSupportsBidirectional("telegram")).toBe(true);
    expect(botChannelSupportsBidirectional("slack")).toBe(true);
    expect(botChannelSupportsBidirectional("discord")).toBe(false);
    expect(botChannelSupportsBidirectional("generic")).toBe(false);
  });
});
