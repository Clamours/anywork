import type { McpToolExposureMode } from "@t3tools/provider-core/server/mcpSession";
import { PRESENT_FILES_TOOL_NAME } from "@t3tools/shared/deliverables";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const TOOL_SEARCH = "tool_search";
export const TOOL_CALL = "tool_call";

/** What a deferring client lists before it searches. Pi's extension declares the same core tools. */
const DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  PRESENT_FILES_TOOL_NAME,
  TOOL_SEARCH,
]);

const PROXY_DIRECT_TOOLS: ReadonlySet<string> = new Set([...DIRECT_TOOLS, TOOL_CALL]);

/**
 * Office automation tools promoted to direct exposure only while a live Microsoft Office
 * add-in host is connected in the environment (keeping non-Office sessions clean).
 */
export const OFFICE_DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "office_status",
  "excel_read",
  "excel_edit",
  "excel_review",
  "word_read",
  "word_edit",
  "word_review",
  "ppt_read",
  "ppt_edit",
]);

/**
 * Additional tools exposed directly (without requiring `tool_search`) in persistent Bot sessions
 * so Bots can inspect projects/threads, coordinate asynchronously via watches, and maintain memory.
 */
const BOT_DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "t3_project_list",
  "t3_project_read",
  "t3_thread_list",
  "t3_thread_search",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_launch",
  "t3_thread_watch",
  "t3_thread_unwatch",
  "t3_thread_watch_list",
  "bot_soul_update",
  "bot_memory_update",
  "bot_memory_delete",
  "bot_memory_recall",
  "schedule_task",
  "propose_scheduled_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "send_to_user",
]);

export const MAX_BOT_DIRECT_READONLY_CONNECTOR_TOOLS = 16;

export interface DirectConnectorToolCandidate {
  readonly connectorId: string;
  readonly proxyToolName: string;
  readonly readOnlyHint?: boolean;
}

/**
 * Picks up to `limit` allowed read-only external MCP Hub proxy tools (`ext__*`) using fair,
 * deterministic round-robin across connectors so one large connector cannot starve others.
 */
export function selectDirectReadOnlyConnectorTools(
  descriptors: ReadonlyArray<DirectConnectorToolCandidate>,
  allowedConnectorIds: ReadonlySet<string> | null | undefined,
  limit = MAX_BOT_DIRECT_READONLY_CONNECTOR_TOOLS,
): ReadonlySet<string> {
  if (limit <= 0 || descriptors.length === 0) return new Set();
  const byConnector = new Map<string, Array<string>>();
  for (const descriptor of descriptors) {
    if (descriptor.readOnlyHint !== true) continue;
    if (
      allowedConnectorIds !== undefined &&
      allowedConnectorIds !== null &&
      !allowedConnectorIds.has(descriptor.connectorId)
    ) {
      continue;
    }
    const existing = byConnector.get(descriptor.connectorId);
    if (existing !== undefined) {
      existing.push(descriptor.proxyToolName);
    } else {
      byConnector.set(descriptor.connectorId, [descriptor.proxyToolName]);
    }
  }
  const buckets = [...byConnector.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, tools]) => [...new Set(tools)].sort((left, right) => left.localeCompare(right)));

  const selected = new Set<string>();
  let depth = 0;
  while (selected.size < limit) {
    let addedInPass = false;
    for (const tools of buckets) {
      const toolName = tools[depth];
      if (toolName === undefined) continue;
      selected.add(toolName);
      addedInPass = true;
      if (selected.size >= limit) break;
    }
    if (!addedInPass) break;
    depth += 1;
  }
  return selected;
}

const MAX_RESULTS = 25;
const MAX_PROXY_RESULTS = 10;
// ACP harnesses like Devin and Antigravity truncate large tool results around 10 KB; stay comfortably under it.
const MAX_PROXY_SCHEMA_BYTES = 8_000;
// Sessions that ended are never reported here, so keep only the newest.
const MAX_SESSIONS = 256;

export interface ListedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
}

export interface SearchableTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
  readonly isEnabled?: () => boolean;
}

export class McpToolExposure extends Context.Service<
  McpToolExposure,
  {
    /** Finds tools for the query and, in dynamic mode, lists them to the session from now on. */
    readonly search: (
      providerSessionId: string,
      query: string,
      options?: { readonly mode?: McpToolExposureMode | undefined },
    ) => Effect.Effect<ReadonlyArray<ListedTool>>;
    readonly isListed: (
      providerSessionId: string,
      tool: string,
      options?: {
        readonly mode?: McpToolExposureMode | undefined;
        readonly isBotSession?: boolean;
        readonly officeHostConnected?: boolean;
        readonly directToolNames?: ReadonlySet<string>;
      },
    ) => boolean;
  }
>()("t3/mcp/McpToolExposure") {}

const score = (
  tool: Pick<SearchableTool, "name" | "description">,
  terms: ReadonlyArray<string>,
) => {
  const name = tool.name.toLowerCase();
  const description = tool.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === name) total += 100;
    else if (name.includes(term)) total += 3;
    else if (description.includes(term)) total += 1;
  }
  return total;
};

const utf8Bytes = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

export const make = (
  tools: () => ReadonlyArray<SearchableTool>,
  announceListChanged: () => Effect.Effect<void>,
  isToolAvailable?: (tool: SearchableTool) => Effect.Effect<boolean>,
) => {
  const loaded = new Map<string, Set<string>>();
  const load = (providerSessionId: string, names: ReadonlyArray<string>) => {
    const listed = loaded.get(providerSessionId) ?? new Set<string>();
    loaded.delete(providerSessionId);
    loaded.set(providerSessionId, listed);
    for (const name of names) listed.add(name);
    for (const oldest of loaded.keys()) {
      if (loaded.size <= MAX_SESSIONS) break;
      loaded.delete(oldest);
    }
  };
  return McpToolExposure.of({
    search: Effect.fn("McpToolExposure.search")(function* (providerSessionId, query, options) {
      const terms = query
        .toLowerCase()
        .split(/[^\p{L}\p{N}_]+/u)
        .filter(Boolean);
      if (
        options?.mode === "deferred-proxy" &&
        terms.some((term) => term === "remind" || term === "reminder" || term === "reminders")
      ) {
        terms.push("schedule_task");
      }
      const candidates = tools().filter(
        (tool) =>
          tool.name !== TOOL_SEARCH &&
          tool.name !== TOOL_CALL &&
          (tool.isEnabled === undefined || tool.isEnabled()),
      );
      const available =
        isToolAvailable === undefined
          ? candidates
          : yield* Effect.filter(candidates, isToolAvailable);
      const maxResults = options?.mode === "deferred-proxy" ? MAX_PROXY_RESULTS : MAX_RESULTS;
      const found = available
        .map((tool) => ({ tool, score: score(tool, terms) }))
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxResults)
        .map((match) => match.tool);
      if (options?.mode === "deferred-proxy") {
        const results: Array<ListedTool> = [];
        for (const tool of found) {
          const withSchema: ListedTool = {
            name: tool.name,
            description: tool.description,
            ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
          };
          if (utf8Bytes({ tools: [...results, withSchema] }) <= MAX_PROXY_SCHEMA_BYTES) {
            results.push(withSchema);
            continue;
          }
          const compact: ListedTool = { name: tool.name, description: tool.description };
          if (utf8Bytes({ tools: [...results, compact] }) <= MAX_PROXY_SCHEMA_BYTES) {
            results.push(compact);
            continue;
          }
          if (results.length === 0) {
            results.push({
              name: tool.name,
              description: `${tool.description.slice(0, 200)} (Truncated: exceeds response budget.)`,
            });
          }
          break;
        }
        return results;
      }
      if (found.length > 0) {
        load(
          providerSessionId,
          found.map((tool) => tool.name),
        );
        yield* announceListChanged();
      }
      return found.map(({ name, description }) => ({ name, description }));
    }),
    isListed: (providerSessionId, tool, options) => {
      const mode = options?.mode ?? "deferred";
      if (mode === "deferred-proxy") {
        return (
          PROXY_DIRECT_TOOLS.has(tool) ||
          (options?.officeHostConnected === true && OFFICE_DIRECT_TOOLS.has(tool)) ||
          (options?.isBotSession === true && BOT_DIRECT_TOOLS.has(tool)) ||
          options?.directToolNames?.has(tool) === true
        );
      }
      return (
        DIRECT_TOOLS.has(tool) ||
        (options?.officeHostConnected === true && OFFICE_DIRECT_TOOLS.has(tool)) ||
        (options?.isBotSession === true && BOT_DIRECT_TOOLS.has(tool)) ||
        options?.directToolNames?.has(tool) === true ||
        loaded.get(providerSessionId)?.has(tool) === true
      );
    },
  });
};
