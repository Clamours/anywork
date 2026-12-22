import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveLatestContextWindowSnapshot, keptProviderTurns } from "./contextWindow.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  deriveThreadSessionTotals,
  deriveTurnTelemetry,
  deriveTurnTelemetryByRunId,
  estimateTokensFromText,
  formatTelemetryCost,
  formatTelemetryDuration,
  formatTelemetryTps,
} from "./threadTelemetry.ts";

function makeTurn(
  overrides: Partial<OrchestrationV2ProviderTurn> = {},
): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make("turn-1"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    nodeId: NodeId.make("node-1"),
    runAttemptId: RunAttemptId.make("attempt-1"),
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe("2026-12-22T00:00:00.000Z"),
    completedAt: DateTime.makeUnsafe("2026-12-22T00:00:10.000Z"),
    ...overrides,
  };
}

describe("threadTelemetry", () => {
  it("computes decode TPS, cache hit rate (excluding cache write), and reasoning share", () => {
    const summary = deriveTurnTelemetry(
      makeTurn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 100_000,
          cachedInputTokens: 70_000,
          cacheCreationTokens: 10_000,
          outputTokens: 600,
          reasoningTokens: 200,
          hasSubagents: false,
          models: ["claude-sonnet-4-6"],
          cost: { amount: 0.032, currency: "USD", source: "provider_reported" },
        },
        timing: {
          wallDurationMs: 10_000,
          llmDurationMs: 6_500,
          decodeDurationMs: 5_000,
          toolDurationMs: 3_500,
          ttftMs: 1_500,
          stepCount: 2,
          ttftSource: "provider_native",
          decodeSource: "adapter_clock",
        },
      }),
    );

    expect(summary).not.toBeNull();
    expect(summary?.uncachedInputTokens).toBe(20_000);
    // Cache hit rate counts cache reads only (70k / 100k = 0.7), not cache writes.
    expect(summary?.cacheHitRatio).toBeCloseTo(0.7, 6);
    expect(summary?.visibleOutputTokens).toBe(400);
    expect(summary?.reasoningRatio).toBeCloseTo(200 / 600, 6);
    expect(summary?.primaryTps).toEqual({
      value: 120,
      kind: "decode",
      source: "adapter_clock",
    });
    expect(summary?.wallTps).toBeCloseTo(60, 6);
  });

  it("suppresses spurious TPS for tiny bursts or sub-200ms durations and never uses wall time as primaryTps", () => {
    const tiny = deriveTurnTelemetry(
      makeTurn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 1_000,
          outputTokens: 8,
          hasSubagents: false,
        },
        timing: {
          wallDurationMs: 1_200,
          decodeDurationMs: 50,
          ttftMs: 400,
        },
      }),
    );
    expect(tiny?.primaryTps).toBeNull();
    expect(tiny?.wallTps).toBeNull();

    const wallOnly = deriveTurnTelemetry(
      makeTurn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 2_000,
          outputTokens: 500,
          hasSubagents: false,
          toolUses: 3,
        },
        timing: {
          wallDurationMs: 12_000,
        },
      }),
    );
    expect(wallOnly?.primaryTps).toBeNull();
    expect(wallOnly?.wallTps).toBeCloseTo(500 / 12, 4);
  });

  it("drops impossible negative or >24h timings caused by clock skew", () => {
    const skewed = deriveTurnTelemetry(
      makeTurn({
        startedAt: DateTime.makeUnsafe("2026-12-22T01:00:00.000Z"),
        completedAt: DateTime.makeUnsafe("2026-12-22T00:59:00.000Z"),
        timing: {
          wallDurationMs: 999_999_999,
          ttftMs: 1_200,
        },
      }),
    );
    expect(skewed?.wallDurationMs).toBeNull();
    expect(skewed?.ttftMs).toBe(1_200);
  });

  it("filters out rolled-back runs in keptProviderTurns, deriveTurnTelemetryByRunId, and session totals", () => {
    const keptRunId = RunId.make("run-1");
    const rewoundRunId = RunId.make("run-2");
    const keptAttemptId = RunAttemptId.make("attempt-1");
    const rewoundAttemptId = RunAttemptId.make("attempt-2");
    const ptId = ProviderThreadId.make("pt-1");

    const projection = {
      ...v2Projection,
      thread: { ...v2Projection.thread, activeProviderThreadId: ptId },
      runs: [
        { id: keptRunId, status: "completed", activeAttemptId: keptAttemptId },
        { id: rewoundRunId, status: "rolled_back", activeAttemptId: rewoundAttemptId },
      ],
      attempts: [
        { id: keptAttemptId, runId: keptRunId },
        { id: rewoundAttemptId, runId: rewoundRunId },
      ],
      providerTurns: [
        makeTurn({
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: ptId,
          runAttemptId: keptAttemptId,
          ordinal: 1,
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 10_000,
            cachedInputTokens: 6_000,
            outputTokens: 200,
            hasSubagents: false,
            cost: { amount: 0.01, currency: "USD", source: "model_priced" },
          },
          timing: { decodeDurationMs: 2_000, ttftMs: 800 },
        }),
        makeTurn({
          id: ProviderTurnId.make("turn-2"),
          providerThreadId: ptId,
          runAttemptId: rewoundAttemptId,
          ordinal: 2,
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 90_000,
            outputTokens: 900,
            hasSubagents: false,
            cost: { amount: 0.99, currency: "USD", source: "model_priced" },
          },
          timing: { decodeDurationMs: 1_000, ttftMs: 500 },
        }),
      ],
    } as unknown as Parameters<typeof deriveThreadSessionTotals>[0];

    expect(keptProviderTurns(projection)).toHaveLength(1);
    const byRun = deriveTurnTelemetryByRunId(projection);
    expect(byRun.has(keptRunId)).toBe(true);
    expect(byRun.has(rewoundRunId)).toBe(false);

    const totals = deriveThreadSessionTotals(projection);
    expect(totals?.turnCount).toBe(1);
    expect(totals?.totalInputTokens).toBe(10_000);
    expect(totals?.totalOutputTokens).toBe(200);
    expect(totals?.totalCost?.amount).toBeCloseTo(0.01, 6);
    expect(totals?.totalCost?.source).toBe("model_priced");
    expect(totals?.weightedTps?.value).toBeCloseTo(100, 4);
    expect(totals?.medianTtftMs).toBe(800);
  });

  it("supports usagePercentage-only snapshots (Kiro) and preserves merged context fields", () => {
    const snapshot = deriveLatestContextWindowSnapshot([], null, {
      id: ProviderThreadId.make("pt-kiro"),
      updatedAt: DateTime.makeUnsafe("2026-12-22T00:00:00.000Z"),
      contextUsage: {
        usedTokens: 0,
        usagePercentage: 9.4,
        contextBreakdown: {
          source: "provider_estimated",
          entries: [{ category: "mcp_tools", tokens: 5_481, percent: 0.5 }],
          capturedAt: "2026-12-22T00:00:00.000Z",
        },
      },
    });
    expect(snapshot?.usedPercentage).toBeCloseTo(9.4, 4);
    expect(snapshot?.remainingPercentage).toBeCloseTo(90.6, 4);
    expect(snapshot?.contextBreakdown?.entries).toHaveLength(1);
  });

  it("formats estimated vs provider-reported costs, durations, TPS, and text token estimates", () => {
    expect(
      formatTelemetryCost({ amount: 0.03, currency: "USD", source: "model_priced" }, "en-US"),
    ).toBe("~$0.03");
    expect(
      formatTelemetryCost({ amount: 0.03, currency: "USD", source: "provider_reported" }, "en-US"),
    ).toBe("$0.03");
    expect(
      formatTelemetryCost(
        { amount: 0.21, currency: "credits", source: "provider_reported" },
        "en-US",
      ),
    ).toBe("0.21 credits");
    expect(formatTelemetryDuration(450)).toBe("450ms");
    expect(formatTelemetryDuration(2450, "en-US")).toBe("2.5s");
    expect(formatTelemetryDuration(65_000)).toBe("1m 5s");
    expect(formatTelemetryTps(64.24)).toBe("64.2 tok/s");
    expect(formatTelemetryTps(64.24, { estimated: true })).toBe("~64.2 tok/s");
    expect(estimateTokensFromText("Hello world test")).toBeGreaterThan(0);
    expect(estimateTokensFromText("你好世界测试上下文用量")).toBeGreaterThan(5);
  });
});
