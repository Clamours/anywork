import * as Predicate from "effect/Predicate";

export const MCP_HUB_SERVER_PREFIX = "t3-hub:";
export const MCP_HUB_TOOL_PREFIX = "ext__";

const MAX_TOOL_NAME_LENGTH = 64;
const SANITIZE_SEGMENT = /[^a-zA-Z0-9_-]+/g;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(SANITIZE_SEGMENT, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "item";
}

export function mcpHubServerId(connectorId: string): string {
  return `${MCP_HUB_SERVER_PREFIX}${connectorId}`;
}

export function parseMcpHubServerId(server: string): string | undefined {
  if (!server.startsWith(MCP_HUB_SERVER_PREFIX)) return undefined;
  const connectorId = server.slice(MCP_HUB_SERVER_PREFIX.length).trim();
  return connectorId.length > 0 ? connectorId : undefined;
}

/**
 * Deterministic 1–64 character ASCII proxy tool name for an upstream connector tool
 * exposed through AnyWork's built-in MCP server.
 */
export function buildMcpHubProxyToolName(connectorId: string, upstreamToolName: string): string {
  const safeConnector = sanitizeSegment(connectorId).slice(0, 20);
  const safeTool = sanitizeSegment(upstreamToolName);
  const base = `${MCP_HUB_TOOL_PREFIX}${safeConnector}__${safeTool}`;
  const exactSegments = safeConnector === connectorId && safeTool === upstreamToolName;
  if (base.length <= MAX_TOOL_NAME_LENGTH && exactSegments) {
    return base;
  }
  const suffix = `_${fnv1aHex(`${connectorId}\0${upstreamToolName}`)}`;
  const maxPrefixLength = MAX_TOOL_NAME_LENGTH - suffix.length;
  return `${base.slice(0, maxPrefixLength)}${suffix}`;
}

export function isMcpHubProxyToolName(name: string | null | undefined): boolean {
  return typeof name === "string" && name.startsWith(MCP_HUB_TOOL_PREFIX);
}

const T3_MCP_SERVER_ALIASES = new Set([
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

/**
 * Extracts the bare `ext__...` proxy tool name from any provider's qualified tool name
 * (e.g. `mcp__t3-code__ext__notion__search`, `t3-code.ext__notion__search`,
 * `t3-code-<thread>_ext__notion__search`, or bare `ext__notion__search`).
 */
export function extractMcpHubProxyToolName(toolName: string | null | undefined): string | null {
  if (typeof toolName !== "string") return null;
  const label = toolName.trim();
  if (label.length === 0) return null;
  if (label.startsWith(MCP_HUB_TOOL_PREFIX)) return label;

  if (label.startsWith("mcp__")) {
    const parts = label.split("__");
    const server = parts[1];
    const rest = parts.slice(2).join("__");
    if (
      server !== undefined &&
      T3_MCP_SERVER_ALIASES.has(server.toLowerCase()) &&
      rest.startsWith(MCP_HUB_TOOL_PREFIX)
    ) {
      return rest;
    }
  }

  const namespaceMatch =
    /^(?<server>t3[-_](?:code|work)[-_]direct|t3-(?:code|work)|t3_(?:code|work)|t3(?:code|work))(?:[.:/]|\s*·\s*)(?<tool>.+)$/i.exec(
      label,
    );
  if (namespaceMatch?.groups?.tool?.startsWith(MCP_HUB_TOOL_PREFIX)) {
    return namespaceMatch.groups.tool;
  }

  // OpenCode 2 thread-scoped entries look like `t3-code-<thread>_ext__<connector>__<tool>`.
  if (/^t3-(?:code|work)-/i.test(label)) {
    const markerIndex = label.indexOf(`_${MCP_HUB_TOOL_PREFIX}`);
    if (markerIndex !== -1) {
      return label.slice(markerIndex + 1);
    }
  }

  return null;
}

export function matchesMcpHubToolItem(
  itemToolName: string | null | undefined,
  connectorId: string,
  upstreamToolName: string,
): boolean {
  const extracted = extractMcpHubProxyToolName(itemToolName);
  if (extracted === null) return false;
  return extracted === buildMcpHubProxyToolName(connectorId, upstreamToolName);
}

export function humanizeConnectorLabel(server: string): string {
  const connectorId = parseMcpHubServerId(server);
  if (connectorId === undefined) return server;
  return connectorId
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return Predicate.isObject(value) && !Array.isArray(value);
}
