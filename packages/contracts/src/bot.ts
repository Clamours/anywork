import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  BotId,
  BotNotificationChannelId,
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  ThreadWatchId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { McpConnectorId } from "./plugins.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const BOT_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const BOT_SOUL_MAX_CHARS = 32_000;
export const BOT_MEMORY_FACT_MAX_CHARS = 1_000;
const BOT_BROWSER_PROFILE_PREFIX = "bot:";

export function defaultBotBrowserProfileId(botId: BotId): string {
  return `${BOT_BROWSER_PROFILE_PREFIX}${botId}`;
}

export function isBotBrowserProfileId(profileId: string): boolean {
  return (
    profileId.startsWith(BOT_BROWSER_PROFILE_PREFIX) &&
    profileId.length > BOT_BROWSER_PROFILE_PREFIX.length &&
    profileId.length <= 64
  );
}

export const BotSlug = TrimmedNonEmptyString.check(Schema.isPattern(BOT_SLUG_PATTERN));
export type BotSlug = typeof BotSlug.Type;

export const BotStatus = Schema.Literals(["active", "paused", "archived"]);
export type BotStatus = typeof BotStatus.Type;

export const BotAvatarShape = Schema.Literals(["circle", "squircle", "blob", "hex"]);
export type BotAvatarShape = typeof BotAvatarShape.Type;

export const BotAvatarTone = Schema.Literals([
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
  "cyan",
  "orange",
  "slate",
]);
export type BotAvatarTone = typeof BotAvatarTone.Type;

export const BotAvatar = Schema.Struct({
  shape: BotAvatarShape,
  tone: BotAvatarTone,
});
export type BotAvatar = typeof BotAvatar.Type;

export const DEFAULT_BOT_AVATAR: BotAvatar = {
  shape: "squircle",
  tone: "blue",
};

export const BotConnectorPolicy = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("all"),
    exposeReadOnlyToolsDirectly: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    mode: Schema.Literal("allowlist"),
    connectorIds: Schema.Array(McpConnectorId),
    exposeReadOnlyToolsDirectly: Schema.optional(Schema.Boolean),
  }),
]);
export type BotConnectorPolicy = typeof BotConnectorPolicy.Type;

export function botAllowsConnector(
  policy: BotConnectorPolicy,
  connectorId: McpConnectorId,
): boolean {
  return policy.mode === "all" || policy.connectorIds.includes(connectorId);
}

export function botExposesReadOnlyConnectorToolsDirectly(policy: BotConnectorPolicy): boolean {
  return policy.exposeReadOnlyToolsDirectly !== false;
}

export const BotToolkitPolicy = Schema.Struct({
  browser: Schema.Boolean,
  office: Schema.Boolean,
  orchestration: Schema.Boolean,
  worktree: Schema.Boolean,
  pullRequests: Schema.Boolean,
  issues: Schema.Boolean,
});
export type BotToolkitPolicy = typeof BotToolkitPolicy.Type;

export const DEFAULT_BOT_TOOLKIT_POLICY: BotToolkitPolicy = {
  browser: true,
  office: true,
  orchestration: true,
  worktree: true,
  pullRequests: true,
  issues: true,
};

export const DEFAULT_BOT_CONNECTOR_POLICY: BotConnectorPolicy = {
  mode: "all",
};

export const BotMemoryScope = Schema.Literals(["agent", "user"]);
export type BotMemoryScope = typeof BotMemoryScope.Type;

export const BotMemoryTier = Schema.Literals(["profile", "log"]);
export type BotMemoryTier = typeof BotMemoryTier.Type;

export const BotMemorySource = Schema.Literals(["user", "agent"]);
export type BotMemorySource = typeof BotMemorySource.Type;

export const BotThreadRole = Schema.Literals(["primary", "scheduled", "channel", "manual"]);
export type BotThreadRole = typeof BotThreadRole.Type;

export const BotMemoryDistillationAddItem = Schema.Struct({
  scope: BotMemoryScope,
  tier: BotMemoryTier,
  content: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(BOT_MEMORY_FACT_MAX_CHARS),
  ),
  replacesFactId: Schema.optional(Schema.String),
});
export type BotMemoryDistillationAddItem = typeof BotMemoryDistillationAddItem.Type;

export const BotMemoryDistillationRemoveItem = Schema.Struct({
  scope: BotMemoryScope,
  tier: BotMemoryTier,
  factId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
});
export type BotMemoryDistillationRemoveItem = typeof BotMemoryDistillationRemoveItem.Type;

export const BotMemoryDistillationOutput = Schema.Struct({
  add: Schema.optional(Schema.Array(BotMemoryDistillationAddItem)),
  remove: Schema.optional(Schema.Array(BotMemoryDistillationRemoveItem)),
});
export type BotMemoryDistillationOutput = typeof BotMemoryDistillationOutput.Type;

export const BotMemoryFact = Schema.Struct({
  id: TrimmedNonEmptyString,
  scope: BotMemoryScope,
  tier: BotMemoryTier,
  date: TrimmedNonEmptyString,
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_MEMORY_FACT_MAX_CHARS)),
  source: BotMemorySource,
  ownerBotId: BotId,
  ownerBotName: Schema.optional(TrimmedNonEmptyString),
  threadId: Schema.optional(ThreadId),
});
export type BotMemoryFact = typeof BotMemoryFact.Type;

export const BotRecord = Schema.Struct({
  id: BotId,
  slug: BotSlug,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  description: Schema.String.check(Schema.isMaxLength(320)),
  avatar: BotAvatar.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_AVATAR))),
  status: BotStatus,
  homeProjectId: Schema.NullOr(ProjectId),
  managedWorkspaceProjectId: Schema.NullOr(ProjectId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  primaryThreadId: Schema.NullOr(ThreadId),
  lastReadAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  modelSelection: Schema.NullOr(ModelSelection),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  connectorPolicy: BotConnectorPolicy,
  toolkitPolicy: BotToolkitPolicy,
  isolateNativeMcp: Schema.Boolean,
  autoMemory: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  browserProfileId: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRecord = typeof BotRecord.Type;

export const BotMemoryCounts = Schema.Struct({
  profile: NonNegativeInt,
  log: NonNegativeInt,
  userOwn: NonNegativeInt,
  userOtherBots: NonNegativeInt,
});
export type BotMemoryCounts = typeof BotMemoryCounts.Type;

export const BotDetail = Schema.Struct({
  bot: BotRecord,
  soul: Schema.String,
  soulUpdatedAt: Schema.NullOr(IsoDateTime),
  memoryCounts: BotMemoryCounts,
});
export type BotDetail = typeof BotDetail.Type;

export const BotListInput = Schema.Struct({
  includeArchived: Schema.optional(Schema.Boolean),
});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(BotRecord),
});
export type BotListResult = typeof BotListResult.Type;

export const BotGetInput = Schema.Struct({
  id: BotId,
});
export type BotGetInput = typeof BotGetInput.Type;

export const BotUpsertInput = Schema.Struct({
  id: Schema.optional(BotId),
  slug: Schema.optional(BotSlug),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(320))),
  avatar: Schema.optional(BotAvatar),
  soul: Schema.optional(Schema.String.check(Schema.isMaxLength(BOT_SOUL_MAX_CHARS))),
  defaultProjectId: Schema.optional(Schema.NullOr(ProjectId)),
  modelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  connectorPolicy: Schema.optional(BotConnectorPolicy),
  toolkitPolicy: Schema.optional(BotToolkitPolicy),
  isolateNativeMcp: Schema.optional(Schema.Boolean),
  autoMemory: Schema.optional(Schema.Boolean),
  browserProfileId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type BotUpsertInput = typeof BotUpsertInput.Type;

export const BotSetStatusInput = Schema.Struct({
  id: BotId,
  status: BotStatus,
});
export type BotSetStatusInput = typeof BotSetStatusInput.Type;

export const BotDeleteInput = Schema.Struct({
  id: BotId,
});
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotOpenPrimaryThreadInput = Schema.Struct({
  id: BotId,
});
export type BotOpenPrimaryThreadInput = typeof BotOpenPrimaryThreadInput.Type;

export const BotOpenPrimaryThreadResult = Schema.Struct({
  botId: BotId,
  projectId: ProjectId,
  threadId: ThreadId,
});
export type BotOpenPrimaryThreadResult = typeof BotOpenPrimaryThreadResult.Type;

export const BotMarkReadInput = Schema.Struct({
  id: BotId,
  readAt: Schema.optional(IsoDateTime),
});
export type BotMarkReadInput = typeof BotMarkReadInput.Type;

export const BotMarkReadResult = Schema.Struct({
  id: BotId,
  lastReadAt: IsoDateTime,
});
export type BotMarkReadResult = typeof BotMarkReadResult.Type;

export const BotMemoryListInput = Schema.Struct({
  botId: BotId,
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type BotMemoryListInput = typeof BotMemoryListInput.Type;

export const BotMemoryListResult = Schema.Struct({
  profile: ForwardCompatibleArray(BotMemoryFact),
  log: ForwardCompatibleArray(BotMemoryFact),
  userOwn: ForwardCompatibleArray(BotMemoryFact),
  userOtherBots: ForwardCompatibleArray(BotMemoryFact),
});
export type BotMemoryListResult = typeof BotMemoryListResult.Type;

export const BotMemoryWriteInput = Schema.Struct({
  botId: BotId,
  scope: BotMemoryScope,
  tier: BotMemoryTier,
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_MEMORY_FACT_MAX_CHARS)),
  source: Schema.optional(BotMemorySource),
  threadId: Schema.optional(ThreadId),
  replacesFactId: Schema.optional(TrimmedNonEmptyString),
});
export type BotMemoryWriteInput = typeof BotMemoryWriteInput.Type;

export const BotMemoryWriteResult = Schema.Struct({
  fact: BotMemoryFact,
  duplicate: Schema.Boolean,
});
export type BotMemoryWriteResult = typeof BotMemoryWriteResult.Type;

export const BotMemoryDeleteInput = Schema.Struct({
  botId: BotId,
  scope: BotMemoryScope,
  tier: BotMemoryTier,
  factId: TrimmedNonEmptyString,
});
export type BotMemoryDeleteInput = typeof BotMemoryDeleteInput.Type;

export const BotMemoryDeleteResult = Schema.Struct({
  removed: Schema.Boolean,
});
export type BotMemoryDeleteResult = typeof BotMemoryDeleteResult.Type;

export const ThreadWatchTrigger = Schema.Literals(["completed", "failed", "needs_input"]);
export type ThreadWatchTrigger = typeof ThreadWatchTrigger.Type;

export const DEFAULT_THREAD_WATCH_TRIGGERS: ReadonlyArray<ThreadWatchTrigger> = [
  "completed",
  "failed",
  "needs_input",
];

export const ThreadWatchRecord = Schema.Struct({
  id: ThreadWatchId,
  watcherThreadId: ThreadId,
  watchedThreadId: ThreadId,
  watchedProjectId: Schema.NullOr(ProjectId),
  triggers: Schema.Array(ThreadWatchTrigger).check(Schema.isMinLength(1)),
  note: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  active: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ThreadWatchRecord = typeof ThreadWatchRecord.Type;

export const ThreadWatchListInput = Schema.Struct({
  botId: Schema.optional(BotId),
  watcherThreadId: Schema.optional(ThreadId),
  includeInactive: Schema.optional(Schema.Boolean),
});
export type ThreadWatchListInput = typeof ThreadWatchListInput.Type;

export const ThreadWatchListResult = Schema.Struct({
  watches: ForwardCompatibleArray(ThreadWatchRecord),
});
export type ThreadWatchListResult = typeof ThreadWatchListResult.Type;

export const ThreadWatchCancelInput = Schema.Struct({
  watchId: ThreadWatchId,
});
export type ThreadWatchCancelInput = typeof ThreadWatchCancelInput.Type;

export const ThreadWatchCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type ThreadWatchCancelResult = typeof ThreadWatchCancelResult.Type;

export const BotNotificationChannelKind = Schema.Literals([
  "generic",
  "slack",
  "discord",
  "feishu",
  "telegram",
]);
export type BotNotificationChannelKind = typeof BotNotificationChannelKind.Type;

export const BotChannelMode = Schema.Literals(["outbound", "bidirectional"]);
export type BotChannelMode = typeof BotChannelMode.Type;

export const BotChannelConnectionState = Schema.Literals([
  "idle",
  "connecting",
  "connected",
  "error",
]);
export type BotChannelConnectionState = typeof BotChannelConnectionState.Type;

export function botChannelSupportsBidirectional(kind: BotNotificationChannelKind): boolean {
  return kind === "feishu" || kind === "telegram" || kind === "slack";
}

export const BotNotificationEvent = Schema.Literals([
  "routine_report",
  "needs_attention",
  "chat_replies",
]);
export type BotNotificationEvent = typeof BotNotificationEvent.Type;

export const DEFAULT_BOT_NOTIFICATION_EVENTS: ReadonlyArray<BotNotificationEvent> = [
  "routine_report",
  "needs_attention",
];

export const DEFAULT_BIDIRECTIONAL_BOT_NOTIFICATION_EVENTS: ReadonlyArray<BotNotificationEvent> = [
  "routine_report",
  "needs_attention",
  "chat_replies",
];

export const BotNotificationChannel = Schema.Struct({
  id: BotNotificationChannelId,
  botId: BotId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  kind: BotNotificationChannelKind,
  mode: BotChannelMode.pipe(Schema.withDecodingDefault(Effect.succeed("outbound" as const))),
  endpointPreview: Schema.String.check(Schema.isMaxLength(240)),
  appId: Schema.NullOr(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  chatId: Schema.NullOr(TrimmedNonEmptyString),
  hasSecret: Schema.Boolean,
  hasAppToken: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  allowedSenderIds: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([] as ReadonlyArray<string>)),
  ),
  events: Schema.Array(BotNotificationEvent).check(Schema.isMinLength(1)),
  enabled: Schema.Boolean,
  connectionState: BotChannelConnectionState.pipe(
    Schema.withDecodingDefault(Effect.succeed("idle" as const)),
  ),
  lastDeliveredAt: Schema.NullOr(IsoDateTime),
  lastInboundAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotNotificationChannel = typeof BotNotificationChannel.Type;

export const BotNotificationChannelListInput = Schema.Struct({
  botId: BotId,
});
export type BotNotificationChannelListInput = typeof BotNotificationChannelListInput.Type;

export const BotNotificationChannelListResult = Schema.Struct({
  channels: ForwardCompatibleArray(BotNotificationChannel),
});
export type BotNotificationChannelListResult = typeof BotNotificationChannelListResult.Type;

export const BotNotificationChannelUpsertInput = Schema.Struct({
  id: Schema.optional(BotNotificationChannelId),
  botId: BotId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  kind: BotNotificationChannelKind,
  mode: Schema.optional(BotChannelMode),
  endpointUrl: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
  appId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128)))),
  chatId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128)))),
  secretToken: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(512)))),
  appToken: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(512)))),
  allowedSenderIds: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
      Schema.isMaxLength(64),
    ),
  ),
  events: Schema.optional(Schema.Array(BotNotificationEvent).check(Schema.isMinLength(1))),
  enabled: Schema.optional(Schema.Boolean),
});
export type BotNotificationChannelUpsertInput = typeof BotNotificationChannelUpsertInput.Type;

export const BotNotificationChannelUpsertResult = Schema.Struct({
  channel: BotNotificationChannel,
});
export type BotNotificationChannelUpsertResult = typeof BotNotificationChannelUpsertResult.Type;

export const BotNotificationChannelDeleteInput = Schema.Struct({
  botId: BotId,
  channelId: BotNotificationChannelId,
});
export type BotNotificationChannelDeleteInput = typeof BotNotificationChannelDeleteInput.Type;

export const BotNotificationChannelDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotNotificationChannelDeleteResult = typeof BotNotificationChannelDeleteResult.Type;

export const BotNotificationChannelTestInput = Schema.Struct({
  botId: BotId,
  channelId: BotNotificationChannelId,
});
export type BotNotificationChannelTestInput = typeof BotNotificationChannelTestInput.Type;

export const BotNotificationChannelTestResult = Schema.Struct({
  ok: Schema.Boolean,
  deliveredAt: Schema.NullOr(IsoDateTime),
  error: Schema.NullOr(Schema.String),
});
export type BotNotificationChannelTestResult = typeof BotNotificationChannelTestResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  code: Schema.Literals([
    "not_found",
    "conflict",
    "invalid_input",
    "secret_detected",
    "policy_denied",
    "storage_error",
  ]),
  message: Schema.String,
}) {}
