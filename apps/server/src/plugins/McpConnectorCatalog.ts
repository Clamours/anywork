import type { McpConnectorCatalogEntry } from "@t3tools/contracts";

/**
 * Curated official remote MCP server catalog for instant offline browsing and one-click setup.
 * Users can override any URL, scopes, or auth mode, browse online registries, or add custom HTTP/stdio servers.
 */
export const MCP_CONNECTOR_CATALOG: ReadonlyArray<McpConnectorCatalogEntry> = [
  {
    id: "github",
    name: "GitHub",
    description: "Triage pull requests, issues, CI runs, code search, and repository workflows.",
    category: "engineering",
    iconSlug: "github",
    iconUrl: "https://github.com/github.png?size=64",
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
    iconUrl: "https://github.com/makenotion.png?size=64",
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
    iconUrl: "https://github.com/linear.png?size=64",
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
    iconUrl: "https://github.com/figma.png?size=64",
    url: "https://mcp.figma.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://help.figma.com/hc/en-us/articles/32132100833559",
    supportsMcpApps: true,
  },
  {
    id: "slack",
    name: "Slack",
    description: "Search channels and threads, read workspace context, and send Slack messages.",
    category: "productivity",
    iconSlug: "slack",
    iconUrl: "https://github.com/slackhq.png?size=64",
    url: "https://mcp.slack.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://docs.slack.dev/ai/slack-mcp-server/",
    supportsMcpApps: false,
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Inspect deployments, build logs, projects, domains, and Vercel documentation.",
    category: "engineering",
    iconSlug: "vercel",
    iconUrl: "https://github.com/vercel.png?size=64",
    url: "https://mcp.vercel.com",
    defaultAuthMode: "oauth",
    docsUrl: "https://vercel.com/docs/ai/mcp",
    supportsMcpApps: false,
  },
  {
    id: "supabase",
    name: "Supabase",
    description:
      "Query Postgres schemas, run migrations, inspect logs, and manage Supabase projects.",
    category: "data",
    iconSlug: "supabase",
    iconUrl: "https://github.com/supabase.png?size=64",
    url: "https://mcp.supabase.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://supabase.com/docs/guides/ai/mcp-server",
    supportsMcpApps: false,
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Query production errors, stack traces, releases, and performance regressions.",
    category: "engineering",
    iconSlug: "sentry",
    iconUrl: "https://github.com/getsentry.png?size=64",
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
    iconUrl: "https://github.com/stripe.png?size=64",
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
    iconUrl: "https://github.com/atlassian.png?size=64",
    url: "https://mcp.atlassian.com/v1/mcp",
    defaultAuthMode: "oauth",
    docsUrl:
      "https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/",
    supportsMcpApps: false,
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    description:
      "Manage Cloudflare Workers, D1, R2, KV, DNS, and observability telemetry via the Cloudflare API.",
    category: "data",
    iconSlug: "cloudflare",
    iconUrl: "https://github.com/cloudflare.png?size=64",
    url: "https://mcp.cloudflare.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://developers.cloudflare.com/agents/model-context-protocol/",
    supportsMcpApps: false,
  },
  {
    id: "context7",
    name: "Context7",
    description: "Fetch up-to-date library documentation and version-specific API references.",
    category: "engineering",
    iconSlug: "context7",
    iconUrl: "https://raw.githubusercontent.com/upstash/context7/master/public/icon.png",
    url: "https://mcp.context7.com/mcp",
    defaultAuthMode: "none",
    docsUrl: "https://context7.com",
    supportsMcpApps: false,
  },
  {
    id: "deepwiki",
    name: "DeepWiki",
    description:
      "Ask questions about public GitHub repositories and read structured architecture docs.",
    category: "engineering",
    iconSlug: "deepwiki",
    iconUrl: "https://deepwiki.com/favicon.ico",
    url: "https://mcp.deepwiki.com/mcp",
    defaultAuthMode: "none",
    docsUrl: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
    supportsMcpApps: false,
  },
  {
    id: "posthog",
    name: "PostHog",
    description: "Analyze product events, funnels, feature flags, experiments, and error insights.",
    category: "data",
    iconSlug: "posthog",
    iconUrl: "https://github.com/PostHog.png?size=64",
    url: "https://mcp.posthog.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://posthog.com/docs/ai/mcp",
    supportsMcpApps: false,
  },
  {
    id: "neon",
    name: "Neon",
    description:
      "Manage serverless Postgres projects, branches, SQL queries, and schema migrations.",
    category: "data",
    iconSlug: "neon",
    iconUrl: "https://github.com/neondatabase.png?size=64",
    url: "https://mcp.neon.tech/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://neon.tech/docs/ai/mcp-server",
    supportsMcpApps: false,
  },
  {
    id: "asana",
    name: "Asana",
    description: "Search, create, and update Asana tasks, projects, timelines, and goals.",
    category: "productivity",
    iconSlug: "asana",
    iconUrl: "https://github.com/Asana.png?size=64",
    url: "https://mcp.asana.com/v2/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://developers.asana.com/docs/mcp-server",
    supportsMcpApps: false,
  },
  {
    id: "intercom",
    name: "Intercom",
    description: "Search customer support conversations, contacts, companies, and help articles.",
    category: "commerce",
    iconSlug: "intercom",
    iconUrl: "https://github.com/intercom.png?size=64",
    url: "https://mcp.intercom.com/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://developers.intercom.com/docs/fin/mcp",
    supportsMcpApps: false,
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    description: "Search models, datasets, Spaces, papers, and run Hugging Face Hub workflows.",
    category: "data",
    iconSlug: "huggingface",
    iconUrl: "https://github.com/huggingface.png?size=64",
    url: "https://huggingface.co/mcp",
    defaultAuthMode: "oauth",
    docsUrl: "https://huggingface.co/docs/hub/en/agents-mcp",
    supportsMcpApps: false,
  },
];

const CATALOG_OAUTH_CLIENT_ID_ENV_VARS: Readonly<Record<string, string>> = {
  github: "ANYWORK_GITHUB_MCP_OAUTH_CLIENT_ID",
};

function matchesCatalogConnector(
  entry: McpConnectorCatalogEntry,
  catalogId: string | undefined,
  resourceUrl: string,
): boolean {
  if (catalogId !== undefined && entry.id === catalogId) {
    return true;
  }
  try {
    const parsedEntry = new URL(entry.url);
    const parsedResource = new URL(resourceUrl);
    return (
      parsedEntry.origin.toLowerCase() === parsedResource.origin.toLowerCase() &&
      parsedEntry.pathname.replace(/\/+$/, "").toLowerCase() ===
        parsedResource.pathname.replace(/\/+$/, "").toLowerCase()
    );
  } catch {
    return false;
  }
}

/**
 * Resolves an optional default public OAuth Client ID for built-in catalog connectors that do not
 * support RFC 7591 Dynamic Client Registration (e.g. GitHub via Device Flow).
 * An environment variable overrides a catalog-baked default so self-hosted builds can supply their own app.
 */
export function resolveDefaultCatalogOAuthClientId(input: {
  readonly catalogId?: string;
  readonly resourceUrl: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): string | undefined {
  const entry = MCP_CONNECTOR_CATALOG.find((candidate) =>
    matchesCatalogConnector(candidate, input.catalogId, input.resourceUrl),
  );
  if (!entry) return undefined;
  const envVar = CATALOG_OAUTH_CLIENT_ID_ENV_VARS[entry.id];
  const envValue = envVar ? (input.env ?? process.env)[envVar]?.trim() : undefined;
  if (envValue && envValue.length > 0) {
    return envValue;
  }
  return entry.defaultOAuthClientId?.trim() || undefined;
}
