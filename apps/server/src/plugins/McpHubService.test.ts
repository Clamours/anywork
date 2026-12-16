import { McpConnectorId, ThreadId, type McpConnectorView } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { MCP_APP_MIME_TYPE, MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { buildMcpHubProxyToolName, mcpHubServerId } from "@t3tools/shared/mcpHub";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeServices } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpHubService from "./McpHubService.ts";
import * as McpOAuthClient from "./McpOAuthClient.ts";

const decodeConnectorId = Schema.decodeSync(McpConnectorId);

function createInMemoryUpstreamFetch() {
  const receivedHeaders: Array<Record<string, string>> = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const hdrs: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        hdrs[k.toLowerCase()] = v;
      }
    }
    receivedHeaders.push(hdrs);

    const bodyText = typeof init?.body === "string" ? init.body : "";
    const msg = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
    const method = msg.method;
    const id = msg.id;

    if (method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }

    const responseHeaders = {
      "content-type": "application/json",
      "mcp-session-id": "mock-session-1",
    };

    if (method === "initialize") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "mock-notion", version: "1.0.0" },
          },
        }),
        { status: 200, headers: responseHeaders },
      );
    }

    if (method === "tools/list") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            tools: [
              {
                name: "search_pages",
                title: "Search pages",
                description: "Search Notion pages and return an interactive board view",
                inputSchema: {
                  type: "object",
                  properties: { query: { type: "string" } },
                  required: ["query"],
                },
                annotations: { readOnlyHint: true },
                _meta: {
                  ui: {
                    resourceUri: "ui://mock-notion/board.html",
                    visibility: ["model", "app"],
                  },
                },
              },
            ],
          },
        }),
        { status: 200, headers: responseHeaders },
      );
    }

    if (method === "tools/call") {
      const params = (msg.params ?? {}) as {
        readonly name?: string;
        readonly arguments?: Record<string, unknown>;
      };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: `Matched pages for ${String(params.arguments?.query ?? "")}`,
              },
            ],
            structuredContent: {
              hits: [{ id: "pg_1", title: "Q4 Plan" }],
            },
            isError: false,
          },
        }),
        { status: 200, headers: responseHeaders },
      );
    }

    if (method === "resources/read") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: "ui://mock-notion/board.html",
                mimeType: MCP_APP_MIME_TYPE,
                text: "<!doctype html><html><body><h1>Mock Board</h1></body></html>",
              },
            ],
          },
        }),
        { status: 200, headers: responseHeaders },
      );
    }

    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown" } }),
      { status: 404, headers: responseHeaders },
    );
  };

  return { fetchImpl, receivedHeaders };
}

describe("McpHubService", () => {
  it.effect(
    "connects an upstream HTTP MCP server, redacts secrets, registers proxy tools, and serves MCP Apps",
    () => {
      const { fetchImpl, receivedHeaders } = createInMemoryUpstreamFetch();
      const registeredTools = new Map<string, McpHubService.McpHubProxyToolRegistration>();
      let notifyCount = 0;

      const testLayer = McpHubService.layerWithOptions({ fetchImplementation: fetchImpl }).pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-hub-test-" }),
        ),
        Layer.provideMerge(FetchHttpClient.layer),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* McpHubService.McpHubService;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;

          yield* hub.attachToolRegistrar({
            registerTool: (registration) =>
              Effect.sync(() => {
                registeredTools.set(registration.proxyToolName, registration);
              }),
            notifyToolsChanged: () =>
              Effect.sync(() => {
                notifyCount += 1;
              }),
          });

          const saved: McpConnectorView = yield* hub.upsert({
            id: decodeConnectorId("mock-notion"),
            name: "Mock Notion",
            description: "Test upstream connector",
            enabled: true,
            transport: {
              kind: "http",
              url: "https://mcp.mock-notion.test/mcp",
              authMode: "bearer",
              bearerToken: { kind: "literal", value: "secret-token-xyz" },
              headers: { "x-workspace": "acme" },
            },
          });

          expect(saved.status).toBe("connected");
          expect(saved.toolCount).toBe(1);
          expect(saved.uiAppCount).toBe(1);
          expect(saved.transport.kind).toBe("http");
          if (saved.transport.kind === "http") {
            expect(saved.transport.bearerConfigured).toBe(true);
            expect(saved.transport.bearerMode).toBe("literal");
          }

          // Plaintext bearer token must never be persisted to connectors.json.
          const persisted = yield* fs.readFileString(
            path.join(config.stateDir, "plugins", "connectors.json"),
          );
          expect(persisted).not.toContain("secret-token-xyz");

          // Upstream received the bearer header and custom header.
          expect(
            receivedHeaders.some(
              (h) => h.authorization === "Bearer secret-token-xyz" && h["x-workspace"] === "acme",
            ),
          ).toBe(true);

          // Proxy tool registered via registrar and discoverable.
          const proxyName = buildMcpHubProxyToolName("mock-notion", "search_pages");
          const registered = registeredTools.get(proxyName);
          expect(registered).toBeDefined();
          expect(registered?.isEnabled()).toBe(true);
          expect(notifyCount).toBeGreaterThan(0);
          expect(yield* hub.isProxyToolActive(proxyName)).toBe(true);

          // Direct Hub backing for MCP Apps works across all providers.
          const foundTool = yield* hub.findConnectorTool("mock-notion", "search_pages");
          expect(foundTool?.name).toBe("search_pages");

          const callResult = yield* hub.callConnectorTool("mock-notion", "search_pages", {
            query: "Q4",
          });
          expect(callResult.isError).toBe(false);

          const resource = yield* hub.readConnectorResource(
            "mock-notion",
            "ui://mock-notion/board.html",
          );
          expect(resource.contents).toHaveLength(1);

          // Verify cross-provider MCP App reference validation accepts Hub server refs.
          const appRef = mcpAppFromToolItem({
            toolName: `mcp__t3-code__${proxyName}`,
            output: {
              structuredContent: {
                [MCP_APP_OUTPUT_KEY]: {
                  attachmentId: `${ThreadId.make("thread_1")}-html-1`,
                  server: mcpHubServerId("mock-notion"),
                  tool: "search_pages",
                  resourceUri: "ui://mock-notion/board.html",
                },
              },
            },
          });
          expect(appRef?.server).toBe("t3-hub:mock-notion");

          // Disabling hides the proxy tool immediately.
          const disabled = yield* hub.setEnabled({
            id: decodeConnectorId("mock-notion"),
            enabled: false,
          });
          expect(disabled.status).toBe("disabled");
          expect(registered?.isEnabled()).toBe(false);
          expect(yield* hub.isProxyToolActive(proxyName)).toBe(false);

          // Removing deletes the connector cleanly.
          yield* hub.remove({ id: decodeConnectorId("mock-notion") });
          const afterDelete = yield* hub.list();
          expect(afterDelete.connectors).toHaveLength(0);
          expect(afterDelete.catalog.length).toBeGreaterThan(0);
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "completes OAuth 2.1 discovery, DCR, PKCE callback exchange, and sign-out for remote connectors",
    () => {
      const authServerOrigin = "https://auth.mock-linear.test";
      const mcpUrl = "https://mcp.mock-linear.test/mcp";
      const issuedAccessToken = "oauth-access-token-1";

      const oauthFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const hdrs = new Headers(init?.headers);

        if (url === `${new URL(mcpUrl).origin}/.well-known/oauth-protected-resource/mcp`) {
          return new Response(
            JSON.stringify({
              resource: mcpUrl,
              authorization_servers: [authServerOrigin],
              scopes_supported: ["read", "write"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        if (url === `${authServerOrigin}/.well-known/oauth-authorization-server`) {
          return new Response(
            JSON.stringify({
              issuer: authServerOrigin,
              authorization_endpoint: `${authServerOrigin}/authorize`,
              token_endpoint: `${authServerOrigin}/token`,
              registration_endpoint: `${authServerOrigin}/register`,
              scopes_supported: ["read", "write"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        if (url === `${authServerOrigin}/register`) {
          return new Response(
            JSON.stringify({
              client_id: "dcr-client-123",
              client_secret: "dcr-secret-456",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          );
        }

        if (url === `${authServerOrigin}/token`) {
          const rawBody =
            typeof init?.body === "string"
              ? init.body
              : init?.body instanceof Uint8Array
                ? new TextDecoder().decode(init.body)
                : init?.body instanceof ArrayBuffer
                  ? new TextDecoder().decode(new Uint8Array(init.body))
                  : "";
          const body = new URLSearchParams(rawBody);
          expect(body.get("grant_type")).toBe("authorization_code");
          expect(body.get("client_id")).toBe("dcr-client-123");
          expect(body.get("code")).toBe("auth-code-xyz");
          expect(body.get("code_verifier")).toBeTruthy();
          return new Response(
            JSON.stringify({
              access_token: issuedAccessToken,
              refresh_token: "oauth-refresh-token-1",
              token_type: "Bearer",
              expires_in: 3600,
              scope: "read write",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        if (url === mcpUrl) {
          if (hdrs.get("authorization") !== `Bearer ${issuedAccessToken}`) {
            return new Response(JSON.stringify({ error: "unauthorized" }), {
              status: 401,
              headers: {
                "content-type": "application/json",
                "www-authenticate": `Bearer resource_metadata="${new URL(mcpUrl).origin}/.well-known/oauth-protected-resource/mcp", scope="read"`,
              },
            });
          }
          const bodyText = typeof init?.body === "string" ? init.body : "";
          const msg = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
          if (msg.method === "notifications/initialized") {
            return new Response(null, { status: 202 });
          }
          if (msg.method === "initialize") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: { tools: {} },
                  serverInfo: { name: "mock-linear", version: "1.0.0" },
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (msg.method === "tools/list") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  tools: [
                    {
                      name: "list_issues",
                      description: "List Linear issues",
                      inputSchema: { type: "object", properties: {} },
                    },
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
        }

        return new Response("not found", { status: 404 });
      };

      const testLayer = McpHubService.layerWithOptions({ fetchImplementation: oauthFetch }).pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-oauth-test-" }),
        ),
        Layer.provideMerge(
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, oauthFetch)),
          ),
        ),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* McpHubService.McpHubService;
          const id = decodeConnectorId("mock-linear");

          // Initial connect without tokens enters auth_required.
          const initial = yield* hub.upsert({
            id,
            name: "Mock Linear",
            enabled: true,
            transport: {
              kind: "http",
              url: mcpUrl,
              authMode: "oauth",
              headers: {},
            },
          });
          expect(initial.status).toBe("auth_required");
          expect(initial.oauthState).toBeUndefined();

          // Start OAuth flow: discovers PRM -> AS metadata -> DCR -> PKCE auth URL.
          const started = yield* hub.startOAuth({
            id,
            callbackOrigin: "https://t3.example.test",
          });
          expect(started.kind).toBe("authorization_code");
          if (started.kind !== "authorization_code") {
            throw new Error("Expected authorization_code flow");
          }
          const authUrl = new URL(started.authorizationUrl);
          expect(authUrl.origin).toBe(authServerOrigin);
          expect(authUrl.searchParams.get("client_id")).toBe("dcr-client-123");
          expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
          expect(started.redirectUri).toBe("https://t3.example.test/oauth/mcp-connector/callback");

          // Complete callback: exchanges code + verifier, stores encrypted tokens, connects upstream.
          const state = authUrl.searchParams.get("state");
          expect(state).toBeTruthy();
          const connected = yield* hub.completeOAuth({
            id,
            callbackUrl: `${started.redirectUri}?code=auth-code-xyz&state=${encodeURIComponent(state!)}`,
          });
          expect(connected.status).toBe("connected");
          expect(connected.oauthState?.connected).toBe(true);
          expect(connected.toolCount).toBe(1);

          // Disconnecting OAuth revokes local tokens and returns connector to auth_required.
          const disconnected = yield* hub.disconnectOAuth({ id });
          expect(disconnected.status).toBe("auth_required");
          expect(disconnected.oauthState).toBeUndefined();
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "preserves omitted secretHeaders on partial edits and lists only readOnlyHint proxy tools",
    () => {
      const receivedHeaders: Array<Record<string, string>> = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        const hdrs: Record<string, string> = {};
        if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
          for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
            hdrs[k.toLowerCase()] = v;
          }
        }
        receivedHeaders.push(hdrs);
        const msg = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (msg.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: msg.id,
            result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
          });
        }
        if (msg.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "read_doc",
                  description: "Read doc",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true },
                },
                {
                  name: "delete_doc",
                  description: "Delete doc",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: false },
                },
              ],
            },
          });
        }
        return Response.json({ jsonrpc: "2.0", id: msg.id, result: {} });
      };

      const testLayer = McpHubService.layerWithOptions({ fetchImplementation: fetchImpl }).pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-secret-keep-" }),
        ),
        Layer.provideMerge(FetchHttpClient.layer),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* McpHubService.McpHubService;
          const id = decodeConnectorId("docs-api");
          yield* hub.upsert({
            id,
            name: "Docs API",
            enabled: true,
            transport: {
              kind: "http",
              url: "https://mcp.docs.test/mcp",
              authMode: "none",
              headers: { "x-region": "us" },
              secretHeaders: {
                "x-api-key": { kind: "literal", value: "top-secret-key" },
              },
            },
          });
          expect(receivedHeaders.some((h) => h["x-api-key"] === "top-secret-key")).toBe(true);
          receivedHeaders.length = 0;

          // Partial edit omitting secretHeaders must preserve existing secretHeaders.
          yield* hub.upsert({
            id,
            name: "Docs API Renamed",
            enabled: true,
            transport: {
              kind: "http",
              url: "https://mcp.docs.test/mcp",
              authMode: "none",
              headers: { "x-region": "eu" },
            },
          });
          expect(
            receivedHeaders.some(
              (h) => h["x-api-key"] === "top-secret-key" && h["x-region"] === "eu",
            ),
          ).toBe(true);

          const readOnlyNames = yield* hub.listReadOnlyProxyToolNames();
          expect(readOnlyNames).toEqual([buildMcpHubProxyToolName("docs-api", "read_doc")]);
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect("falls back to legacy HTTP+SSE transport when Streamable HTTP POST returns 405", () => {
    const encoder = new TextEncoder();
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const sendSse = (event: string, data: string) => {
      sseController?.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`));
    };

    const legacyFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url === "https://legacy.mcp.test/sse" && method === "POST") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      if (url === "https://legacy.mcp.test/sse" && method === "GET") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseController = controller;
            sendSse("endpoint", "/messages?sessionId=legacy-1");
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (url === "https://legacy.mcp.test/messages?sessionId=legacy-1" && method === "POST") {
        const msg = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (msg.method === "initialize") {
          sendSse(
            "message",
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } },
            }),
          );
        } else if (msg.method === "tools/list") {
          sendSse(
            "message",
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                tools: [
                  {
                    name: "ping_legacy",
                    description: "Legacy SSE tool",
                    inputSchema: { type: "object", properties: {} },
                    annotations: { readOnlyHint: true },
                  },
                ],
              },
            }),
          );
        } else if (msg.method === "tools/call") {
          sendSse(
            "message",
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { content: [{ type: "text", text: "pong-legacy" }], isError: false },
            }),
          );
        }
        return new Response(null, { status: 202 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const testLayer = McpHubService.layerWithOptions({ fetchImplementation: legacyFetch }).pipe(
      Layer.provideMerge(McpOAuthClient.layer),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-legacy-sse-" }),
      ),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(NodeCrypto.layer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* McpHubService.McpHubService;
        const saved = yield* hub.upsert({
          id: decodeConnectorId("legacy-sse"),
          name: "Legacy SSE",
          enabled: true,
          transport: {
            kind: "http",
            url: "https://legacy.mcp.test/sse",
            authMode: "none",
            headers: {},
          },
        });
        expect(saved.status).toBe("connected");
        expect(saved.toolCount).toBe(1);
        const result = yield* hub.callConnectorTool("legacy-sse", "ping_legacy", {});
        expect(result.isError).toBe(false);
        expect(result.content).toEqual([{ type: "text", text: "pong-legacy" }]);
        sseController?.close();
      }),
    ).pipe(Effect.provide(testLayer));
  });

  it.effect(
    "reuses cached OAuth DCR client and transitions to auth_required when upstream returns 401",
    () => {
      const authOrigin = "https://auth.dcr-cache.test";
      const mcpUrl = "https://mcp.dcr-cache.test/mcp";
      let registerCalls = 0;
      let revokeAccess = false;

      const oauthFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === `${new URL(mcpUrl).origin}/.well-known/oauth-protected-resource/mcp`) {
          return Response.json({ resource: mcpUrl, authorization_servers: [authOrigin] });
        }
        if (url === `${authOrigin}/.well-known/oauth-authorization-server`) {
          return Response.json({
            issuer: authOrigin,
            authorization_endpoint: `${authOrigin}/authorize`,
            token_endpoint: `${authOrigin}/token`,
            registration_endpoint: `${authOrigin}/register`,
          });
        }
        if (url === `${authOrigin}/register`) {
          registerCalls += 1;
          return Response.json({ client_id: `dcr-${registerCalls}` }, { status: 201 });
        }
        if (url === `${authOrigin}/token`) {
          return Response.json({
            access_token: "token-ok",
            token_type: "Bearer",
            expires_in: 3600,
          });
        }
        if (url === mcpUrl) {
          if (revokeAccess) {
            return new Response("Unauthorized", { status: 401 });
          }
          const msg = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
          if (msg.method === "notifications/initialized")
            return new Response(null, { status: 202 });
          if (msg.method === "initialize") {
            return Response.json({
              jsonrpc: "2.0",
              id: msg.id,
              result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
            });
          }
          if (msg.method === "tools/list") {
            return Response.json({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                tools: [
                  { name: "list_items", description: "List", inputSchema: { type: "object" } },
                ],
              },
            });
          }
          return Response.json({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: "ok" }], isError: false },
          });
        }
        return new Response("Not Found", { status: 404 });
      };

      const testLayer = McpHubService.layerWithOptions({ fetchImplementation: oauthFetch }).pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-oauth-401-" }),
        ),
        Layer.provideMerge(
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, oauthFetch)),
          ),
        ),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* McpHubService.McpHubService;
          const id = decodeConnectorId("dcr-cache");
          yield* hub.upsert({
            id,
            name: "DCR Cache",
            enabled: true,
            transport: { kind: "http", url: mcpUrl, authMode: "oauth", headers: {} },
          });

          const firstStart = yield* hub.startOAuth({
            id,
            callbackOrigin: "https://t3.example.test",
          });
          const secondStart = yield* hub.startOAuth({
            id,
            callbackOrigin: "https://t3.example.test",
          });
          expect(firstStart.kind).toBe("authorization_code");
          expect(secondStart.kind).toBe("authorization_code");
          if (secondStart.kind !== "authorization_code") {
            throw new Error("Expected authorization_code flow");
          }
          expect(registerCalls).toBe(1);
          expect(new URL(firstStart.authorizationUrl).searchParams.get("client_id")).toBe("dcr-1");
          expect(new URL(secondStart.authorizationUrl).searchParams.get("client_id")).toBe("dcr-1");

          const state = new URL(secondStart.authorizationUrl).searchParams.get("state")!;
          const connected = yield* hub.completeOAuth({
            id,
            callbackUrl: `${secondStart.redirectUri}?code=abc&state=${encodeURIComponent(state)}`,
          });
          expect(connected.status).toBe("connected");

          // Simulate upstream revoking access token -> 401 moves connector back to auth_required.
          revokeAccess = true;
          const failed = yield* hub
            .callConnectorTool("dcr-cache", "list_items", {})
            .pipe(Effect.flip);
          expect(failed.code).toBe("oauth_error");
          const listed = yield* hub.list();
          expect(listed.connectors.find((c) => c.id === id)?.status).toBe("auth_required");
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "discovers and imports local Codex and Claude MCP configs without leaking secrets or overwriting silently",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-mcp-import-" });
          const codexHome = path.join(tempRoot, ".codex");
          const homeDir = path.join(tempRoot, "home");
          const workspaceDir = path.join(tempRoot, "workspace");
          yield* fs.makeDirectory(codexHome, { recursive: true });
          yield* fs.makeDirectory(homeDir, { recursive: true });
          yield* fs.makeDirectory(workspaceDir, { recursive: true });

          yield* fs.writeFileString(
            path.join(codexHome, "config.toml"),
            [
              "[mcp_servers.t3-code]",
              'url = "http://127.0.0.1:3774/mcp"',
              "",
              '[mcp_servers."my.notion"]',
              'url = "https://mcp.notion.com/mcp"',
              "",
              "[mcp_servers.github]",
              'url = "https://api.githubcopilot.com/mcp/"',
              "[mcp_servers.github.http_headers]",
              'Authorization = "Bearer ghp_super_secret"',
              'X-Custom = "public-val"',
              "",
              "[mcp_servers.local-stdio]",
              'command = "npx"',
              'args = ["-y", "@modelcontextprotocol/server-memory"]',
              "[mcp_servers.local-stdio.env]",
              'API_KEY = "sk_secret_env"',
              'LOG_LEVEL = "info"',
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(homeDir, ".claude.json"),
            JSON.stringify({
              mcpServers: {
                linear: {
                  type: "http",
                  url: "https://mcp.linear.app/mcp",
                },
                "t3-code": {
                  type: "http",
                  url: "http://127.0.0.1:3774/mcp",
                },
              },
            }),
          );

          yield* fs.writeFileString(
            path.join(workspaceDir, ".mcp.json"),
            JSON.stringify({
              mcpServers: {
                "project-docs": {
                  type: "http",
                  url: "https://docs.example.test/mcp",
                  headers: { Authorization: "Bearer proj_secret" },
                },
              },
            }),
          );

          const hubLayer = McpHubService.layerWithOptions({
            localDiscoveryOptions: {
              codexHomeDir: codexHome,
              claudeConfigPath: path.join(homeDir, ".claude.json"),
            },
          }).pipe(
            Layer.provideMerge(McpOAuthClient.layer),
            Layer.provideMerge(ServerSecretStore.layer),
            Layer.provideMerge(
              ServerConfig.ServerConfig.layerTest(tempRoot, { prefix: "t3-mcp-import-state-" }),
            ),
            Layer.provideMerge(FetchHttpClient.layer),
            Layer.provideMerge(NodeCrypto.layer),
            Layer.provideMerge(NodeServices.layer),
          );

          yield* Effect.gen(function* () {
            const hub = yield* McpHubService.McpHubService;
            const config = yield* ServerConfig.ServerConfig;
            const discovered = yield* hub.discoverLocal({ spaceRoots: [workspaceDir] });
            const names = discovered.entries.map((item) => item.name).sort();
            expect(names).toEqual(["GitHub", "Linear", "Notion", "local-stdio", "project-docs"]);

            // Secrets must never appear in discovery preview payloads.
            const serializedDiscovery = JSON.stringify(discovered);
            expect(serializedDiscovery).not.toContain("ghp_super_secret");
            expect(serializedDiscovery).not.toContain("sk_secret_env");
            expect(serializedDiscovery).not.toContain("proj_secret");

            const githubItem = discovered.entries.find((item) => item.name === "GitHub")!;
            expect(githubItem.secretCount).toBeGreaterThan(0);
            expect(githubItem.authMode).toBe("bearer");

            const firstImport = yield* hub.importLocal({
              items: discovered.entries.map((item) => ({
                source: item.source,
                sourcePath: item.sourcePath,
                name: item.name,
                targetId: item.suggestedId,
              })),
              spaceRoots: [workspaceDir],
              enabled: false,
              overwrite: false,
            });
            expect(firstImport.imported).toHaveLength(5);
            expect(firstImport.skipped).toHaveLength(0);

            // Persisted connectors.json must not leak imported secrets in plaintext.
            const persisted = yield* fs.readFileString(
              path.join(config.stateDir, "plugins", "connectors.json"),
            );
            expect(persisted).not.toContain("ghp_super_secret");
            expect(persisted).not.toContain("sk_secret_env");
            expect(persisted).not.toContain("proj_secret");

            // Re-importing with overwrite: false skips existing entries safely.
            const secondImport = yield* hub.importLocal({
              items: [
                {
                  source: githubItem.source,
                  sourcePath: githubItem.sourcePath,
                  name: githubItem.name,
                  targetId: githubItem.suggestedId,
                },
              ],
              spaceRoots: [workspaceDir],
              enabled: false,
              overwrite: false,
            });
            expect(secondImport.imported).toHaveLength(0);
            expect(secondImport.skipped).toHaveLength(1);
            expect(secondImport.skipped[0]?.reason).toContain("already configured");

            // Re-importing with overwrite: true succeeds.
            const thirdImport = yield* hub.importLocal({
              items: [
                {
                  source: githubItem.source,
                  sourcePath: githubItem.sourcePath,
                  name: githubItem.name,
                  targetId: githubItem.suggestedId,
                },
              ],
              spaceRoots: [workspaceDir],
              enabled: false,
              overwrite: true,
            });
            expect(thirdImport.imported).toHaveLength(1);
          }).pipe(Effect.provide(hubLayer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists registry provenance and sanitized iconUrl, falls back to builtin catalog icons, and rejects unresolved URL template variables",
    () => {
      const { fetchImpl } = createInMemoryUpstreamFetch();
      const testLayer = McpHubService.layerWithOptions({ fetchImplementation: fetchImpl }).pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-hub-reg-" }),
        ),
        Layer.provideMerge(FetchHttpClient.layer),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* McpHubService.McpHubService;

          const unresolved = yield* hub
            .upsert({
              id: decodeConnectorId("templated"),
              name: "Templated",
              enabled: false,
              source: "registry",
              transport: {
                kind: "http",
                url: "https://{tenant}.example.com/mcp",
                authMode: "none",
              },
            })
            .pipe(Effect.result);
          expect(unresolved._tag).toBe("Failure");
          if (unresolved._tag === "Failure") {
            expect(unresolved.failure.code).toBe("invalid_input");
          }

          const saved = yield* hub.upsert({
            id: decodeConnectorId("acme-reg"),
            name: "Acme",
            enabled: false,
            source: "registry",
            registrySource: "github",
            registryServerName: "com.acme/mcp",
            registryVersion: "1.4.2",
            iconUrl: "https://example.com/icon.png",
            darkIconUrl: "javascript:alert(1)",
            transport: {
              kind: "http",
              url: "https://mcp.acme.com/mcp",
              authMode: "none",
            },
          });
          expect(saved.source).toBe("registry");
          expect(saved.registrySource).toBe("github");
          expect(saved.registryServerName).toBe("com.acme/mcp");
          expect(saved.registryVersion).toBe("1.4.2");
          expect(saved.iconUrl).toBe("https://example.com/icon.png");
          expect(saved.darkIconUrl).toBeUndefined();

          const builtin = yield* hub.upsert({
            id: decodeConnectorId("notion"),
            name: "Notion",
            enabled: false,
            source: "catalog",
            catalogId: "notion",
            transport: {
              kind: "http",
              url: "https://mcp.notion.com/mcp",
              authMode: "oauth",
            },
          });
          expect(builtin.iconUrl).toBe("https://github.com/makenotion.png?size=64");

          const listed = yield* hub.list();
          expect(listed.catalog.length).toBeGreaterThanOrEqual(15);
          expect(listed.catalog.length).toBeLessThanOrEqual(20);
          const cloudflare = listed.catalog.find((entry) => entry.id === "cloudflare");
          expect(cloudflare?.url).toBe("https://mcp.cloudflare.com/mcp");
          expect(cloudflare?.defaultAuthMode).toBe("oauth");
        }).pipe(Effect.provide(testLayer)),
      );
    },
  );

  it.effect(
    "completes RFC 8628 Device Flow with GitHub-style HTTP 200 pending/slow_down responses and env default Client ID",
    () => {
      const mcpUrl = "https://api.githubcopilot.com/mcp/";
      const authServerOrigin = "https://github.com";
      const deviceRequests: Array<URLSearchParams> = [];
      const pollRequests: Array<URLSearchParams> = [];
      let pollCount = 0;

      const deviceFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp") {
          return new Response(
            JSON.stringify({
              resource: mcpUrl,
              authorization_servers: [`${authServerOrigin}/login/oauth`],
              scopes_supported: ["repo", "read:org"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${authServerOrigin}/.well-known/oauth-authorization-server/login/oauth`) {
          // Matches live GitHub metadata: no registration_endpoint and omits token_endpoint_auth_methods_supported.
          return new Response(
            JSON.stringify({
              issuer: `${authServerOrigin}/login/oauth`,
              authorization_endpoint: `${authServerOrigin}/login/oauth/authorize`,
              token_endpoint: `${authServerOrigin}/login/oauth/access_token`,
              device_authorization_endpoint: `${authServerOrigin}/login/device/code`,
              grant_types_supported: [
                "authorization_code",
                "refresh_token",
                "urn:ietf:params:oauth:grant-type:device_code",
              ],
              code_challenge_methods_supported: ["S256"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${authServerOrigin}/login/device/code`) {
          deviceRequests.push(new URLSearchParams(String(init?.body ?? "")));
          return new Response(
            JSON.stringify({
              device_code: "dev-code-123",
              user_code: "WDJB-MJHT",
              verification_uri: `${authServerOrigin}/login/device`,
              expires_in: 600,
              interval: 5,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${authServerOrigin}/login/oauth/access_token`) {
          pollRequests.push(new URLSearchParams(String(init?.body ?? "")));
          pollCount += 1;
          if (pollCount === 1) {
            return new Response(JSON.stringify({ error: "authorization_pending" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (pollCount === 2) {
            return new Response(JSON.stringify({ error: "slow_down", interval: 10 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(
            JSON.stringify({
              access_token: "gho_device_token_xyz",
              token_type: "bearer",
              scope: "repo,read:org",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === mcpUrl) {
          const authHeader =
            init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)
              ? ((init.headers as Record<string, string>)["authorization"] ??
                (init.headers as Record<string, string>)["Authorization"])
              : undefined;
          if (authHeader !== "Bearer gho_device_token_xyz") {
            return new Response("Unauthorized", {
              status: 401,
              headers: {
                "www-authenticate":
                  'Bearer resource_metadata="https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp"',
              },
            });
          }
          const msg = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          if (msg.method === "initialize") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: { tools: {} },
                  serverInfo: { name: "github-mcp", version: "1.0.0" },
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (msg.method === "tools/list") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  tools: [
                    {
                      name: "list_pull_requests",
                      description: "List PRs",
                      inputSchema: { type: "object", properties: {} },
                    },
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(null, { status: 202 });
        }
        return new Response("Not Found", { status: 404 });
      };

      const makeLayer = (env: Readonly<Record<string, string | undefined>>) =>
        McpHubService.layerWithOptions({ fetchImplementation: deviceFetch, env }).pipe(
          Layer.provideMerge(McpOAuthClient.layer),
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provideMerge(
            ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-device-test-" }),
          ),
          Layer.provideMerge(
            FetchHttpClient.layer.pipe(
              Layer.provide(Layer.succeed(FetchHttpClient.Fetch, deviceFetch)),
            ),
          ),
          Layer.provideMerge(NodeCrypto.layer),
          Layer.provideMerge(NodeServices.layer),
        );

      return Effect.gen(function* () {
        // Without a client ID, startOAuth reports the Device Flow hint.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const hub = yield* McpHubService.McpHubService;
            const id = decodeConnectorId("github");
            yield* hub.upsert({
              id,
              name: "GitHub",
              source: "catalog",
              catalogId: "github",
              enabled: true,
              transport: { kind: "http", url: mcpUrl, authMode: "oauth", headers: {} },
            });
            const err = yield* hub.startOAuth({ id }).pipe(Effect.flip);
            expect(err.code).toBe("oauth_error");
            expect(err.message).toContain("Device Flow");
          }).pipe(Effect.provide(makeLayer({}))),
        );

        // With ANYWORK_GITHUB_MCP_OAUTH_CLIENT_ID configured, Device Flow runs without client_secret.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const hub = yield* McpHubService.McpHubService;
            const id = decodeConnectorId("github");
            yield* hub.upsert({
              id,
              name: "GitHub",
              source: "catalog",
              catalogId: "github",
              enabled: true,
              transport: { kind: "http", url: mcpUrl, authMode: "oauth", headers: {} },
            });

            const started = yield* hub.startOAuth({ id });
            expect(started.kind).toBe("device_code");
            if (started.kind !== "device_code") {
              throw new Error("Expected device_code flow");
            }
            expect(started.userCode).toBe("WDJB-MJHT");
            expect(started.verificationUri).toBe("https://github.com/login/device");
            expect(started.intervalSeconds).toBe(5);
            expect(deviceRequests[0]?.get("client_id")).toBe("Ov23liTestClientId");
            expect(deviceRequests[0]?.get("scope")).toBe("repo read:org");
            expect(deviceRequests[0]?.has("client_secret")).toBe(false);

            const waitFiber = yield* Effect.forkScoped(
              hub.waitOAuth({ id, flowId: started.flowId }),
            );

            // Poll 1 at 5s -> authorization_pending (HTTP 200).
            yield* TestClock.adjust(Duration.seconds(5));
            expect(pollCount).toBe(1);
            // Poll 2 at +5s -> slow_down with interval: 10 (HTTP 200).
            yield* TestClock.adjust(Duration.seconds(5));
            expect(pollCount).toBe(2);
            // After slow_down (interval=10s), +5s must NOT poll early.
            yield* TestClock.adjust(Duration.seconds(5));
            expect(pollCount).toBe(2);
            // At +10s total -> succeeds with access_token.
            yield* TestClock.adjust(Duration.seconds(5));

            const connected = yield* Fiber.join(waitFiber);
            expect(connected.status).toBe("connected");
            expect(connected.toolCount).toBe(1);
            expect(connected.oauthState?.connected).toBe(true);
            expect(connected.oauthState?.scopes).toEqual(["repo", "read:org"]);
            expect(pollRequests[2]?.get("grant_type")).toBe(
              "urn:ietf:params:oauth:grant-type:device_code",
            );
            expect(pollRequests[2]?.has("client_secret")).toBe(false);
          }).pipe(
            Effect.provide(makeLayer({ ANYWORK_GITHUB_MCP_OAUTH_CLIENT_ID: "Ov23liTestClientId" })),
          ),
        );
      });
    },
  );

  it.effect(
    "cancels active Device Flow without signing in and reports clear hint for unauthenticated MCP servers",
    () => {
      const authOrigin = "https://auth.device.example";
      const deviceMcpUrl = "https://mcp.device.example/mcp";
      const publicDocsUrl = "https://docs.public.example/mcp";
      let pollCalls = 0;

      const customFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === publicDocsUrl) {
          const msg = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          if (msg.method === "initialize") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: { tools: {} },
                  serverInfo: { name: "public-docs", version: "1.0.0" },
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(null, { status: 202 });
        }
        if (url === "https://mcp.device.example/.well-known/oauth-protected-resource/mcp") {
          return new Response(
            JSON.stringify({ resource: deviceMcpUrl, authorization_servers: [authOrigin] }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${authOrigin}/.well-known/oauth-authorization-server`) {
          return new Response(
            JSON.stringify({
              issuer: authOrigin,
              authorization_endpoint: `${authOrigin}/authorize`,
              token_endpoint: `${authOrigin}/token`,
              device_authorization_endpoint: `${authOrigin}/device`,
              grant_types_supported: ["urn:ietf:params:oauth:grant-type:device_code"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${authOrigin}/device`) {
          return new Response(
            JSON.stringify({
              device_code: "dev-cancel-1",
              user_code: "ABCD-EFGH",
              verification_uri: `${authOrigin}/verify`,
              expires_in: 300,
              interval: 5,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${authOrigin}/token`) {
          pollCalls += 1;
          return new Response(JSON.stringify({ access_token: "should-not-save" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === deviceMcpUrl) {
          return new Response("Unauthorized", { status: 401 });
        }
        return new Response("Not Found", { status: 404 });
      };

      const testLayer = McpHubService.layerWithOptions({ fetchImplementation: customFetch }).pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-cancel-test-" }),
        ),
        Layer.provideMerge(
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, customFetch)),
          ),
        ),
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* McpHubService.McpHubService;

          const docsId = decodeConnectorId("public-docs");
          yield* hub.upsert({
            id: docsId,
            name: "Public Docs",
            enabled: true,
            transport: { kind: "http", url: publicDocsUrl, authMode: "oauth", headers: {} },
          });
          const docsErr = yield* hub.startOAuth({ id: docsId }).pipe(Effect.flip);
          expect(docsErr.code).toBe("oauth_error");
          expect(docsErr.message).toContain("without requiring authentication");

          const deviceId = decodeConnectorId("device-app");
          yield* hub.upsert({
            id: deviceId,
            name: "Device App",
            enabled: true,
            transport: {
              kind: "http",
              url: deviceMcpUrl,
              authMode: "oauth",
              headers: {},
              oauth: { clientId: "custom-client-id" },
            },
          });
          const started = yield* hub.startOAuth({ id: deviceId });
          expect(started.kind).toBe("device_code");
          if (started.kind !== "device_code") {
            throw new Error("Expected device_code flow");
          }

          const waitFiber = yield* Effect.forkScoped(
            hub.waitOAuth({ id: deviceId, flowId: started.flowId }).pipe(Effect.flip),
          );
          yield* hub.cancelOAuth({ id: deviceId, flowId: started.flowId });
          const cancelErr = yield* Fiber.join(waitFiber);
          expect(cancelErr.message).toContain("cancelled");

          yield* TestClock.adjust(Duration.seconds(10));
          expect(pollCalls).toBe(0);
          const listed = yield* hub.list();
          expect(listed.connectors.find((c) => c.id === deviceId)?.status).toBe("auth_required");
        }).pipe(Effect.provide(testLayer)),
      );
    },
  );

  it.effect("streams live connector snapshots through subscribeList when connectors change", () => {
    const { fetchImpl } = createInMemoryUpstreamFetch();
    const testLayer = McpHubService.layerWithOptions({ fetchImplementation: fetchImpl }).pipe(
      Layer.provideMerge(McpOAuthClient.layer),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-hub-sub-" }),
      ),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(NodeCrypto.layer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* McpHubService.McpHubService;
        const connectorId = decodeConnectorId("live-notion");
        const subscribed = yield* Deferred.make<void>();
        const collectedFiber = yield* hub.subscribeList().pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.filter((snapshot) =>
            snapshot.connectors.some(
              (connector) => connector.id === connectorId && connector.status === "connected",
            ),
          ),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        );

        yield* Deferred.await(subscribed);
        yield* hub.upsert({
          id: connectorId,
          name: "Live Notion",
          enabled: true,
          transport: {
            kind: "http",
            url: "https://mcp.notion.com/mcp",
            authMode: "none",
            headers: {},
          },
        });

        const snapshots = yield* Fiber.join(collectedFiber);
        expect(snapshots.length).toBe(1);
        const added = snapshots[0]?.connectors.find((c) => c.id === connectorId);
        expect(added?.status).toBe("connected");
        expect(added?.toolCount).toBe(1);
      }).pipe(Effect.provide(testLayer)),
    );
  });
});
