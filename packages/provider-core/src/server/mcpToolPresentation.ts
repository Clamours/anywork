import type { ToolActivityIcon, ToolActivitySource } from "@t3tools/contracts";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";

export const T3_MCP_TOOL_CALL_PROXY = "tool_call";
const T3_MCP_TOOL_SEARCH = "tool_search";

const T3_TOOL_CALL_PROXY_NAME =
  /^(?:(?:mcp[-_]{1,2})?t3[-_ ]?(?:code|work)(?:[-_]direct)?(?:__|::|[-_.:/ ])|(?:mcp__)?t3-(?:code|work)-[a-z0-9_-]+(?:__|::|[._:/]))tool_call$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Unwraps the `{ name, arguments }` payload of AnyWork's deferred-proxy `tool_call` tool
 * (including ACP's nested `{ arguments: { name, arguments } }` wrapper).
 */
export function unwrapT3ToolCallProxyInput(
  rawInput: unknown,
): { readonly tool: string; readonly input: Record<string, unknown> } | undefined {
  if (!isPlainRecord(rawInput)) return undefined;
  const inner =
    typeof rawInput.name === "string"
      ? rawInput
      : isPlainRecord(rawInput.arguments)
        ? rawInput.arguments
        : undefined;
  const delegated = typeof inner?.name === "string" ? inner.name.trim() : "";
  if (
    delegated.length === 0 ||
    delegated === T3_MCP_TOOL_CALL_PROXY ||
    delegated === T3_MCP_TOOL_SEARCH
  ) {
    return undefined;
  }
  return {
    tool: delegated,
    input: isPlainRecord(inner?.arguments) ? inner.arguments : {},
  };
}

/** Unwraps a qualified AnyWork `t3-code` `tool_call` proxy invocation into its target tool and arguments. */
export function unwrapT3McpToolCall(
  toolName: string,
  rawInput: unknown,
): { readonly tool: string; readonly input: Record<string, unknown> } | undefined {
  if (!T3_TOOL_CALL_PROXY_NAME.test(toolName.trim())) return undefined;
  return unwrapT3ToolCallProxyInput(rawInput);
}

export function normalizeMcpText(value: unknown, maxLength = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/\s+/gu, " ");
  return text.length > 0 && text.length <= maxLength ? text : undefined;
}

export function normalizeMcpHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.href.length <= 4096
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

export function mcpToolPresentation(input: {
  readonly toolName?: unknown;
  readonly serverName?: unknown;
  readonly title?: unknown;
  readonly serverDisplayName?: unknown;
  readonly iconUrl?: unknown;
  readonly iconUrlDark?: unknown;
  readonly source?: unknown;
}): {
  readonly title?: string;
  readonly toolIcon?: ToolActivityIcon;
  readonly toolSource?: ToolActivitySource;
} {
  const source =
    typeof input.source === "object" && input.source !== null ? input.source : undefined;
  const qualified =
    typeof input.toolName === "string" ? /^mcp__(.+?)__(.+)$/i.exec(input.toolName) : null;
  const server = normalizeMcpText(input.serverName ?? qualified?.[1] ?? input.serverDisplayName);
  const tool = normalizeMcpText(qualified?.[2] ?? input.toolName);
  if (server && tool && resolveT3McpToolDefinition(`${server}.${tool}`)) return {};
  const title =
    normalizeMcpText(input.title) ??
    (server && tool ? normalizeMcpText(tool.replace(/[_-]+/gu, " ")) : undefined);
  if (!server) return title ? { title } : {};
  const name =
    normalizeMcpText(input.serverDisplayName) ??
    normalizeMcpText(source && Reflect.get(source, "name")) ??
    normalizeMcpText(server.replace(/[_-]+/gu, " ")) ??
    server;
  const logoUrl =
    normalizeMcpHttpUrl(input.iconUrl) ??
    normalizeMcpHttpUrl(source && Reflect.get(source, "logoUrl"));
  const logoUrlDark =
    normalizeMcpHttpUrl(input.iconUrlDark) ??
    normalizeMcpHttpUrl(source && Reflect.get(source, "logoUrlDark"));
  const icon = logoUrl
    ? { _tag: "themed-logo" as const, logoUrl, ...(logoUrlDark ? { logoUrlDark } : {}) }
    : undefined;
  return {
    ...(title ? { title } : {}),
    ...(icon ? { toolIcon: icon } : {}),
    toolSource: {
      key: `mcp:${server.toLowerCase()}`,
      name,
      kind: "integration",
      ...(icon ? { icon } : {}),
    },
  };
}
