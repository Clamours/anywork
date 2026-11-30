import type { McpConnectorCatalogEntry } from "@t3tools/contracts";

/**
 * Curated official remote MCP server catalog for one-click setup in Customize.
 * Users can override any URL, scopes, or auth mode, or add arbitrary custom HTTP/stdio servers.
 */
export const MCP_CONNECTOR_CATALOG: ReadonlyArray<McpConnectorCatalogEntry> = [
  {
    id: "github",
    name: "GitHub",
    description: "Triage pull requests, issues, CI runs, code search, and repository workflows.",
    category: "engineering",
    iconSlug: "github",
    url: "https://api.githubcopilot.com/mcp/",
    defaultAuthMode: "oauth",
    docsUrl: "https://github.com/github/github-mcp-server",
    supportsMcpApps: false,
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search, read, create, and update Notion workspaces, docs, and databases.",
    category: "productivity",
    iconSlug: "notion",
    url: "https://mcp.notion.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://developers.notion.com/docs/mcp",
    supportsMcpApps: true,
  },
  {
    id: "linear",
    name: "Linear",
    description: "Track issues, projects, cycles, and team roadmaps directly from any thread.",
    category: "engineering",
    iconSlug: "linear",
    url: "https://mcp.linear.app/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://linear.app/docs/mcp",
    supportsMcpApps: false,
  },
  {
    id: "figma",
    name: "Figma",
    description: "Inspect design frames, tokens, components, and Dev Mode specs in context.",
    category: "design",
    iconSlug: "figma",
    url: "https://mcp.figma.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://help.figma.com/hc/en-us/articles/32132100833559",
    supportsMcpApps: true,
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Query production errors, stack traces, releases, and performance regressions.",
    category: "engineering",
    iconSlug: "sentry",
    url: "https://mcp.sentry.dev/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
    supportsMcpApps: false,
  },
  {
    id: "stripe",
    name: "Stripe",
    description: "Inspect customers, subscriptions, invoices, payments, and Stripe documentation.",
    category: "commerce",
    iconSlug: "stripe",
    url: "https://mcp.stripe.com",
    defaultAuthMode: "oauth",
    docsUrl: "https://docs.stripe.com/mcp",
    supportsMcpApps: false,
  },
  {
    id: "atlassian",
    name: "Atlassian",
    description: "Search and manage Jira issues, Confluence pages, and team knowledge bases.",
    category: "productivity",
    iconSlug: "atlassian",
    url: "https://mcp.atlassian.com/v1/mcp",
    defaultAuthMode: "oauth",
    docsUrl:
      "https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/",
    supportsMcpApps: false,
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    description: "Query Cloudflare docs, Workers, D1, R2, KV, and observability telemetry.",
    category: "data",
    iconSlug: "cloudflare",
    url: "https://docs.mcp.cloudflare.com/mcp",
    defaultAuthMode: "none",
    docsUrl: "https://developers.cloudflare.com/agents/model-context-protocol/",
    supportsMcpApps: false,
  },
  {
    id: "context7",
    name: "Context7",
    description: "Fetch up-to-date library documentation and version-specific API references.",
    category: "engineering",
    iconSlug: "context7",
    url: "https://mcp.context7.com/mcp",
    defaultAuthMode: "none",
    docsUrl: "https://context7.com",
    supportsMcpApps: false,
  },
];

export function findMcpCatalogEntry(id: string): McpConnectorCatalogEntry | undefined {
  return MCP_CONNECTOR_CATALOG.find((entry) => entry.id === id);
}
