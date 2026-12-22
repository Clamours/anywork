import type {
  InferenceSpeedTier,
  OrchestrationV2ProviderTurn,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  TimingMetricSource,
  TurnCostSummary,
  TurnModelUsageEntry,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { keptProviderTurns } from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";

/** Suppress spurious TPS spikes on tiny burst responses. */
const MIN_TPS_OUTPUT_TOKENS = 20;
const MIN_TPS_DURATION_MS = 200;
/** Guard against clock skew producing absurdly large elapsed durations. */
const MAX_SANE_DURATION_MS = 24 * 60 * 60 * 1_000;

export interface PrimaryTpsReading {
  readonly value: number;
  readonly kind: "decode" | "llm";
  readonly source: TimingMetricSource;
}

export interface TurnTelemetrySummary {
  readonly turnId: ProviderTurnId;
  readonly runId: RunId | null;
  readonly status: OrchestrationV2ProviderTurn["status"];
  readonly usageStatus: "complete" | "partial" | "unavailable";
  readonly inputTokens: number | null;
  readonly uncachedInputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly cacheCreation5mTokens: number | null;
  readonly cacheCreation1hTokens: number | null;
  readonly cacheHitRatio: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly visibleOutputTokens: number | null;
  readonly reasoningRatio: number | null;
  readonly otherUsage: { readonly inputTokens: number; readonly outputTokens: number } | null;
  readonly models: ReadonlyArray<string>;
  readonly modelBreakdown: ReadonlyArray<TurnModelUsageEntry>;
  readonly speedTier: InferenceSpeedTier | null;
  readonly cost: TurnCostSummary | null;
  readonly wallDurationMs: number | null;
  readonly llmDurationMs: number | null;
  readonly decodeDurationMs: number | null;
  readonly toolDurationMs: number | null;
  readonly ttftMs: number | null;
  readonly lastStepTtftMs: number | null;
  readonly stepCount: number | null;
  readonly toolUses: number | null;
  readonly primaryTps: PrimaryTpsReading | null;
  readonly wallTps: number | null;
  readonly localCommand: boolean;
  readonly hasSubagents: boolean;
}

export interface ThreadSessionTotals {
  readonly turnCount: number;
  readonly totalInputTokens: number;
  readonly totalUncachedInputTokens: number;
  readonly totalCachedInputTokens: number;
  readonly totalCacheCreationTokens: number;
  readonly totalOutputTokens: number;
  readonly totalReasoningTokens: number;
  readonly totalOtherInputTokens: number;
  readonly totalOtherOutputTokens: number;
  readonly overallCacheHitRatio: number | null;
  readonly totalCost: TurnCostSummary | null;
  readonly weightedTps: PrimaryTpsReading | null;
  readonly latestTtftMs: number | null;
  readonly medianTtftMs: number | null;
}

function saneDuration(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_SANE_DURATION_MS) return null;
  return Math.round(value);
}

function finiteNonNegative(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function computeTps(outputTokens: number | null, durationMs: number | null): number | null {
  if (
    outputTokens === null ||
    durationMs === null ||
    outputTokens < MIN_TPS_OUTPUT_TOKENS ||
    durationMs < MIN_TPS_DURATION_MS
  ) {
    return null;
  }
  return (outputTokens * 1_000) / durationMs;
}

function fallbackWallDurationMs(
  turn: Pick<OrchestrationV2ProviderTurn, "startedAt" | "completedAt">,
): number | null {
  if (turn.startedAt === null || turn.completedAt === null) return null;
  const elapsed = DateTime.toEpochMillis(turn.completedAt) - DateTime.toEpochMillis(turn.startedAt);
  return saneDuration(elapsed);
}

/**
 * Derives display-ready per-turn token, cost, timing, and throughput metrics from a provider turn.
 * Pure function shared across Web, Desktop, and Mobile.
 */
export function deriveTurnTelemetry(
  turn: OrchestrationV2ProviderTurn,
  runId: RunId | null = null,
): TurnTelemetrySummary | null {
  const usage = turn.turnTokenUsage;
  const timing = turn.timing;
  const fallbackWall = fallbackWallDurationMs(turn);
  const wallDurationMs = saneDuration(timing?.wallDurationMs) ?? fallbackWall;
  const llmDurationMs = saneDuration(timing?.llmDurationMs);
  const decodeDurationMs = saneDuration(timing?.decodeDurationMs);
  const toolDurationMs = saneDuration(timing?.toolDurationMs);
  const ttftMs = saneDuration(timing?.ttftMs);
  const lastStepTtftMs = saneDuration(timing?.lastStepTtftMs);
  const stepCount = finiteNonNegative(timing?.stepCount);

  const inputTokens = finiteNonNegative(usage?.inputTokens);
  const cachedInputTokens = finiteNonNegative(usage?.cachedInputTokens);
  const cacheCreationTokens = finiteNonNegative(usage?.cacheCreationTokens);
  const cacheCreation5mTokens = finiteNonNegative(usage?.cacheCreation5mTokens);
  const cacheCreation1hTokens = finiteNonNegative(usage?.cacheCreation1hTokens);
  const outputTokens = finiteNonNegative(usage?.outputTokens);
  const reasoningTokens = finiteNonNegative(usage?.reasoningTokens);

  const hasAnySignal =
    inputTokens !== null ||
    outputTokens !== null ||
    usage?.cost !== undefined ||
    wallDurationMs !== null ||
    ttftMs !== null ||
    decodeDurationMs !== null ||
    llmDurationMs !== null;

  if (!hasAnySignal) return null;

  const uncachedInputTokens =
    inputTokens === null
      ? null
      : Math.max(0, inputTokens - (cachedInputTokens ?? 0) - (cacheCreationTokens ?? 0));
  const cacheHitRatio =
    inputTokens !== null && inputTokens > 0 && cachedInputTokens !== null
      ? Math.max(0, Math.min(1, cachedInputTokens / inputTokens))
      : null;
  const visibleOutputTokens =
    outputTokens === null ? null : Math.max(0, outputTokens - (reasoningTokens ?? 0));
  const reasoningRatio =
    outputTokens !== null && outputTokens > 0 && reasoningTokens !== null
      ? Math.max(0, Math.min(1, reasoningTokens / outputTokens))
      : null;

  const decodeTps = computeTps(outputTokens, decodeDurationMs);
  const llmTps = computeTps(outputTokens, llmDurationMs);
  const primaryTps: PrimaryTpsReading | null =
    decodeTps !== null
      ? {
          value: decodeTps,
          kind: "decode",
          source: timing?.decodeSource ?? "adapter_clock",
        }
      : llmTps !== null
        ? {
            value: llmTps,
            kind: "llm",
            source: timing?.decodeSource ?? "provider_native",
          }
        : null;

  const wallTps = computeTps(outputTokens, wallDurationMs);
  const models =
    usage?.models && usage.models.length > 0
      ? usage.models
      : turn.model !== undefined
        ? [turn.model]
        : [];

  return {
    turnId: turn.id,
    runId,
    status: turn.status,
    usageStatus: usage?.usageStatus ?? "unavailable",
    inputTokens,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    cacheCreation5mTokens,
    cacheCreation1hTokens,
    cacheHitRatio,
    outputTokens,
    reasoningTokens,
    visibleOutputTokens,
    reasoningRatio,
    otherUsage: usage?.otherUsage ?? null,
    models,
    modelBreakdown: usage?.modelBreakdown ?? [],
    speedTier: usage?.speedTier ?? null,
    cost: usage?.cost ?? null,
    wallDurationMs,
    llmDurationMs,
    decodeDurationMs,
    toolDurationMs,
    ttftMs,
    lastStepTtftMs,
    stepCount,
    toolUses: finiteNonNegative(usage?.toolUses),
    primaryTps,
    wallTps,
    localCommand: usage?.localCommand === true,
    hasSubagents: usage?.hasSubagents === true,
  };
}

/**
 * Maps each kept run to the telemetry of its latest provider turn on its active attempt.
 */
export function deriveTurnTelemetryByRunId(
  projection: Pick<ThreadStructure, "runs" | "attempts" | "providerTurns">,
): ReadonlyMap<RunId, TurnTelemetrySummary> {
  const attemptToRun = new Map<string, RunId>();
  const activeAttemptIds = new Set<string>();
  for (const run of projection.runs) {
    if (run.status === "rolled_back") continue;
    if (run.activeAttemptId !== null) activeAttemptIds.add(run.activeAttemptId);
  }
  for (const attempt of projection.attempts) {
    attemptToRun.set(attempt.id, attempt.runId);
  }

  const latestTurnByRun = new Map<RunId, OrchestrationV2ProviderTurn>();
  for (const turn of keptProviderTurns(projection)) {
    if (turn.runAttemptId === null) continue;
    const runId = attemptToRun.get(turn.runAttemptId);
    if (runId === undefined) continue;
    // Prefer turns from the run's active attempt; fall back when activeAttemptId is unset.
    if (activeAttemptIds.size > 0 && !activeAttemptIds.has(turn.runAttemptId)) {
      if (latestTurnByRun.has(runId)) continue;
    }
    const previous = latestTurnByRun.get(runId);
    if (previous === undefined || turn.ordinal >= previous.ordinal) {
      latestTurnByRun.set(runId, turn);
    }
  }

  const result = new Map<RunId, TurnTelemetrySummary>();
  for (const [runId, turn] of latestTurnByRun) {
    const summary = deriveTurnTelemetry(turn, runId);
    if (summary !== null) result.set(runId, summary);
  }
  return result;
}

/**
 * Aggregates cumulative token, cost, TTFT, and weighted throughput across the active provider thread.
 */
export function deriveThreadSessionTotals(
  projection: Pick<ThreadStructure, "thread" | "runs" | "attempts" | "providerTurns">,
  providerThreadId?: ProviderThreadId | null,
): ThreadSessionTotals | null {
  const targetProviderThreadId =
    providerThreadId === undefined ? projection.thread.activeProviderThreadId : providerThreadId;
  const turns = keptProviderTurns(projection).filter(
    (turn) => targetProviderThreadId === null || turn.providerThreadId === targetProviderThreadId,
  );
  if (turns.length === 0) return null;

  let turnCount = 0;
  let totalInputTokens = 0;
  let totalUncachedInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalCacheCreationTokens = 0;
  let totalOutputTokens = 0;
  let totalReasoningTokens = 0;
  let totalOtherInputTokens = 0;
  let totalOtherOutputTokens = 0;

  let costCurrency: string | null = null;
  let costAmount = 0;
  let costMixedCurrency = false;
  let costAnyEstimated = false;
  let costAnyPartial = false;
  let costCount = 0;

  let weightedDecodeTokens = 0;
  let weightedDecodeMs = 0;
  let weightedDecodeNative = true;
  let weightedLlmTokens = 0;
  let weightedLlmMs = 0;
  let weightedLlmNative = true;

  const ttftSamples: number[] = [];
  let latestTtftMs: number | null = null;

  for (const turn of turns) {
    const summary = deriveTurnTelemetry(turn);
    if (summary === null) continue;
    turnCount += 1;

    if (summary.inputTokens !== null) totalInputTokens += summary.inputTokens;
    if (summary.uncachedInputTokens !== null)
      totalUncachedInputTokens += summary.uncachedInputTokens;
    if (summary.cachedInputTokens !== null) totalCachedInputTokens += summary.cachedInputTokens;
    if (summary.cacheCreationTokens !== null)
      totalCacheCreationTokens += summary.cacheCreationTokens;
    if (summary.outputTokens !== null) totalOutputTokens += summary.outputTokens;
    if (summary.reasoningTokens !== null) totalReasoningTokens += summary.reasoningTokens;
    if (summary.otherUsage !== null) {
      totalOtherInputTokens += summary.otherUsage.inputTokens;
      totalOtherOutputTokens += summary.otherUsage.outputTokens;
    }

    if (summary.cost !== null) {
      if (costCurrency === null) {
        costCurrency = summary.cost.currency;
      } else if (costCurrency !== summary.cost.currency) {
        costMixedCurrency = true;
      }
      if (!costMixedCurrency) {
        costAmount += summary.cost.amount;
        costCount += 1;
        if (summary.cost.source === "model_priced") costAnyEstimated = true;
        if (summary.cost.partial === true) costAnyPartial = true;
      }
    }

    if (
      summary.outputTokens !== null &&
      summary.outputTokens >= MIN_TPS_OUTPUT_TOKENS &&
      summary.decodeDurationMs !== null &&
      summary.decodeDurationMs >= MIN_TPS_DURATION_MS
    ) {
      weightedDecodeTokens += summary.outputTokens;
      weightedDecodeMs += summary.decodeDurationMs;
      if (summary.primaryTps?.source !== "provider_native") weightedDecodeNative = false;
    } else if (
      summary.outputTokens !== null &&
      summary.outputTokens >= MIN_TPS_OUTPUT_TOKENS &&
      summary.llmDurationMs !== null &&
      summary.llmDurationMs >= MIN_TPS_DURATION_MS
    ) {
      weightedLlmTokens += summary.outputTokens;
      weightedLlmMs += summary.llmDurationMs;
      if (summary.primaryTps?.source !== "provider_native") weightedLlmNative = false;
    }

    if (summary.ttftMs !== null) {
      ttftSamples.push(summary.ttftMs);
      latestTtftMs = summary.ttftMs;
    }
  }

  if (turnCount === 0) return null;

  const overallCacheHitRatio =
    totalInputTokens > 0
      ? Math.max(0, Math.min(1, totalCachedInputTokens / totalInputTokens))
      : null;

  const totalCost: TurnCostSummary | null =
    costCurrency !== null && costCount > 0 && !costMixedCurrency
      ? {
          amount: costAmount,
          currency: costCurrency,
          source: costAnyEstimated ? "model_priced" : "provider_reported",
          ...(costAnyPartial || costCount < turnCount ? { partial: true } : {}),
        }
      : null;

  const weightedTps: PrimaryTpsReading | null =
    weightedDecodeMs > 0
      ? {
          value: (weightedDecodeTokens * 1_000) / weightedDecodeMs,
          kind: "decode",
          source: weightedDecodeNative ? "provider_native" : "adapter_clock",
        }
      : weightedLlmMs > 0
        ? {
            value: (weightedLlmTokens * 1_000) / weightedLlmMs,
            kind: "llm",
            source: weightedLlmNative ? "provider_native" : "adapter_clock",
          }
        : null;

  let medianTtftMs: number | null = null;
  if (ttftSamples.length > 0) {
    // Hermes-safe sort (avoid Array#toSorted).
    const sorted = [...ttftSamples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    medianTtftMs =
      sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  }

  return {
    turnCount,
    totalInputTokens,
    totalUncachedInputTokens,
    totalCachedInputTokens,
    totalCacheCreationTokens,
    totalOutputTokens,
    totalReasoningTokens,
    totalOtherInputTokens,
    totalOtherOutputTokens,
    overallCacheHitRatio,
    totalCost,
    weightedTps,
    latestTtftMs,
    medianTtftMs,
  };
}

/** Lightweight Hermes-safe token estimator for live streaming text deltas when providers lack live counters. */
export function estimateTokensFromText(text: string): number {
  if (text.length === 0) return 0;
  let cjkChars = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff)
    ) {
      cjkChars += 1;
    }
  }
  const otherChars = text.length - cjkChars;
  return Math.max(1, Math.round(cjkChars * 0.7 + otherChars * 0.25));
}

export function formatTelemetryDuration(durationMs: number, locale?: string): string {
  const safe = Math.max(0, Math.round(durationMs));
  if (safe < 1_000) return `${safe}ms`;
  if (safe < 60_000) {
    const seconds = safe / 1_000;
    const formatted =
      locale !== undefined
        ? new Intl.NumberFormat(locale, {
            minimumFractionDigits: seconds < 10 ? 1 : 0,
            maximumFractionDigits: 1,
          }).format(seconds)
        : seconds.toFixed(1).replace(/\.0$/, "");
    return `${formatted}s`;
  }
  const minutes = Math.floor(safe / 60_000);
  const remainderSeconds = Math.round((safe % 60_000) / 1_000);
  return remainderSeconds > 0 ? `${minutes}m ${remainderSeconds}s` : `${minutes}m`;
}

export function formatTelemetryTps(
  value: number,
  options?: { readonly estimated?: boolean },
): string {
  const rounded =
    value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, "");
  return `${options?.estimated === true ? "~" : ""}${rounded} tok/s`;
}

export function formatTelemetryCost(cost: TurnCostSummary, locale?: string): string {
  const prefix = cost.source === "model_priced" ? "~" : "";
  const currency = cost.currency.trim();
  if (currency.toUpperCase() === "USD" || currency === "$") {
    const amount = Math.max(0, cost.amount);
    const maxFractionDigits = amount < 0.01 ? 4 : amount < 1 ? 3 : 2;
    const minFractionDigits = amount < 0.01 ? 4 : 2;
    const formatted = new Intl.NumberFormat(locale ?? "en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: minFractionDigits,
      maximumFractionDigits: maxFractionDigits,
    }).format(amount);
    return `${prefix}${formatted}`;
  }
  const formatted = new Intl.NumberFormat(locale ?? "en-US", {
    maximumFractionDigits: 2,
  }).format(Math.max(0, cost.amount));
  return `${prefix}${formatted} ${currency}`;
}
