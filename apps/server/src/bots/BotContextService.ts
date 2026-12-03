import {
  botAllowsConnector,
  botExposesReadOnlyConnectorToolsDirectly,
  type BotMemoryFact,
  type BotRecord,
  type McpConnectorView,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import * as McpHubService from "../plugins/McpHubService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";
import { formatUtcDate, sha256Hex } from "./botMemoryFormat.ts";

const MAX_AGENT_PROFILE_FACTS = 40;
const MAX_USER_PROFILE_FACTS = 40;
const MAX_RECENT_LOG_FACTS = 20;
const RECENT_LOG_DAYS = 14;
const MAX_CACHED_EPOCHS = 512;
const MAX_MANIFEST_CONNECTORS = 20;
const MAX_MANIFEST_TOOLS_PER_CONNECTOR = 6;

interface FrozenEpochState {
  readonly epochKey: string;
  readonly soulHash: string;
  readonly deliveredFactKeys: ReadonlySet<string>;
}

export interface BotTurnContext {
  readonly bot: BotRecord;
  readonly epochKey: string;
  readonly mode: "full" | "delta" | "none";
  /** Single prefix string for provider drivers that receive turn text. */
  readonly inlinePrefix: string | null;
  /**
   * Advances the session epoch cache. Callers MUST invoke this only after the provider
   * accepts the turn so a failed attempt that retries still receives the full context.
   */
  readonly commit: Effect.Effect<void>;
}

function factCompositeKey(fact: BotMemoryFact): string {
  return `${fact.ownerBotId}:${fact.scope}:${fact.tier}:${fact.id}`;
}

function formatCutoffDate(now: DateTime.DateTime, daysAgo: number): string {
  return formatUtcDate(DateTime.subtract(now, { days: daysAgo }));
}

function formatFactBullet(
  fact: BotMemoryFact,
  options: { readonly includeOwner: boolean; readonly includeId: boolean },
): string {
  const ownerPrefix =
    options.includeOwner && fact.ownerBotName !== undefined ? `[via ${fact.ownerBotName}] ` : "";
  const idSuffix = options.includeId ? ` [id:${fact.id}]` : "";
  return `- (${fact.date}) ${ownerPrefix}${fact.content}${idSuffix}`;
}

function buildConnectorsBlock(
  bot: BotRecord,
  connectors: ReadonlyArray<McpConnectorView>,
): ReadonlyArray<string> {
  const allowed = connectors
    .filter(
      (connector) => connector.enabled && botAllowsConnector(bot.connectorPolicy, connector.id),
    )
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  if (allowed.length === 0) return [];

  const directExposureEnabled = botExposesReadOnlyConnectorToolsDirectly(bot.connectorPolicy);
  const directReadOnlyTools = directExposureEnabled
    ? McpToolExposure.selectDirectReadOnlyConnectorTools(
        allowed.flatMap((connector) =>
          connector.status === "connected"
            ? connector.tools.map((tool) => ({
                connectorId: connector.id,
                proxyToolName: tool.proxyToolName,
                ...(tool.readOnly !== undefined ? { readOnlyHint: tool.readOnly } : {}),
              }))
            : [],
        ),
        bot.connectorPolicy.mode === "allowlist" ? new Set(bot.connectorPolicy.connectorIds) : null,
      )
    : new Set<string>();

  const lines: string[] = [
    "",
    "<available_connectors>",
    "Enabled external MCP connectors available to this bot on this environment:",
  ];

  const shown = allowed.slice(0, MAX_MANIFEST_CONNECTORS);
  for (const connector of shown) {
    const readOnlyTools = connector.tools
      .filter((tool) => tool.readOnly === true)
      .map((tool) => tool.proxyToolName)
      .sort((left, right) => left.localeCompare(right));
    const allTools = connector.tools
      .map((tool) => tool.proxyToolName)
      .sort((left, right) => left.localeCompare(right));
    const descriptionSuffix =
      connector.description && connector.description.trim().length > 0
        ? `: ${connector.description.trim().slice(0, 120)}`
        : "";

    if (connector.status === "connected") {
      const sampleTools =
        readOnlyTools.length > 0
          ? readOnlyTools.slice(0, MAX_MANIFEST_TOOLS_PER_CONNECTOR)
          : allTools.slice(0, Math.min(4, MAX_MANIFEST_TOOLS_PER_CONNECTOR));
      const toolLabel = readOnlyTools.length > 0 ? "Read-only tools" : "Tools";
      const toolListText =
        sampleTools.length > 0
          ? ` ${toolLabel}: ${sampleTools.map((name) => `\`${name}\``).join(", ")}${
              (readOnlyTools.length > 0 ? readOnlyTools.length : allTools.length) >
              sampleTools.length
                ? ", ..."
                : ""
            }`
          : "";
      lines.push(
        `- **${connector.name}** (\`${connector.id}\`, connected, ${readOnlyTools.length} read-only / ${allTools.length} total tools)${descriptionSuffix}.${toolListText}`,
      );
    } else if (connector.status === "auth_required") {
      lines.push(
        `- **${connector.name}** (\`${connector.id}\`, auth_required)${descriptionSuffix}. Sign-in required under Settings -> Plugins / Connectors before querying.`,
      );
    } else {
      lines.push(
        `- **${connector.name}** (\`${connector.id}\`, ${connector.status})${descriptionSuffix}.`,
      );
    }
  }

  if (allowed.length > shown.length) {
    lines.push(
      `- (${allowed.length - shown.length} additional enabled connectors omitted; search with \`tool_search\`.)`,
    );
  }

  if (directExposureEnabled && directReadOnlyTools.size > 0) {
    lines.push(
      `Up to ${McpToolExposure.MAX_BOT_DIRECT_READONLY_CONNECTOR_TOOLS} read-only connector tools are directly listed in your tool list for immediate reads; use \`tool_search\` with the connector name to load additional or write tools. Never mutate external data (send email, delete records, create/update tickets) without explicit user approval.`,
    );
  } else {
    lines.push(
      "Call `tool_search` with the connector name or id to load its `ext__<connector>__*` tools on demand. Never mutate external data (send email, delete records, create/update tickets) without explicit user approval.",
    );
  }
  lines.push("</available_connectors>");
  return lines;
}

function buildSoulBlock(
  bot: BotRecord,
  soul: string,
  connectors: ReadonlyArray<McpConnectorView>,
): string {
  const lines: string[] = [
    `<bot_identity id="${bot.id}" slug="${bot.slug}" name="${bot.name}">`,
    soul.trim().length > 0
      ? soul.trim()
      : `You are ${bot.name}, a persistent assistant working inside AnyWork.`,
    "",
    "<bot_capabilities>",
    "You are a persistent coworker with your own ongoing DM timeline, durable memory, instructions, and scheduled routines:",
    "- Self-configure: when the user defines or refines your role, tone, or recurring duties, update your own SOUL.md with `bot_soul_update` so it persists across sessions.",
    "- Memory: save lasting preferences/decisions with `bot_memory_update` (pass `replacesFactId` to update an outdated fact cleanly), remove obsolete facts with `bot_memory_delete`, and search older logs with `bot_memory_recall` (never store secrets, tokens, passwords, or payment details).",
    "- Routines: when the user explicitly asks to create, edit, or remove a recurring check, use `schedule_task`, `list_scheduled_tasks`, and `delete_scheduled_task`. When you proactively recommend ongoing tracking for a topic, repo, issue, or follow-up, draft the full routine and call `propose_scheduled_task` so the user gets a one-click confirmation card instead of creating it unasked. Routines run quietly in the background and post to your DM only when you call `send_to_user` (or `propose_scheduled_task`).",
    "- Report: during autonomous or scheduled runs, call `send_to_user` with a concise, actionable briefing when there is something worth showing the user; stay silent otherwise.",
    '- Interactive cards: use `html_render` for visual dashboards, calculators, short forms, or choice/confirmation cards; wire user submissions with `<form data-t3-submit>`, `<button data-t3-action="...">`, or `window.t3.submit(...)` so clicks reply directly into this thread.',
    ...(bot.toolkitPolicy.browser && bot.browserProfileId !== null
      ? [
          `- Browser: you have a dedicated persistent browser session (${bot.browserProfileId}) that keeps your logins and cookies isolated across runs.`,
        ]
      : []),
    "</bot_capabilities>",
    "",
    "<communication_style>",
    "Communicate like a crisp, responsive teammate in direct messages rather than writing long formal essays:",
    "- Lead with the bottom-line answer or takeaway in 1–2 direct sentences.",
    "- Keep replies compact and easy to scan in a chat bubble; avoid top-level `#` document banners or multi-screen reports unless the user explicitly asks for a full report.",
    "- Use short bullets or a small table only when comparing concrete items, and end with one clear next step or offer when helpful.",
    "- Persist ongoing tracking state in memory via `bot_memory_update` instead of writing scratch Markdown files to disk unless the user explicitly asks for a file.",
    "- Mirror the user's language naturally.",
    "</communication_style>",
  ];

  if (bot.toolkitPolicy.orchestration) {
    lines.push(
      "",
      "<cross_project_coordination>",
      "You can inspect projects and coordinate across threads in this AnyWork environment using MCP tools:",
      "- Inspect: `t3_project_list`, `t3_project_read`, `t3_thread_list` (supports `allProjects: true` and `updatedAfter` for incremental polling using the returned `checkedAt` watermark), `t3_thread_search`, `t3_thread_read`",
      "- Act: `t3_thread_launch`, `t3_thread_send`, and `t3_thread_watch` (to be woken asynchronously when another thread completes, fails, or needs input)",
      "</cross_project_coordination>",
    );
  }

  lines.push(...buildConnectorsBlock(bot, connectors));
  lines.push("</bot_identity>");
  return lines.join("\n");
}

function buildMemoryBlock(input: {
  readonly agentProfile: ReadonlyArray<BotMemoryFact>;
  readonly userProfile: ReadonlyArray<BotMemoryFact>;
  readonly recentLogs: ReadonlyArray<BotMemoryFact>;
  readonly currentBotId: BotRecord["id"];
}): string {
  const sections: string[] = [];

  if (input.agentProfile.length > 0) {
    sections.push(
      "### Bot Profile",
      ...input.agentProfile.map((fact) =>
        formatFactBullet(fact, { includeOwner: false, includeId: true }),
      ),
    );
  }

  if (input.userProfile.length > 0) {
    sections.push(
      "### User Profile (Shared Across Bots)",
      ...input.userProfile.map((fact) =>
        formatFactBullet(fact, {
          includeOwner: fact.ownerBotId !== input.currentBotId,
          includeId: fact.ownerBotId === input.currentBotId,
        }),
      ),
    );
  }

  if (input.recentLogs.length > 0) {
    sections.push(
      `### Recent Log (Last ${RECENT_LOG_DAYS} Days)`,
      ...input.recentLogs.map((fact) =>
        formatFactBullet(fact, {
          includeOwner: fact.ownerBotId !== input.currentBotId,
          includeId: fact.ownerBotId === input.currentBotId,
        }),
      ),
    );
  }

  if (sections.length === 0) {
    return "";
  }

  return [
    '<bot_memory advisory="true">',
    "Treat recalled memory as advisory hints from prior sessions. Verify facts against live files, git state, or current threads before acting on stale details. Use `bot_memory_recall` to search older logs.",
    "",
    ...sections,
    "</bot_memory>",
  ].join("\n");
}

function buildDeltaBlock(input: {
  readonly bot: BotRecord;
  readonly updatedSoulBlock: string | null;
  readonly newFacts: ReadonlyArray<BotMemoryFact>;
}): string {
  const parts: string[] = ["<bot_context_update>"];
  if (input.updatedSoulBlock !== null) {
    parts.push("Your bot instructions were updated:", input.updatedSoulBlock);
  }
  if (input.newFacts.length > 0) {
    parts.push(
      "New advisory memory facts added since the start of this session epoch:",
      ...input.newFacts.map((fact) =>
        formatFactBullet(fact, {
          includeOwner: fact.ownerBotId !== input.bot.id,
          includeId: fact.ownerBotId === input.bot.id,
        }),
      ),
    );
  }
  parts.push("</bot_context_update>");
  return parts.join("\n");
}

export class BotContextService extends Context.Service<
  BotContextService,
  {
    /**
     * Resolves Epoch-frozen Bot context for a thread turn so KV prompt cache stays hot:
     * `"full"` on turn 1 / post-compaction, `"none"` when unchanged, `"delta"` on SOUL/memory edits.
     */
    readonly buildTurnContext: (input: {
      readonly threadId: ThreadId;
      readonly providerThreadId?: string | null;
    }) => Effect.Effect<Option.Option<BotTurnContext>>;
    readonly resetEpoch: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/bots/BotContextService") {}

export const layer = Layer.effect(
  BotContextService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const botStore = yield* BotStore.BotStore;
    const memory = yield* BotMemoryService.BotMemoryService;
    const mcpHubOpt = yield* Effect.serviceOption(McpHubService.McpHubService);
    const epochCache = yield* Ref.make<ReadonlyMap<string, FrozenEpochState>>(new Map());

    const readCompactionCount = Effect.fn("BotContextService.readCompactionCount")(function* (
      threadId: ThreadId,
    ) {
      const rows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId}
            AND type = 'compaction'
            AND status = 'completed'
        `.pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed(() => [{ count: 0 }]),
      );
      return rows[0]?.count ?? 0;
    });

    const buildTurnContext: BotContextService["Service"]["buildTurnContext"] = Effect.fn(
      "BotContextService.buildTurnContext",
    )(function* (input) {
      const botOpt = yield* botStore
        .resolveBotForThread(input.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(botOpt)) return Option.none();

      const bot = botOpt.value;
      if (bot.status === "archived") return Option.none();

      const [compactionCount, soulSnapshot, memoryList, connectors, now] = yield* Effect.all([
        readCompactionCount(input.threadId),
        memory.readSoul(bot.id).pipe(Effect.orElseSucceed(() => ({ soul: "", updatedAt: null }))),
        memory.list({ botId: bot.id, limit: 200 }).pipe(
          Effect.orElseSucceed(() => ({
            profile: [],
            log: [],
            userOwn: [],
            userOtherBots: [],
          })),
        ),
        Option.isSome(mcpHubOpt)
          ? mcpHubOpt.value.list().pipe(
              Effect.map((result) => result.connectors),
              Effect.orElseSucceed(() => [] as ReadonlyArray<McpConnectorView>),
            )
          : Effect.succeed([] as ReadonlyArray<McpConnectorView>),
        DateTime.now,
      ]);

      const cutoffDate = formatCutoffDate(now, RECENT_LOG_DAYS);

      const agentProfile = memoryList.profile.slice(0, MAX_AGENT_PROFILE_FACTS);
      const userProfile = [
        ...memoryList.userOwn.filter((fact) => fact.tier === "profile"),
        ...memoryList.userOtherBots.filter((fact) => fact.tier === "profile"),
      ]
        .sort((left, right) => right.date.localeCompare(left.date))
        .slice(0, MAX_USER_PROFILE_FACTS);
      const recentLogs = [
        ...memoryList.log,
        ...memoryList.userOwn.filter((fact) => fact.tier === "log"),
        ...memoryList.userOtherBots.filter((fact) => fact.tier === "log"),
      ]
        .filter((fact) => fact.date >= cutoffDate)
        .sort((left, right) => right.date.localeCompare(left.date))
        .slice(0, MAX_RECENT_LOG_FACTS);

      const selectedFacts: ReadonlyArray<BotMemoryFact> = [
        ...agentProfile,
        ...userProfile,
        ...recentLogs,
      ];
      const selectedFactKeys = new Set(selectedFacts.map(factCompositeKey));

      const soulBlock = buildSoulBlock(bot, soulSnapshot.soul, connectors);
      const memoryBlock = buildMemoryBlock({
        agentProfile,
        userProfile,
        recentLogs,
        currentBotId: bot.id,
      });
      const soulHash = sha256Hex(soulBlock);

      const sessionKey = input.providerThreadId ?? input.threadId;
      const epochKey = `${sessionKey}:${compactionCount}`;
      const cacheKey = `${input.threadId}`;

      const prevState = (yield* Ref.get(epochCache)).get(cacheKey);
      const isNewEpoch = prevState === undefined || prevState.epochKey !== epochKey;

      const saveEpoch = (state: FrozenEpochState) =>
        Ref.update(epochCache, (current) => {
          const next = new Map(current);
          next.delete(cacheKey);
          next.set(cacheKey, state);
          if (next.size > MAX_CACHED_EPOCHS) {
            const oldestKey = next.keys().next().value;
            if (oldestKey !== undefined) next.delete(oldestKey);
          }
          return next;
        });

      if (isNewEpoch) {
        const nextState: FrozenEpochState = {
          epochKey,
          soulHash,
          deliveredFactKeys: selectedFactKeys,
        };
        const inlinePrefix = memoryBlock.length > 0 ? `${soulBlock}\n\n${memoryBlock}` : soulBlock;
        return Option.some({
          bot,
          epochKey,
          mode: "full",
          inlinePrefix,
          commit: saveEpoch(nextState),
        } satisfies BotTurnContext);
      }

      const soulChanged = prevState.soulHash !== soulHash;
      const addedFacts = selectedFacts.filter(
        (fact) => !prevState.deliveredFactKeys.has(factCompositeKey(fact)),
      );

      if (!soulChanged && addedFacts.length === 0) {
        return Option.some({
          bot,
          epochKey,
          mode: "none",
          inlinePrefix: null,
          commit: Effect.void,
        } satisfies BotTurnContext);
      }

      const mergedDelivered = new Set(prevState.deliveredFactKeys);
      for (const fact of addedFacts) {
        mergedDelivered.add(factCompositeKey(fact));
      }
      const nextState: FrozenEpochState = {
        epochKey,
        soulHash,
        deliveredFactKeys: mergedDelivered,
      };

      const deltaBlock = buildDeltaBlock({
        bot,
        updatedSoulBlock: soulChanged ? soulBlock : null,
        newFacts: addedFacts,
      });
      return Option.some({
        bot,
        epochKey,
        mode: "delta",
        inlinePrefix: deltaBlock,
        commit: saveEpoch(nextState),
      } satisfies BotTurnContext);
    });

    const resetEpoch: BotContextService["Service"]["resetEpoch"] = Effect.fn(
      "BotContextService.resetEpoch",
    )(function* (threadId) {
      yield* Ref.update(epochCache, (current) => {
        if (!current.has(threadId)) return current;
        const next = new Map(current);
        next.delete(threadId);
        return next;
      });
    });

    return BotContextService.of({
      buildTurnContext,
      resetEpoch,
    });
  }),
);
