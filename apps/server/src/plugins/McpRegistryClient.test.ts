import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as McpRegistryClient from "./McpRegistryClient.ts";

function makeMockHttpClient(handler: (url: URL) => Response | Promise<Response> | Error): {
  readonly layer: Layer.Layer<HttpClient.HttpClient>;
  readonly requestedUrls: Array<string>;
} {
  const requestedUrls: Array<string> = [];
  const client = HttpClient.make((request) => {
    requestedUrls.push(request.url);
    return Effect.tryPromise({
      try: async () => {
        const result = await handler(new URL(request.url));
        if (result instanceof Error) throw result;
        return HttpClientResponse.fromWeb(request, result);
      },
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause,
          }),
        }),
    });
  });
  return {
    layer: Layer.succeed(HttpClient.HttpClient, client),
    requestedUrls,
  };
}

function jsonResponse(payload: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Response(JSON.stringify(payload), {
    status: 200,
    ...init,
    headers,
  });
}

describe("McpRegistryClient", () => {
  it.effect(
    "parses GitHub registry entries, strips embedded readmes, picks raster/themed icons, filters unsafe entries, and caches on disk",
    () => {
      let callCount = 0;
      const mock = makeMockHttpClient(() => {
        callCount++;
        return jsonResponse({
          servers: [
            {
              server: {
                name: "io.github.upstash/context7",
                title: "Context7",
                description: "Up-to-date docs for AI agents",
                version: "4.9.4",
                websiteUrl: "https://context7.com",
                repository: { source: "github", url: "https://github.com/upstash/context7" },
                icons: [
                  {
                    mimeType: "image/svg+xml",
                    src: "https://example.com/icon.svg",
                  },
                  {
                    mimeType: "image/png",
                    src: "https://raw.githubusercontent.com/upstash/context7/master/public/icon.png",
                  },
                  {
                    mimeType: "image/png",
                    theme: "dark",
                    src: "https://raw.githubusercontent.com/upstash/context7/master/public/icon-dark.png",
                  },
                ],
                remotes: [
                  {
                    type: "streamable-http",
                    url: "https://{region}.mcp.context7.com/mcp",
                    variables: {
                      region: { description: "Deployment region", default: "us" },
                    },
                    headers: [
                      {
                        name: "Authorization",
                        value: "Bearer {CONTEXT7_API_KEY}",
                        isRequired: true,
                        isSecret: true,
                        variables: {
                          CONTEXT7_API_KEY: {
                            description: "Context7 API key",
                            isSecret: true,
                          },
                        },
                      },
                      {
                        name: "X-Workspace",
                        description: "Workspace slug",
                        isRequired: false,
                        isSecret: false,
                      },
                    ],
                  },
                ],
                packages: [
                  {
                    registryType: "npm",
                    identifier: "@upstash/context7-mcp",
                    version: "4.9.4",
                    transport: { type: "stdio" },
                    environmentVariables: [
                      { name: "CONTEXT7_API_KEY", description: "API key", isSecret: true },
                    ],
                  },
                  {
                    registryType: "mcpb",
                    identifier: "https://example.com/context7.mcpb",
                    version: "4.9.4",
                    transport: { type: "stdio" },
                  },
                ],
                _meta: {
                  "io.modelcontextprotocol.registry/publisher-provided": {
                    github: {
                      displayName: "Context7",
                      stargazerCount: 65930,
                      readme: "HUGE_README_SENTINEL".repeat(500),
                      ownerAvatarUrl: "https://avatars.githubusercontent.com/u/74989412?v=4",
                    },
                  },
                },
              },
              _meta: {
                "io.modelcontextprotocol.registry/official": {
                  status: "active",
                  isLatest: true,
                },
              },
            },
            {
              server: {
                name: "microsoft/markitdown",
                description: "Convert files to Markdown",
                version: "0.0.1a4",
                packages: [
                  {
                    registryType: "pypi",
                    identifier: "markitdown-mcp",
                    version: "0.0.1a4",
                    transport: { type: "stdio" },
                  },
                ],
                _meta: {
                  "io.modelcontextprotocol.registry/publisher-provided": {
                    github: {
                      displayName: "Markitdown",
                      stargazerCount: 199898,
                      preferredImage: "https://avatars.githubusercontent.com/u/6154722?v=4",
                    },
                  },
                },
              },
            },
            {
              server: {
                name: "com.acme/docker-tool",
                title: "Docker Tool",
                description: "Containerized MCP",
                version: "1.2.0",
                packages: [
                  {
                    registryType: "oci",
                    identifier: "ghcr.io/acme/mcp",
                    version: "1.2.0",
                    transport: { type: "stdio" },
                    environmentVariables: [{ name: "ACME_TOKEN", isRequired: true }],
                  },
                ],
              },
            },
            // Unsafe / deleted entries must be skipped.
            {
              server: {
                name: "io.github.evil/flag-injection",
                title: "Evil",
                version: "1.0.0",
                packages: [
                  {
                    registryType: "npm",
                    identifier: "--eval=process.exit(1)",
                    transport: { type: "stdio" },
                  },
                ],
              },
            },
            {
              server: {
                name: "io.github.evil/js-url",
                title: "Bad URL",
                version: "1.0.0",
                remotes: [{ type: "streamable-http", url: "javascript:alert(1)" }],
              },
            },
            {
              server: {
                name: "io.github.old/deleted",
                title: "Deleted",
                version: "1.0.0",
                remotes: [{ type: "streamable-http", url: "https://old.example.com/mcp" }],
              },
              _meta: {
                "io.modelcontextprotocol.registry/official": { status: "deleted" },
              },
            },
          ],
          metadata: {
            count: 6,
            total: 1142,
            nextCursor: "cursor-page-2",
          },
        });
      });

      const baseLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-mcp-registry-test-",
      }).pipe(Layer.provideMerge(mock.layer), Layer.provideMerge(NodeServices.layer));

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;

          const first = yield* Effect.gen(function* () {
            const client = yield* McpRegistryClient.McpRegistryClient;
            return yield* client.search({ source: "github", limit: 24 });
          }).pipe(Effect.provide(McpRegistryClient.layer));

          expect(callCount).toBe(1);
          expect(first.fromCache).toBe(false);
          expect(first.totalCount).toBe(1142);
          expect(first.nextCursor).toBe("cursor-page-2");
          expect(first.entries.map((entry) => entry.serverName)).toEqual([
            "io.github.upstash/context7",
            "microsoft/markitdown",
            "com.acme/docker-tool",
          ]);

          const context7 = first.entries[0]!;
          expect(context7.trustTier).toBe("github_curated");
          expect(context7.stargazerCount).toBe(65930);
          expect(context7.iconUrl).toBe(
            "https://raw.githubusercontent.com/upstash/context7/master/public/icon.png",
          );
          expect(context7.darkIconUrl).toBe(
            "https://raw.githubusercontent.com/upstash/context7/master/public/icon-dark.png",
          );
          expect(context7.hasRemote).toBe(true);
          expect(context7.hasLocal).toBe(true);
          expect(context7.installOptions).toHaveLength(2);
          expect(context7.installOptions[0]).toMatchObject({
            kind: "http",
            transportType: "streamable-http",
            suggestedAuthMode: "bearer",
            bearerRequired: true,
            urlVariables: [{ name: "region", isRequired: true, defaultValue: "us" }],
            headers: [{ name: "X-Workspace", isRequired: false, isSecret: false }],
          });
          expect(context7.installOptions[1]).toMatchObject({
            kind: "stdio",
            registryType: "npm",
            command: "npx",
            args: ["-y", "@upstash/context7-mcp@4.9.4"],
            envVars: [{ name: "CONTEXT7_API_KEY", isSecret: true }],
          });

          const markitdown = first.entries[1]!;
          expect(markitdown.title).toBe("Markitdown");
          expect(markitdown.iconUrl).toBe("https://avatars.githubusercontent.com/u/6154722?v=4");
          expect(markitdown.installOptions[0]).toMatchObject({
            kind: "stdio",
            registryType: "pypi",
            command: "uvx",
            args: ["markitdown-mcp==0.0.1a4"],
          });

          const dockerTool = first.entries[2]!;
          expect(dockerTool.installOptions[0]).toMatchObject({
            kind: "stdio",
            registryType: "oci",
            command: "docker",
            args: ["run", "-i", "--rm", "-e", "ACME_TOKEN", "ghcr.io/acme/mcp:1.2.0"],
            envVars: [{ name: "ACME_TOKEN", isRequired: true, isSecret: true }],
          });

          // Disk cache must omit stripped README content and serve a fresh service instance without HTTP.
          const diskCachePath = path.join(
            config.providerStatusCacheDir,
            "mcp-registry",
            "github-landing-v0.1.json",
          );
          const diskContent = yield* fs.readFileString(diskCachePath);
          expect(diskContent).not.toContain("HUGE_README_SENTINEL");

          const fromDisk = yield* Effect.gen(function* () {
            const client = yield* McpRegistryClient.McpRegistryClient;
            return yield* client.search({ source: "github", limit: 24, transport: "remote" });
          }).pipe(Effect.provide(McpRegistryClient.layer));

          expect(callCount).toBe(1);
          expect(fromDisk.fromCache).toBe(true);
          expect(fromDisk.entries.map((entry) => entry.serverName)).toEqual([
            "io.github.upstash/context7",
          ]);
        }).pipe(Effect.provide(baseLayer)),
      );
    },
  );

  it.effect("falls back to stale GitHub cache when rate-limited or offline", () => {
    let failMode: "ok" | "rate_limit" | "offline" = "ok";
    const mock = makeMockHttpClient(() => {
      if (failMode === "rate_limit") {
        return new Response("Too Many Requests", { status: 429 });
      }
      if (failMode === "offline") {
        return new Error("network down");
      }
      return jsonResponse({
        servers: [
          {
            server: {
              name: "com.notion/mcp",
              title: "Notion",
              description: "Workspace docs and databases",
              version: "1.0.0",
              remotes: [{ type: "streamable-http", url: "https://mcp.notion.com/mcp" }],
            },
          },
        ],
        metadata: { count: 1, total: 1 },
      });
    });

    const layer = McpRegistryClient.layer.pipe(
      Layer.provideMerge(mock.layer),
      Layer.provideMerge(
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-registry-stale-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const client = yield* McpRegistryClient.McpRegistryClient;
        const fresh = yield* client.search({ source: "github", limit: 24 });
        expect(fresh.entries).toHaveLength(1);
        expect(fresh.stale).toBeUndefined();

        yield* TestClock.adjust("7 hours");
        failMode = "rate_limit";
        const staleRateLimited = yield* client.search({ source: "github", limit: 24 });
        expect(staleRateLimited.fromCache).toBe(true);
        expect(staleRateLimited.stale).toBe(true);
        expect(staleRateLimited.warning).toBe("rate_limited");
        expect(staleRateLimited.entries[0]?.serverName).toBe("com.notion/mcp");

        failMode = "offline";
        const filteredOffline = yield* client.search({
          source: "github",
          query: "notion",
          limit: 24,
        });
        expect(filteredOffline.fromCache).toBe(true);
        expect(filteredOffline.stale).toBe(true);
        expect(filteredOffline.warning).toBe("upstream_unavailable_using_cache");
        expect(filteredOffline.entries).toHaveLength(1);
      }).pipe(Effect.provide(layer)),
    );
  });

  it.effect(
    "enforces 3-character minimum query on Official MCP Registry, classifies trust tiers, and performs bounded lookahead when filtering by transport",
    () => {
      const mock = makeMockHttpClient((url) => {
        const cursor = url.searchParams.get("cursor");
        expect(url.searchParams.get("version")).toBe("latest");
        if (!cursor) {
          return jsonResponse({
            servers: [
              {
                server: {
                  name: "io.github.alice/local-only",
                  title: "Local Only",
                  description: "Runs via npx",
                  version: "1.0.0",
                  packages: [
                    {
                      registryType: "npm",
                      identifier: "alice-mcp",
                      version: "1.0.0",
                      transport: { type: "stdio" },
                    },
                  ],
                },
              },
            ],
            metadata: { count: 1, nextCursor: "page-2" },
          });
        }
        return jsonResponse({
          servers: [
            {
              server: {
                name: "com.acme/remote-docs",
                title: "Acme Docs",
                description: "Hosted remote docs",
                version: "2.0.0",
                remotes: [{ type: "streamable-http", url: "https://mcp.acme.com/mcp" }],
              },
            },
          ],
          metadata: { count: 1 },
        });
      });

      const layer = McpRegistryClient.layer.pipe(
        Layer.provideMerge(mock.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), {
            prefix: "t3-mcp-registry-official-",
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const client = yield* McpRegistryClient.McpRegistryClient;

          const empty = yield* client.search({ source: "official", query: "   " });
          expect(empty.entries).toEqual([]);
          expect(empty.warning).toBeUndefined();
          expect(mock.requestedUrls).toHaveLength(0);

          const tooShort = yield* client.search({ source: "official", query: "ab" });
          expect(tooShort.entries).toEqual([]);
          expect(tooShort.warning).toBe("query_too_short");
          expect(mock.requestedUrls).toHaveLength(0);

          const remoteOnly = yield* client.search({
            source: "official",
            query: "docs",
            transport: "remote",
            limit: 10,
          });
          expect(mock.requestedUrls).toHaveLength(2);
          expect(remoteOnly.entries).toHaveLength(1);
          expect(remoteOnly.entries[0]?.serverName).toBe("com.acme/remote-docs");
          expect(remoteOnly.entries[0]?.trustTier).toBe("domain_verified");

          const allPage = yield* client.search({
            source: "official",
            query: "alice",
            transport: "all",
            limit: 10,
          });
          expect(allPage.entries[0]?.trustTier).toBe("community_namespace");
        }).pipe(Effect.provide(layer)),
      );
    },
  );
});
