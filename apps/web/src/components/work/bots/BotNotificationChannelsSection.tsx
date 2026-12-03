import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS,
  DEFAULT_BOT_NOTIFICATION_EVENTS,
  botChannelSupportsBidirectional,
  type BotChannelConnectionState,
  type BotChannelMode,
  type BotId,
  type BotNotificationChannel,
  type BotNotificationChannelKind,
  type BotNotificationEvent,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { BellRingIcon, PlusIcon, SendIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { botsEnvironment } from "../../../state/bots";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ScheduledRelativeLabel } from "../../settings/ScheduledTasksSettings";
import { SettingsGroup } from "../../settings/SettingsGroup";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { formatBotFailure } from "./botInspectorShared";

const CHANNEL_KIND_OPTIONS: ReadonlyArray<{
  readonly value: BotNotificationChannelKind;
  readonly label: string;
}> = [
  { value: "feishu", label: msg("Feishu / Lark") },
  { value: "telegram", label: msg("Telegram") },
  { value: "slack", label: msg("Slack") },
  { value: "discord", label: msg("Discord webhook") },
  { value: "generic", label: msg("Generic webhook") },
];

const CHANNEL_KIND_BADGE_LABELS: Record<BotNotificationChannelKind, string> = {
  slack: msg("Slack"),
  discord: msg("Discord"),
  feishu: msg("Feishu"),
  telegram: msg("Telegram"),
  generic: msg("Webhook"),
};

function parseAllowedSenderIds(raw: string): ReadonlyArray<string> {
  const parts = raw
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return Array.from(new Set(parts));
}

function connectionStateBadge(state: BotChannelConnectionState): {
  readonly variant: "success" | "info" | "error";
  readonly label: string;
} | null {
  switch (state) {
    case "connected":
      return { variant: "success", label: msg("Connected") };
    case "connecting":
      return { variant: "info", label: msg("Connecting") };
    case "error":
      return { variant: "error", label: msg("Disconnected") };
    case "idle":
      return null;
  }
}

export function BotNotificationChannelsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canManage =
    useAtomValue(botsEnvironment.upsertChannel.permissionAtom(props.environmentId)) === true;
  const canDelete =
    useAtomValue(botsEnvironment.deleteChannel.permissionAtom(props.environmentId)) === true;
  const canTest =
    useAtomValue(botsEnvironment.testChannel.permissionAtom(props.environmentId)) === true;

  const channelsQuery = useEnvironmentQuery(
    botsEnvironment.listChannels({
      environmentId: props.environmentId,
      input: { botId: props.botId },
    }),
    messages,
  );
  const upsertChannel = useAtomCommand(botsEnvironment.upsertChannel, {
    label: "save bot notification channel",
    reportFailure: false,
  });
  const deleteChannel = useAtomCommand(botsEnvironment.deleteChannel, {
    label: "delete bot notification channel",
    reportFailure: false,
  });
  const testChannel = useAtomCommand(botsEnvironment.testChannel, {
    label: "test bot notification channel",
    reportFailure: false,
  });

  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<BotNotificationChannelKind>("feishu");
  const [mode, setMode] = useState<BotChannelMode>("bidirectional");
  const [name, setName] = useState(() => messages(CHANNEL_KIND_BADGE_LABELS.feishu));
  const [endpointUrl, setEndpointUrl] = useState("");
  const [appId, setAppId] = useState("");
  const [chatId, setChatId] = useState("");
  const [secretToken, setSecretToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const [allowedSenderIdsText, setAllowedSenderIdsText] = useState("");
  const [notifyReports, setNotifyReports] = useState(true);
  const [notifyAttention, setNotifyAttention] = useState(true);
  const [mirrorReplies, setMirrorReplies] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const channels = channelsQuery.data?.channels ?? [];
  const supportsTwoWay = botChannelSupportsBidirectional(kind);
  const effectiveMode: BotChannelMode = supportsTwoWay ? mode : "outbound";

  const resetForm = () => {
    setKind("feishu");
    setMode("bidirectional");
    setName(messages(CHANNEL_KIND_BADGE_LABELS.feishu));
    setEndpointUrl("");
    setAppId("");
    setChatId("");
    setSecretToken("");
    setAppToken("");
    setAllowedSenderIdsText("");
    setNotifyReports(true);
    setNotifyAttention(true);
    setMirrorReplies(true);
    setAdding(false);
  };

  const handleKindChange = (nextKind: BotNotificationChannelKind) => {
    const prevDefault = messages(CHANNEL_KIND_BADGE_LABELS[kind]);
    setKind(nextKind);
    if (!botChannelSupportsBidirectional(nextKind)) {
      setMode("outbound");
    }
    if (name.trim().length === 0 || name.trim() === prevDefault) {
      setName(messages(CHANNEL_KIND_BADGE_LABELS[nextKind]));
    }
  };

  const handleAdd = async () => {
    if (!canManage || submitting) return;
    const trimmedName = name.trim() || messages(CHANNEL_KIND_BADGE_LABELS[kind]);
    const events: BotNotificationEvent[] = [];
    if (notifyReports) events.push("routine_report");
    if (notifyAttention) events.push("needs_attention");
    if (effectiveMode === "bidirectional" && mirrorReplies) events.push("chat_replies");
    if (events.length === 0) {
      events.push(
        ...(effectiveMode === "bidirectional"
          ? DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS
          : DEFAULT_BOT_NOTIFICATION_EVENTS),
      );
    }

    const parsedSenders = parseAllowedSenderIds(allowedSenderIdsText);
    const trimmedEndpoint = endpointUrl.trim();
    const trimmedAppId = appId.trim();
    const trimmedChatId = chatId.trim();
    const trimmedSecret = secretToken.trim();
    const trimmedAppToken = appToken.trim();

    setSubmitting(true);
    const result = await upsertChannel({
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        name: trimmedName,
        kind,
        mode: effectiveMode,
        ...(trimmedEndpoint.length > 0 &&
        (effectiveMode === "outbound" ? kind !== "telegram" : kind === "feishu")
          ? { endpointUrl: trimmedEndpoint }
          : {}),
        ...(effectiveMode === "bidirectional" && kind === "feishu" && trimmedAppId.length > 0
          ? { appId: trimmedAppId }
          : {}),
        ...(effectiveMode === "bidirectional" || kind === "telegram"
          ? { chatId: trimmedChatId || null }
          : {}),
        ...(trimmedSecret.length > 0 ? { secretToken: trimmedSecret } : {}),
        ...(effectiveMode === "bidirectional" && kind === "slack" && trimmedAppToken.length > 0
          ? { appToken: trimmedAppToken }
          : {}),
        ...(effectiveMode === "bidirectional" ? { allowedSenderIds: [...parsedSenders] } : {}),
        events,
        enabled: true,
      },
    });
    setSubmitting(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not add channel"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Check the URL or credentials and try again."),
            messages,
          ),
        });
      }
      return;
    }

    toastManager.add({
      type: "success",
      title:
        effectiveMode === "bidirectional"
          ? gt("Two-way IM channel connected")
          : gt("Notification channel added"),
      description: trimmedName,
    });
    resetForm();
    channelsQuery.refresh();
  };

  const handleToggleEnabled = async (channel: BotNotificationChannel, enabled: boolean) => {
    if (!canManage || busyId !== null) return;
    setBusyId(channel.id);
    const result = await upsertChannel({
      environmentId: props.environmentId,
      input: {
        id: channel.id,
        botId: props.botId,
        name: channel.name,
        kind: channel.kind,
        mode: channel.mode,
        appId: channel.appId,
        chatId: channel.chatId,
        allowedSenderIds: [...channel.allowedSenderIds],
        events: [...channel.events],
        enabled,
      },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not update channel"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    channelsQuery.refresh();
  };

  const handleTest = async (channel: BotNotificationChannel) => {
    if (!canTest || busyId !== null) return;
    setBusyId(channel.id);
    const result = await testChannel({
      environmentId: props.environmentId,
      input: { botId: props.botId, channelId: channel.id },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Test delivery failed"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    channelsQuery.refresh();
    if (result.value.ok) {
      toastManager.add({
        type: "success",
        title: gt("Test notification delivered"),
        description: channel.name,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt("Test delivery failed"),
        description: result.value.error ?? gt("The remote endpoint rejected the request."),
      });
    }
  };

  const handleDelete = async (channel: BotNotificationChannel) => {
    if (!canDelete || busyId !== null) return;
    setBusyId(channel.id);
    const result = await deleteChannel({
      environmentId: props.environmentId,
      input: { botId: props.botId, channelId: channel.id },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not remove channel"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Notification channel removed"),
    });
    channelsQuery.refresh();
  };

  const parsedAllowedSenders = parseAllowedSenderIds(allowedSenderIdsText);
  const hasBidirectionalTarget = chatId.trim().length > 0 || parsedAllowedSenders.length > 0;
  const canSubmitNew =
    effectiveMode === "bidirectional"
      ? hasBidirectionalTarget &&
        (kind === "feishu"
          ? appId.trim().length > 0 && secretToken.trim().length > 0
          : kind === "slack"
            ? secretToken.trim().length > 0 && appToken.trim().length > 0
            : secretToken.trim().length > 0)
      : kind === "telegram"
        ? chatId.trim().length > 0 && secretToken.trim().length > 0
        : endpointUrl.trim().length > 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <BellRingIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <span>
            <T>IM & alert channels</T>
          </span>
          {channels.length > 0 ? (
            <Badge variant="outline" size="sm">
              {channels.length}
            </Badge>
          ) : null}
        </div>
        {canManage && !adding ? (
          <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon className="size-3" aria-hidden />
            <T>Add channel</T>
          </Button>
        ) : null}
      </div>

      {adding ? (
        <SettingsGroup>
          <div className="space-y-3 px-3.5 py-3">
            <div className="space-y-1.5">
              <Label htmlFor="bot-channel-kind">
                <T>Channel type</T>
              </Label>
              <Select
                value={kind}
                disabled={submitting}
                onValueChange={(value) => {
                  if (value) handleKindChange(value as BotNotificationChannelKind);
                }}
              >
                <SelectTrigger id="bot-channel-kind" size="sm">
                  <SelectValue>
                    {messages(CHANNEL_KIND_OPTIONS.find((opt) => opt.value === kind)?.label)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {CHANNEL_KIND_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {messages(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            {supportsTwoWay ? (
              <div className="space-y-1.5">
                <Label>
                  <T>Connection mode</T>
                </Label>
                <ToggleGroup
                  aria-label={gt("Connection mode")}
                  variant="segmented"
                  value={[effectiveMode]}
                  onValueChange={(next) => {
                    const selected = next[0];
                    if (selected === "outbound" || selected === "bidirectional") {
                      setMode(selected);
                    }
                  }}
                >
                  <Toggle value="bidirectional" disabled={submitting}>
                    <T>Two-way IM</T>
                  </Toggle>
                  <Toggle value="outbound" disabled={submitting}>
                    <T>Outbound alerts</T>
                  </Toggle>
                </ToggleGroup>
                {effectiveMode === "bidirectional" ? (
                  <p className="text-2xs text-muted-foreground">
                    {kind === "feishu" ? (
                      <T>
                        Uses Feishu WebSocket long connection (no public IP required). Supports
                        two-way chat and approval cards.
                      </T>
                    ) : kind === "telegram" ? (
                      <T>
                        Uses Telegram long polling (no public IP required). Supports two-way chat
                        and inline approval buttons.
                      </T>
                    ) : (
                      <T>
                        Uses Slack Socket Mode (no public IP required). Supports two-way chat and
                        interactive approval buttons.
                      </T>
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="bot-channel-name">
                <T>Label</T>
              </Label>
              <Input
                id="bot-channel-name"
                size="sm"
                value={name}
                disabled={submitting}
                placeholder={gt("e.g. Engineering Slack")}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            {effectiveMode === "bidirectional" ? (
              <>
                {kind === "feishu" ? (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-feishu-appid">
                        <T>App ID</T>
                      </Label>
                      <Input
                        id="bot-channel-feishu-appid"
                        size="sm"
                        value={appId}
                        disabled={submitting}
                        placeholder="cli_…"
                        onChange={(event) => setAppId(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-feishu-secret">
                        <T>App Secret</T>
                      </Label>
                      <Input
                        id="bot-channel-feishu-secret"
                        size="sm"
                        type="password"
                        value={secretToken}
                        disabled={submitting}
                        onChange={(event) => setSecretToken(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-chat-id">
                        <T>Default chat or open ID</T>
                      </Label>
                      <Input
                        id="bot-channel-chat-id"
                        size="sm"
                        value={chatId}
                        disabled={submitting}
                        placeholder={gt("e.g. oc_… or ou_…")}
                        onChange={(event) => setChatId(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-allowed-senders">
                        <T>Allowed sender IDs</T>
                      </Label>
                      <Input
                        id="bot-channel-allowed-senders"
                        size="sm"
                        value={allowedSenderIdsText}
                        disabled={submitting}
                        placeholder={gt("Comma-separated open_id (ou_…), required if no chat ID")}
                        onChange={(event) => setAllowedSenderIdsText(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-feishu-base">
                        <T>API base URL (optional)</T>
                      </Label>
                      <Input
                        id="bot-channel-feishu-base"
                        size="sm"
                        value={endpointUrl}
                        disabled={submitting}
                        placeholder="https://open.feishu.cn"
                        onChange={(event) => setEndpointUrl(event.target.value)}
                      />
                    </div>
                  </>
                ) : kind === "telegram" ? (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-telegram-token">
                        <T>Telegram bot token</T>
                      </Label>
                      <Input
                        id="bot-channel-telegram-token"
                        size="sm"
                        type="password"
                        value={secretToken}
                        disabled={submitting}
                        placeholder={gt("123456:ABC-DEF…")}
                        onChange={(event) => setSecretToken(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-telegram-chat">
                        <T>Telegram chat ID</T>
                      </Label>
                      <Input
                        id="bot-channel-telegram-chat"
                        size="sm"
                        value={chatId}
                        disabled={submitting}
                        placeholder={gt("e.g. 123456789 or -100…")}
                        onChange={(event) => setChatId(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-allowed-senders">
                        <T>Allowed sender user IDs</T>
                      </Label>
                      <Input
                        id="bot-channel-allowed-senders"
                        size="sm"
                        value={allowedSenderIdsText}
                        disabled={submitting}
                        placeholder={gt("Comma-separated Telegram user IDs (optional)")}
                        onChange={(event) => setAllowedSenderIdsText(event.target.value)}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-slack-bot-token">
                        <T>Bot Token</T>
                      </Label>
                      <Input
                        id="bot-channel-slack-bot-token"
                        size="sm"
                        type="password"
                        value={secretToken}
                        disabled={submitting}
                        placeholder="xoxb-…"
                        onChange={(event) => setSecretToken(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-slack-app-token">
                        <T>App-Level Token (Socket Mode)</T>
                      </Label>
                      <Input
                        id="bot-channel-slack-app-token"
                        size="sm"
                        type="password"
                        value={appToken}
                        disabled={submitting}
                        placeholder="xapp-…"
                        onChange={(event) => setAppToken(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-chat-id">
                        <T>Default channel ID</T>
                      </Label>
                      <Input
                        id="bot-channel-chat-id"
                        size="sm"
                        value={chatId}
                        disabled={submitting}
                        placeholder={gt("e.g. C01234567 or D01234567")}
                        onChange={(event) => setChatId(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bot-channel-allowed-senders">
                        <T>Allowed user IDs</T>
                      </Label>
                      <Input
                        id="bot-channel-allowed-senders"
                        size="sm"
                        value={allowedSenderIdsText}
                        disabled={submitting}
                        placeholder={gt("Comma-separated Slack user IDs (U…), optional")}
                        onChange={(event) => setAllowedSenderIdsText(event.target.value)}
                      />
                    </div>
                  </>
                )}
              </>
            ) : kind === "telegram" ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="bot-channel-telegram-chat">
                    <T>Telegram chat ID</T>
                  </Label>
                  <Input
                    id="bot-channel-telegram-chat"
                    size="sm"
                    value={chatId}
                    disabled={submitting}
                    placeholder={gt("e.g. 123456789 or -100…")}
                    onChange={(event) => setChatId(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="bot-channel-telegram-token">
                    <T>Telegram bot token</T>
                  </Label>
                  <Input
                    id="bot-channel-telegram-token"
                    size="sm"
                    type="password"
                    value={secretToken}
                    disabled={submitting}
                    placeholder={gt("123456:ABC-DEF…")}
                    onChange={(event) => setSecretToken(event.target.value)}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="bot-channel-url">
                    <T>Webhook URL</T>
                  </Label>
                  <Input
                    id="bot-channel-url"
                    size="sm"
                    value={endpointUrl}
                    disabled={submitting}
                    placeholder={
                      kind === "slack"
                        ? "https://hooks.slack.com/services/…"
                        : kind === "discord"
                          ? "https://discord.com/api/webhooks/…"
                          : kind === "feishu"
                            ? "https://open.feishu.cn/open-apis/bot/v2/hook/…"
                            : "https://example.com/webhook"
                    }
                    onChange={(event) => setEndpointUrl(event.target.value)}
                  />
                </div>
                {kind === "feishu" || kind === "generic" ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="bot-channel-secret">
                      {kind === "feishu" ? (
                        <T>Signing secret (optional)</T>
                      ) : (
                        <T>Bearer token (optional)</T>
                      )}
                    </Label>
                    <Input
                      id="bot-channel-secret"
                      size="sm"
                      type="password"
                      value={secretToken}
                      disabled={submitting}
                      onChange={(event) => setSecretToken(event.target.value)}
                    />
                  </div>
                ) : null}
              </>
            )}

            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="bot-channel-ev-reports">
                  <T>Send routine reports</T>
                </Label>
                <Switch
                  id="bot-channel-ev-reports"
                  checked={notifyReports}
                  disabled={submitting}
                  onCheckedChange={setNotifyReports}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="bot-channel-ev-attention">
                  <T>Send approval and failure alerts</T>
                </Label>
                <Switch
                  id="bot-channel-ev-attention"
                  checked={notifyAttention}
                  disabled={submitting}
                  onCheckedChange={setNotifyAttention}
                />
              </div>
              {effectiveMode === "bidirectional" ? (
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="bot-channel-ev-replies">
                    <T>Mirror bot chat replies</T>
                  </Label>
                  <Switch
                    id="bot-channel-ev-replies"
                    checked={mirrorReplies}
                    disabled={submitting}
                    onCheckedChange={setMirrorReplies}
                  />
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-1.5 pt-1">
              <Button size="xs" variant="ghost" disabled={submitting} onClick={resetForm}>
                <T>Cancel</T>
              </Button>
              <Button
                size="xs"
                disabled={!canSubmitNew || submitting}
                onClick={() => void handleAdd()}
              >
                {submitting ? <T>Saving…</T> : <T>Save channel</T>}
              </Button>
            </div>
          </div>
        </SettingsGroup>
      ) : null}

      <SettingsGroup>
        {channels.length === 0 ? (
          <div className="px-3.5 py-3 text-xs text-muted-foreground">
            <T>
              Connect two-way IM (Feishu, Telegram, Slack) or forward routine updates and alerts to
              Discord or a custom webhook.
            </T>
          </div>
        ) : (
          channels.map((channel) => {
            const busy = busyId === channel.id;
            const statusBadge =
              channel.mode === "bidirectional" && channel.enabled
                ? connectionStateBadge(channel.connectionState)
                : null;
            return (
              <div key={channel.id} className="space-y-1.5 px-3.5 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">
                        {channel.name}
                      </span>
                      <Badge variant="outline" size="sm">
                        {messages(CHANNEL_KIND_BADGE_LABELS[channel.kind])}
                      </Badge>
                      {channel.mode === "bidirectional" ? (
                        <Badge variant="secondary" size="sm">
                          <T>Two-way IM</T>
                        </Badge>
                      ) : null}
                      {statusBadge ? (
                        <Badge variant={statusBadge.variant} size="sm">
                          {messages(statusBadge.label)}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="truncate font-mono text-2xs text-muted-foreground">
                      {channel.endpointPreview}
                    </p>
                  </div>
                  <Switch
                    checked={channel.enabled}
                    disabled={!canManage || busy}
                    aria-label={channel.name}
                    onCheckedChange={(checked) => void handleToggleEnabled(channel, checked)}
                  />
                </div>

                {channel.lastError ? (
                  <p className="line-clamp-2 text-2xs text-destructive-foreground">
                    {channel.lastError}
                  </p>
                ) : null}

                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    {channel.events.includes("routine_report") ? (
                      <Badge variant="outline" size="sm">
                        <T>Reports</T>
                      </Badge>
                    ) : null}
                    {channel.events.includes("needs_attention") ? (
                      <Badge variant="outline" size="sm">
                        <T>Alerts</T>
                      </Badge>
                    ) : null}
                    {channel.events.includes("chat_replies") ? (
                      <Badge variant="outline" size="sm">
                        <T>Replies</T>
                      </Badge>
                    ) : null}
                    {channel.lastInboundAt ? (
                      <span className="truncate">
                        · <T>Inbound</T> <ScheduledRelativeLabel value={channel.lastInboundAt} />
                      </span>
                    ) : null}
                    {channel.lastDeliveredAt ? (
                      <span className="truncate">
                        · <ScheduledRelativeLabel value={channel.lastDeliveredAt} />
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {canTest ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleTest(channel)}
                      >
                        <SendIcon className="size-3" aria-hidden />
                        <T>Test</T>
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        aria-label={gt("Remove channel")}
                        disabled={busy}
                        onClick={() => void handleDelete(channel)}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </SettingsGroup>
    </div>
  );
}
