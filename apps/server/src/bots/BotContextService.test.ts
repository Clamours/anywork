import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  IsoDateTime,
  McpConnectorId,
  type McpConnectorView,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpHubService from "../plugins/McpHubService.ts";
import * as BotContextService from "./BotContextService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";

const makeTestLayer = () =>
  BotContextService.layer.pipe(
    Layer.provideMerge(BotMemoryService.layer),
    Layer.provideMerge(BotStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-ctx-" }),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("BotContextService", () => {
  it.effect(
    "freezes context per epoch, skips unchanged turns, emits delta on edits, and re-folds after compaction",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const memory = yield* BotMemoryService.BotMemoryService;
        const context = yield* BotContextService.BotContextService;
        const sql = yield* SqlClient.SqlClient;

        const regularThread = ThreadId.make("thread_regular");
        expect(Option.isNone(yield* context.buildTurnContext({ threadId: regularThread }))).toBe(
          true,
        );

        const bot = yield* store.upsert({
          id: BotId.make("bot_ctx"),
          slug: BotSlug.make("ctx-bot"),
          name: "Context Bot",
          description: "Keeps prompt cache hot",
          avatar: DEFAULT_BOT_AVATAR,
          status: "active",
          homeProjectId: null,
          managedWorkspaceProjectId: null,
          primaryThreadId: null,
          lastReadAt: null,
          modelSelection: null,
          runtimeMode: "approval-required",
          interactionMode: "default",
          connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
          toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
          isolateNativeMcp: true,
          autoMemory: true,
          browserProfileId: null,
          createdAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
          updatedAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
        });

        const threadId = ThreadId.make("thread_bot_1");
        yield* store.bindThread({ threadId, botId: bot.id, role: "primary" });
        yield* memory.writeSoul(bot.id, "# Context Bot\nAlways verify before replying.");
        yield* memory.writeFact({
          botId: bot.id,
          scope: "agent",
          tier: "profile",
          content: "Track production alerts in #ops",
          source: "user",
        });

        // Turn 1 (attempt 1 fails before commit): retry still gets the full snapshot!
        const attempt1 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_1" }),
        );
        expect(attempt1.mode).toBe("full");

        // Turn 1 (attempt 2 succeeds & commits): full snapshot delivered and epoch committed.
        const turn1 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_1" }),
        );
        expect(turn1.mode).toBe("full");
        expect(turn1.inlinePrefix).toContain("<bot_identity");
        expect(turn1.inlinePrefix).toContain("<communication_style>");
        expect(turn1.inlinePrefix).toContain("Always verify before replying.");
        expect(turn1.inlinePrefix).toContain('<bot_memory advisory="true">');
        expect(turn1.inlinePrefix).toContain("Track production alerts in #ops");
        yield* turn1.commit;

        // Turn 2: unchanged -> none (KV cache prefix preserved)
        const turn2 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_1" }),
        );
        expect(turn2.mode).toBe("none");
        expect(turn2.inlinePrefix).toBeNull();
        yield* turn2.commit;

        // Turn 3: new fact added mid-epoch -> compact delta only
        yield* memory.writeFact({
          botId: bot.id,
          scope: "user",
          tier: "profile",
          content: "User is on UTC+8",
          source: "agent",
        });
        const turn3 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_1" }),
        );
        expect(turn3.mode).toBe("delta");
        expect(turn3.inlinePrefix).toContain("<bot_context_update>");
        expect(turn3.inlinePrefix).toContain("User is on UTC+8");
        expect(turn3.inlinePrefix).not.toContain("Track production alerts in #ops");
        yield* turn3.commit;

        // Turn 4: completed compaction item bumps epoch -> full re-fold
        yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'ti_comp_1', ${threadId}, NULL, NULL, 1, 'compaction', 'completed', '2026-11-30T00:01:00.000Z', '{}'
        )
      `;
        const turn4 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_1" }),
        );
        expect(turn4.mode).toBe("full");
        expect(turn4.inlinePrefix).toContain("Track production alerts in #ops");
        expect(turn4.inlinePrefix).toContain("User is on UTC+8");
        expect(turn4.inlinePrefix).toContain("updatedAfter");
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "injects allowed enabled MCP connectors and emits a delta when connectorPolicy changes",
    () => {
      const connectors: ReadonlyArray<McpConnectorView> = [
        {
          id: McpConnectorId.make("gmail"),
          name: "Gmail",
          description: "Read and search mailbox messages",
          enabled: true,
          source: "catalog",
          transport: {
            kind: "http",
            url: "https://gmail.mcp.example",
            authMode: "oauth",
            headers: {},
            secretHeaderKeys: [],
            bearerConfigured: false,
            bearerMode: "unset",
          },
          status: "connected",
          tools: [
            {
              name: "list_messages",
              proxyToolName: "ext__gmail__list_messages",
              readOnly: true,
              hasUiApp: false,
            },
            {
              name: "send_message",
              proxyToolName: "ext__gmail__send_message",
              readOnly: false,
              hasUiApp: false,
            },
          ],
          toolCount: 2,
          uiAppCount: 0,
          updatedAt: "2026-11-30T00:00:00.000Z",
        },
        {
          id: McpConnectorId.make("linear"),
          name: "Linear",
          description: "Issue tracker",
          enabled: true,
          source: "catalog",
          transport: {
            kind: "http",
            url: "https://linear.mcp.example",
            authMode: "oauth",
            headers: {},
            secretHeaderKeys: [],
            bearerConfigured: false,
            bearerMode: "unset",
          },
          status: "auth_required",
          tools: [],
          toolCount: 0,
          uiAppCount: 0,
          updatedAt: "2026-11-30T00:00:00.000Z",
        },
        {
          id: McpConnectorId.make("slack"),
          name: "Slack",
          enabled: false,
          source: "catalog",
          transport: {
            kind: "http",
            url: "https://slack.mcp.example",
            authMode: "oauth",
            headers: {},
            secretHeaderKeys: [],
            bearerConfigured: false,
            bearerMode: "unset",
          },
          status: "disabled",
          tools: [],
          toolCount: 0,
          uiAppCount: 0,
          updatedAt: "2026-11-30T00:00:00.000Z",
        },
      ];

      const mockHub = Layer.mock(McpHubService.McpHubService)({
        list: () => Effect.succeed({ connectors, catalog: [] }),
      });

      const layer = BotContextService.layer.pipe(
        Layer.provideMerge(mockHub),
        Layer.provideMerge(BotMemoryService.layer),
        Layer.provideMerge(BotStore.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-ctx-mcp-" }),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      return Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const context = yield* BotContextService.BotContextService;
        const bot = yield* store.upsert({
          id: BotId.make("bot_conn"),
          slug: BotSlug.make("conn-bot"),
          name: "Partner Bot",
          description: "Connector-aware partner",
          avatar: DEFAULT_BOT_AVATAR,
          status: "active",
          homeProjectId: null,
          managedWorkspaceProjectId: null,
          primaryThreadId: null,
          lastReadAt: null,
          modelSelection: null,
          runtimeMode: "approval-required",
          interactionMode: "default",
          connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
          toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
          isolateNativeMcp: true,
          autoMemory: true,
          browserProfileId: null,
          createdAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
          updatedAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
        });
        const threadId = ThreadId.make("thread_bot_conn");
        yield* store.bindThread({ threadId, botId: bot.id, role: "primary" });

        const turn1 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_conn" }),
        );
        expect(turn1.mode).toBe("full");
        expect(turn1.inlinePrefix).toContain("<available_connectors>");
        expect(turn1.inlinePrefix).toContain(
          "**Gmail** (`gmail`, connected, 1 read-only / 2 total tools)",
        );
        expect(turn1.inlinePrefix).toContain("`ext__gmail__list_messages`");
        expect(turn1.inlinePrefix).toContain("**Linear** (`linear`, auth_required)");
        expect(turn1.inlinePrefix).not.toContain("Slack");
        expect(turn1.inlinePrefix).toContain("directly listed in your tool list");
        yield* turn1.commit;

        // Restricting connector policy & turning off direct exposure triggers a delta update.
        yield* store.upsert({
          ...bot,
          connectorPolicy: {
            mode: "allowlist",
            connectorIds: [McpConnectorId.make("gmail")],
            exposeReadOnlyToolsDirectly: false,
          },
          updatedAt: IsoDateTime.make("2026-11-30T00:05:00.000Z"),
        });

        const turn2 = Option.getOrThrow(
          yield* context.buildTurnContext({ threadId, providerThreadId: "pt_conn" }),
        );
        expect(turn2.mode).toBe("delta");
        expect(turn2.inlinePrefix).toContain("**Gmail**");
        expect(turn2.inlinePrefix).not.toContain("**Linear**");
        expect(turn2.inlinePrefix).toContain("Call `tool_search`");
      }).pipe(Effect.provide(layer));
    },
  );
});
