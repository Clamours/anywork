import type {
  McpConnectorCatalogEntry,
  McpConnectorId,
  McpConnectorView,
  McpRegistryServerEntry,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  dedupeRegistryAgainstCatalog,
  expandUrlTemplate,
  formatCompactStarCount,
  isRasterImageUrl,
  matchInstalledRegistryConnector,
  splitFieldValues,
  stripBearerPrefix,
  suggestRegistryConnectorId,
} from "./mcpRegistry.ts";

const sampleEntry: McpRegistryServerEntry = {
  serverName: "com.notion/mcp",
  title: "Notion",
  description: "Workspace docs",
  version: "1.0.0",
  source: "github",
  trustTier: "github_curated",
  namespace: "com.notion",
  installOptions: [
    {
      kind: "http",
      transportType: "streamable-http",
      urlTemplate: "https://mcp.notion.com/mcp",
      urlVariables: [],
      headers: [],
      suggestedAuthMode: "oauth",
    },
  ],
  hasRemote: true,
  hasLocal: false,
};

describe("mcpRegistry client helpers", () => {
  it("suggests readable connector IDs when trailing server segment is generic", () => {
    expect(suggestRegistryConnectorId(sampleEntry)).toBe("notion");
    expect(
      suggestRegistryConnectorId({
        ...sampleEntry,
        serverName: "io.github.upstash/context7",
        title: "Context7",
        namespace: "io.github.upstash",
      }),
    ).toBe("context7");
    expect(
      suggestRegistryConnectorId({
        ...sampleEntry,
        serverName: "io.github.acme/mcp-server",
        title: "MCP",
        namespace: "io.github.acme",
      }),
    ).toBe("acme");
  });

  it("expands URL templates safely across host and path segments and reports missing vars", () => {
    expect(
      expandUrlTemplate("https://{region}.api.example.com/{org}/mcp", {
        region: "eu-west",
        org: "acme corp",
      }),
    ).toEqual({
      url: "https://eu-west.api.example.com/acme%20corp/mcp",
      missingVariables: [],
    });

    expect(
      expandUrlTemplate("https://{tenant}.api.example.com/mcp", {
        tenant: "evil.com/path",
      }),
    ).toEqual({
      url: "https://{tenant}.api.example.com/mcp",
      missingVariables: ["tenant"],
    });
  });

  it("splits secret fields away from plaintext fields and formats header templates", () => {
    const result = splitFieldValues(
      [
        {
          name: "X-Api-Key",
          isRequired: true,
          isSecret: true,
          valueTemplate: "Token {KEY}",
        },
        {
          name: "X-Tenant",
          isRequired: false,
          isSecret: false,
        },
        {
          name: "REQUIRED_MISSING",
          isRequired: true,
          isSecret: true,
        },
      ],
      {
        "X-Api-Key": "secret-123",
        "X-Tenant": "acme",
      },
    );
    expect(result.plain).toEqual({ "X-Tenant": "acme" });
    expect(result.secrets).toEqual({
      "X-Api-Key": { kind: "literal", value: "Token secret-123" },
    });
    expect(result.missingRequired).toEqual(["REQUIRED_MISSING"]);
    expect(stripBearerPrefix("Bearer tok_abc")).toBe("tok_abc");
    expect(stripBearerPrefix("tok_abc")).toBe("tok_abc");
  });

  it("matches installed connectors by registryServerName or normalized remote URL and dedupes against builtin catalog", () => {
    const installed: McpConnectorView = {
      id: "my-notion" as McpConnectorId,
      name: "My Notion",
      enabled: true,
      source: "registry",
      registrySource: "github",
      registryServerName: "com.notion/mcp",
      transport: {
        kind: "http",
        url: "https://mcp.notion.com/mcp/",
        authMode: "oauth",
        headers: {},
        secretHeaderKeys: [],
        bearerConfigured: false,
        bearerMode: "unset",
      },
      status: "connected",
      tools: [],
      toolCount: 0,
      uiAppCount: 0,
      updatedAt: "2026-12-06T00:00:00.000Z",
    };

    expect(matchInstalledRegistryConnector(sampleEntry, [installed])?.id).toBe("my-notion");

    const catalog: ReadonlyArray<McpConnectorCatalogEntry> = [
      {
        id: "notion" as McpConnectorId,
        name: "Notion",
        description: "Notion docs",
        category: "productivity",
        iconSlug: "notion",
        url: "https://mcp.notion.com/mcp/",
        defaultAuthMode: "oauth",
        docsUrl: "https://developers.notion.com/docs/mcp",
        supportsMcpApps: true,
      },
    ];
    const localOnlyEntry: McpRegistryServerEntry = {
      ...sampleEntry,
      serverName: "microsoft/markitdown",
      title: "Markitdown",
      namespace: "microsoft",
      hasRemote: false,
      hasLocal: true,
      installOptions: [
        {
          kind: "stdio",
          registryType: "pypi",
          packageIdentifier: "markitdown-mcp",
          command: "uvx",
          args: ["markitdown-mcp"],
          envVars: [],
        },
      ],
    };
    expect(
      dedupeRegistryAgainstCatalog([sampleEntry, localOnlyEntry], catalog).map(
        (entry) => entry.serverName,
      ),
    ).toEqual(["microsoft/markitdown"]);
  });

  it("formats compact star counts and detects raster image URLs", () => {
    expect(formatCompactStarCount(850)).toBe("850");
    expect(formatCompactStarCount(1200)).toBe("1.2k");
    expect(formatCompactStarCount(65930)).toBe("65.9k");
    expect(formatCompactStarCount(199898)).toBe("200k");
    expect(isRasterImageUrl("https://example.com/icon.png")).toBe(true);
    expect(isRasterImageUrl("https://example.com/icon.svg")).toBe(false);
    expect(isRasterImageUrl("http://example.com/icon.png")).toBe(false);
  });
});
