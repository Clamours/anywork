/**
 * Pure protocol helpers for bidirectional IM bridges (Feishu / Telegram / Slack):
 * authorization checks, quick text commands, approval callback codecs, chunking,
 * and platform-native interactive approval payload builders.
 */

import type { ProviderApprovalDecision, RuntimeRequestId } from "@t3tools/contracts";

export const FEISHU_API_DEFAULT_ORIGIN = "https://open.feishu.cn";
export const SLACK_API_DEFAULT_ORIGIN = "https://slack.com";
export const TELEGRAM_API_DEFAULT_ORIGIN = "https://api.telegram.org";

export const TELEGRAM_MAX_MESSAGE_CHARS = 3_900;
export const FEISHU_MAX_MESSAGE_CHARS = 3_800;
export const SLACK_MAX_MESSAGE_CHARS = 3_400;

const APPROVAL_PREFIX = "t3a:";
const DECISION_TO_CODE: Record<ProviderApprovalDecision, string> = {
  accept: "a",
  acceptForSession: "s",
  acceptAlways: "w",
  decline: "d",
  cancel: "c",
};
const CODE_TO_DECISION: Record<string, ProviderApprovalDecision> = {
  a: "accept",
  s: "acceptForSession",
  w: "acceptAlways",
  d: "decline",
  c: "cancel",
};

/**
 * Fail-closed inbound authorization check for bidirectional IM channels.
 * Requires at least one configured chatId or allowedSenderId so an unconfigured
 * channel can never accept arbitrary external callers.
 */
export function isInboundImAuthorized(input: {
  readonly allowedChatId: string | null;
  readonly allowedSenderIds: ReadonlyArray<string>;
  readonly incomingChatId: string | null;
  readonly incomingSenderId: string | null;
}): boolean {
  const expectedChat = input.allowedChatId?.trim() || null;
  const expectedSenders = input.allowedSenderIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (expectedChat === null && expectedSenders.length === 0) {
    return false;
  }
  if (expectedChat !== null && input.incomingChatId !== expectedChat) {
    return false;
  }
  if (
    expectedSenders.length > 0 &&
    (!input.incomingSenderId || !expectedSenders.includes(input.incomingSenderId))
  ) {
    return false;
  }
  return true;
}

export type ParsedImTextCommand =
  | { readonly kind: "approval"; readonly decision: ProviderApprovalDecision }
  | { readonly kind: "message"; readonly text: string };

export function parseImTextCommand(rawText: string): ParsedImTextCommand {
  const trimmed = rawText.trim();
  const normalized = trimmed.toLowerCase();
  if (normalized === "/approve" || normalized === "/yes" || normalized === "/ok") {
    return { kind: "approval", decision: "accept" };
  }
  if (
    normalized === "/approve_session" ||
    normalized === "/approve-session" ||
    normalized === "/always"
  ) {
    return { kind: "approval", decision: "acceptForSession" };
  }
  if (
    normalized === "/decline" ||
    normalized === "/deny" ||
    normalized === "/reject" ||
    normalized === "/no"
  ) {
    return { kind: "approval", decision: "decline" };
  }
  if (normalized === "/cancel" || normalized === "/stop") {
    return { kind: "approval", decision: "cancel" };
  }
  return { kind: "message", text: trimmed };
}

export function encodeImApprovalCallbackData(input: {
  readonly decision: ProviderApprovalDecision;
  readonly token: string;
}): string {
  const code = DECISION_TO_CODE[input.decision] ?? "d";
  return `${APPROVAL_PREFIX}${code}:${input.token}`;
}

export function decodeImApprovalCallbackData(
  raw: string,
): { readonly decision: ProviderApprovalDecision; readonly token: string } | null {
  if (!raw.startsWith(APPROVAL_PREFIX)) return null;
  const rest = raw.slice(APPROVAL_PREFIX.length);
  const colonIdx = rest.indexOf(":");
  if (colonIdx <= 0) return null;
  const code = rest.slice(0, colonIdx);
  const token = rest.slice(colonIdx + 1).trim();
  const decision = CODE_TO_DECISION[code];
  if (!decision || token.length === 0) return null;
  return { decision, token };
}

export function formatApprovalDecisionLabel(decision: ProviderApprovalDecision): string {
  switch (decision) {
    case "accept":
      return "Approved";
    case "acceptForSession":
      return "Approved for session";
    case "acceptAlways":
      return "Always approved";
    case "decline":
      return "Declined";
    case "cancel":
      return "Cancelled";
  }
}

/**
 * Splits long replies into platform-safe chunks, preferring paragraph/newline breaks
 * and never slicing inside a UTF-16 surrogate pair.
 */
export function splitImMessageChunks(raw: string, maxChars: number): ReadonlyArray<string> {
  const text = raw.trim();
  if (text.length === 0) return [];
  if (text.length <= maxChars) return [text];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + maxChars);
    if (end < text.length) {
      const window = text.slice(cursor, end);
      const minSplit = Math.floor(maxChars * 0.5);
      const paraBreak = window.lastIndexOf("\n\n");
      const lineBreak = window.lastIndexOf("\n");
      const spaceBreak = window.lastIndexOf(" ");
      if (paraBreak >= minSplit) {
        end = cursor + paraBreak;
      } else if (lineBreak >= minSplit) {
        end = cursor + lineBreak;
      } else if (spaceBreak >= minSplit) {
        end = cursor + spaceBreak;
      }
      // Avoid splitting a high/low UTF-16 surrogate pair.
      const lastCode = text.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff && end > cursor + 1) {
        end -= 1;
      }
    }
    const piece = text.slice(cursor, end).trim();
    if (piece.length > 0) {
      chunks.push(piece);
    }
    cursor = end;
    while (cursor < text.length && /\s/.test(text[cursor]!)) {
      cursor += 1;
    }
  }
  return chunks;
}

/**
 * Extracts clean text from a Feishu `im.message.receive_v1` message payload (`text` or `post`),
 * removing `@_user_1` style mention placeholders.
 */
export function extractFeishuInboundText(messageType: string, contentJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentJson);
  } catch {
    return "";
  }
  if (typeof parsed !== "object" || parsed === null) return "";
  const record = parsed as Record<string, unknown>;

  if (messageType === "text" && typeof record.text === "string") {
    return stripFeishuMentions(record.text);
  }

  if (messageType === "post") {
    const lines: string[] = [];
    const title = typeof record.title === "string" ? record.title.trim() : "";
    if (title.length > 0) lines.push(title);
    const content = record.content;
    if (Array.isArray(content)) {
      for (const paragraph of content) {
        if (!Array.isArray(paragraph)) continue;
        const parts: string[] = [];
        for (const node of paragraph) {
          if (typeof node !== "object" || node === null) continue;
          const item = node as Record<string, unknown>;
          if (item.tag === "text" && typeof item.text === "string") {
            parts.push(item.text);
          } else if (item.tag === "a" && typeof item.text === "string") {
            parts.push(item.text);
          }
        }
        const line = parts.join("").trim();
        if (line.length > 0) lines.push(line);
      }
    }
    return stripFeishuMentions(lines.join("\n"));
  }

  return "";
}

export function stripFeishuMentions(text: string): string {
  return text.replace(/@_user_\d+\s*/g, "").trim();
}

export function stripSlackMentions(text: string): string {
  return text.replace(/<@[A-Z0-9_]+(?:\|[^>]+)?>\s*/g, "").trim();
}

export function feishuReceiveIdType(targetId: string): "chat_id" | "open_id" | "user_id" {
  if (targetId.startsWith("oc_")) return "chat_id";
  if (targetId.startsWith("ou_")) return "open_id";
  return "chat_id";
}

export interface ImApprovalPromptDescriptor {
  readonly botName: string;
  readonly title: string;
  readonly summary: string;
  readonly requestId: RuntimeRequestId;
  readonly token: string;
}

export function buildTelegramApprovalBody(input: {
  readonly chatId: string;
  readonly prompt: ImApprovalPromptDescriptor;
}): Record<string, unknown> {
  const text = `[${input.prompt.botName}] ${input.prompt.title}\n\n${input.prompt.summary}`;
  return {
    chat_id: input.chatId,
    text: text.slice(0, TELEGRAM_MAX_MESSAGE_CHARS),
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "Approve",
            callback_data: encodeImApprovalCallbackData({
              decision: "accept",
              token: input.prompt.token,
            }),
          },
          {
            text: "Allow session",
            callback_data: encodeImApprovalCallbackData({
              decision: "acceptForSession",
              token: input.prompt.token,
            }),
          },
          {
            text: "Decline",
            callback_data: encodeImApprovalCallbackData({
              decision: "decline",
              token: input.prompt.token,
            }),
          },
        ],
      ],
    },
  };
}

export function buildFeishuApprovalCard(
  prompt: ImApprovalPromptDescriptor,
): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "orange",
      title: {
        tag: "plain_text",
        content: `[${prompt.botName}] ${prompt.title}`.slice(0, 120),
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: prompt.summary.slice(0, FEISHU_MAX_MESSAGE_CHARS),
        },
      },
      {
        tag: "action",
        actions: [
          {
            tag: "button",
            type: "primary",
            text: { tag: "plain_text", content: "Approve" },
            value: {
              t3_approval: encodeImApprovalCallbackData({
                decision: "accept",
                token: prompt.token,
              }),
            },
          },
          {
            tag: "button",
            type: "default",
            text: { tag: "plain_text", content: "Allow session" },
            value: {
              t3_approval: encodeImApprovalCallbackData({
                decision: "acceptForSession",
                token: prompt.token,
              }),
            },
          },
          {
            tag: "button",
            type: "danger",
            text: { tag: "plain_text", content: "Decline" },
            value: {
              t3_approval: encodeImApprovalCallbackData({
                decision: "decline",
                token: prompt.token,
              }),
            },
          },
        ],
      },
    ],
  };
}

export function buildFeishuResolvedCard(input: {
  readonly botName: string;
  readonly title: string;
  readonly summary: string;
  readonly decision: ProviderApprovalDecision;
}): Record<string, unknown> {
  const approved =
    input.decision === "accept" ||
    input.decision === "acceptForSession" ||
    input.decision === "acceptAlways";
  const label = formatApprovalDecisionLabel(input.decision);
  return {
    config: { wide_screen_mode: true },
    header: {
      template: approved ? "green" : "red",
      title: {
        tag: "plain_text",
        content: `[${input.botName}] ${input.title} (${label})`.slice(0, 120),
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `${input.summary.slice(0, FEISHU_MAX_MESSAGE_CHARS)}\n\n**Status:** ${label}`,
        },
      },
    ],
  };
}

export function buildSlackApprovalPayload(input: {
  readonly channel: string;
  readonly threadTs?: string | undefined;
  readonly prompt: ImApprovalPromptDescriptor;
}): Record<string, unknown> {
  const fallbackText = `[${input.prompt.botName}] ${input.prompt.title}: ${input.prompt.summary}`;
  return {
    channel: input.channel,
    ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
    text: fallbackText.slice(0, SLACK_MAX_MESSAGE_CHARS),
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${input.prompt.botName}*: ${input.prompt.title}\n${input.prompt.summary.slice(0, 2_800)}`,
        },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            style: "primary",
            action_id: "t3_approval_accept",
            text: { type: "plain_text", text: "Approve" },
            value: encodeImApprovalCallbackData({
              decision: "accept",
              token: input.prompt.token,
            }),
          },
          {
            type: "button",
            action_id: "t3_approval_session",
            text: { type: "plain_text", text: "Allow session" },
            value: encodeImApprovalCallbackData({
              decision: "acceptForSession",
              token: input.prompt.token,
            }),
          },
          {
            type: "button",
            style: "danger",
            action_id: "t3_approval_decline",
            text: { type: "plain_text", text: "Decline" },
            value: encodeImApprovalCallbackData({
              decision: "decline",
              token: input.prompt.token,
            }),
          },
        ],
      },
    ],
  };
}

export function buildSlackResolvedBlocks(input: {
  readonly botName: string;
  readonly title: string;
  readonly summary: string;
  readonly decision: ProviderApprovalDecision;
}): ReadonlyArray<Record<string, unknown>> {
  const label = formatApprovalDecisionLabel(input.decision);
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${input.botName}*: ${input.title}\n${input.summary.slice(0, 2_800)}\n*Status:* ${label}`,
      },
    },
  ];
}
