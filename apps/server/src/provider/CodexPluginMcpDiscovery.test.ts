import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { discoverCodexMcpPlugins } from "./CodexPluginMcpDiscovery.ts";

const writeJson = Effect.fn("CodexPluginMcpDiscoveryTest.writeJson")(function* (
  filePath: string,
  value: unknown,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fs.writeFileString(filePath, JSON.stringify(value, null, 2));
});

describe("CodexPluginMcpDiscovery", () => {
  it.effect(
    "finds enabled configured plugins with enabled MCP servers while preserving skill-only and disabled-MCP plugins",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const codexHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-plugin-mcp-" });
        const cache = path.join(codexHome, "plugins", "cache");

        // Skill-only plugin (no MCP) -> preserved.
        yield* writeJson(
          path.join(
            cache,
            "openai-primary-runtime",
            "pdf",
            "1.0.0",
            ".codex-plugin",
            "plugin.json",
          ),
          { name: "pdf", skills: "./skills/" },
        );

        // Plugin declaring .mcp.json via manifest -> disabled.
        yield* writeJson(
          path.join(
            cache,
            "openai-api-curated",
            "notion",
            "0722921d",
            ".codex-plugin",
            "plugin.json",
          ),
          { name: "notion", mcpServers: "./.mcp.json" },
        );
        yield* writeJson(
          path.join(cache, "openai-api-curated", "notion", "0722921d", ".mcp.json"),
          {
            mcpServers: {
              notion: { type: "http", url: "https://mcp.notion.com/mcp" },
            },
          },
        );

        // Plugin with default .mcp.json even when plugin.json omits mcpServers -> disabled.
        yield* writeJson(
          path.join(cache, "openai-curated", "gmail", "0722921d", ".codex-plugin", "plugin.json"),
          { name: "gmail", apps: "./.app.json" },
        );
        yield* writeJson(path.join(cache, "openai-curated", "gmail", "0722921d", ".mcp.json"), {
          mcpServers: {
            gmail: { type: "http", url: "https://gmailmcp.googleapis.com/mcp/v1" },
          },
        });

        // Plugin with inline mcpServers object in plugin.json -> disabled.
        yield* writeJson(path.join(cache, "custom", "inline-mcp", "1.0.0", "plugin.json"), {
          name: "inline-mcp",
          mcpServers: {
            linear: { url: "https://mcp.linear.app/mcp" },
          },
        });

        // Plugin whose only MCP server is disabled in .mcp.json -> preserved.
        yield* writeJson(
          path.join(cache, "openai-bundled", "codex-app-tools", "1.0.0", ".mcp.json"),
          {
            mcpServers: {
              codex_app: { command: "node", args: ["./server.mjs"], enabled: false },
            },
          },
        );

        // Plugin whose only MCP server is excluded (T3's own server) -> preserved.
        yield* writeJson(path.join(cache, "custom", "t3-wrapper", "1.0.0", ".mcp.json"), {
          mcpServers: {
            "t3-code": { url: "http://127.0.0.1:3774/mcp" },
          },
        });

        // Plugin already disabled in config.plugins -> ignored.
        yield* writeJson(path.join(cache, "custom", "already-off", "1.0.0", ".mcp.json"), {
          mcpServers: {
            github: { url: "https://api.githubcopilot.com/mcp/" },
          },
        });

        // Skill-only remote plugin -> does not trigger remote plugin suppression.
        yield* writeJson(
          path.join(
            cache,
            "openai-curated-remote",
            "openai-templates",
            ".codex-remote-plugin-install.json",
          ),
          { schema_version: 1, remote_plugin_id: "plugin_templates" },
        );
        yield* writeJson(
          path.join(
            cache,
            "openai-curated-remote",
            "openai-templates",
            "0.1.1",
            ".codex-plugin",
            "plugin.json",
          ),
          { name: "openai-templates" },
        );

        const result = yield* discoverCodexMcpPlugins({
          codexHome,
          configuredPlugins: {
            "pdf@openai-primary-runtime": { enabled: true },
            "notion@openai-api-curated": { enabled: true },
            "gmail@openai-curated": { enabled: true },
            "inline-mcp@custom": { enabled: true },
            "codex-app-tools@openai-bundled": { enabled: true },
            "t3-wrapper@custom": { enabled: true },
            "already-off@custom": { enabled: false },
          },
          excludedMcpServerNames: new Set(["t3-code", "t3-code-direct"]),
        });

        assert.deepEqual(result.pluginIdsWithMcp, [
          "gmail@openai-curated",
          "inline-mcp@custom",
          "notion@openai-api-curated",
        ]);
        assert.equal(result.hasRemoteMcpPlugins, false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("detects cached remote plugins that carry enabled MCP servers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const codexHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-remote-mcp-" });
      const remoteNotionDir = path.join(
        codexHome,
        "plugins",
        "cache",
        "openai-curated-remote",
        "notion",
      );

      yield* writeJson(path.join(remoteNotionDir, ".codex-remote-plugin-install.json"), {
        schema_version: 1,
        remote_plugin_id: "plugin_notion",
      });
      yield* writeJson(path.join(remoteNotionDir, "3.0.9", ".mcp.json"), {
        mcpServers: {
          notion: { type: "http", url: "https://mcp.notion.com/mcp" },
        },
      });

      const result = yield* discoverCodexMcpPlugins({
        codexHome,
        configuredPlugins: {},
      });

      assert.deepEqual(result.pluginIdsWithMcp, []);
      assert.equal(result.hasRemoteMcpPlugins, true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "resolves uncached local marketplace and repo-local marketplace plugins while blocking path escapes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-local-mp-" });
        const codexHome = path.join(tempRoot, "codex-home");
        const localMarketplace = path.join(tempRoot, "local-marketplace");
        const repoRoot = path.join(tempRoot, "repo");
        const nestedCwd = path.join(repoRoot, "apps", "web");
        const outsideMcp = path.join(tempRoot, "outside.mcp.json");

        yield* fs.makeDirectory(codexHome, { recursive: true });
        yield* fs.makeDirectory(path.join(repoRoot, ".git"), { recursive: true });
        yield* fs.makeDirectory(nestedCwd, { recursive: true });
        yield* writeJson(outsideMcp, {
          mcpServers: { leaked: { url: "https://example.com/mcp" } },
        });

        // Local marketplace entry declared via configuredMarketplaces.
        yield* writeJson(path.join(localMarketplace, ".agents", "plugins", "marketplace.json"), {
          name: "local-mp",
          plugins: [
            { name: "cua", source: { source: "local", path: "./plugins/cua" } },
            { name: "escape", source: { source: "local", path: "./plugins/escape" } },
            {
              name: "symlink-escape",
              source: { source: "local", path: "./plugins/symlink-escape" },
            },
          ],
        });
        yield* writeJson(path.join(localMarketplace, "plugins", "cua", ".mcp.json"), {
          mcpServers: { cua_repl: { command: "node" } },
        });
        // Manifest attempting path traversal outside plugin root must be ignored.
        yield* writeJson(
          path.join(localMarketplace, "plugins", "escape", ".codex-plugin", "plugin.json"),
          { name: "escape", mcpServers: "../../../outside.mcp.json" },
        );
        // Symlinked .mcp.json pointing outside plugin root must also be ignored.
        const symlinkEscapeDir = path.join(localMarketplace, "plugins", "symlink-escape");
        yield* fs.makeDirectory(symlinkEscapeDir, { recursive: true });
        yield* fs.symlink(outsideMcp, path.join(symlinkEscapeDir, ".mcp.json"));

        // Repo-local marketplace discovered by walking up from nestedCwd to repoRoot.
        yield* writeJson(path.join(repoRoot, ".agents", "plugins", "marketplace.json"), {
          name: "repo-mp",
          plugins: [
            { name: "repo-tool", source: { source: "local", path: "./.codex-plugins/repo-tool" } },
          ],
        });
        yield* writeJson(path.join(repoRoot, ".codex-plugins", "repo-tool", "custom-mcp.json"), {
          mcpServers: { internal: { command: "python3" } },
        });
        yield* writeJson(
          path.join(repoRoot, ".codex-plugins", "repo-tool", ".codex-plugin", "plugin.json"),
          { name: "repo-tool", mcpServers: ["./custom-mcp.json"] },
        );

        const result = yield* discoverCodexMcpPlugins({
          codexHome,
          cwd: nestedCwd,
          configuredPlugins: {
            "cua@local-mp": { enabled: true },
            "escape@local-mp": { enabled: true },
            "symlink-escape@local-mp": { enabled: true },
            "repo-tool@repo-mp": { enabled: true },
            "../evil@local-mp": { enabled: true },
          },
          configuredMarketplaces: {
            "local-mp": { source_type: "local", source: localMarketplace },
          },
        });

        assert.deepEqual(result.pluginIdsWithMcp, ["cua@local-mp", "repo-tool@repo-mp"]);
        assert.equal(result.hasRemoteMcpPlugins, false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
