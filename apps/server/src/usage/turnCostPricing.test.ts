import type { TurnTokenUsage } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { priceTurnTokenUsageWithTable } from "./turnCostPricing.ts";
import { createOverrideRateTable, parseRateTable } from "./usagePricing.ts";

const TABLE = parseRateTable({
  "openai/gpt-5.4": {
    input_cost_per_token: 2.5 / 1_000_000,
    output_cost_per_token: 15 / 1_000_000,
    cache_read_input_token_cost: 0.25 / 1_000_000,
    cache_creation_input_token_cost: 2.5 / 1_000_000,
  },
  "anthropic/claude-sonnet-4-6": {
    input_cost_per_token: 3 / 1_000_000,
    output_cost_per_token: 15 / 1_000_000,
    cache_read_input_token_cost: 0.3 / 1_000_000,
    cache_creation_input_token_cost: 3.75 / 1_000_000,
    cache_creation_input_token_cost_above_1hr: 6 / 1_000_000,
  },
});

describe("priceTurnTokenUsageWithTable", () => {
  it("prices a complete turn without native cost using the model rate table", () => {
    const usage: TurnTokenUsage = {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 100_000,
      cachedInputTokens: 80_000,
      outputTokens: 2_000,
      reasoningTokens: 500,
      hasSubagents: false,
      models: ["gpt-5.4"],
    };

    const priced = priceTurnTokenUsageWithTable({ usage, table: TABLE });
    // uncached 20k * 2.5/1M = 0.05; cached 80k * 0.25/1M = 0.02; output 2k * 15/1M = 0.03 -> 0.10
    expect(priced.cost?.currency).toBe("USD");
    expect(priced.cost?.source).toBe("model_priced");
    expect(priced.cost?.partial).toBeUndefined();
    expect(priced.cost?.amount).toBeCloseTo(0.1, 6);
  });

  it("preserves provider-reported cost without overwriting it", () => {
    const usage: TurnTokenUsage = {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 100_000,
      outputTokens: 2_000,
      hasSubagents: false,
      models: ["gpt-5.4"],
      cost: { amount: 0.042, currency: "USD", source: "provider_reported" },
    };

    const priced = priceTurnTokenUsageWithTable({ usage, table: TABLE });
    expect(priced.cost).toEqual(usage.cost);
  });

  it("marks cost as partial when subagents ran without a model breakdown", () => {
    const usage: TurnTokenUsage = {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 10_000,
      outputTokens: 1_000,
      hasSubagents: true,
      models: ["gpt-5.4"],
    };

    const priced = priceTurnTokenUsageWithTable({ usage, table: TABLE });
    expect(priced.cost?.partial).toBe(true);
    expect(priced.cost?.source).toBe("model_priced");
  });

  it("prices 1h cache writes at their own rate and honors user price overrides", () => {
    const usage: TurnTokenUsage = {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 10_000,
      cacheCreationTokens: 10_000,
      cacheCreation1hTokens: 10_000,
      outputTokens: 0,
      hasSubagents: false,
      models: ["claude-sonnet-4-6"],
    };

    const priced = priceTurnTokenUsageWithTable({ usage, table: TABLE });
    expect(priced.cost?.amount).toBeCloseTo(0.06, 6);

    const overrides = createOverrideRateTable({
      "custom-model": {
        inputCostPerMillionTokens: 10,
        outputCostPerMillionTokens: 20,
      },
    });
    const custom = priceTurnTokenUsageWithTable({
      usage: {
        ...usage,
        cacheCreationTokens: 0,
        cacheCreation1hTokens: undefined,
        models: ["custom-model"],
        outputTokens: 1_000,
      },
      table: TABLE,
      overrides,
    });
    // 10k * 10/1M = 0.10 + 1k * 20/1M = 0.02 -> 0.12
    expect(custom.cost?.amount).toBeCloseTo(0.12, 6);
  });
});
