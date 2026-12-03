import type { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn or truncate large `tools/list` responses).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";

/**
 * Env var forwarded to the `acp-mcp-bridge` stdio helper so stdio-only ACP
 * clients can request `"deferred"` or `"deferred-proxy"` MCP tool exposure too.
 */
export const ACP_MCP_TOOL_EXPOSURE_ENV = "T3_ACP_MCP_TOOL_EXPOSURE";

export type McpToolExposureMode = "deferred" | "deferred-proxy";

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  /** Suppress provider-native MCP configs (Codex/Claude/Cursor/fx) and expose only AnyWork MCP. */
  readonly isolateNativeMcp?: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** True while a live Microsoft Office add-in host is connected in this environment. */
  readonly hasConnectedOfficeHost?: Effect.Effect<boolean>;
}

/**
 * Whether live Office tools and instructions are active for this turn:
 * the session holds the `office` capability and either a live Office host is connected
 * or no live-host probe was attached (e.g., unit tests opting into `office` directly).
 */
export function hasActiveOfficeTools(
  config: Pick<McpProviderSessionConfig, "capabilities" | "hasConnectedOfficeHost"> | undefined,
): Effect.Effect<boolean> {
  if (config?.capabilities?.has("office") !== true) {
    return Effect.succeed(false);
  }
  return config.hasConnectedOfficeHost ?? Effect.succeed(true);
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
