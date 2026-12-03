import { RuntimeRequestId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFeishuApprovalCard,
  buildSlackApprovalPayload,
  buildTelegramApprovalBody,
  decodeImApprovalCallbackData,
  encodeImApprovalCallbackData,
  extractFeishuInboundText,
  isInboundImAuthorized,
  parseImTextCommand,
  splitImMessageChunks,
  stripSlackMentions,
} from "./ImProtocolHelpers.ts";

describe("ImProtocolHelpers", () => {
  it("enforces fail-closed inbound authorization for chatId and allowedSenderIds", () => {
    expect(
      isInboundImAuthorized({
        allowedChatId: null,
        allowedSenderIds: [],
        incomingChatId: "oc_123",
        incomingSenderId: "ou_1",
      }),
    ).toBe(false);

    expect(
      isInboundImAuthorized({
        allowedChatId: "oc_123",
        allowedSenderIds: [],
        incomingChatId: "oc_123",
        incomingSenderId: "ou_any",
      }),
    ).toBe(true);

    expect(
      isInboundImAuthorized({
        allowedChatId: "oc_123",
        allowedSenderIds: ["ou_owner"],
        incomingChatId: "oc_123",
        incomingSenderId: "ou_intruder",
      }),
    ).toBe(false);

    expect(
      isInboundImAuthorized({
        allowedChatId: "oc_123",
        allowedSenderIds: ["ou_owner"],
        incomingChatId: "oc_123",
        incomingSenderId: "ou_owner",
      }),
    ).toBe(true);

    expect(
      isInboundImAuthorized({
        allowedChatId: null,
        allowedSenderIds: ["ou_owner"],
        incomingChatId: "oc_dm",
        incomingSenderId: "ou_owner",
      }),
    ).toBe(true);
  });

  it("parses IM approval quick commands and preserves regular messages", () => {
    expect(parseImTextCommand("/approve")).toEqual({ kind: "approval", decision: "accept" });
    expect(parseImTextCommand(" /approve_session ")).toEqual({
      kind: "approval",
      decision: "acceptForSession",
    });
    expect(parseImTextCommand("/decline")).toEqual({ kind: "approval", decision: "decline" });
    expect(parseImTextCommand("/cancel")).toEqual({ kind: "approval", decision: "cancel" });
    expect(parseImTextCommand("check latest build")).toEqual({
      kind: "message",
      text: "check latest build",
    });
  });

  it("round-trips compact approval callback data within Telegram's 64-byte limit", () => {
    const encoded = encodeImApprovalCallbackData({
      decision: "acceptForSession",
      token: "reqtok_1234567890abcdef",
    });
    expect(Buffer.byteLength(encoded, "utf8")).toBeLessThanOrEqual(64);
    expect(decodeImApprovalCallbackData(encoded)).toEqual({
      decision: "acceptForSession",
      token: "reqtok_1234567890abcdef",
    });
    expect(decodeImApprovalCallbackData("invalid")).toBeNull();
  });

  it("extracts Feishu text/post content and strips mentions", () => {
    expect(
      extractFeishuInboundText("text", JSON.stringify({ text: "@_user_1 部署到 staging" })),
    ).toBe("部署到 staging");
    expect(
      extractFeishuInboundText(
        "post",
        JSON.stringify({
          title: "日报",
          content: [[{ tag: "text", text: "@_user_1 请总结 PR 状态" }]],
        }),
      ),
    ).toBe("日报\n请总结 PR 状态");
    expect(stripSlackMentions("<@U0123ABC> run tests")).toBe("run tests");
  });

  it("splits long replies cleanly without splitting surrogate pairs", () => {
    const chunks = splitImMessageChunks(`${"a".repeat(30)}\n\n${"b".repeat(30)}`, 40);
    expect(chunks).toEqual(["a".repeat(30), "b".repeat(30)]);

    const emojiRun = "😀".repeat(15);
    const emojiChunks = splitImMessageChunks(emojiRun, 11);
    expect(emojiChunks.every((chunk) => chunk.isWellFormed())).toBe(true);
    expect(emojiChunks.join("")).toBe(emojiRun);
  });

  it("builds interactive approval payloads for Telegram, Feishu, and Slack", () => {
    const prompt = {
      botName: "Ops Bot",
      title: "Approval needed",
      summary: "Run `git status`",
      requestId: RuntimeRequestId.make("req_1"),
      token: "tok_1",
    };

    const tg = buildTelegramApprovalBody({ chatId: "12345", prompt });
    expect(tg.chat_id).toBe("12345");
    expect(JSON.stringify(tg.reply_markup)).toContain("t3a:a:tok_1");

    const feishu = buildFeishuApprovalCard(prompt);
    expect(JSON.stringify(feishu)).toContain("t3a:s:tok_1");

    const slack = buildSlackApprovalPayload({ channel: "C123", prompt });
    expect(slack.channel).toBe("C123");
    expect(JSON.stringify(slack.blocks)).toContain("t3a:d:tok_1");
  });
});
