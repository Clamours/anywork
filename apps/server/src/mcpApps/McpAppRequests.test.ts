import {
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  type McpAppRequestError,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { buildMcpHubProxyToolName, mcpHubServerId } from "@t3tools/shared/mcpHub";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHubService from "../plugins/McpHubService.ts";
import type { UpstreamMcpTool } from "../plugins/McpUpstreamClient.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";
import * as McpAppRequests from "./McpAppRequests.ts";

const threadId = ThreadId.make("thread-app");
const itemId = TurnItemId.make("item-app");
const providerThreadId = ProviderThreadId.make("provider-thread-app");
const providerSessionId = ProviderSessionId.make("provider-session-app");
const forkId = ThreadId.make("thread-fork");
const unrelatedId = ThreadId.make("thread-unrelated");
const deepForkId = (depth: number) => ThreadId.make(`thread-deep-${depth}`);
const deepParent = (id: ThreadId): ThreadId | null => {
  const match = /^thread-deep-(\d+)$/.exec(id);
  if (match === null) return null;
  const depth = Number(match[1]);
  return depth === 1 ? threadId : deepForkId(depth - 1);
};

const appItem = (output: unknown, toolName = "weather.get_weather"): OrchestrationV2TurnItem => ({
  id: itemId,
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe(0),
  type: "dynamic_tool",
  toolName,
  input: {},
  output,
});

const app = {
  attachmentId: "thread-app-00000000-0000-0000-0000-000000000000-html",
  server: "weather",
  tool: "get_weather",
  resourceUri: "ui://weather/dashboard",
};

const storedContext = new Map<string, string>();

function makeLayer(input: {
  readonly item: OrchestrationV2TurnItem | null;
  readonly mcpApps?: ProviderAdapter.ProviderAdapterV2McpApps;
  readonly mcpHub?: McpHubService.McpHubService["Service"];
  readonly live?: boolean;
}) {
  const baseDeps = Layer.mergeAll(
    Layer.mock(McpAppModelContext.McpAppModelContext)({
      set: (entry) =>
        Effect.sync(() => {
          const key = `${entry.threadId}/${entry.itemId}`;
          if (entry.text.trim() === "") storedContext.delete(key);
          else storedContext.set(key, entry.text);
        }),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getTurnItem: () => Effect.succeed(input.item),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadRecords: (id: ThreadId) =>
        Effect.succeed({
          thread: {
            lineage:
              deepParent(id) !== null
                ? {
                    parentThreadId: deepParent(id),
                    relationshipToParent: "fork",
                    rootThreadId: threadId,
                  }
                : id === forkId
                  ? {
                      parentThreadId: threadId,
                      relationshipToParent: "fork",
                      rootThreadId: threadId,
                    }
                  : { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
          },
          providerThreads: [
            { id: providerThreadId, providerSessionId } as OrchestrationV2ProviderThread,
          ],
        } as never),
    }),
    Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
      get: () =>
        Effect.succeed(
          input.live === false
            ? Option.none()
            : Option.some(
                (input.mcpApps === undefined
                  ? {}
                  : {
                      mcpApps: input.mcpApps,
                    }) as ProviderAdapter.ProviderAdapterV2SessionRuntime,
              ),
        ),
    }),
  );
  return McpAppRequests.layer.pipe(
    Layer.provide(
      input.mcpHub === undefined
        ? baseDeps
        : Layer.mergeAll(baseDeps, Layer.succeed(McpHubService.McpHubService, input.mcpHub)),
    ),
  );
}

const reason = <A, R>(effect: Effect.Effect<A, McpAppRequestError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

describe("McpAppRequests", () => {
  const calls: Array<{ server: string; tool: string }> = [];
  const mcpApps: ProviderAdapter.ProviderAdapterV2McpApps = {
    listTools: () =>
      Effect.succeed([
        { name: "refresh", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
        {
          name: "model_only",
          inputSchema: { type: "object" },
          _meta: { ui: { visibility: ["model"] } },
        },
      ]),
    callTool: (input) =>
      Effect.sync(() => {
        calls.push({ server: input.server, tool: input.tool });
        return { content: [{ type: "text", text: "ok" }] };
      }),
    readResource: () => Effect.succeed({ contents: [] }),
  };

  it.effect("calls tools on the app's own server and reports their read-only hint", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const result = yield* requests.callTool({
        threadId,
        itemId,
        name: "refresh",
        arguments: {},
      });
      assert.deepEqual(result, { content: [{ type: "text", text: "ok" }] });
      assert.deepEqual(calls.at(-1), { server: "weather", tool: "refresh" });
      assert.deepEqual(yield* requests.toolInfo({ threadId, itemId, name: "refresh" }), {
        callable: true,
        readOnly: true,
        tool: {
          name: "refresh",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      });
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), mcpApps }))),
  );

  it.effect("refuses tools hidden from apps or missing from the server", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const before = calls.length;
      for (const name of ["model_only", "unknown"]) {
        assert.equal(
          yield* reason(requests.callTool({ threadId, itemId, name, arguments: {} })),
          "tool-not-callable",
        );
      }
      assert.equal(calls.length, before);
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), mcpApps }))),
  );

  it.effect("reports a provider whose process has stopped as a stopped session", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      assert.equal(
        yield* reason(requests.readResource({ threadId, itemId, uri: "ui://weather/app.html" })),
        "session-stopped",
      );
    }).pipe(
      Effect.provide(
        makeLayer({
          item: appItem({ t3McpApp: app }),
          mcpApps: {
            ...mcpApps,
            readResource: () =>
              Effect.fail(
                new ProviderAdapter.ProviderAdapterSessionStoppedError({
                  driver: ProviderDriverKind.make("claudeAgent"),
                }),
              ),
          },
        }),
      ),
    ),
  );

  it.effect("keeps each app's latest model context, without a live session", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const own = { threadId, itemId, conversationThreadId: threadId };
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "  indented value  " }],
      });
      assert.equal(storedContext.get(`${threadId}/${itemId}`), "  indented value  ");
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "Filtered to overdue" }],
        structuredContent: { filter: "overdue" },
      });
      assert.equal(
        storedContext.get(`${threadId}/${itemId}`),
        'Filtered to overdue\n{"filter":"overdue"}',
      );
      assert.equal(
        yield* reason(
          requests.updateModelContext({ ...own, content: [{ type: "image", data: "x" }] }),
        ),
        "unsupported-content",
      );
      assert.equal(
        yield* reason(
          requests.updateModelContext({
            ...own,
            content: [{ type: "text", text: "表".repeat(6000) }],
          }),
        ),
        "request-failed",
      );
      yield* requests.updateModelContext(own);
      assert.isFalse(storedContext.has(`${threadId}/${itemId}`));
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), live: false }))),
  );

  it.effect("stores a fork's model context under the fork, and refuses unrelated threads", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const content = [{ type: "text", text: "Seen from the fork" }];
      yield* requests.updateModelContext({
        threadId,
        itemId,
        conversationThreadId: forkId,
        content,
      });
      assert.equal(storedContext.get(`${forkId}/${itemId}`), "Seen from the fork");
      assert.isFalse(storedContext.has(`${threadId}/${itemId}`));
      assert.equal(
        yield* reason(
          requests.updateModelContext({
            threadId,
            itemId,
            conversationThreadId: unrelatedId,
            content,
          }),
        ),
        "not-an-app",
      );
      yield* requests.updateModelContext({
        threadId,
        itemId,
        conversationThreadId: deepForkId(70),
        content,
      });
      assert.isTrue(storedContext.has(`${deepForkId(70)}/${itemId}`));
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), live: false }))),
  );

  it.effect("routes t3-hub MCP Apps through McpHubService without a live provider session", () => {
    const hubCalls: Array<{ connectorId: string; toolName: string }> = [];
    const hubTools = new Map<string, UpstreamMcpTool>([
      [
        "refresh_board",
        {
          name: "refresh_board",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      ],
      [
        "model_only",
        {
          name: "model_only",
          inputSchema: { type: "object" },
          _meta: { ui: { visibility: ["model"] } },
        },
      ],
    ]);
    const mcpHub = {
      findConnectorTool: (_connectorId: string, toolName: string) =>
        Effect.succeed(hubTools.get(toolName)),
      callConnectorTool: (connectorId: string, toolName: string) =>
        Effect.sync(() => {
          hubCalls.push({ connectorId, toolName });
          return { content: [{ type: "text", text: "hub-ok" }] };
        }),
      readConnectorResource: (_connectorId: string, uri: string) =>
        Effect.succeed({
          contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<h1>Board</h1>" }],
        }),
    } as unknown as McpHubService.McpHubService["Service"];

    const hubItem: OrchestrationV2TurnItem = appItem(
      {
        t3McpApp: {
          attachmentId: "thread-app-00000000-0000-0000-0000-000000000001-html",
          server: mcpHubServerId("mock-notion"),
          tool: "search_pages",
          resourceUri: "ui://mock-notion/board.html",
        },
      },
      `mcp__t3-code__${buildMcpHubProxyToolName("mock-notion", "search_pages")}`,
    );

    return Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const info = yield* requests.toolInfo({ threadId, itemId, name: "refresh_board" });
      assert.equal(info.callable, true);
      assert.equal(info.readOnly, true);

      const callRes = yield* requests.callTool({
        threadId,
        itemId,
        name: "refresh_board",
        arguments: { filter: "open" },
      });
      assert.deepEqual(callRes, { content: [{ type: "text", text: "hub-ok" }] });
      assert.deepEqual(hubCalls, [{ connectorId: "mock-notion", toolName: "refresh_board" }]);

      const resource = yield* requests.readResource({
        threadId,
        itemId,
        uri: "ui://mock-notion/board.html",
      });
      assert.equal(resource.contents.length, 1);

      // Server-side visibility enforcement still blocks model-only and missing tools.
      assert.equal(
        yield* reason(requests.callTool({ threadId, itemId, name: "model_only", arguments: {} })),
        "tool-not-callable",
      );
      assert.equal(
        yield* reason(requests.callTool({ threadId, itemId, name: "unknown", arguments: {} })),
        "tool-not-callable",
      );
    }).pipe(Effect.provide(makeLayer({ item: hubItem, mcpHub, live: false })));
  });
});
