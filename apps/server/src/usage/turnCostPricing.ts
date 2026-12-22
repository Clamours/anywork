import type { TurnCostSummary, TurnTokenUsage } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { UsageSpeed } from "@t3tools/provider-core/server/usage";
import { priceUsage, type RateTable } from "./usagePricing.ts";

export interface TurnCostPricingInput {
  readonly usage: TurnTokenUsage;
  readonly model?: string | undefined;
}

export class TurnCostPricer extends Context.Reference<{
  readonly priceTurn: (input: TurnCostPricingInput) => Effect.Effect<TurnTokenUsage>;
}>("t3/usage/TurnCostPricer", {
  defaultValue: () => ({
    priceTurn: ({ usage }) => Effect.succeed(usage),
  }),
}) {}

function toUsageSpeed(speedTier: TurnTokenUsage["speedTier"]): UsageSpeed {
  return speedTier === "fast" || speedTier === "ultrafast" ? speedTier : "standard";
}

function uncachedInputTokens(
  inputTokens: number,
  cachedInputTokens: number,
  cacheCreationTokens: number,
): number {
  return Math.max(0, inputTokens - cachedInputTokens - cacheCreationTokens);
}

/**
 * Estimates USD cost for a turn whose provider did not report native cost, reusing the
 * LiteLLM + user-override rate table from `usagePricing.ts`. Never overwrites native cost.
 */
export function priceTurnTokenUsageWithTable(input: {
  readonly usage: TurnTokenUsage;
  readonly model?: string | undefined;
  readonly table: RateTable;
  readonly overrides?: RateTable;
}): TurnTokenUsage {
  const { usage, table, overrides } = input;
  if (usage.cost !== undefined || usage.usageStatus === "unavailable") {
    return usage;
  }

  const speed = toUsageSpeed(usage.speedTier);

  if (usage.modelBreakdown !== undefined && usage.modelBreakdown.length > 0) {
    let totalUsd = 0;
    let pricedCount = 0;
    let anyProviderReported = false;
    let anyModelPriced = false;
    for (const entry of usage.modelBreakdown) {
      if (entry.costUsd !== undefined && Number.isFinite(entry.costUsd) && entry.costUsd > 0) {
        totalUsd += entry.costUsd;
        pricedCount += 1;
        anyProviderReported = true;
        continue;
      }
      const cached = entry.cachedInputTokens ?? 0;
      const cacheWrite = entry.cacheCreationTokens ?? 0;
      const priced = priceUsage(
        table,
        {
          model: entry.model,
          totals: {
            uncachedInputTokens: uncachedInputTokens(entry.inputTokens, cached, cacheWrite),
            cachedInputTokens: cached,
            cacheCreationTokens: cacheWrite,
            outputTokens: entry.outputTokens,
            reasoningTokens: Math.min(entry.outputTokens, entry.reasoningTokens ?? 0),
          },
          speed,
          reportedCostUsd: null,
        },
        overrides,
      );
      if (priced.costSource === "modelPriced" && priced.costUsd > 0) {
        totalUsd += priced.costUsd;
        pricedCount += 1;
        anyModelPriced = true;
      }
    }
    if (pricedCount === 0 || totalUsd <= 0) return usage;
    const partial =
      usage.usageStatus === "partial" || pricedCount < usage.modelBreakdown.length || undefined;
    const cost: TurnCostSummary = {
      amount: totalUsd,
      currency: "USD",
      source: anyModelPriced || !anyProviderReported ? "model_priced" : "provider_reported",
      ...(partial ? { partial: true } : {}),
    };
    return { ...usage, cost };
  }

  const model = input.model ?? usage.models?.[0];
  if (!model || usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return usage;
  }

  const cached = usage.cachedInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationTokens ?? 0;
  const priced = priceUsage(
    table,
    {
      model,
      totals: {
        uncachedInputTokens: uncachedInputTokens(usage.inputTokens, cached, cacheWrite),
        cachedInputTokens: cached,
        cacheCreationTokens: cacheWrite,
        outputTokens: usage.outputTokens,
        reasoningTokens: Math.min(usage.outputTokens, usage.reasoningTokens ?? 0),
      },
      ...(usage.cacheCreation1hTokens !== undefined
        ? { cacheCreation1hTokens: usage.cacheCreation1hTokens }
        : {}),
      speed,
      reportedCostUsd: null,
    },
    overrides,
  );
  if (priced.costSource !== "modelPriced" || priced.costUsd <= 0) {
    return usage;
  }
  const partial =
    usage.usageStatus === "partial" || usage.hasSubagents || usage.otherUsage !== undefined;
  return {
    ...usage,
    cost: {
      amount: priced.costUsd,
      currency: "USD",
      source: "model_priced",
      ...(partial ? { partial: true } : {}),
    },
  };
}
