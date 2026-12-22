import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownEntry,
  EnvironmentId,
  OrchestrationV2GetContextBreakdownResult,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  formatTelemetryCost,
  formatTelemetryDuration,
  formatTelemetryTps,
  type ThreadSessionTotals,
} from "@t3tools/client-runtime/state/thread-telemetry";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, Minimize2Icon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Separator } from "../ui/separator";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";

const BREAKDOWN_CATEGORY_LABELS: Record<ContextBreakdownCategory, string> = {
  system_prompt: msg("System prompt"),
  system_tools: msg("Built-in tools"),
  mcp_tools: msg("MCP tools"),
  skills: msg("Skills"),
  memory: msg("Memory"),
  context_files: msg("Context files"),
  agents: msg("Agents"),
  user_messages: msg("Your prompts"),
  assistant_messages: msg("Assistant replies"),
  tool_calls: msg("Tool calls"),
  tool_results: msg("Tool results"),
  attachments: msg("Attachments"),
  autocompact_buffer: msg("Auto-compact buffer"),
  other: msg("Other"),
};

const BREAKDOWN_SEGMENT_TONES: Record<ContextBreakdownCategory, string> = {
  system_prompt: "bg-foreground/75",
  system_tools: "bg-foreground/55",
  mcp_tools: "bg-warning/80",
  skills: "bg-info/80",
  memory: "bg-primary/75",
  context_files: "bg-success/80",
  agents: "bg-primary/55",
  user_messages: "bg-info/60",
  assistant_messages: "bg-success/60",
  tool_calls: "bg-warning/60",
  tool_results: "bg-destructive/65",
  attachments: "bg-foreground/40",
  autocompact_buffer: "bg-muted-foreground/30",
  other: "bg-muted-foreground/50",
};

function ringTone(usage: ContextWindowSnapshot): "error" | "warning" | null {
  if (usage.pressure === "blocked") return "error";
  if (usage.pressure === "warning") return "warning";
  if (usage.usedPercentage === null) return null;
  if (usage.usedPercentage >= 90) return "error";
  if (usage.usedPercentage >= 80) return "warning";
  return null;
}

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Minimal circular context-fill indicator sitting beside the composer model picker. */
export function ComposerContextRing(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly providerThreadId: ProviderThreadId | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly sessionTotals: ThreadSessionTotals | null;
  readonly size: ComposerControlSize;
  readonly canCompact?: boolean;
  readonly onCompactContext?: () => void;
}) {
  const { contextWindow } = props;
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const locale = useLocale();
  const composerFloatingLayerProps = useComposerMenuProps();

  if (contextWindow === null) return null;

  const tone = ringTone(contextWindow);
  const percentage =
    contextWindow.usedPercentage !== null
      ? Math.max(0, Math.min(100, contextWindow.usedPercentage))
      : null;
  const roundedPercent = percentage !== null ? Math.round(percentage) : null;
  const fillFraction =
    percentage !== null ? Math.max(percentage > 0 ? 0.04 : 0, percentage / 100) : 0.25;
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - fillFraction);

  const usedFormatted = formatContextWindowTokens(contextWindow.usedTokens);
  const maxFormatted =
    contextWindow.maxTokens !== null && contextWindow.maxTokens > 0
      ? formatContextWindowTokens(contextWindow.maxTokens)
      : null;

  const ariaLabel =
    roundedPercent !== null && maxFormatted !== null
      ? gt("Context window: {percent}% used ({used} of {max})", {
          percent: roundedPercent,
          used: usedFormatted,
          max: maxFormatted,
        })
      : roundedPercent !== null
        ? gt("Context window: {percent}% used", { percent: roundedPercent })
        : gt("Context window: {used} tokens used", { used: usedFormatted });

  const strokeClass =
    tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : "text-foreground/75";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  size={props.size}
                  aria-label={ariaLabel}
                  data-composer-context-ring="true"
                  className="px-1.5 data-popup-open:bg-accent data-popup-open:text-foreground"
                />
              }
            />
          }
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
            viewBox="0 0 16 16"
            className="shrink-0 -rotate-90"
          >
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              className="text-muted-foreground/28"
            />
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={
                percentage === null
                  ? `${RING_CIRCUMFERENCE * 0.25} ${RING_CIRCUMFERENCE}`
                  : RING_CIRCUMFERENCE
              }
              strokeDashoffset={percentage === null ? 0 : strokeDashoffset}
              className={cn("transition-[stroke-dashoffset] duration-200", strokeClass)}
            />
          </svg>
        </TooltipTrigger>
        <TooltipPopup side="top">
          <div className="flex flex-col gap-0.5 tabular-nums">
            <span className="text-foreground">
              {roundedPercent !== null
                ? gt("Context: {used}% used", { used: roundedPercent })
                : gt("Context: {usedTokens} tokens used", { usedTokens: usedFormatted })}
            </span>
            {maxFormatted !== null ? (
              <span className="text-muted-foreground">
                {gt("{used} of {max} tokens", {
                  used: contextWindow.usedTokens.toLocaleString(locale),
                  max: contextWindow.maxTokens!.toLocaleString(locale),
                })}
              </span>
            ) : null}
            <span className="text-muted-foreground">
              <T>Click for breakdown & speed</T>
            </span>
          </div>
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup side="top" align="end" width="md" {...composerFloatingLayerProps}>
        {open ? (
          <ContextInspectorContent
            environmentId={props.environmentId}
            threadId={props.threadId}
            providerThreadId={props.providerThreadId}
            usage={contextWindow}
            sessionTotals={props.sessionTotals}
            canCompact={props.canCompact === true}
            onCompactContext={() => {
              setOpen(false);
              props.onCompactContext?.();
            }}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

function ContextInspectorContent(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly providerThreadId: ProviderThreadId | null;
  readonly usage: ContextWindowSnapshot;
  readonly sessionTotals: ThreadSessionTotals | null;
  readonly canCompact: boolean;
  readonly onCompactContext: () => void;
}) {
  const { usage, sessionTotals } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00Z`);

  const maxTokens = usage.maxTokens !== null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const percentage =
    usage.usedPercentage !== null ? Math.max(0, Math.min(100, usage.usedPercentage)) : null;
  const roundedPercent = percentage !== null ? Math.round(percentage) : null;
  const tone = ringTone(usage);
  const threshold = usage.autoCompactThreshold;
  const thresholdPercent =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;

  const cachedShareOfWindow =
    maxTokens !== null && usage.cachedInputTokens !== null && usage.cachedInputTokens > 0
      ? Math.min(percentage ?? 100, (usage.cachedInputTokens / maxTokens) * 100)
      : null;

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
    <div className="flex flex-col gap-3 text-xs tabular-nums">
      {/* Header & fill bar */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-foreground">
            <T>Context window</T>
          </span>
          <span
            className={cn(
              "font-medium",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : "text-foreground",
            )}
          >
            {roundedPercent !== null
              ? `${roundedPercent}%`
              : formatContextWindowTokens(usage.usedTokens)}
          </span>
        </div>

        {percentage !== null ? (
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted-foreground/20">
            <div
              className={cn(
                "absolute inset-y-0 left-0 rounded-full",
                tone === "error"
                  ? "bg-error"
                  : tone === "warning"
                    ? "bg-warning"
                    : "bg-foreground/75",
              )}
              style={{ width: `max(${percentage}%, ${percentage > 0 ? 4 : 0}px)` }}
            />
            {cachedShareOfWindow !== null && tone === null ? (
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-muted-foreground/55"
                style={{ width: `${cachedShareOfWindow}%` }}
              />
            ) : null}
            {thresholdPercent !== null ? (
              <span
                aria-hidden="true"
                className="absolute inset-y-0 w-px bg-foreground/80"
                style={{ left: `clamp(1px, ${thresholdPercent}%, calc(100% - 1px))` }}
              />
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-muted-foreground">
          <span>
            {maxTokens !== null
              ? gt("{used} / {max} tokens", {
                  used: usage.usedTokens.toLocaleString(locale),
                  max: maxTokens.toLocaleString(locale),
                })
              : usage.usedTokens > 0
                ? gt("{used} tokens", { used: usage.usedTokens.toLocaleString(locale) })
                : gt("{percent}% of window", { percent: roundedPercent ?? 0 })}
          </span>
          {usage.remainingTokens !== null ? (
            <span>
              {gt("{remaining} left", {
                remaining: formatContextWindowTokens(usage.remainingTokens),
              })}
            </span>
          ) : null}
        </div>

        {threshold !== null && threshold > 0 ? (
          <span className="text-muted-foreground">
            {formatContextWindowCompactionMessage(threshold, m)}
          </span>
        ) : null}
        {cacheRemainingMs !== null ? (
          <span className="text-muted-foreground">
            {gt("Prompt cache warm for ~{duration}", {
              duration: formatDuration(cacheRemainingMs, m),
            })}
          </span>
        ) : null}
        {usage.pressure === "warning" || usage.pressure === "blocked" ? (
          <span
            className={
              usage.pressure === "blocked" ? "text-error-foreground" : "text-warning-foreground"
            }
          >
            {usage.pressure === "blocked"
              ? gt("Context limit reached. Compact or start a new thread.")
              : gt("Approaching context limit")}
          </span>
        ) : null}
      </div>

      {/* Last request token breakdown */}
      {hasLastRequestTokens ? (
        <>
          <Separator />
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Last request</T>
            </span>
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
                value={formatCacheWriteValue(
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
          </div>
        </>
      ) : null}

      {/* On-demand context composition breakdown */}
      {props.threadId !== null ? (
        <ContextBreakdownSection
          environmentId={props.environmentId}
          threadId={props.threadId}
          providerThreadId={props.providerThreadId}
          fallbackBreakdown={usage.contextBreakdown}
        />
      ) : null}

      {/* Session totals & speed */}
      {sessionTotals !== null ? (
        <>
          <Separator />
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Session totals</T>
            </span>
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
                  input: formatContextWindowTokens(sessionTotals.totalInputTokens),
                  output: formatContextWindowTokens(sessionTotals.totalOutputTokens),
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
                  input: formatContextWindowTokens(sessionTotals.totalOtherInputTokens),
                  output: formatContextWindowTokens(sessionTotals.totalOtherOutputTokens),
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
          </div>
        </>
      ) : null}

      {props.canCompact ? (
        <>
          <Separator />
          <div className="flex justify-end">
            <Button size="xs" variant="outline" onClick={props.onCompactContext}>
              <Minimize2Icon className="size-3" />
              <T>Compact context</T>
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function ContextBreakdownSection(props: {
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
    <>
      <Separator />
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>Context composition</T>
          </span>
          {query.data?.supported ? (
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={query.isPending}
              onClick={query.refresh}
              aria-label={gt("Refresh context breakdown")}
            >
              <RefreshCwIcon className={cn("size-3", query.isPending && "animate-spin")} />
            </Button>
          ) : null}
        </div>

        {query.isPending && breakdown === null ? (
          <div className="flex items-center gap-1.5 py-1 text-muted-foreground">
            <Spinner className="size-3" />
            <span>
              <T>Inspecting context…</T>
            </span>
          </div>
        ) : breakdown === null ? (
          <span className="text-muted-foreground">
            {query.data?.reason === "session_inactive"
              ? gt("Send a message to inspect live context breakdown.")
              : gt("Breakdown unavailable for this session.")}
          </span>
        ) : (
          <>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted-foreground/15">
              {entries.map((entry) => {
                const share =
                  entry.percent !== undefined
                    ? Math.max(0, Math.min(100, entry.percent))
                    : totalForShare > 0 && entry.tokens !== undefined
                      ? (entry.tokens / totalForShare) * 100
                      : 0;
                if (share <= 0) return null;
                return (
                  <span
                    key={`${entry.category}:${entry.label ?? ""}`}
                    className={cn("h-full", BREAKDOWN_SEGMENT_TONES[entry.category])}
                    style={{ width: `${share}%` }}
                  />
                );
              })}
            </div>
            <div className="flex flex-col gap-0.5">
              {entries.map((entry) => {
                const key = `${entry.category}:${entry.label ?? ""}`;
                const hasItems = (entry.items?.length ?? 0) > 0;
                const expanded = expandedCategory === key;
                const label = entry.label ?? m(BREAKDOWN_CATEGORY_LABELS[entry.category]);
                return (
                  <BreakdownRow
                    key={key}
                    entry={entry}
                    label={label}
                    locale={locale}
                    hasItems={hasItems}
                    expanded={expanded}
                    onToggle={() => setExpandedCategory(expanded ? null : key)}
                  />
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function BreakdownRow(props: {
  readonly entry: ContextBreakdownEntry;
  readonly label: string;
  readonly locale: string;
  readonly hasItems: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const { entry, label, locale, hasItems, expanded, onToggle } = props;
  const valueParts: string[] = [];
  if (entry.tokens !== undefined) valueParts.push(formatContextWindowTokens(entry.tokens));
  if (entry.percent !== undefined) {
    valueParts.push(`${entry.percent < 1 ? entry.percent.toFixed(1) : Math.round(entry.percent)}%`);
  }
  const value = valueParts.join(" · ");

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 py-0.5">
        {hasItems ? (
          <button
            type="button"
            onClick={onToggle}
            className="flex min-w-0 items-center gap-1.5 text-left text-muted-foreground hover:text-foreground"
          >
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                BREAKDOWN_SEGMENT_TONES[entry.category],
              )}
            />
            {expanded ? (
              <ChevronDownIcon className="size-3 shrink-0" />
            ) : (
              <ChevronRightIcon className="size-3 shrink-0" />
            )}
            <span className="truncate">{label}</span>
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                BREAKDOWN_SEGMENT_TONES[entry.category],
              )}
            />
            <span className="truncate">{label}</span>
          </span>
        )}
        <span className="shrink-0 text-foreground/85">{value}</span>
      </div>
      {hasItems && expanded ? (
        <div className="mb-1 ml-4 flex flex-col gap-0.5 border-l border-border/60 pl-2 text-2xs">
          {entry.items!.map((item) => (
            <div
              key={`${item.name}:${item.source ?? ""}`}
              className="flex items-center justify-between gap-2"
            >
              <span className="truncate text-muted-foreground">{item.name}</span>
              <span className="shrink-0 text-foreground/75">
                {item.tokens !== undefined
                  ? item.tokens.toLocaleString(locale)
                  : item.percent !== undefined
                    ? `${item.percent.toFixed(1)}%`
                    : ""}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MetricRow(props: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="truncate text-muted-foreground">{props.label}</span>
      <span className="shrink-0 text-foreground/90">{props.value}</span>
    </div>
  );
}

function formatCacheWriteValue(
  total: number,
  fiveMin: number | null,
  oneHour: number | null,
  locale: string,
): string {
  const base = total.toLocaleString(locale);
  const parts: string[] = [];
  if (fiveMin !== null && fiveMin > 0) parts.push(`5m: ${formatContextWindowTokens(fiveMin)}`);
  if (oneHour !== null && oneHour > 0) parts.push(`1h: ${formatContextWindowTokens(oneHour)}`);
  return parts.length > 0 ? `${base} (${parts.join(", ")})` : base;
}
