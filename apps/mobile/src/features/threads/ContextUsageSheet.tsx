import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  formatTelemetryCost,
  formatTelemetryDuration,
  formatTelemetryTps,
  type ThreadSessionTotals,
} from "@t3tools/client-runtime/state/thread-telemetry";
import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  EnvironmentId,
  OrchestrationV2GetContextBreakdownResult,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { msg, T, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

const BREAKDOWN_CATEGORY_LABELS: Readonly<Record<ContextBreakdownCategory, string>> = {
  system_prompt: msg("System prompt"),
  system_tools: msg("System tools"),
  mcp_tools: msg("MCP tools"),
  skills: msg("Skills"),
  memory: msg("Memory & rules"),
  agents: msg("Custom agents"),
  context_files: msg("Context files"),
  user_messages: msg("User messages"),
  assistant_messages: msg("Assistant messages"),
  tool_calls: msg("Tool calls"),
  tool_results: msg("Tool results"),
  attachments: msg("Attachments"),
  autocompact_buffer: msg("Autocompact buffer"),
  other: msg("Other"),
};

/** Context window inspector sheet. Mount only while open. */
export function ContextUsageSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly providerThreadId: ProviderThreadId | null;
  readonly usage: ContextWindowSnapshot;
  readonly sessionTotals: ThreadSessionTotals | null;
  readonly canCompact: boolean;
  readonly onCompactContext: () => void;
  readonly onClose: () => void;
}) {
  const { usage, sessionTotals } = props;
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const nowMs = useNowMinuteMs();

  const maxTokens = usage.maxTokens !== null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const percentage =
    usage.usedPercentage !== null ? Math.max(0, Math.min(100, usage.usedPercentage)) : null;
  const roundedPercent = percentage !== null ? Math.round(percentage) : null;
  const threshold = usage.autoCompactThreshold;
  const thresholdPercent =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const cachedShareOfWindow =
    maxTokens !== null && usage.cachedInputTokens !== null && usage.cachedInputTokens > 0
      ? Math.min(percentage ?? 100, (usage.cachedInputTokens / maxTokens) * 100)
      : null;

  const isDanger = usage.pressure === "blocked" || (percentage !== null && percentage >= 90);
  const isWarning =
    !isDanger && (usage.pressure === "warning" || (percentage !== null && percentage >= 75));

  const cacheExpiresAtMs = usage.promptCacheExpiresAt
    ? Date.parse(usage.promptCacheExpiresAt)
    : NaN;
  const cacheRemainingMs =
    Number.isFinite(cacheExpiresAtMs) && cacheExpiresAtMs > nowMs ? cacheExpiresAtMs - nowMs : null;

  const hasLastRequestTokens =
    usage.inputTokens !== null ||
    usage.outputTokens !== null ||
    usage.cachedInputTokens !== null ||
    usage.cacheCreationTokens !== null;

  return (
    <Sheet title={gt("Context window")} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          gap: 16,
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: Math.max(24, insets.bottom + 12),
        }}
      >
        {/* Summary Card */}
        <View className="gap-2.5 rounded-[20px] border-continuous bg-card p-4">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text className="font-t3-medium text-sm text-foreground">
              <T>Context fill</T>
            </Text>
            <Text
              className={cn(
                "font-t3-bold text-sm tabular-nums",
                isDanger
                  ? "text-danger-foreground"
                  : isWarning
                    ? "text-warning-foreground"
                    : "text-foreground",
              )}
            >
              {roundedPercent !== null ? `${roundedPercent}%` : formatTokens(usage.usedTokens)}
            </Text>
          </View>

          {percentage !== null ? (
            <View className="relative h-2 w-full overflow-hidden rounded-full bg-subtle-strong">
              <View
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  isDanger
                    ? "bg-danger-foreground"
                    : isWarning
                      ? "bg-warning-foreground"
                      : "bg-foreground",
                )}
                style={{ width: `${Math.max(percentage > 0 ? 2 : 0, percentage)}%` }}
              />
              {cachedShareOfWindow !== null && !isDanger && !isWarning ? (
                <View
                  className="absolute inset-y-0 left-0 rounded-full bg-foreground-muted/45"
                  style={{ width: `${cachedShareOfWindow}%` }}
                />
              ) : null}
              {thresholdPercent !== null ? (
                <View
                  className="absolute inset-y-0 w-0.5 bg-foreground"
                  style={{ left: `${thresholdPercent}%` }}
                />
              ) : null}
            </View>
          ) : null}

          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text className="text-xs tabular-nums text-foreground-muted">
              {maxTokens !== null
                ? gt("{used} / {max} tokens", {
                    used: usage.usedTokens.toLocaleString(locale),
                    max: maxTokens.toLocaleString(locale),
                  })
                : usage.usedTokens > 0
                  ? gt("{used} tokens", { used: usage.usedTokens.toLocaleString(locale) })
                  : gt("{percent}% of window", { percent: roundedPercent ?? 0 })}
            </Text>
            {usage.remainingTokens !== null ? (
              <Text className="text-xs tabular-nums text-foreground-muted">
                {gt("{remaining} left", { remaining: formatTokens(usage.remainingTokens) })}
              </Text>
            ) : null}
          </View>

          {threshold !== null && threshold > 0 ? (
            <Text className="text-xs text-foreground-muted">
              {gt("Auto-compacts around {tokens} tokens", {
                tokens: formatTokens(threshold),
              })}
            </Text>
          ) : null}
          {cacheRemainingMs !== null ? (
            <Text className="text-xs text-foreground-muted">
              {gt("Prompt cache warm for ~{duration}", {
                duration: formatDuration(cacheRemainingMs, m),
              })}
            </Text>
          ) : null}
          {usage.pressure === "warning" || usage.pressure === "blocked" ? (
            <Text
              className={cn(
                "text-xs",
                usage.pressure === "blocked" ? "text-danger-foreground" : "text-warning-foreground",
              )}
            >
              {usage.pressure === "blocked"
                ? gt("Context limit reached. Compact or start a new thread.")
                : gt("Approaching context limit")}
            </Text>
          ) : null}
        </View>

        {/* Last request */}
        {hasLastRequestTokens ? (
          <View className="gap-2 rounded-[20px] border-continuous bg-card p-4">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              <T>Last request</T>
            </Text>
            {usage.uncachedInputTokens !== null ? (
              <MetricRow
                label={gt("Input (uncached)")}
                value={usage.uncachedInputTokens.toLocaleString(locale)}
              />
            ) : null}
            {usage.cachedInputTokens !== null && usage.cachedInputTokens > 0 ? (
              <MetricRow
                label={gt("Cache read")}
                value={
                  usage.cacheHitRatio !== null
                    ? `${usage.cachedInputTokens.toLocaleString(locale)} (${Math.round(usage.cacheHitRatio * 100)}%)`
                    : usage.cachedInputTokens.toLocaleString(locale)
                }
              />
            ) : null}
            {usage.cacheCreationTokens !== null && usage.cacheCreationTokens > 0 ? (
              <MetricRow
                label={gt("Cache write")}
                value={formatCacheWrite(
                  usage.cacheCreationTokens,
                  usage.cacheCreation5mTokens,
                  usage.cacheCreation1hTokens,
                  locale,
                )}
              />
            ) : null}
            {usage.outputTokens !== null ? (
              <MetricRow
                label={gt("Output")}
                value={
                  usage.reasoningOutputTokens !== null && usage.reasoningOutputTokens > 0
                    ? gt("{total} ({reasoning} thinking)", {
                        total: usage.outputTokens.toLocaleString(locale),
                        reasoning: usage.reasoningOutputTokens.toLocaleString(locale),
                      })
                    : usage.outputTokens.toLocaleString(locale)
                }
              />
            ) : null}
          </View>
        ) : null}

        {/* On-demand breakdown */}
        {props.threadId !== null ? (
          <ContextBreakdownCard
            environmentId={props.environmentId}
            threadId={props.threadId}
            providerThreadId={props.providerThreadId}
            fallbackBreakdown={usage.contextBreakdown}
          />
        ) : null}

        {/* Session totals */}
        {sessionTotals !== null ? (
          <View className="gap-2 rounded-[20px] border-continuous bg-card p-4">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              <T>Session totals</T>
            </Text>
            {sessionTotals.weightedTps !== null ? (
              <MetricRow
                label={
                  sessionTotals.weightedTps.kind === "decode"
                    ? gt("Avg output speed")
                    : gt("Avg LLM speed")
                }
                value={formatTelemetryTps(sessionTotals.weightedTps.value)}
              />
            ) : null}
            {sessionTotals.medianTtftMs !== null ? (
              <MetricRow
                label={gt("Median TTFT")}
                value={formatTelemetryDuration(sessionTotals.medianTtftMs, locale)}
              />
            ) : null}
            {sessionTotals.totalInputTokens > 0 || sessionTotals.totalOutputTokens > 0 ? (
              <MetricRow
                label={gt("Tokens ({turns} turns)", { turns: sessionTotals.turnCount })}
                value={gt("{input} in · {output} out", {
                  input: formatTokens(sessionTotals.totalInputTokens),
                  output: formatTokens(sessionTotals.totalOutputTokens),
                })}
              />
            ) : null}
            {sessionTotals.overallCacheHitRatio !== null &&
            sessionTotals.totalCachedInputTokens > 0 ? (
              <MetricRow
                label={gt("Cache hit rate")}
                value={`${Math.round(sessionTotals.overallCacheHitRatio * 100)}%`}
              />
            ) : null}
            {sessionTotals.totalOtherInputTokens > 0 || sessionTotals.totalOtherOutputTokens > 0 ? (
              <MetricRow
                label={gt("Subagents & compaction")}
                value={gt("{input} in · {output} out", {
                  input: formatTokens(sessionTotals.totalOtherInputTokens),
                  output: formatTokens(sessionTotals.totalOtherOutputTokens),
                })}
              />
            ) : null}
            {sessionTotals.totalCost !== null ? (
              <MetricRow
                label={
                  sessionTotals.totalCost.source === "model_priced" ? gt("Est. cost") : gt("Cost")
                }
                value={formatTelemetryCost(sessionTotals.totalCost, locale)}
              />
            ) : null}
          </View>
        ) : null}

        {props.canCompact ? (
          <Button
            label={gt("Compact context")}
            tone="secondary"
            fullWidth
            onPress={() => {
              props.onClose();
              props.onCompactContext();
            }}
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function ContextBreakdownCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly fallbackBreakdown: ContextBreakdown | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [expandedCategory, setExpandedCategory] = useState<string | null>(null);

  const query = useEnvironmentQuery<OrchestrationV2GetContextBreakdownResult, unknown>(
    orchestrationEnvironment.contextBreakdown({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        ...(props.providerThreadId !== null ? { providerThreadId: props.providerThreadId } : {}),
      },
    }),
  );

  const breakdown = query.data?.breakdown ?? props.fallbackBreakdown;
  if (query.data != null && !query.data.supported && breakdown === null) {
    return null;
  }
  if (breakdown === null && !query.isPending && query.data?.reason === "provider_unsupported") {
    return null;
  }

  const entries = (breakdown?.entries ?? []).filter(
    (entry) => (entry.tokens ?? 0) > 0 || (entry.percent ?? 0) > 0,
  );
  if (breakdown !== null && entries.length === 0 && !query.isPending) {
    return null;
  }

  const totalForShare =
    breakdown?.maxTokens ??
    breakdown?.totalTokens ??
    entries.reduce((sum, entry) => sum + (entry.tokens ?? 0), 0);

  return (
    <View className="gap-2.5 rounded-[20px] border-continuous bg-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="font-t3-medium text-xs text-foreground-muted">
          <T>Context composition</T>
        </Text>
        {query.data?.supported ? (
          <Pressable
            accessibilityLabel={gt("Refresh context breakdown")}
            accessibilityRole="button"
            disabled={query.isPending}
            hitSlop={8}
            onPress={query.refresh}
            className="p-1 active:opacity-60"
          >
            <SymbolView
              name="arrow.clockwise"
              size={13}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </View>

      {breakdown === null ? (
        <Text className="text-xs text-foreground-muted">
          {query.isPending
            ? gt("Loading breakdown...")
            : query.data?.reason === "session_inactive"
              ? gt("Send a message to inspect live context composition.")
              : gt("Context composition unavailable.")}
        </Text>
      ) : (
        <View className="gap-2">
          {entries.map((entry) => {
            const label = entry.label ?? m(BREAKDOWN_CATEGORY_LABELS[entry.category]);
            const sharePercent =
              entry.percent !== undefined
                ? Math.max(0, Math.min(100, entry.percent))
                : totalForShare > 0 && entry.tokens !== undefined
                  ? Math.max(0, Math.min(100, (entry.tokens / totalForShare) * 100))
                  : 0;
            const hasItems = entry.items !== undefined && entry.items.length > 0;
            const isExpanded = expandedCategory === entry.category;
            const valueText =
              entry.tokens !== undefined
                ? `${formatTokens(entry.tokens)} (${Math.round(sharePercent)}%)`
                : `${Math.round(sharePercent)}%`;

            return (
              <View key={entry.category} className="gap-1">
                <Pressable
                  disabled={!hasItems}
                  onPress={() => setExpandedCategory(isExpanded ? null : entry.category)}
                  className="flex-row items-center justify-between gap-2 active:opacity-70"
                >
                  <View className="min-w-0 flex-1 flex-row items-center gap-1">
                    {hasItems ? (
                      <SymbolView
                        name={isExpanded ? "chevron.down" : "chevron.right"}
                        size={10}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    ) : null}
                    <Text numberOfLines={1} className="shrink text-xs text-foreground">
                      {label}
                    </Text>
                  </View>
                  <Text className="text-xs tabular-nums text-foreground-muted">{valueText}</Text>
                </Pressable>
                <View className="h-1 w-full overflow-hidden rounded-full bg-subtle-strong">
                  <View
                    className="h-full rounded-full bg-foreground/65"
                    style={{ width: `${Math.max(sharePercent > 0 ? 2 : 0, sharePercent)}%` }}
                  />
                </View>
                {isExpanded && entry.items ? (
                  <View className="mt-1 gap-1 border-l border-border-subtle pl-2.5">
                    {entry.items.slice(0, 12).map((item) => (
                      <View
                        key={`${entry.category}:${item.name}`}
                        className="flex-row items-baseline justify-between gap-2"
                      >
                        <Text
                          numberOfLines={1}
                          className="min-w-0 flex-1 text-xs text-foreground-muted"
                        >
                          {item.name}
                        </Text>
                        <Text className="text-xs tabular-nums text-foreground-secondary">
                          {item.tokens !== undefined
                            ? item.tokens.toLocaleString(locale)
                            : item.percent !== undefined
                              ? `${Math.round(item.percent)}%`
                              : ""}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

function MetricRow(props: { readonly label: string; readonly value: string }) {
  return (
    <View className="flex-row items-baseline justify-between gap-3">
      <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
        {props.label}
      </Text>
      <Text numberOfLines={1} className="text-right text-xs tabular-nums text-foreground">
        {props.value}
      </Text>
    </View>
  );
}

function formatCacheWrite(
  total: number,
  tokens5m: number | null,
  tokens1h: number | null,
  locale: string,
): string {
  const parts: string[] = [];
  if (tokens5m !== null && tokens5m > 0) parts.push(`5m ${formatTokens(tokens5m)}`);
  if (tokens1h !== null && tokens1h > 0) parts.push(`1h ${formatTokens(tokens1h)}`);
  return parts.length > 0
    ? `${total.toLocaleString(locale)} (${parts.join(" · ")})`
    : total.toLocaleString(locale);
}
