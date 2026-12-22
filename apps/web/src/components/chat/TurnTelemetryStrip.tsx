import type { ProviderTurnLiveTelemetry } from "@t3tools/contracts";
import {
  estimateTokensFromText,
  formatTelemetryCost,
  formatTelemetryDuration,
  formatTelemetryTps,
  type TurnTelemetrySummary,
} from "@t3tools/client-runtime/state/thread-telemetry";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useState } from "react";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Separator } from "../ui/separator";

/** Compact inline per-turn metrics sitting inside AssistantMessageMeta, expanding to full details on click. */
export function TurnTelemetryStrip(props: { readonly telemetry: TurnTelemetrySummary }) {
  const { telemetry } = props;
  const gt = useGT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);

  const segments: string[] = [];
  if (telemetry.primaryTps !== null) {
    segments.push(formatTelemetryTps(telemetry.primaryTps.value));
  }
  if (telemetry.ttftMs !== null) {
    segments.push(
      gt("{duration} TTFT", { duration: formatTelemetryDuration(telemetry.ttftMs, locale) }),
    );
  }
  if (telemetry.inputTokens !== null) {
    const inText = formatContextWindowTokens(telemetry.inputTokens);
    segments.push(
      telemetry.cacheHitRatio !== null &&
        telemetry.cachedInputTokens !== null &&
        telemetry.cachedInputTokens > 0
        ? gt("{tokens} in ({percent}% cached)", {
            tokens: inText,
            percent: Math.round(telemetry.cacheHitRatio * 100),
          })
        : gt("{tokens} in", { tokens: inText }),
    );
  }
  if (telemetry.outputTokens !== null) {
    segments.push(
      gt("{tokens} out", { tokens: formatContextWindowTokens(telemetry.outputTokens) }),
    );
  }
  if (telemetry.cost !== null) {
    segments.push(formatTelemetryCost(telemetry.cost, locale));
  }
  if (segments.length === 0 && telemetry.wallDurationMs !== null) {
    segments.push(formatTelemetryDuration(telemetry.wallDurationMs, locale));
  }

  if (segments.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-turn-telemetry-strip="true"
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-xs text-muted-foreground tabular-nums transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
            aria-label={gt("Response usage and timing details")}
          />
        }
      >
        <span className="truncate">{segments.join(" · ")}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" width="sm">
        {open ? <TurnTelemetryDetails telemetry={telemetry} /> : null}
      </PopoverPopup>
    </Popover>
  );
}

function TurnTelemetryDetails(props: { readonly telemetry: TurnTelemetrySummary }) {
  const { telemetry } = props;
  const gt = useGT();
  const locale = useLocale();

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
    <div className="flex flex-col gap-2.5 text-xs tabular-nums">
      {hasTimingSection ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Timing & speed</T>
            </span>
            {telemetry.speedTier && telemetry.speedTier !== "standard" ? (
              <span className="rounded bg-accent px-1.5 py-0.5 text-2xs font-medium text-foreground capitalize">
                {telemetry.speedTier}
              </span>
            ) : null}
          </div>
          {hasTimingWaterfall ? (
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted-foreground/15">
              {ttftShare > 0 ? (
                <span className="h-full bg-warning/80" style={{ width: `${ttftShare}%` }} />
              ) : null}
              {decodeShare > 0 ? (
                <span className="h-full bg-success/80" style={{ width: `${decodeShare}%` }} />
              ) : null}
              {toolShare > 0 ? (
                <span className="h-full bg-info/80" style={{ width: `${toolShare}%` }} />
              ) : null}
            </div>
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
              label={
                telemetry.toolUses !== null && telemetry.toolUses > 0
                  ? gt("Tools ({count})", { count: telemetry.toolUses })
                  : gt("Tool execution")
              }
              value={formatTelemetryDuration(telemetry.toolDurationMs, locale)}
            />
          ) : null}
          {telemetry.wallDurationMs !== null ? (
            <DetailRow
              label={
                telemetry.stepCount !== null && telemetry.stepCount > 1
                  ? gt("Total ({steps} steps)", { steps: telemetry.stepCount })
                  : gt("Total duration")
              }
              value={formatTelemetryDuration(telemetry.wallDurationMs, locale)}
            />
          ) : null}
        </div>
      ) : null}

      {hasTimingSection && hasTokenSection ? <Separator /> : null}

      {hasTokenSection ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Tokens & cost</T>
            </span>
            {telemetry.usageStatus === "partial" ? (
              <span className="text-2xs text-muted-foreground">
                <T>Partial</T>
              </span>
            ) : null}
          </div>
          {telemetry.uncachedInputTokens !== null ? (
            <DetailRow
              label={gt("Input (uncached)")}
              value={telemetry.uncachedInputTokens.toLocaleString(locale)}
            />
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
                input: formatContextWindowTokens(telemetry.otherUsage.inputTokens),
                output: formatContextWindowTokens(telemetry.otherUsage.outputTokens),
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
        </div>
      ) : null}
    </div>
  );
}

function DetailRow(props: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="truncate text-muted-foreground">{props.label}</span>
      <span className="max-w-44 truncate text-right text-foreground/90">{props.value}</span>
    </div>
  );
}

/**
 * Isolated 500ms-throttled streaming rate indicator mounted ONLY for the active streaming message.
 * Uses native live token counters when available, falling back to a char-based `~tok/s` estimate.
 */
export function LiveTurnSpeedBadge(props: {
  readonly text: string;
  readonly liveTelemetry: ProviderTurnLiveTelemetry | null;
}) {
  const [clock, setClock] = useState<{ readonly startedAtMs: number; readonly nowMs: number }>(
    () => {
      const now = Date.now();
      return { startedAtMs: props.liveTelemetry?.streamingStartedAtMs ?? now, nowMs: now };
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 500ms display tick for the single live streaming message
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock((prev) => ({ startedAtMs: prev.startedAtMs, nowMs: now }));
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  const startMs = props.liveTelemetry?.streamingStartedAtMs ?? clock.startedAtMs;
  const elapsedMs = clock.nowMs - startMs;
  if (elapsedMs < 400) return null;

  const nativeTokens =
    props.liveTelemetry?.liveOutputTokens ?? props.liveTelemetry?.liveReasoningTokens;
  if (nativeTokens !== undefined && nativeTokens >= 5) {
    return (
      <span className="text-xs text-muted-foreground tabular-nums">
        {formatTelemetryTps((nativeTokens * 1_000) / elapsedMs)}
      </span>
    );
  }

  const estimatedTokens = estimateTokensFromText(props.text);
  if (estimatedTokens < 8) return null;
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {formatTelemetryTps((estimatedTokens * 1_000) / elapsedMs, { estimated: true })}
    </span>
  );
}
