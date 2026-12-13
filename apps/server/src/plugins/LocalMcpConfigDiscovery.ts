// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256 fallback for connector ID sanitization.
import * as NodeCrypto from "node:crypto";
import {
  MCP_CONNECTOR_ID_PATTERN,
  type McpConnectorAuthMode,
  type McpConnectorId,
  type McpConnectorSecretValueInput,
  type McpConnectorUpsertInput,
  type McpLocalConfigSource,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isRecordObject } from "@t3tools/shared/mcpHub";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { MCP_CONNECTOR_CATALOG } from "./McpConnectorCatalog.ts";

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const T3_OWN_MCP_SERVER_NAMES = new Set([
  "t3-code",
  "t3_code",
  "t3code",
  "t3-code-direct",
  "t3_code_direct",
  "t3-work",
  "t3_work",
  "anywork",
  "t3-work-direct",
  "t3_work_direct",
]);

const SENSITIVE_HEADER_PATTERN =
  /^(?:authorization|proxy-authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie)$|(?:token|secret|apikey|api_key|api-key|password|passwd|auth)/i;
const SENSITIVE_ENV_PATTERN =
  /(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE|PAT)$/i;

export interface ParsedLocalMcpServer {
  readonly suggestedId: McpConnectorId;
  readonly name: string;
  readonly source: McpLocalConfigSource;
  readonly sourcePath: string;
  readonly enabledInSource: boolean;
  readonly transportKind: "http" | "stdio";
  readonly summary: string;
  readonly authMode?: McpConnectorAuthMode;
  readonly secretCount: number;
  readonly upsertTransport: McpConnectorUpsertInput["transport"];
  readonly catalogId?: string;
  readonly docsUrl?: string;
  readonly description?: string;
}

function sanitizeConnectorId(raw: string): McpConnectorId {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  if (MCP_CONNECTOR_ID_PATTERN.test(normalized)) {
    return normalized as McpConnectorId;
  }
  const digest = NodeCrypto.createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `mcp-${digest}` as McpConnectorId;
}

function normalizeUrlForCatalogMatch(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
}

function findMatchingCatalogEntry(name: string, url: string) {
  const normalizedUrl = normalizeUrlForCatalogMatch(url);
  const byUrl = MCP_CONNECTOR_CATALOG.find(
    (entry) => normalizeUrlForCatalogMatch(entry.url) === normalizedUrl,
  );
  if (byUrl) return byUrl;
  const slug = sanitizeConnectorId(name);
  return MCP_CONNECTOR_CATALOG.find(
    (entry) => entry.id === slug && entry.url.startsWith("https://"),
  );
}

function isT3OwnServerName(name: string): boolean {
  const lowered = name.trim().toLowerCase();
  return (
    T3_OWN_MCP_SERVER_NAMES.has(lowered) ||
    lowered.startsWith("t3-code-") ||
    lowered.startsWith("t3-work-")
  );
}

// Minimal TOML reader for Codex `config.toml` `[mcp_servers.*]` tables.
// Supports quoted/bare keys, nested tables, inline tables, arrays, strings,
// booleans, numbers, and `#` comments without introducing a new dependency.

function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") quote = null;
    } else {
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "#") return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlKeyPath(raw: string): Array<string> {
  const segments: Array<string> = [];
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && /\s/.test(raw[i] ?? "")) i++;
    if (i >= len) break;
    const ch = raw[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let value = "";
      let escaped = false;
      while (i < len) {
        const c = raw[i] ?? "";
        if (quote === '"' && escaped) {
          value += c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c;
          escaped = false;
          i++;
          continue;
        }
        if (quote === '"' && c === "\\") {
          escaped = true;
          i++;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        value += c;
        i++;
      }
      segments.push(value);
    } else {
      const start = i;
      while (i < len && raw[i] !== "." && !/\s/.test(raw[i] ?? "")) i++;
      const seg = raw.slice(start, i).trim();
      if (seg) segments.push(seg);
    }
    while (i < len && /\s/.test(raw[i] ?? "")) i++;
    if (raw[i] === ".") i++;
  }
  return segments;
}

function splitTomlTopLevel(raw: string, delimiter: string): Array<string> {
  const parts: Array<string> = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let bracketDepth = 0;
  let braceDepth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "{") {
      braceDepth++;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === delimiter && bracketDepth === 0 && braceDepth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
}

function findTomlAssignmentIndex(line: string): number {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "=") {
      return i;
    }
  }
  return -1;
}

function parseTomlValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    const decoded = decodeUnknownJsonOption(trimmed);
    if (decoded._tag === "Some" && typeof decoded.value === "string") return decoded.value;
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitTomlTopLevel(inner, ",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .map(parseTomlValue);
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const inner = trimmed.slice(1, -1).trim();
    const record: Record<string, unknown> = {};
    if (!inner) return record;
    for (const pair of splitTomlTopLevel(inner, ",")) {
      const eq = findTomlAssignmentIndex(pair);
      if (eq === -1) continue;
      const keys = parseTomlKeyPath(pair.slice(0, eq));
      const val = parseTomlValue(pair.slice(eq + 1));
      setNestedRecord(record, keys, val);
    }
    return record;
  }
  const numeric = Number(trimmed.replace(/_/g, ""));
  if (Number.isFinite(numeric)) return numeric;
  return trimmed;
}

function setNestedRecord(
  root: Record<string, unknown>,
  keys: ReadonlyArray<string>,
  value: unknown,
): void {
  if (keys.length === 0) return;
  let cursor = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]!;
    const existing = cursor[key];
    if (isRecordObject(existing)) {
      cursor = existing;
    } else {
      const next: Record<string, unknown> = {};
      cursor[key] = next;
      cursor = next;
    }
  }
  cursor[keys[keys.length - 1]!] = value;
}

function ensureNestedRecord(
  root: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): Record<string, unknown> {
  let cursor = root;
  for (const key of keys) {
    const existing = cursor[key];
    if (isRecordObject(existing)) {
      cursor = existing;
    } else {
      const next: Record<string, unknown> = {};
      cursor[key] = next;
      cursor = next;
    }
  }
  return cursor;
}

function parseCodexTomlMcpServers(tomlText: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let currentSection: Record<string, unknown> = root;

  const lines = tomlText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let stripped = stripTomlComment(lines[i] ?? "").trim();
    if (!stripped) continue;

    // Accumulate multi-line arrays / inline tables until delimiters balance.
    while (
      (stripped.includes("[") || stripped.includes("{")) &&
      !stripped.startsWith("[") &&
      i + 1 < lines.length
    ) {
      const openBrackets =
        (stripped.match(/\[/g) ?? []).length - (stripped.match(/\]/g) ?? []).length;
      const openBraces =
        (stripped.match(/\{/g) ?? []).length - (stripped.match(/\}/g) ?? []).length;
      if (openBrackets <= 0 && openBraces <= 0) break;
      i++;
      stripped = `${stripped} ${stripTomlComment(lines[i] ?? "").trim()}`;
    }

    if (stripped.startsWith("[[") && stripped.endsWith("]]")) {
      // Array-of-tables (unrelated to mcp_servers); park cursor in a throwaway object.
      currentSection = {};
      continue;
    }
    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      const header = stripped.slice(1, -1).trim();
      const keys = parseTomlKeyPath(header);
      currentSection = ensureNestedRecord(root, keys);
      continue;
    }
    const eq = findTomlAssignmentIndex(stripped);
    if (eq === -1) continue;
    const keys = parseTomlKeyPath(stripped.slice(0, eq));
    const value = parseTomlValue(stripped.slice(eq + 1));
    setNestedRecord(currentSection, keys, value);
  }

  return isRecordObject(root.mcp_servers) ? root.mcp_servers : {};
}

function classifyHttpHeaders(rawHeaders: unknown): {
  readonly headers: Record<string, string>;
  readonly secretHeaders: Record<string, McpConnectorSecretValueInput>;
  readonly bearerToken?: McpConnectorSecretValueInput;
  readonly secretCount: number;
} {
  const headers: Record<string, string> = {};
  const secretHeaders: Record<string, McpConnectorSecretValueInput> = {};
  let bearerToken: McpConnectorSecretValueInput | undefined;
  let secretCount = 0;

  if (isRecordObject(rawHeaders)) {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (typeof value !== "string" || value.trim() === "") continue;
      const trimmedKey = key.trim();
      if (!trimmedKey) continue;
      if (trimmedKey.toLowerCase() === "authorization") {
        const bearerMatch = /^Bearer\s+(.+)$/i.exec(value.trim());
        if (bearerMatch?.[1]) {
          bearerToken = { kind: "literal", value: bearerMatch[1].trim() };
          secretCount++;
          continue;
        }
      }
      if (SENSITIVE_HEADER_PATTERN.test(trimmedKey)) {
        secretHeaders[trimmedKey] = { kind: "literal", value };
        secretCount++;
      } else {
        headers[trimmedKey] = value;
      }
    }
  }
  return {
    headers,
    secretHeaders,
    ...(bearerToken !== undefined ? { bearerToken } : {}),
    secretCount,
  };
}

function classifyStdioEnv(rawEnv: unknown): {
  readonly env: Record<string, string>;
  readonly secretEnv: Record<string, McpConnectorSecretValueInput>;
  readonly secretCount: number;
} {
  const env: Record<string, string> = {};
  const secretEnv: Record<string, McpConnectorSecretValueInput> = {};
  let secretCount = 0;
  if (isRecordObject(rawEnv)) {
    for (const [key, value] of Object.entries(rawEnv)) {
      if (typeof value !== "string") continue;
      const trimmedKey = key.trim();
      if (!trimmedKey) continue;
      if (SENSITIVE_ENV_PATTERN.test(trimmedKey) && value.length > 0) {
        secretEnv[trimmedKey] = { kind: "literal", value };
        secretCount++;
      } else {
        env[trimmedKey] = value;
      }
    }
  }
  return { env, secretEnv, secretCount };
}

function buildParsedLocalServer(input: {
  readonly name: string;
  readonly rawDef: unknown;
  readonly source: McpLocalConfigSource;
  readonly sourcePath: string;
  readonly path: Path.Path;
}): ParsedLocalMcpServer | undefined {
  if (!isRecordObject(input.rawDef)) return undefined;
  const trimmedName = input.name.trim();
  if (!trimmedName || isT3OwnServerName(trimmedName)) return undefined;

  const rawDef = input.rawDef;
  const enabledInSource = rawDef.enabled !== false && rawDef.disabled !== true;
  const suggestedId = sanitizeConnectorId(trimmedName);

  const rawUrl = typeof rawDef.url === "string" ? rawDef.url.trim() : "";
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    } catch {
      return undefined;
    }
    const headerBucket = classifyHttpHeaders(rawDef.http_headers ?? rawDef.headers);
    const catalogMatch = findMatchingCatalogEntry(trimmedName, rawUrl);
    const hasSecretHeaders = Object.keys(headerBucket.secretHeaders).length > 0;
    const hasPlainHeaders = Object.keys(headerBucket.headers).length > 0;
    const hasBearerEnvHint =
      typeof rawDef.bearer_token_env_var === "string" && rawDef.bearer_token_env_var.trim() !== "";
    let authMode: McpConnectorAuthMode;
    if (headerBucket.bearerToken !== undefined || hasBearerEnvHint) {
      authMode = "bearer";
    } else if (hasSecretHeaders) {
      authMode = "headers";
    } else if (catalogMatch) {
      authMode = catalogMatch.defaultAuthMode;
    } else if (hasPlainHeaders) {
      authMode = "headers";
    } else {
      authMode = "oauth";
    }

    return {
      suggestedId,
      name: catalogMatch?.name ?? trimmedName,
      source: input.source,
      sourcePath: input.sourcePath,
      enabledInSource,
      transportKind: "http",
      summary: rawUrl,
      authMode,
      secretCount: headerBucket.secretCount,
      ...(catalogMatch
        ? {
            catalogId: catalogMatch.id,
            docsUrl: catalogMatch.docsUrl,
            description: catalogMatch.description,
          }
        : {}),
      upsertTransport: {
        kind: "http",
        url: rawUrl,
        authMode,
        headers: headerBucket.headers,
        ...(hasSecretHeaders ? { secretHeaders: headerBucket.secretHeaders } : {}),
        ...(headerBucket.bearerToken !== undefined
          ? { bearerToken: headerBucket.bearerToken }
          : {}),
        ...(authMode === "oauth" && catalogMatch?.defaultScopes?.length
          ? { oauth: { scopes: [...catalogMatch.defaultScopes] } }
          : {}),
      },
    };
  }

  const rawCommand = typeof rawDef.command === "string" ? rawDef.command.trim() : "";
  if (!rawCommand || rawCommand.includes("\0")) return undefined;
  const args = Array.isArray(rawDef.args)
    ? rawDef.args.filter((item): item is string => typeof item === "string")
    : [];
  const rawCwd = typeof rawDef.cwd === "string" ? rawDef.cwd.trim() : undefined;
  const cwd = rawCwd && input.path.isAbsolute(rawCwd) ? rawCwd : undefined;
  const envBucket = classifyStdioEnv(rawDef.env);
  const summary = args.length > 0 ? `${rawCommand} ${args.join(" ")}` : rawCommand;

  return {
    suggestedId,
    name: trimmedName,
    source: input.source,
    sourcePath: input.sourcePath,
    enabledInSource,
    transportKind: "stdio",
    summary: summary.slice(0, 240),
    secretCount: envBucket.secretCount,
    upsertTransport: {
      kind: "stdio",
      command: rawCommand,
      args,
      ...(cwd !== undefined ? { cwd } : {}),
      env: envBucket.env,
      ...(Object.keys(envBucket.secretEnv).length > 0 ? { secretEnv: envBucket.secretEnv } : {}),
    },
  };
}

export interface DiscoverLocalMcpOptions {
  readonly spaceRoots?: ReadonlyArray<string>;
  /** Optional explicit overrides for testing. */
  readonly codexHomeDir?: string;
  readonly claudeConfigPath?: string;
}

export const discoverLocalMcpServers = Effect.fn("LocalMcpConfigDiscovery.discover")(function* (
  options: DiscoverLocalMcpOptions = {},
): Effect.fn.Return<ReadonlyArray<ParsedLocalMcpServer>, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;

  const discovered: Array<ParsedLocalMcpServer> = [];
  const seenKeys = new Set<string>();
  const pushUnique = (entry: ParsedLocalMcpServer | undefined) => {
    if (!entry) return;
    const key = `${entry.source}\0${entry.sourcePath}\0${entry.name}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    discovered.push(entry);
  };

  // Canonicalize explicitly provided project/space roots so we never follow traversal paths.
  const canonicalSpaceRoots: Array<string> = [];
  const seenRoots = new Set<string>();
  for (const rawRoot of options.spaceRoots ?? []) {
    if (!path.isAbsolute(rawRoot)) continue;
    const canonical = yield* fileSystem
      .realPath(rawRoot)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (canonical && !seenRoots.has(canonical)) {
      seenRoots.add(canonical);
      canonicalSpaceRoots.push(canonical);
    }
  }

  // 1. Codex user config (~/.codex/config.toml or CODEX_HOME/config.toml) + project .codex/config.toml
  const envCodexHome = hostEnv.CODEX_HOME?.trim();
  const codexHome =
    options.codexHomeDir ??
    (envCodexHome ? path.resolve(envCodexHome) : path.join(hostHome, ".codex"));
  const codexPaths = [
    path.join(codexHome, "config.toml"),
    ...canonicalSpaceRoots.map((root) => path.join(root, ".codex", "config.toml")),
  ];
  for (const tomlPath of codexPaths) {
    const content = yield* fileSystem
      .readFileString(tomlPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (content === undefined) continue;
    const servers = parseCodexTomlMcpServers(content);
    for (const [name, rawDef] of Object.entries(servers)) {
      pushUnique(
        buildParsedLocalServer({
          name,
          rawDef,
          source: "codex",
          sourcePath: tomlPath,
          path,
        }),
      );
    }
  }

  // 2. Claude user config (~/.claude.json): top-level mcpServers + matching project mcpServers
  const claudeConfigPath = options.claudeConfigPath ?? path.join(hostHome, ".claude.json");
  const claudeRaw = yield* fileSystem
    .readFileString(claudeConfigPath)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (claudeRaw !== undefined) {
    const decoded = decodeUnknownJsonOption(claudeRaw);
    if (decoded._tag === "Some" && isRecordObject(decoded.value)) {
      const rootJson = decoded.value;
      if (isRecordObject(rootJson.mcpServers)) {
        for (const [name, rawDef] of Object.entries(rootJson.mcpServers)) {
          pushUnique(
            buildParsedLocalServer({
              name,
              rawDef,
              source: "claude",
              sourcePath: claudeConfigPath,
              path,
            }),
          );
        }
      }
      if (isRecordObject(rootJson.projects)) {
        for (const spaceRoot of canonicalSpaceRoots) {
          const projectEntry = rootJson.projects[spaceRoot];
          if (isRecordObject(projectEntry) && isRecordObject(projectEntry.mcpServers)) {
            for (const [name, rawDef] of Object.entries(projectEntry.mcpServers)) {
              pushUnique(
                buildParsedLocalServer({
                  name,
                  rawDef,
                  source: "claude-project",
                  sourcePath: `${claudeConfigPath}#${spaceRoot}`,
                  path,
                }),
              );
            }
          }
        }
      }
    }
  }

  // 3. Project-local .mcp.json files inside canonical space roots
  for (const spaceRoot of canonicalSpaceRoots) {
    const projectMcpPath = path.join(spaceRoot, ".mcp.json");
    const raw = yield* fileSystem
      .readFileString(projectMcpPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (raw === undefined) continue;
    const decoded = decodeUnknownJsonOption(raw);
    if (
      decoded._tag === "Some" &&
      isRecordObject(decoded.value) &&
      isRecordObject(decoded.value.mcpServers)
    ) {
      for (const [name, rawDef] of Object.entries(decoded.value.mcpServers)) {
        pushUnique(
          buildParsedLocalServer({
            name,
            rawDef,
            source: "claude-project",
            sourcePath: projectMcpPath,
            path,
          }),
        );
      }
    }
  }

  return discovered;
});
