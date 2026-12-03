import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { ListSection } from "../../../components/ui/ListSection";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { SecretTextInput } from "../../../components/ui/SecretTextInput";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";
import { botsEnvironment } from "../../../state/bots";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";

const CHANNEL_KINDS: ReadonlyArray<{
  readonly value: BotNotificationChannelKind;
  readonly label: string;
}> = [
  { value: "feishu", label: msg("Feishu") },
  { value: "telegram", label: msg("Telegram") },
  { value: "slack", label: msg("Slack") },
  { value: "discord", label: msg("Discord") },
  { value: "generic", label: msg("Webhook") },
];

function parseAllowedSenderIds(raw: string): ReadonlyArray<string> {
  const parts = raw
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return Array.from(new Set(parts));
}

function connectionStateLabel(state: BotChannelConnectionState): string | null {
  switch (state) {
    case "connected":
      return msg("Connected");
    case "connecting":
      return msg("Connecting");
    case "error":
      return msg("Disconnected");
    case "idle":
      return null;
  }
}

export function MobileBotNotificationChannelsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly formatError: (error: unknown, fallback: string) => string;
  readonly onError: (message: string | null) => void;
  readonly onNotice: (message: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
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
  const [name, setName] = useState(() => m(CHANNEL_KINDS[0]!.label));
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

  const resetForm = () => {
    setAdding(false);
    setEndpointUrl("");
    setAppId("");
    setChatId("");
    setSecretToken("");
    setAppToken("");
    setAllowedSenderIdsText("");
    setNotifyReports(true);
    setNotifyAttention(true);
    setMirrorReplies(true);
  };

  const handleAdd = async () => {
    if (!canManage || submitting) return;
    props.onError(null);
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
        name:
          name.trim() ||
          m(
            CHANNEL_KINDS.find((option) => option.value === kind)?.label ?? CHANNEL_KINDS[0]!.label,
          ),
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
        ...(effectiveMode === "bidirectional"
          ? { allowedSenderIds: [...parsedAllowedSenders] }
          : {}),
        events,
        enabled: true,
      },
    });
    setSubmitting(false);

    if (result._tag === "Failure") {
      props.onError(
        props.formatError(squashAtomCommandFailure(result), gt("Could not add channel.")),
      );
      return;
    }
    props.onNotice(
      effectiveMode === "bidirectional"
        ? gt("Two-way IM channel connected")
        : gt("Notification channel added"),
    );
    resetForm();
    channelsQuery.refresh();
  };

  const handleToggle = async (channel: BotNotificationChannel, enabled: boolean) => {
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
      props.onError(
        props.formatError(squashAtomCommandFailure(result), gt("Could not update channel.")),
      );
      return;
    }
    channelsQuery.refresh();
  };

  const handleTest = async (channel: BotNotificationChannel) => {
    if (!canTest || busyId !== null) return;
    props.onError(null);
    setBusyId(channel.id);
    const result = await testChannel({
      environmentId: props.environmentId,
      input: { botId: props.botId, channelId: channel.id },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      props.onError(
        props.formatError(squashAtomCommandFailure(result), gt("Test delivery failed.")),
      );
      return;
    }
    channelsQuery.refresh();
    if (result.value.ok) {
      props.onNotice(gt("Test notification delivered"));
    } else {
      props.onError(result.value.error ?? gt("Test delivery failed."));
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
      props.onError(
        props.formatError(squashAtomCommandFailure(result), gt("Could not remove channel.")),
      );
      return;
    }
    props.onNotice(gt("Notification channel removed"));
    channelsQuery.refresh();
  };

  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2 px-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {gt("IM & alert channels")} ({channels.length})
        </Text>
        {canManage && !adding ? (
          <Chip label={gt("Add channel")} icon="plus" onPress={() => setAdding(true)} />
        ) : null}
      </View>

      {adding ? (
        <ListSection>
          <View className="gap-3 bg-grouped-card p-4">
            <View className="flex-row flex-wrap gap-1.5">
              {CHANNEL_KINDS.map((option) => (
                <Chip
                  key={option.value}
                  label={m(option.label)}
                  selected={kind === option.value}
                  disabled={submitting}
                  onPress={() => {
                    setKind(option.value);
                    if (!botChannelSupportsBidirectional(option.value)) {
                      setMode("outbound");
                    }
                    setName(m(option.label));
                  }}
                />
              ))}
            </View>

            {supportsTwoWay ? (
              <View className="gap-1.5">
                <View className="flex-row flex-wrap gap-1.5">
                  <Chip
                    label={gt("Two-way IM")}
                    selected={effectiveMode === "bidirectional"}
                    disabled={submitting}
                    onPress={() => setMode("bidirectional")}
                  />
                  <Chip
                    label={gt("Outbound alerts")}
                    selected={effectiveMode === "outbound"}
                    disabled={submitting}
                    onPress={() => setMode("outbound")}
                  />
                </View>
                {effectiveMode === "bidirectional" ? (
                  <Text textRole="caption" className="text-foreground-muted">
                    {kind === "feishu"
                      ? gt(
                          "Uses Feishu WebSocket long connection (no public IP required). Supports two-way chat and approval cards.",
                        )
                      : kind === "telegram"
                        ? gt(
                            "Uses Telegram long polling (no public IP required). Supports two-way chat and inline approval buttons.",
                          )
                        : gt(
                            "Uses Slack Socket Mode (no public IP required). Supports two-way chat and interactive approval buttons.",
                          )}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <AppTextInput
              accessibilityLabel={gt("Channel label")}
              editable={!submitting}
              value={name}
              onChangeText={setName}
              placeholder={gt("Channel label")}
            />

            {effectiveMode === "bidirectional" ? (
              <>
                {kind === "feishu" ? (
                  <>
                    <AppTextInput
                      accessibilityLabel={gt("App ID")}
                      editable={!submitting}
                      value={appId}
                      onChangeText={setAppId}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("App ID (cli_…)")}
                    />
                    <SecretTextInput
                      accessibilityLabel={gt("App Secret")}
                      editable={!submitting}
                      value={secretToken}
                      onChangeText={setSecretToken}
                      placeholder={gt("App Secret")}
                      onSubmitEditing={() => {}}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("Default chat or open ID")}
                      editable={!submitting}
                      value={chatId}
                      onChangeText={setChatId}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Default chat or open ID (oc_… or ou_…)")}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("Allowed sender IDs")}
                      editable={!submitting}
                      value={allowedSenderIdsText}
                      onChangeText={setAllowedSenderIdsText}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Allowed sender IDs (comma-separated ou_…)")}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("API base URL (optional)")}
                      editable={!submitting}
                      value={endpointUrl}
                      onChangeText={setEndpointUrl}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder="https://open.feishu.cn"
                    />
                  </>
                ) : kind === "telegram" ? (
                  <>
                    <SecretTextInput
                      accessibilityLabel={gt("Telegram bot token")}
                      editable={!submitting}
                      value={secretToken}
                      onChangeText={setSecretToken}
                      placeholder={gt("Telegram bot token")}
                      onSubmitEditing={() => {}}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("Telegram chat ID")}
                      editable={!submitting}
                      value={chatId}
                      onChangeText={setChatId}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Telegram chat ID")}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("Allowed sender user IDs")}
                      editable={!submitting}
                      value={allowedSenderIdsText}
                      onChangeText={setAllowedSenderIdsText}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Allowed sender user IDs (optional)")}
                    />
                  </>
                ) : (
                  <>
                    <SecretTextInput
                      accessibilityLabel={gt("Bot Token")}
                      editable={!submitting}
                      value={secretToken}
                      onChangeText={setSecretToken}
                      placeholder={gt("Bot Token (xoxb-…)")}
                      onSubmitEditing={() => {}}
                    />
                    <SecretTextInput
                      accessibilityLabel={gt("App-Level Token (Socket Mode)")}
                      editable={!submitting}
                      value={appToken}
                      onChangeText={setAppToken}
                      placeholder={gt("App-Level Token (xapp-…)")}
                      onSubmitEditing={() => {}}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("Default channel ID")}
                      editable={!submitting}
                      value={chatId}
                      onChangeText={setChatId}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Default channel ID (C… or D…)")}
                    />
                    <AppTextInput
                      accessibilityLabel={gt("Allowed user IDs")}
                      editable={!submitting}
                      value={allowedSenderIdsText}
                      onChangeText={setAllowedSenderIdsText}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Allowed Slack user IDs (optional)")}
                    />
                  </>
                )}
              </>
            ) : kind === "telegram" ? (
              <>
                <AppTextInput
                  accessibilityLabel={gt("Telegram chat ID")}
                  editable={!submitting}
                  value={chatId}
                  onChangeText={setChatId}
                  placeholder={gt("Telegram chat ID")}
                />
                <SecretTextInput
                  accessibilityLabel={gt("Telegram bot token")}
                  editable={!submitting}
                  value={secretToken}
                  onChangeText={setSecretToken}
                  placeholder={gt("Telegram bot token")}
                  onSubmitEditing={() => {}}
                />
              </>
            ) : (
              <>
                <AppTextInput
                  accessibilityLabel={gt("Webhook URL")}
                  editable={!submitting}
                  value={endpointUrl}
                  onChangeText={setEndpointUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={gt("Webhook URL")}
                />
                {kind === "feishu" || kind === "generic" ? (
                  <SecretTextInput
                    accessibilityLabel={
                      kind === "feishu"
                        ? gt("Signing secret (optional)")
                        : gt("Bearer token (optional)")
                    }
                    editable={!submitting}
                    value={secretToken}
                    onChangeText={setSecretToken}
                    placeholder={
                      kind === "feishu"
                        ? gt("Signing secret (optional)")
                        : gt("Bearer token (optional)")
                    }
                    onSubmitEditing={() => {}}
                  />
                ) : null}
              </>
            )}
          </View>

          <View className="border-t border-border-subtle">
            <ListToggleRow
              label={gt("Send routine reports")}
              disabled={submitting}
              value={notifyReports}
              onValueChange={setNotifyReports}
            />
          </View>
          <View className="border-t border-border-subtle">
            <ListToggleRow
              label={gt("Send approval and failure alerts")}
              disabled={submitting}
              value={notifyAttention}
              onValueChange={setNotifyAttention}
            />
          </View>
          {effectiveMode === "bidirectional" ? (
            <View className="border-t border-border-subtle">
              <ListToggleRow
                label={gt("Mirror bot chat replies")}
                disabled={submitting}
                value={mirrorReplies}
                onValueChange={setMirrorReplies}
              />
            </View>
          ) : null}

          <View className="flex-row justify-end gap-2 border-t border-border-subtle bg-grouped-card px-4 py-3">
            <Button size="compact" tone="secondary" label={gt("Cancel")} onPress={resetForm} />
            <Button
              size="compact"
              tone="primary"
              loading={submitting}
              disabled={submitting || !canSubmitNew}
              label={gt("Save channel")}
              onPress={() => void handleAdd()}
            />
          </View>
        </ListSection>
      ) : null}

      {channels.length === 0 ? (
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {gt(
            "Connect two-way IM (Feishu, Telegram, Slack) or forward routine updates and alerts to Discord or a custom webhook.",
          )}
        </Text>
      ) : (
        <ListSection>
          {channels.map((channel, index) => {
            const busy = busyId === channel.id;
            const statusText =
              channel.mode === "bidirectional" && channel.enabled
                ? connectionStateLabel(channel.connectionState)
                : null;
            return (
              <View
                key={channel.id}
                className={cn(
                  "gap-2 bg-grouped-card px-4 py-3",
                  index > 0 && "border-t border-border-subtle",
                )}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <Text
                        textRole="body"
                        className="font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {channel.name}
                      </Text>
                      {channel.mode === "bidirectional" ? (
                        <Text textRole="caption" className="text-foreground-muted">
                          · {gt("Two-way IM")}
                          {statusText ? ` · ${m(statusText)}` : ""}
                        </Text>
                      ) : null}
                    </View>
                    <Text className="font-mono text-xs text-foreground-muted" numberOfLines={1}>
                      {channel.endpointPreview}
                    </Text>
                  </View>
                  <ThemedSwitch
                    accessibilityLabel={channel.name}
                    disabled={!canManage || busy}
                    value={channel.enabled}
                    onValueChange={(next) => void handleToggle(channel, next)}
                  />
                </View>
                {channel.lastError ? (
                  <Text textRole="footnote" className="text-danger-foreground" numberOfLines={2}>
                    {channel.lastError}
                  </Text>
                ) : null}
                <View className="flex-row justify-end gap-2">
                  {canTest ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busy}
                      label={gt("Test")}
                      onPress={() => void handleTest(channel)}
                    />
                  ) : null}
                  {canDelete ? (
                    <Button
                      size="compact"
                      tone="danger"
                      disabled={busy}
                      label={gt("Remove")}
                      onPress={() => void handleDelete(channel)}
                    />
                  ) : null}
                </View>
              </View>
            );
          })}
        </ListSection>
      )}
    </View>
  );
}
