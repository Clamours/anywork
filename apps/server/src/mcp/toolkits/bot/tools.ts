import {
  BOT_MEMORY_FACT_MAX_CHARS,
  BOT_SOUL_MAX_CHARS,
  BotMemoryFact,
  BotMemoryScope,
  BotMemoryTier,
  IsoDateTime,
  OrchestratorMcpFailure,
  ThreadId,
  ThreadWatchId,
  ThreadWatchRecord,
  ThreadWatchTrigger,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const BotSoulUpdateTool = Tool.make("bot_soul_update", {
  description:
    "Update this bot's persistent SOUL.md instructions (role, ongoing responsibilities, reporting rules, or persona). Use when the user asks you to remember how you should operate going forward. Never store secrets, tokens, passwords, or payment details.",
  parameters: Schema.Struct({
    soul: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BOT_SOUL_MAX_CHARS),
    ).annotate({ description: "Full replacement Markdown content for this bot's SOUL.md." }),
  }),
  success: Schema.Struct({
    updatedAt: IsoDateTime,
    chars: Schema.Int,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Update Bot SOUL.md")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideBotThreads);

const BotMemoryUpdateTool = Tool.make("bot_memory_update", {
  description:
    "Save one concise durable fact to persistent Markdown memory. Use scope='agent' for bot workflows/notes and scope='user' for cross-bot user preferences. Use tier='profile' for lasting preferences or tier='log' for dated observations. Pass replacesFactId to replace an outdated fact atomically. Never store secrets, tokens, passwords, or payment details.",
  parameters: Schema.Struct({
    scope: BotMemoryScope,
    tier: BotMemoryTier,
    content: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BOT_MEMORY_FACT_MAX_CHARS),
    ).annotate({ description: "Single-line factual memory entry." }),
    replacesFactId: Schema.optional(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    ).annotate({
      description: "Optional existing fact ID to replace atomically in the same scope and tier.",
    }),
  }),
  success: Schema.Struct({
    fact: BotMemoryFact,
    duplicate: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Save a Bot memory fact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideBotThreads);

const BotMemoryDeleteTool = Tool.make("bot_memory_delete", {
  description:
    "Remove an outdated, incorrect, or superseded fact from this bot's persistent memory by factId, scope, and tier.",
  parameters: Schema.Struct({
    scope: BotMemoryScope,
    tier: BotMemoryTier,
    factId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)).annotate({
      description: "The fact ID from injected memory or bot_memory_recall.",
    }),
  }),
  success: Schema.Struct({
    removed: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Delete a Bot memory fact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideBotThreads);

const BotMemoryRecallTool = Tool.make("bot_memory_recall", {
  description:
    "Search this bot's persistent memory and shared user memory shards (including older monthly logs) by keyword.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMaxLength(256)).annotate({
      description: "Search keywords; empty returns recent facts.",
    }),
    scope: Schema.optional(Schema.Literals(["all", "agent", "user"])),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  success: Schema.Struct({
    facts: Schema.Array(BotMemoryFact),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Recall Bot memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideBotThreads);

const ThreadWatchTool = Tool.make("t3_thread_watch", {
  description:
    "Subscribe this thread to be woken asynchronously when another thread completes, fails, or waits for user input. Prefer this over polling when tracking work in another project or thread.",
  parameters: Schema.Struct({
    threadId: ThreadId.annotate({ description: "Target thread ID to watch." }),
    triggers: Schema.optional(
      Schema.Array(ThreadWatchTrigger).check(Schema.isMinLength(1)),
    ).annotate({
      description: "Events that wake this thread. Defaults to completed, failed, needs_input.",
    }),
    note: Schema.optional(Schema.String.check(Schema.isMaxLength(500))).annotate({
      description: "Optional context note included when the watch triggers.",
    }),
  }),
  success: Schema.Struct({
    watch: ThreadWatchRecord,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Watch another thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ThreadUnwatchTool = Tool.make("t3_thread_unwatch", {
  description: "Cancel an active thread watch by watchId or watched threadId.",
  parameters: Schema.Struct({
    watchId: Schema.optional(ThreadWatchId),
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    cancelledCount: Schema.Int,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Cancel a thread watch")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ThreadWatchListTool = Tool.make("t3_thread_watch_list", {
  description: "List active (or all) thread watches created by the current thread.",
  parameters: Schema.Struct({
    includeInactive: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    watches: Schema.Array(ThreadWatchRecord),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List thread watches")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BotToolkit = Toolkit.make(
  BotSoulUpdateTool,
  BotMemoryUpdateTool,
  BotMemoryDeleteTool,
  BotMemoryRecallTool,
  ThreadWatchTool,
  ThreadUnwatchTool,
  ThreadWatchListTool,
);
