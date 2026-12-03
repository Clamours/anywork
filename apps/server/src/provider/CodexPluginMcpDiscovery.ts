import { isRecordObject } from "@t3tools/shared/mcpHub";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const REMOTE_PLUGIN_INSTALL_MARKER = ".codex-remote-plugin-install.json";
const DEFAULT_MCP_CONFIG_FILENAME = ".mcp.json";
const PLUGIN_MANIFEST_PATHS = [".codex-plugin/plugin.json", "plugin.json"] as const;
const MARKETPLACE_MANIFEST_RELATIVE_PATH = ".agents/plugins/marketplace.json";

interface CodexPluginMcpDiscoveryInput {
  readonly codexHome: string | undefined;
  readonly cwd?: string | null | undefined;
  readonly configuredPlugins: unknown;
  readonly configuredMarketplaces?: unknown;
  readonly excludedMcpServerNames?: ReadonlySet<string>;
}

interface CodexPluginMcpDiscoveryResult {
  /** Enabled configured plugin IDs (`<name>@<marketplace>`) that declare enabled MCP servers. */
  readonly pluginIdsWithMcp: ReadonlyArray<string>;
  /**
   * True when any cached remote Codex plugin declares an enabled MCP server.
   * Codex does not honor per-plugin `[plugins."..."]` overrides for remote plugins,
   * so `features.remote_plugin = false` is needed to suppress their MCP servers.
   */
  readonly hasRemoteMcpPlugins: boolean;
}

function isSafeSingleSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !segment.includes("\0")
  );
}

function parseCodexPluginId(
  pluginId: string,
): { readonly pluginName: string; readonly marketplaceName: string } | null {
  const atIndex = pluginId.lastIndexOf("@");
  if (atIndex <= 0 || atIndex >= pluginId.length - 1) return null;
  const pluginName = pluginId.slice(0, atIndex);
  const marketplaceName = pluginId.slice(atIndex + 1);
  if (!isSafeSingleSegment(pluginName) || !isSafeSingleSegment(marketplaceName)) {
    return null;
  }
  return { pluginName, marketplaceName };
}

function isWithinDirectory(path: Path.Path, rootDir: string, candidatePath: string): boolean {
  const relative = path.relative(rootDir, candidatePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function looksLikeMcpServerDefinition(value: Record<string, unknown>): boolean {
  return (
    typeof value.command === "string" ||
    typeof value.url === "string" ||
    typeof value.httpUrl === "string" ||
    typeof value.type === "string"
  );
}

function mcpServerMapHasEnabledServer(
  servers: Record<string, unknown>,
  excludedServerNames: ReadonlySet<string>,
  requireTransportShape: boolean,
): boolean {
  for (const [serverName, rawConfig] of Object.entries(servers)) {
    if (excludedServerNames.has(serverName)) continue;
    if (!isRecordObject(rawConfig)) continue;
    if (requireTransportShape && !looksLikeMcpServerDefinition(rawConfig)) continue;
    if (rawConfig.enabled === false) continue;
    return true;
  }
  return false;
}

function jsonContainsEnabledMcpServers(
  parsed: unknown,
  excludedServerNames: ReadonlySet<string>,
  allowBareServerMap: boolean,
): boolean {
  if (!isRecordObject(parsed)) return false;
  if (isRecordObject(parsed.mcpServers)) {
    return mcpServerMapHasEnabledServer(parsed.mcpServers, excludedServerNames, false);
  }
  if (!allowBareServerMap) return false;
  return mcpServerMapHasEnabledServer(parsed, excludedServerNames, true);
}

function extractManifestMcpServerSpecs(manifest: unknown): ReadonlyArray<unknown> {
  if (!isRecordObject(manifest)) return [];
  const specs: Array<unknown> = [];
  if (manifest.mcpServers !== undefined) {
    specs.push(manifest.mcpServers);
  }
  if (isRecordObject(manifest.extensions) && isRecordObject(manifest.extensions["com.openai"])) {
    const openaiExt = manifest.extensions["com.openai"];
    if (openaiExt.mcpServers !== undefined) {
      specs.push(openaiExt.mcpServers);
    }
  }
  return specs;
}

// Untraced internal helpers: covered by the enclosing CodexPluginMcpDiscovery.discover span.
const resolveContainedPath = Effect.fnUntraced(function* (
  rootDir: string,
  relativeOrPath: string,
  expectedType: "File" | "Directory",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, relativeOrPath);
  if (!isWithinDirectory(path, resolvedRoot, resolved)) {
    return undefined;
  }
  const canonicalRoot = yield* fileSystem
    .realPath(resolvedRoot)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (canonicalRoot === undefined) return undefined;
  const canonicalTarget = yield* fileSystem
    .realPath(resolved)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (canonicalTarget === undefined || !isWithinDirectory(path, canonicalRoot, canonicalTarget)) {
    return undefined;
  }
  const stat = yield* fileSystem.stat(canonicalTarget).pipe(Effect.orElseSucceed(() => undefined));
  if (stat?.type !== expectedType) {
    return undefined;
  }
  return canonicalTarget;
});

const readJsonFileOption = Effect.fnUntraced(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const content = yield* fileSystem
    .readFileString(filePath)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (content === undefined) return undefined;
  const decoded = decodeUnknownJsonOption(content);
  return Option.isSome(decoded) ? decoded.value : undefined;
});

const inspectMcpConfigFile = Effect.fnUntraced(function* (
  pluginRoot: string,
  configRelPath: string,
  excludedServerNames: ReadonlySet<string>,
) {
  const filePath = yield* resolveContainedPath(pluginRoot, configRelPath, "File");
  if (filePath === undefined) return false;
  const parsed = yield* readJsonFileOption(filePath);
  return jsonContainsEnabledMcpServers(parsed, excludedServerNames, true);
});

const inspectMcpSpec = Effect.fnUntraced(function* (
  pluginRoot: string,
  spec: unknown,
  excludedServerNames: ReadonlySet<string>,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  if (typeof spec === "string") {
    const trimmed = spec.trim();
    if (trimmed.length === 0) return false;
    return yield* inspectMcpConfigFile(pluginRoot, trimmed, excludedServerNames);
  }
  if (Array.isArray(spec)) {
    for (const item of spec) {
      if (yield* inspectMcpSpec(pluginRoot, item, excludedServerNames)) {
        return true;
      }
    }
    return false;
  }
  if (isRecordObject(spec)) {
    return jsonContainsEnabledMcpServers(spec, excludedServerNames, true);
  }
  return false;
});

const pluginRootHasEnabledMcpServers = Effect.fnUntraced(function* (
  pluginRoot: string,
  excludedServerNames: ReadonlySet<string>,
) {
  if (yield* inspectMcpConfigFile(pluginRoot, DEFAULT_MCP_CONFIG_FILENAME, excludedServerNames)) {
    return true;
  }
  for (const manifestRelPath of PLUGIN_MANIFEST_PATHS) {
    const manifestPath = yield* resolveContainedPath(pluginRoot, manifestRelPath, "File");
    if (manifestPath === undefined) continue;
    const manifest = yield* readJsonFileOption(manifestPath);
    for (const spec of extractManifestMcpServerSpecs(manifest)) {
      if (yield* inspectMcpSpec(pluginRoot, spec, excludedServerNames)) {
        return true;
      }
    }
  }
  return false;
});

const listChildDirectories = Effect.fnUntraced(function* (parentDir: string, skipHidden: boolean) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fileSystem
    .readDirectory(parentDir)
    .pipe(Effect.orElseSucceed((): Array<string> => []));
  const dirs: Array<string> = [];
  for (const entry of entries) {
    if (skipHidden && entry.startsWith(".")) continue;
    const fullPath = path.join(parentDir, entry);
    const stat = yield* fileSystem.stat(fullPath).pipe(Effect.orElseSucceed(() => undefined));
    if (stat?.type === "Directory") {
      dirs.push(fullPath);
    }
  }
  return dirs;
});

const cachedPluginDirHasEnabledMcpServers = Effect.fnUntraced(function* (
  cachedPluginDir: string,
  excludedServerNames: ReadonlySet<string>,
) {
  const versionDirs = yield* listChildDirectories(cachedPluginDir, true);
  for (const versionDir of versionDirs) {
    if (yield* pluginRootHasEnabledMcpServers(versionDir, excludedServerNames)) {
      return true;
    }
  }
  return false;
});

const resolveMarketplacePluginDir = Effect.fnUntraced(function* (
  marketplaceRoot: string,
  expectedMarketplaceName: string | undefined,
  pluginName: string,
) {
  const path = yield* Path.Path;
  const manifestPath = yield* resolveContainedPath(
    marketplaceRoot,
    MARKETPLACE_MANIFEST_RELATIVE_PATH,
    "File",
  );
  if (manifestPath !== undefined) {
    const manifest = yield* readJsonFileOption(manifestPath);
    if (
      isRecordObject(manifest) &&
      (expectedMarketplaceName === undefined || manifest.name === expectedMarketplaceName) &&
      Array.isArray(manifest.plugins)
    ) {
      for (const entry of manifest.plugins) {
        if (!isRecordObject(entry) || entry.name !== pluginName) continue;
        if (isRecordObject(entry.source) && typeof entry.source.path === "string") {
          const resolved = yield* resolveContainedPath(
            marketplaceRoot,
            entry.source.path,
            "Directory",
          );
          if (resolved !== undefined) return resolved;
        }
      }
    }
  }
  if (expectedMarketplaceName === undefined) {
    return yield* resolveContainedPath(
      marketplaceRoot,
      path.join("plugins", pluginName),
      "Directory",
    );
  }
  return undefined;
});

const resolveRepoMarketplacePluginDir = Effect.fnUntraced(function* (
  cwd: string,
  marketplaceName: string,
  pluginName: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = path.resolve(cwd);
  for (let depth = 0; depth < 32; depth++) {
    const pluginDir = yield* resolveMarketplacePluginDir(current, marketplaceName, pluginName);
    if (pluginDir !== undefined) return pluginDir;
    const gitMarker = yield* fileSystem
      .exists(path.join(current, ".git"))
      .pipe(Effect.orElseSucceed(() => false));
    if (gitMarker) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
});

function readLocalMarketplaceSources(configuredMarketplaces: unknown): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();
  if (!isRecordObject(configuredMarketplaces)) return sources;
  for (const [name, entry] of Object.entries(configuredMarketplaces)) {
    if (!isRecordObject(entry)) continue;
    if (entry.source_type !== "local") continue;
    if (typeof entry.source !== "string" || entry.source.trim().length === 0) continue;
    sources.set(name, entry.source.trim());
  }
  return sources;
}

/**
 * Inspects Codex's configured plugins and local plugin cache to find which enabled plugins
 * carry enabled MCP servers, so AnyWork can disable only those plugins (preserving skill-only
 * plugins such as `pdf` and `documents`) without paying the latency of `plugin/list` / `plugin/read`.
 */
export const discoverCodexMcpPlugins = Effect.fn("CodexPluginMcpDiscovery.discover")(function* (
  input: CodexPluginMcpDiscoveryInput,
): Effect.fn.Return<CodexPluginMcpDiscoveryResult, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const excludedServerNames = input.excludedMcpServerNames ?? new Set<string>();
  const codexHome = input.codexHome?.trim() || undefined;
  const pluginCacheRoot =
    codexHome !== undefined ? path.join(codexHome, "plugins", "cache") : undefined;
  const localMarketplaceSources = readLocalMarketplaceSources(input.configuredMarketplaces);
  const pluginIdsWithMcp = new Set<string>();

  if (isRecordObject(input.configuredPlugins)) {
    for (const [pluginId, rawEntry] of Object.entries(input.configuredPlugins)) {
      if (!isRecordObject(rawEntry) || rawEntry.enabled === false) continue;
      const parsedId = parseCodexPluginId(pluginId);
      if (parsedId === null) continue;

      let hasMcp = false;
      if (pluginCacheRoot !== undefined) {
        const cachedPluginDir = path.join(
          pluginCacheRoot,
          parsedId.marketplaceName,
          parsedId.pluginName,
        );
        hasMcp = yield* cachedPluginDirHasEnabledMcpServers(cachedPluginDir, excludedServerNames);
      }

      if (!hasMcp) {
        const marketplaceSource = localMarketplaceSources.get(parsedId.marketplaceName);
        if (marketplaceSource !== undefined) {
          const pluginDir = yield* resolveMarketplacePluginDir(
            marketplaceSource,
            undefined,
            parsedId.pluginName,
          );
          if (pluginDir !== undefined) {
            hasMcp = yield* pluginRootHasEnabledMcpServers(pluginDir, excludedServerNames);
          }
        }
      }

      if (!hasMcp && input.cwd != null && input.cwd.trim().length > 0) {
        const repoPluginDir = yield* resolveRepoMarketplacePluginDir(
          input.cwd,
          parsedId.marketplaceName,
          parsedId.pluginName,
        );
        if (repoPluginDir !== undefined) {
          hasMcp = yield* pluginRootHasEnabledMcpServers(repoPluginDir, excludedServerNames);
        }
      }

      if (hasMcp) {
        pluginIdsWithMcp.add(pluginId);
      }
    }
  }

  let hasRemoteMcpPlugins = false;
  if (pluginCacheRoot !== undefined) {
    const marketplaceDirs = yield* listChildDirectories(pluginCacheRoot, true);
    for (const marketplaceDir of marketplaceDirs) {
      const pluginDirs = yield* listChildDirectories(marketplaceDir, true);
      for (const pluginDir of pluginDirs) {
        const markerPath = path.join(pluginDir, REMOTE_PLUGIN_INSTALL_MARKER);
        const markerStat = yield* fileSystem
          .stat(markerPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (markerStat?.type !== "File") continue;
        if (yield* cachedPluginDirHasEnabledMcpServers(pluginDir, excludedServerNames)) {
          hasRemoteMcpPlugins = true;
          break;
        }
      }
      if (hasRemoteMcpPlugins) break;
    }
  }

  return {
    pluginIdsWithMcp: [...pluginIdsWithMcp].sort(),
    hasRemoteMcpPlugins,
  };
});
