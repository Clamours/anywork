import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  InferenceSpeedTier,
  RuntimeTurnState,
  TurnCostSummary,
  TurnModelUsageEntry,
  TurnTokenUsage,
} from "@t3tools/contracts";

function finiteNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function finiteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

const BILLED_USAGE_FIELDS = [
  "input_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "output_tokens",
] as const;

function addKnownCount(finalCount: unknown, earlierCounts: ReadonlyArray<unknown>): unknown {
  const counts = [finalCount, ...earlierCounts]
    .map(finiteNonNegativeInteger)
    .filter((count) => count !== undefined);
  return counts.length === 0 ? finalCount : counts.reduce((sum, count) => sum + count, 0);
}

// Steering aborts the current segment; each SDK result reports only that segment's usage.
function withEarlierSegmentUsage(
  usage: Record<string, unknown>,
  earlierSegmentUsage: ReadonlyArray<unknown>,
): Record<string, unknown> {
  if (earlierSegmentUsage.length === 0) return usage;
  const segments = earlierSegmentUsage.map((segment) => (segment ?? {}) as Record<string, unknown>);
  const total = { ...usage };
  for (const field of BILLED_USAGE_FIELDS) {
    total[field] = addKnownCount(
      usage[field],
      segments.map((segment) => segment[field]),
    );
  }
  const outputDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
  total.output_tokens_details = {
    ...outputDetails,
    thinking_tokens: addKnownCount(
      outputDetails?.thinking_tokens,
      segments.map(
        (segment) =>
          (segment.output_tokens_details as Record<string, unknown> | undefined)?.thinking_tokens,
      ),
    ),
  };
  const cacheCreation = usage.cache_creation as Record<string, unknown> | undefined;
  const ephemeral5m = addKnownCount(
    cacheCreation?.ephemeral_5m_input_tokens,
    segments.map(
      (segment) =>
        (segment.cache_creation as Record<string, unknown> | undefined)?.ephemeral_5m_input_tokens,
    ),
  );
  const ephemeral1h = addKnownCount(
    cacheCreation?.ephemeral_1h_input_tokens,
    segments.map(
      (segment) =>
        (segment.cache_creation as Record<string, unknown> | undefined)?.ephemeral_1h_input_tokens,
    ),
  );
  if (ephemeral5m !== undefined || ephemeral1h !== undefined) {
    total.cache_creation = {
      ...cacheCreation,
      ...(ephemeral5m !== undefined ? { ephemeral_5m_input_tokens: ephemeral5m } : {}),
      ...(ephemeral1h !== undefined ? { ephemeral_1h_input_tokens: ephemeral1h } : {}),
    };
  }
  return total;
}

export interface ClaudeModelLedgerEntry {
  readonly input: number;
  readonly output: number;
  readonly cachedInput: number;
  readonly cacheCreation: number;
  readonly cacheCreation5m?: number;
  readonly cacheCreation1h?: number;
  readonly thinkingTokens?: number;
  readonly costUsd?: number;
  readonly costBasis?: "list" | "managed" | "unknown";
}

/** Per-model totals from the SDK's `modelUsage`, which grows for the life of one CLI process. */
export type ClaudeModelLedger = ReadonlyMap<string, ClaudeModelLedgerEntry>;

export interface ClaudeLedgerUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd?: number;
  readonly costPartial?: boolean;
  readonly cacheCreation5mTokens?: number;
  readonly cacheCreation1hTokens?: number;
  readonly thinkingTokens?: number;
  readonly modelBreakdown?: ReadonlyArray<TurnModelUsageEntry>;
}

/** Unknown when absent or empty: a process that did model work never reports an empty ledger. */
export function claudeModelLedger(modelUsage: unknown): ClaudeModelLedger | undefined {
  if (typeof modelUsage !== "object" || modelUsage === null) return undefined;
  if (Object.keys(modelUsage).length === 0) return undefined;
  const ledger = new Map<string, ClaudeModelLedgerEntry>();
  for (const [model, entry] of Object.entries(modelUsage as Record<string, unknown>)) {
    const fields = (entry ?? {}) as Record<string, unknown>;
    const input = finiteNonNegativeInteger(fields.inputTokens);
    const output = finiteNonNegativeInteger(fields.outputTokens);
    if (input === undefined || output === undefined) return undefined;
    const cacheRead = finiteNonNegativeInteger(fields.cacheReadInputTokens) ?? 0;
    const cacheWrite = finiteNonNegativeInteger(fields.cacheCreationInputTokens) ?? 0;
    const cacheCreation5m = finiteNonNegativeInteger(fields.cacheCreationEphemeral5mInputTokens);
    const cacheCreation1h = finiteNonNegativeInteger(fields.cacheCreationEphemeral1hInputTokens);
    const thinkingTokens = finiteNonNegativeInteger(fields.thinkingTokens);
    const costUsd = finiteNonNegativeNumber(fields.costUSD);
    const costBasis =
      fields.costBasis === "list" ||
      fields.costBasis === "managed" ||
      fields.costBasis === "unknown"
        ? fields.costBasis
        : undefined;
    ledger.set(model, {
      input: input + cacheRead + cacheWrite,
      output,
      cachedInput: cacheRead,
      cacheCreation: cacheWrite,
      ...(cacheCreation5m !== undefined ? { cacheCreation5m } : {}),
      ...(cacheCreation1h !== undefined ? { cacheCreation1h } : {}),
      ...(thinkingTokens !== undefined ? { thinkingTokens } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(costBasis !== undefined ? { costBasis } : {}),
    });
  }
  return ledger;
}

/** The window each model in the SDK's `modelUsage` is measured against, as Claude Code resolved it. */
export function claudeReportedContextWindows(modelUsage: unknown): ReadonlyMap<string, number> {
  const windows = new Map<string, number>();
  if (typeof modelUsage !== "object" || modelUsage === null) return windows;
  for (const [model, entry] of Object.entries(modelUsage as Record<string, unknown>)) {
    const window = finiteNonNegativeInteger(
      (entry as Record<string, unknown> | null)?.contextWindow,
    );
    if (window !== undefined && window > 0) windows.set(model, window);
  }
  return windows;
}

/** Max output token limit per model reported in the SDK's `modelUsage`. */
export function claudeReportedMaxOutputTokens(modelUsage: unknown): ReadonlyMap<string, number> {
  const limits = new Map<string, number>();
  if (typeof modelUsage !== "object" || modelUsage === null) return limits;
  for (const [model, entry] of Object.entries(modelUsage as Record<string, unknown>)) {
    const maxOutput = finiteNonNegativeInteger(
      (entry as Record<string, unknown> | null)?.maxOutputTokens,
    );
    if (maxOutput !== undefined && maxOutput > 0) limits.set(model, maxOutput);
  }
  return limits;
}

function diffOptionalCounter(
  before: number | undefined,
  after: number | undefined,
): number | undefined {
  if (after === undefined) return undefined;
  const base = before ?? 0;
  return after >= base ? after - base : undefined;
}

/** Ledger growth since `previous`. Unknown without a baseline or when a counter goes backwards. */
export function claudeLedgerDelta(
  previous: ClaudeModelLedger | undefined,
  current: ClaudeModelLedger | undefined,
): ClaudeLedgerUsage | undefined {
  if (previous === undefined || current === undefined) return undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let hasCost = false;
  let costPartial = false;
  let cacheCreation5mTokens = 0;
  let has5m = false;
  let cacheCreation1hTokens = 0;
  let has1h = false;
  let thinkingTokens = 0;
  let hasThinking = false;
  const modelBreakdown: TurnModelUsageEntry[] = [];

  for (const [model, before] of previous) {
    const after = current.get(model);
    if (after === undefined || after.input < before.input || after.output < before.output) {
      return undefined;
    }
  }
  for (const [model, after] of current) {
    const before = previous.get(model);
    const deltaInput = after.input - (before?.input ?? 0);
    const deltaOutput = after.output - (before?.output ?? 0);
    inputTokens += deltaInput;
    outputTokens += deltaOutput;

    const deltaCached = diffOptionalCounter(before?.cachedInput, after.cachedInput);
    const deltaCacheWrite = diffOptionalCounter(before?.cacheCreation, after.cacheCreation);
    const delta5m = diffOptionalCounter(before?.cacheCreation5m, after.cacheCreation5m);
    const delta1h = diffOptionalCounter(before?.cacheCreation1h, after.cacheCreation1h);
    const deltaThinking = diffOptionalCounter(before?.thinkingTokens, after.thinkingTokens);
    const deltaCost = diffOptionalCounter(before?.costUsd, after.costUsd);

    if (delta5m !== undefined) {
      cacheCreation5mTokens += delta5m;
      has5m = true;
    }
    if (delta1h !== undefined) {
      cacheCreation1hTokens += delta1h;
      has1h = true;
    }
    if (deltaThinking !== undefined) {
      thinkingTokens += deltaThinking;
      hasThinking = true;
    }
    if (deltaCost !== undefined) {
      costUsd += deltaCost;
      hasCost = true;
      if (deltaInput + deltaOutput > 0 && after.costBasis === "unknown") {
        costPartial = true;
      }
    }
    if (deltaInput > 0 || deltaOutput > 0 || (deltaCost ?? 0) > 0) {
      modelBreakdown.push({
        model,
        inputTokens: deltaInput,
        outputTokens: deltaOutput,
        ...(deltaCached !== undefined && deltaCached > 0 ? { cachedInputTokens: deltaCached } : {}),
        ...(deltaCacheWrite !== undefined && deltaCacheWrite > 0
          ? { cacheCreationTokens: deltaCacheWrite }
          : {}),
        ...(deltaThinking !== undefined && deltaThinking > 0
          ? { reasoningTokens: Math.min(deltaOutput, deltaThinking) }
          : {}),
        ...(deltaCost !== undefined ? { costUsd: deltaCost } : {}),
      });
    }
  }
  return {
    inputTokens,
    outputTokens,
    ...(hasCost ? { costUsd } : {}),
    ...(costPartial ? { costPartial: true } : {}),
    ...(has5m ? { cacheCreation5mTokens } : {}),
    ...(has1h ? { cacheCreation1hTokens } : {}),
    ...(hasThinking ? { thinkingTokens } : {}),
    ...(modelBreakdown.length > 0 ? { modelBreakdown } : {}),
  };
}

function mergeModelBreakdowns(
  left: ReadonlyArray<TurnModelUsageEntry> | undefined,
  right: ReadonlyArray<TurnModelUsageEntry> | undefined,
): ReadonlyArray<TurnModelUsageEntry> | undefined {
  if (!left?.length) return right;
  if (!right?.length) return left;
  const merged = new Map<string, TurnModelUsageEntry>();
  for (const entry of [...left, ...right]) {
    const existing = merged.get(entry.model);
    if (!existing) {
      merged.set(entry.model, entry);
      continue;
    }
    const cached = (existing.cachedInputTokens ?? 0) + (entry.cachedInputTokens ?? 0);
    const cacheWrite = (existing.cacheCreationTokens ?? 0) + (entry.cacheCreationTokens ?? 0);
    const reasoning = (existing.reasoningTokens ?? 0) + (entry.reasoningTokens ?? 0);
    const costUsd =
      existing.costUsd !== undefined || entry.costUsd !== undefined
        ? (existing.costUsd ?? 0) + (entry.costUsd ?? 0)
        : undefined;
    merged.set(entry.model, {
      model: entry.model,
      inputTokens: existing.inputTokens + entry.inputTokens,
      outputTokens: existing.outputTokens + entry.outputTokens,
      ...(cached > 0 ? { cachedInputTokens: cached } : {}),
      ...(cacheWrite > 0 ? { cacheCreationTokens: cacheWrite } : {}),
      ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
    });
  }
  return [...merged.values()];
}

export function addClaudeLedgerUsage(
  left: ClaudeLedgerUsage | undefined,
  right: ClaudeLedgerUsage | undefined,
): ClaudeLedgerUsage | undefined {
  if (left === undefined || right === undefined) return undefined;
  const costUsd =
    left.costUsd !== undefined || right.costUsd !== undefined
      ? (left.costUsd ?? 0) + (right.costUsd ?? 0)
      : undefined;
  const cacheCreation5mTokens =
    left.cacheCreation5mTokens !== undefined || right.cacheCreation5mTokens !== undefined
      ? (left.cacheCreation5mTokens ?? 0) + (right.cacheCreation5mTokens ?? 0)
      : undefined;
  const cacheCreation1hTokens =
    left.cacheCreation1hTokens !== undefined || right.cacheCreation1hTokens !== undefined
      ? (left.cacheCreation1hTokens ?? 0) + (right.cacheCreation1hTokens ?? 0)
      : undefined;
  const thinkingTokens =
    left.thinkingTokens !== undefined || right.thinkingTokens !== undefined
      ? (left.thinkingTokens ?? 0) + (right.thinkingTokens ?? 0)
      : undefined;
  const modelBreakdown = mergeModelBreakdowns(left.modelBreakdown, right.modelBreakdown);
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(left.costPartial || right.costPartial ? { costPartial: true } : {}),
    ...(cacheCreation5mTokens !== undefined ? { cacheCreation5mTokens } : {}),
    ...(cacheCreation1hTokens !== undefined ? { cacheCreation1hTokens } : {}),
    ...(thinkingTokens !== undefined ? { thinkingTokens } : {}),
    ...(modelBreakdown !== undefined ? { modelBreakdown } : {}),
  };
}

export interface ClaudeTurnObservations {
  // Models on the turn's root assistant messages.
  readonly rootModels?: ReadonlySet<string>;
  // Ledger growth across every result this turn consumed, including steered segments.
  readonly ledger?: ClaudeLedgerUsage | undefined;
  // Number of root tool calls observed in this turn.
  readonly toolUses?: number | undefined;
}

function resolveClaudeSpeedTier(
  usage: Record<string, unknown>,
  fastModeState: unknown,
): InferenceSpeedTier | undefined {
  if (usage.speed === "fast" || fastModeState === "on") return "fast";
  if (usage.service_tier === "priority") return "priority";
  if (usage.service_tier === "standard") return "standard";
  return undefined;
}

export function normalizeClaudeTurnTokenUsage(
  result:
    | {
        readonly subtype: SDKResultMessage["subtype"];
        readonly usage?: unknown;
        readonly local_command?: unknown;
        readonly fast_mode_state?: unknown;
      }
    | undefined,
  hasSubagents: boolean,
  terminalStatus: RuntimeTurnState,
  earlierSegmentUsage: ReadonlyArray<unknown> = [],
  observed: ClaudeTurnObservations = {},
): TurnTokenUsage {
  const observedFields = {
    ...(observed.rootModels !== undefined && observed.rootModels.size > 0
      ? { models: [...observed.rootModels] }
      : {}),
    ...(typeof result?.local_command === "string" && result.local_command.length > 0
      ? { localCommand: true }
      : {}),
    ...(observed.toolUses !== undefined && observed.toolUses > 0
      ? { toolUses: observed.toolUses }
      : {}),
  };
  const finalUsage = result?.usage as Record<string, unknown> | undefined;
  const usage = withEarlierSegmentUsage(finalUsage ?? {}, earlierSegmentUsage);
  const uncachedInputTokens = finiteNonNegativeInteger(usage.input_tokens);
  const cachedInputTokens = finiteNonNegativeInteger(usage.cache_read_input_tokens);
  const cacheCreationTokens = finiteNonNegativeInteger(usage.cache_creation_input_tokens);
  const cacheCreationDetail = usage.cache_creation as Record<string, unknown> | undefined;
  const cacheCreation5mTokens =
    finiteNonNegativeInteger(cacheCreationDetail?.ephemeral_5m_input_tokens) ??
    (!hasSubagents ? observed.ledger?.cacheCreation5mTokens : undefined);
  const cacheCreation1hTokens =
    finiteNonNegativeInteger(cacheCreationDetail?.ephemeral_1h_input_tokens) ??
    (!hasSubagents ? observed.ledger?.cacheCreation1hTokens : undefined);
  const rawOutputTokens = finiteNonNegativeInteger(usage.output_tokens);
  const outputDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
  const thinkingTokens =
    finiteNonNegativeInteger(outputDetails?.thinking_tokens) ??
    (!hasSubagents ? observed.ledger?.thinkingTokens : undefined);
  const cachedInputContribution = usage.cache_read_input_tokens == null ? 0 : cachedInputTokens;
  const cacheCreationContribution =
    usage.cache_creation_input_tokens == null ? 0 : cacheCreationTokens;
  const inputTokens =
    uncachedInputTokens !== undefined &&
    cachedInputContribution !== undefined &&
    cacheCreationContribution !== undefined
      ? uncachedInputTokens + cachedInputContribution + cacheCreationContribution
      : undefined;
  const hasKnownUsage =
    uncachedInputTokens !== undefined ||
    cachedInputTokens !== undefined ||
    cacheCreationTokens !== undefined ||
    rawOutputTokens !== undefined;
  const hasPositiveUsage =
    (uncachedInputTokens ?? 0) +
      (cachedInputTokens ?? 0) +
      (cacheCreationTokens ?? 0) +
      (rawOutputTokens ?? 0) >
    0;

  if (!hasKnownUsage || (result?.subtype !== "success" && !hasPositiveUsage)) {
    return {
      usageStatus: "unavailable",
      usageScope: "main_agent",
      hasSubagents,
      ...observedFields,
    };
  }

  // The result omits subagent and compaction work that the process-wide ledger records.
  const otherUsage =
    observed.ledger !== undefined &&
    inputTokens !== undefined &&
    rawOutputTokens !== undefined &&
    observed.ledger.inputTokens >= inputTokens &&
    observed.ledger.outputTokens >= rawOutputTokens
      ? {
          inputTokens: observed.ledger.inputTokens - inputTokens,
          outputTokens: observed.ledger.outputTokens - rawOutputTokens,
        }
      : undefined;
  const cost: TurnCostSummary | undefined =
    observed.ledger?.costUsd !== undefined && observed.ledger.costUsd > 0
      ? {
          amount: observed.ledger.costUsd,
          currency: "USD",
          source: "provider_reported",
          ...(observed.ledger.costPartial ? { partial: true } : {}),
        }
      : undefined;
  const speedTier = resolveClaudeSpeedTier(usage, result?.fast_mode_state);
  const modelBreakdown = observed.ledger?.modelBreakdown;

  const commonUsage = {
    ...observedFields,
    ...(otherUsage === undefined ? {} : { otherUsage }),
    usageScope: "main_agent",
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(cacheCreation5mTokens !== undefined && cacheCreation5mTokens > 0
      ? { cacheCreation5mTokens }
      : {}),
    ...(cacheCreation1hTokens !== undefined && cacheCreation1hTokens > 0
      ? { cacheCreation1hTokens }
      : {}),
    ...(thinkingTokens !== undefined && rawOutputTokens !== undefined
      ? { reasoningTokens: Math.min(rawOutputTokens, thinkingTokens) }
      : {}),
    ...(cost !== undefined ? { cost } : {}),
    ...(speedTier !== undefined ? { speedTier } : {}),
    ...(modelBreakdown !== undefined && modelBreakdown.length > 0 ? { modelBreakdown } : {}),
    hasSubagents,
  } as const;
  if (
    terminalStatus === "completed" &&
    result?.subtype === "success" &&
    finiteNonNegativeInteger(finalUsage?.input_tokens) !== undefined &&
    finiteNonNegativeInteger(finalUsage?.output_tokens) !== undefined &&
    inputTokens !== undefined &&
    rawOutputTokens !== undefined &&
    BILLED_USAGE_FIELDS.every(
      (field) =>
        finalUsage?.[field] == null || finiteNonNegativeInteger(finalUsage[field]) !== undefined,
    )
  ) {
    return {
      ...commonUsage,
      usageStatus: "complete",
      inputTokens,
      outputTokens: rawOutputTokens,
    };
  }
  return {
    ...commonUsage,
    usageStatus: "partial",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(rawOutputTokens !== undefined ? { outputTokens: rawOutputTokens } : {}),
  };
}
