import {
  estimateTokensFromText,
  formatTelemetryCost,
  formatTelemetryDuration,
  formatTelemetryTps,
  type TurnTelemetrySummary,
} from "@t3tools/client-runtime/state/thread-telemetry";
import type { ProviderTurnLiveTelemetry } from "@t3tools/contracts";
import type { TurnTelemetryDisplayMode } from "@t3tools/contracts/settings";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";

/** Compact per-turn stats pill inside an assistant reply footer; tap opens TurnTelemetrySheet. */
export function MobileTurnTelemetryPill(props: {
  readonly telemetry: TurnTelemetrySummary;
  readonly displayMode: TurnTelemetryDisplayMode;
  readonly onInspect: (telemetry: TurnTelemetrySummary) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { telemetry, displayMode } = props;
  if (displayMode === "off") return null;

  const segments: string[] = [];
  if (telemetry.primaryTps !== null) {
    segments.push(formatTelemetryTps(telemetry.primaryTps.value));
  }
  if (displayMode === "always") {
    if (telemetry.ttftMs !== null) {
      segments.push(formatTelemetryDuration(telemetry.ttftMs, locale));
    }
    if (telemetry.wallDurationMs !== null) {
      segments.push(formatTelemetryDuration(telemetry.wallDurationMs, locale));
    }
    if (telemetry.cost !== null) {
      segments.push(formatTelemetryCost(telemetry.cost, locale));
    }
  } else if (segments.length === 0) {
    if (telemetry.wallDurationMs !== null) {
      segments.push(formatTelemetryDuration(telemetry.wallDurationMs, locale));
    } else if (telemetry.cost !== null) {
      segments.push(formatTelemetryCost(telemetry.cost, locale));
    }
  }

  if (segments.length === 0) return null;

  return (
    <Pressable
      accessibilityLabel={gt("Response usage and timing details")}
      accessibilityRole="button"
      hitSlop={6}
      onPress={() => props.onInspect(telemetry)}
      className="rounded-md px-1 py-0.5 active:bg-subtle"
    >
      <Text
        numberOfLines={1}
        className={cn(
          "font-t3-medium text-xs tabular-nums",
          displayMode === "always" ? "text-foreground-secondary" : "text-foreground-tertiary",
        )}
      >
        {`· ${segments.join(" · ")}`}
      </Text>
    </Pressable>
  );
}

/** Isolated 500ms-throttled live streaming speed badge mounted only on the active streaming reply. */
export function MobileLiveTurnSpeedBadge(props: {
  readonly text: string;
  readonly liveTelemetry: ProviderTurnLiveTelemetry | null;
}) {
  const [clock, setClock] = useState<{ readonly startedAtMs: number; readonly nowMs: number }>(
    () => {
      const now = Date.now();
      return { startedAtMs: props.liveTelemetry?.streamingStartedAtMs ?? now, nowMs: now };
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 500ms display tick for the active streaming reply
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setClock((prev) => ({ startedAtMs: prev.startedAtMs, nowMs: now }));
    }, 500);
    return () => clearInterval(timer);
  }, []);

  const startMs = props.liveTelemetry?.streamingStartedAtMs ?? clock.startedAtMs;
  const elapsedMs = clock.nowMs - startMs;
  if (elapsedMs < 400) return null;

  const nativeTokens =
    props.liveTelemetry?.liveOutputTokens ?? props.liveTelemetry?.liveReasoningTokens;
  if (nativeTokens !== undefined && nativeTokens >= 5) {
    return (
      <Text className="mt-1 font-t3-medium text-xs tabular-nums text-foreground-muted">
        {formatTelemetryTps((nativeTokens * 1_000) / elapsedMs)}
      </Text>
    );
  }

  const estimatedTokens = estimateTokensFromText(props.text);
  if (estimatedTokens < 8) return null;
  return (
    <Text className="mt-1 font-t3-medium text-xs tabular-nums text-foreground-muted">
      {formatTelemetryTps((estimatedTokens * 1_000) / elapsedMs, { estimated: true })}
    </Text>
  );
}

/** Detailed timing waterfall, token breakdown, and cost sheet for one assistant turn. */
export function TurnTelemetrySheet(props: {
  readonly telemetry: TurnTelemetrySummary;
  readonly onClose: () => void;
}) {
  const { telemetry } = props;
  const gt = useGT();
  const locale = useLocale();
  const insets = useSafeAreaInsets();

  const totalTimingMs =
    telemetry.wallDurationMs ??
    (telemetry.ttftMs ?? 0) + (telemetry.decodeDurationMs ?? 0) + (telemetry.toolDurationMs ?? 0);
  const ttftShare =
    totalTimingMs > 0 && telemetry.ttftMs !== null
      ? Math.min(100, (telemetry.ttftMs / totalTimingMs) * 100)
      : 0;
  const decodeShare =
    totalTimingMs > 0 && telemetry.decodeDurationMs !== null
      ? Math.min(100 - ttftShare, (telemetry.decodeDurationMs / totalTimingMs) * 100)
      : 0;
  const toolShare =
    totalTimingMs > 0 && telemetry.toolDurationMs !== null
      ? Math.min(100 - ttftShare - decodeShare, (telemetry.toolDurationMs / totalTimingMs) * 100)
      : 0;
  const hasTimingWaterfall = ttftShare + decodeShare + toolShare > 0;
  const hasTimingSection =
    telemetry.wallDurationMs !== null ||
    telemetry.ttftMs !== null ||
    telemetry.decodeDurationMs !== null ||
    telemetry.llmDurationMs !== null ||
    telemetry.toolDurationMs !== null ||
    telemetry.primaryTps !== null;
  const hasTokenSection =
    telemetry.inputTokens !== null ||
    telemetry.outputTokens !== null ||
    telemetry.otherUsage !== null ||
    telemetry.cost !== null;

  return (
    <Sheet title={gt("Response stats")} onClose={props.onClose}>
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
        {hasTimingSection ? (
          <View className="gap-2 rounded-[20px] border-continuous bg-card p-4">
            <View className="flex-row items-baseline justify-between gap-2">
              <Text className="font-t3-medium text-xs text-foreground-muted">
                <T>Timing & speed</T>
              </Text>
              {telemetry.speedTier && telemetry.speedTier !== "standard" ? (
                <Text className="rounded bg-subtle px-1.5 py-0.5 text-2xs font-t3-medium text-foreground capitalize">
                  {telemetry.speedTier}
                </Text>
              ) : null}
            </View>

            {hasTimingWaterfall ? (
              <View className="h-2 w-full flex-row overflow-hidden rounded-full bg-subtle-strong">
                {ttftShare > 0 ? (
                  <View
                    className="h-full bg-warning-foreground"
                    style={{ width: `${ttftShare}%` }}
                  />
                ) : null}
                {decodeShare > 0 ? (
                  <View className="h-full bg-primary" style={{ width: `${decodeShare}%` }} />
                ) : null}
                {toolShare > 0 ? (
                  <View
                    className="h-full bg-update-foreground"
                    style={{ width: `${toolShare}%` }}
                  />
                ) : null}
              </View>
            ) : null}

            {telemetry.primaryTps !== null ? (
              <DetailRow
                label={
                  telemetry.primaryTps.kind === "decode"
                    ? gt("Generation speed")
                    : gt("LLM throughput")
                }
                value={formatTelemetryTps(telemetry.primaryTps.value)}
              />
            ) : null}
            {telemetry.ttftMs !== null ? (
              <DetailRow
                label={gt("Time to first token")}
                value={formatTelemetryDuration(telemetry.ttftMs, locale)}
              />
            ) : null}
            {telemetry.decodeDurationMs !== null ? (
              <DetailRow
                label={gt("Generation time")}
                value={formatTelemetryDuration(telemetry.decodeDurationMs, locale)}
              />
            ) : telemetry.llmDurationMs !== null ? (
              <DetailRow
                label={gt("LLM time")}
                value={formatTelemetryDuration(telemetry.llmDurationMs, locale)}
              />
            ) : null}
            {telemetry.toolDurationMs !== null && telemetry.toolDurationMs > 0 ? (
              <DetailRow
                label={gt("Tool execution")}
                value={formatTelemetryDuration(telemetry.toolDurationMs, locale)}
              />
            ) : null}
            {telemetry.wallDurationMs !== null ? (
              <DetailRow
                label={gt("Total duration")}
                value={formatTelemetryDuration(telemetry.wallDurationMs, locale)}
              />
            ) : null}
            {telemetry.stepCount !== null && telemetry.stepCount > 1 ? (
              <DetailRow
                label={gt("Model calls")}
                value={telemetry.stepCount.toLocaleString(locale)}
              />
            ) : null}
            {telemetry.toolUses !== null && telemetry.toolUses > 0 ? (
              <DetailRow
                label={gt("Tool calls")}
                value={telemetry.toolUses.toLocaleString(locale)}
              />
            ) : null}
          </View>
        ) : null}

        {hasTokenSection ? (
          <View className="gap-2 rounded-[20px] border-continuous bg-card p-4">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              <T>Tokens & cost</T>
            </Text>
            {telemetry.uncachedInputTokens !== null ? (
              <DetailRow
                label={gt("Input (uncached)")}
                value={telemetry.uncachedInputTokens.toLocaleString(locale)}
              />
            ) : telemetry.inputTokens !== null ? (
              <DetailRow label={gt("Input")} value={telemetry.inputTokens.toLocaleString(locale)} />
            ) : null}
            {telemetry.cachedInputTokens !== null && telemetry.cachedInputTokens > 0 ? (
              <DetailRow
                label={gt("Cache read")}
                value={
                  telemetry.cacheHitRatio !== null
                    ? `${telemetry.cachedInputTokens.toLocaleString(locale)} (${Math.round(telemetry.cacheHitRatio * 100)}%)`
                    : telemetry.cachedInputTokens.toLocaleString(locale)
                }
              />
            ) : null}
            {telemetry.cacheCreationTokens !== null && telemetry.cacheCreationTokens > 0 ? (
              <DetailRow
                label={gt("Cache write")}
                value={telemetry.cacheCreationTokens.toLocaleString(locale)}
              />
            ) : null}
            {telemetry.outputTokens !== null ? (
              <DetailRow
                label={gt("Output")}
                value={
                  telemetry.reasoningTokens !== null && telemetry.reasoningTokens > 0
                    ? gt("{total} ({reasoning} thinking)", {
                        total: telemetry.outputTokens.toLocaleString(locale),
                        reasoning: telemetry.reasoningTokens.toLocaleString(locale),
                      })
                    : telemetry.outputTokens.toLocaleString(locale)
                }
              />
            ) : null}
            {telemetry.otherUsage !== null &&
            (telemetry.otherUsage.inputTokens > 0 || telemetry.otherUsage.outputTokens > 0) ? (
              <DetailRow
                label={gt("Subagents & compaction")}
                value={gt("{input} in · {output} out", {
                  input: formatTokens(telemetry.otherUsage.inputTokens),
                  output: formatTokens(telemetry.otherUsage.outputTokens),
                })}
              />
            ) : null}
            {telemetry.cost !== null ? (
              <DetailRow
                label={telemetry.cost.source === "model_priced" ? gt("Est. cost") : gt("Cost")}
                value={formatTelemetryCost(telemetry.cost, locale)}
              />
            ) : null}
            {telemetry.models.length > 0 ? (
              <DetailRow label={gt("Model")} value={telemetry.models.join(", ")} />
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function DetailRow(props: { readonly label: string; readonly value: string }) {
  return (
    <View className="flex-row items-baseline justify-between gap-3">
      <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
        {props.label}
      </Text>
      <Text
        numberOfLines={1}
        className="max-w-[60%] text-right text-xs tabular-nums text-foreground"
      >
        {props.value}
      </Text>
    </View>
  );
}
