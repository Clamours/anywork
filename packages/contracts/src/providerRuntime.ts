import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const TrimmedNonEmptyStringSchema = TrimmedNonEmptyString;

const RuntimeTurnState = Schema.Literals(["completed", "failed", "interrupted", "cancelled"]);
export type RuntimeTurnState = typeof RuntimeTurnState.Type;

const RuntimeItemStatus = Schema.Literals(["inProgress", "completed", "failed", "declined"]);
export type RuntimeItemStatus = typeof RuntimeItemStatus.Type;

const TOOL_LIFECYCLE_ITEM_TYPES = [
  "command_execution",
  "file_change",
  "mcp_tool_call",
  "dynamic_tool_call",
  "collab_agent_tool_call",
  "web_search",
  "image_view",
] as const;

export const ToolLifecycleItemType = Schema.Literals(TOOL_LIFECYCLE_ITEM_TYPES);
export type ToolLifecycleItemType = typeof ToolLifecycleItemType.Type;

export function isToolLifecycleItemType(value: string): value is ToolLifecycleItemType {
  return TOOL_LIFECYCLE_ITEM_TYPES.includes(value as ToolLifecycleItemType);
}

export const ContextBreakdownCategory = Schema.Literals([
  "system_prompt",
  "system_tools",
  "mcp_tools",
  "skills",
  "memory",
  "context_files",
  "agents",
  "user_messages",
  "assistant_messages",
  "tool_calls",
  "tool_results",
  "attachments",
  "autocompact_buffer",
  "other",
]);
export type ContextBreakdownCategory = typeof ContextBreakdownCategory.Type;

export const ContextBreakdownItem = Schema.Struct({
  name: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(200)),
  tokens: Schema.optional(NonNegativeInt),
  percent: Schema.optional(Schema.Number.check(Schema.isFinite())),
  source: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(200))),
});
export type ContextBreakdownItem = typeof ContextBreakdownItem.Type;

export const ContextBreakdownEntry = Schema.Struct({
  category: ContextBreakdownCategory,
  label: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(120))),
  tokens: Schema.optional(NonNegativeInt),
  percent: Schema.optional(Schema.Number.check(Schema.isFinite())),
  itemCount: Schema.optional(NonNegativeInt),
  /** Populated only by on-demand inspection RPCs; capped on the server. */
  items: Schema.optional(Schema.Array(ContextBreakdownItem)),
});
export type ContextBreakdownEntry = typeof ContextBreakdownEntry.Type;

export const ContextBreakdown = Schema.Struct({
  source: Schema.Literals(["provider_exact", "provider_estimated"]),
  totalTokens: Schema.optional(NonNegativeInt),
  maxTokens: Schema.optional(PositiveInt),
  freeTokens: Schema.optional(NonNegativeInt),
  entries: Schema.Array(ContextBreakdownEntry),
  capturedAt: Schema.String,
});
export type ContextBreakdown = typeof ContextBreakdown.Type;

export const ContextPressureLevel = Schema.Literals(["normal", "warning", "blocked"]);
export type ContextPressureLevel = typeof ContextPressureLevel.Type;

export const InferenceSpeedTier = Schema.Literals(["standard", "fast", "ultrafast", "priority"]);
export type InferenceSpeedTier = typeof InferenceSpeedTier.Type;

export const TimingMetricSource = Schema.Literals(["provider_native", "adapter_clock"]);
export type TimingMetricSource = typeof TimingMetricSource.Type;

export const TurnCostSummary = Schema.Struct({
  amount: Schema.Number.check(Schema.isFinite()),
  currency: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(32)),
  source: Schema.Literals(["provider_reported", "model_priced"]),
  partial: Schema.optional(Schema.Boolean),
});
export type TurnCostSummary = typeof TurnCostSummary.Type;

export const TurnModelUsageEntry = Schema.Struct({
  model: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(200)),
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: Schema.optional(NonNegativeInt),
  cacheCreationTokens: Schema.optional(NonNegativeInt),
  reasoningTokens: Schema.optional(NonNegativeInt),
  costUsd: Schema.optional(Schema.Number.check(Schema.isFinite())),
});
export type TurnModelUsageEntry = typeof TurnModelUsageEntry.Type;

export const TurnTimingMetrics = Schema.Struct({
  /** Foreground turn wall-clock duration in milliseconds. */
  wallDurationMs: Schema.optional(NonNegativeInt),
  /** Cumulative LLM inference duration across steps in this turn (excludes tool execution). */
  llmDurationMs: Schema.optional(NonNegativeInt),
  /** Pure token decode duration across steps (excludes prefill/TTFT and tool execution). */
  decodeDurationMs: Schema.optional(NonNegativeInt),
  /** Local tool execution duration accumulated in this turn. */
  toolDurationMs: Schema.optional(NonNegativeInt),
  /** Time to first output token for the turn's first model step. */
  ttftMs: Schema.optional(NonNegativeInt),
  /** Time to first output token for the latest model step in a multi-step turn. */
  lastStepTtftMs: Schema.optional(NonNegativeInt),
  /** Number of LLM round-trips (steps) executed in this turn. */
  stepCount: Schema.optional(PositiveInt),
  ttftSource: Schema.optional(TimingMetricSource),
  decodeSource: Schema.optional(TimingMetricSource),
});
export type TurnTimingMetrics = typeof TurnTimingMetrics.Type;

export const ProviderTurnLiveTelemetry = Schema.Struct({
  liveOutputTokens: Schema.optional(NonNegativeInt),
  liveReasoningTokens: Schema.optional(NonNegativeInt),
  streamingStartedAtMs: Schema.optional(NonNegativeInt),
  basis: Schema.Literals(["provider_tokens", "chunk_count"]),
});
export type ProviderTurnLiveTelemetry = typeof ProviderTurnLiveTelemetry.Type;

export const ThreadTokenUsageSnapshot = Schema.Struct({
  usedTokens: NonNegativeInt,
  totalProcessedTokens: Schema.optional(NonNegativeInt),
  maxTokens: Schema.optional(PositiveInt),
  maxOutputTokens: Schema.optional(PositiveInt),
  usagePercentage: Schema.optional(Schema.Number.check(Schema.isFinite())),
  inputTokens: Schema.optional(NonNegativeInt),
  cachedInputTokens: Schema.optional(NonNegativeInt),
  cacheCreationTokens: Schema.optional(NonNegativeInt),
  cacheCreation5mTokens: Schema.optional(NonNegativeInt),
  cacheCreation1hTokens: Schema.optional(NonNegativeInt),
  outputTokens: Schema.optional(NonNegativeInt),
  reasoningOutputTokens: Schema.optional(NonNegativeInt),
  lastUsedTokens: Schema.optional(NonNegativeInt),
  lastInputTokens: Schema.optional(NonNegativeInt),
  lastCachedInputTokens: Schema.optional(NonNegativeInt),
  lastOutputTokens: Schema.optional(NonNegativeInt),
  lastReasoningOutputTokens: Schema.optional(NonNegativeInt),
  toolUses: Schema.optional(NonNegativeInt),
  durationMs: Schema.optional(NonNegativeInt),
  compactsAutomatically: Schema.optional(Schema.Boolean),
  autoCompactThreshold: Schema.optional(PositiveInt),
  pressure: Schema.optional(ContextPressureLevel),
  contextBreakdown: Schema.optional(ContextBreakdown),
  cost: Schema.optional(
    Schema.Struct({
      amount: Schema.Number.check(Schema.isFinite()),
      currency: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(32)),
    }),
  ),
});
export type ThreadTokenUsageSnapshot = typeof ThreadTokenUsageSnapshot.Type;

// Input includes cache reads/writes; output includes the optional reasoningTokens subset.
const TurnTokenUsageCommonFields = {
  usageScope: Schema.Literal("main_agent"),
  cachedInputTokens: Schema.optional(NonNegativeInt),
  cacheCreationTokens: Schema.optional(NonNegativeInt),
  cacheCreation5mTokens: Schema.optional(NonNegativeInt),
  cacheCreation1hTokens: Schema.optional(NonNegativeInt),
  reasoningTokens: Schema.optional(NonNegativeInt),
  hasSubagents: Schema.Boolean,
  // Native model ids the provider reported for the main agent's work. Absent means unknown.
  models: Schema.optional(Schema.Array(TrimmedNonEmptyStringSchema)),
  // The provider ran a local command; its counters describe that result, not model work.
  localCommand: Schema.optional(Schema.Boolean),
  // Provider-ledger counts beyond the main agent, such as native subagents and compaction.
  otherUsage: Schema.optional(
    Schema.Struct({ inputTokens: NonNegativeInt, outputTokens: NonNegativeInt }),
  ),
  cost: Schema.optional(TurnCostSummary),
  speedTier: Schema.optional(InferenceSpeedTier),
  toolUses: Schema.optional(NonNegativeInt),
  modelBreakdown: Schema.optional(Schema.Array(TurnModelUsageEntry)),
};
export const TurnTokenUsage = Schema.Union([
  Schema.Struct({
    ...TurnTokenUsageCommonFields,
    usageStatus: Schema.Literal("complete"),
    inputTokens: NonNegativeInt,
    outputTokens: NonNegativeInt,
  }),
  Schema.Struct({
    ...TurnTokenUsageCommonFields,
    usageStatus: Schema.Literals(["partial", "unavailable"]),
    inputTokens: Schema.optional(NonNegativeInt),
    outputTokens: Schema.optional(NonNegativeInt),
  }),
]);
export type TurnTokenUsage = typeof TurnTokenUsage.Type;

export const ToolActivitySurface = Schema.Literals(["browser", "computer"]);
export type ToolActivitySurface = typeof ToolActivitySurface.Type;

export const ToolActivityNativeAppReference = Schema.Union([
  Schema.TaggedStruct("app-id", {
    appId: TrimmedNonEmptyStringSchema.check(
      Schema.isMaxLength(512),
      Schema.isPattern(/^[A-Za-z0-9._-]+$/u),
    ),
  }),
  Schema.TaggedStruct("display-name", {
    displayName: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(160)),
  }),
]);
export type ToolActivityNativeAppReference = typeof ToolActivityNativeAppReference.Type;

export const ToolActivityIcon = Schema.Union([
  Schema.TaggedStruct("website", {
    pageUrl: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(4096)),
    faviconUrl: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(4096))),
    faviconUrlDark: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(4096))),
  }),
  Schema.TaggedStruct("native-app", {
    app: ToolActivityNativeAppReference,
  }),
  Schema.TaggedStruct("themed-logo", {
    logoUrl: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(4096)),
    logoUrlDark: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(4096))),
  }),
]);
export type ToolActivityIcon = typeof ToolActivityIcon.Type;

export const ToolActivitySource = Schema.Struct({
  key: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(512)),
  name: TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(160)),
  kind: Schema.Literals(["browser", "computer", "integration"]),
  icon: Schema.optional(ToolActivityIcon),
});
export type ToolActivitySource = typeof ToolActivitySource.Type;

const UserInputQuestionOption = Schema.Struct({
  label: TrimmedNonEmptyStringSchema,
  description: Schema.String,
  value: Schema.optional(Schema.String),
});

export const UserInputQuestion = Schema.Struct({
  id: TrimmedNonEmptyStringSchema,
  header: TrimmedNonEmptyStringSchema,
  question: TrimmedNonEmptyStringSchema,
  options: Schema.Array(UserInputQuestionOption),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  initialAnswer: Schema.optional(Schema.String),
  multiSelect: Schema.optional(Schema.Boolean).pipe(
    Schema.withConstructorDefault(Effect.succeed(false)),
  ),
});
export type UserInputQuestion = typeof UserInputQuestion.Type;
