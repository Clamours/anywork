import {
  McpConnectorId,
  type McpConnectorProposal,
  type McpConnectorView,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import {
  buildConnectorUpsertFromProposal,
  connectorTransportMatchesProposal,
  formatConnectorCommandPreview,
  missingRequiredConnectorSecrets,
  readMcpConnectorProposal,
  resolveConnectorProposalState,
} from "./connectorProposal.ts";
import { connectorProposalFromToolItem } from "./toolOutput.ts";

const decodeConnectorId = Schema.decodeSync(McpConnectorId);

function makeStdioProposal(overrides?: Partial<McpConnectorProposal>): McpConnectorProposal {
  return {
    proposalId: "connector:apple-mail",
    id: decodeConnectorId("apple-mail"),
    name: "Apple Mail",
    description: "Read and send mail via macOS Mail.app",
    reason: "Connect locally installed sweetrb/apple-mail-mcp",
    transport: {
      kind: "stdio",
      command: "/opt/homebrew/bin/node",
      args: ["/opt/homebrew/lib/node_modules/apple-mail-mcp/build/index.js"],
    },
    ...overrides,
  };
}

function makeConnectorView(overrides?: Partial<McpConnectorView>): McpConnectorView {
  return {
    id: decodeConnectorId("apple-mail"),
    name: "Apple Mail",
    enabled: true,
    source: "custom",
    transport: {
      kind: "stdio",
      command: "/opt/homebrew/bin/node",
      args: ["/opt/homebrew/lib/node_modules/apple-mail-mcp/build/index.js"],
      env: {},
      secretEnvKeys: [],
    },
    status: "connected",
    tools: [],
    toolCount: 56,
    uiAppCount: 0,
    updatedAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

describe("connectorProposal helpers", () => {
  it("parses valid proposals and rejects oversized payloads", () => {
    const proposal = makeStdioProposal();
    expect(readMcpConnectorProposal(proposal)).toEqual(proposal);
    expect(
      readMcpConnectorProposal({
        ...proposal,
        reason: "x".repeat(600),
      }),
    ).toBeUndefined();
    expect(
      connectorProposalFromToolItem({
        toolName: "mcp__t3-code__t3_connector_propose",
        output: { structuredContent: { connectorProposal: proposal }, content: [] },
      }),
    ).toEqual(proposal);
    expect(
      connectorProposalFromToolItem({
        toolName: "mcp__t3-code__t3_connector_propose",
        output: { isError: true, structuredContent: { connectorProposal: proposal } },
      }),
    ).toBeUndefined();
  });

  it("distinguishes pending, update-pending, applied, disabled, and error states", () => {
    const proposal = makeStdioProposal();
    expect(resolveConnectorProposalState(proposal, [])).toEqual({
      status: "pending",
      connector: null,
      isUpdate: false,
    });

    const connectedView = makeConnectorView();
    expect(resolveConnectorProposalState(proposal, [connectedView])).toEqual({
      status: "connected",
      connector: connectedView,
      isUpdate: false,
    });

    const updateProposal = makeStdioProposal({
      replacesExisting: true,
      transport: {
        kind: "stdio",
        command: "/opt/homebrew/bin/node",
        args: ["/opt/homebrew/lib/node_modules/apple-mail-mcp/build/v2.js"],
      },
    });
    expect(resolveConnectorProposalState(updateProposal, [connectedView])).toEqual({
      status: "pending",
      connector: connectedView,
      isUpdate: true,
    });
    expect(
      resolveConnectorProposalState(updateProposal, [connectedView], { approvedLocally: true }),
    ).toEqual({
      status: "connected",
      connector: connectedView,
      isUpdate: false,
    });

    const disabledView = makeConnectorView({ enabled: false, status: "disabled" });
    expect(resolveConnectorProposalState(proposal, [disabledView]).status).toBe("disabled");
  });

  it("matches normalized HTTP URLs and quotes stdio arguments with spaces", () => {
    const liveHttp = makeConnectorView({
      transport: {
        kind: "http",
        url: "https://MCP.Example.com/api/",
        authMode: "oauth",
        headers: { "X-Team": "core" },
        secretHeaderKeys: [],
        bearerConfigured: false,
        bearerMode: "unset",
      },
    });
    expect(
      connectorTransportMatchesProposal(liveHttp.transport, {
        kind: "http",
        url: "https://mcp.example.com/api",
        authMode: "oauth",
        headers: { "X-Team": "core" },
      }),
    ).toBe(true);
    expect(
      formatConnectorCommandPreview("/usr/bin/node", ["script.js", "--dir", "/my path/app"]),
    ).toBe('/usr/bin/node script.js --dir "/my path/app"');
  });

  it("validates required secrets and preserves configured secret slots on update", () => {
    const httpProposal = makeStdioProposal({
      id: decodeConnectorId("acme-api"),
      name: "Acme API",
      transport: {
        kind: "http",
        url: "https://mcp.acme.test/mcp",
        authMode: "bearer",
        secretHeaders: [
          { key: "X-Org-Secret", required: true },
          { key: "X-Optional", required: false },
        ],
      },
    });
    expect(
      missingRequiredConnectorSecrets(httpProposal, null, { bearerToken: "", secretValues: {} }),
    ).toEqual(["Bearer token", "X-Org-Secret"]);

    const existing = makeConnectorView({
      id: decodeConnectorId("acme-api"),
      transport: {
        kind: "http",
        url: "https://mcp.acme.test/mcp",
        authMode: "bearer",
        headers: {},
        secretHeaderKeys: [{ key: "X-Org-Secret", configured: true, mode: "literal" }],
        bearerConfigured: true,
        bearerMode: "literal",
      },
    });
    expect(
      missingRequiredConnectorSecrets(httpProposal, existing, {
        bearerToken: "",
        secretValues: {},
      }),
    ).toEqual([]);

    const upsert = buildConnectorUpsertFromProposal(httpProposal, existing, {
      bearerToken: "",
      secretValues: { "X-Optional": "opt-val" },
    });
    expect(upsert.transport).toMatchObject({
      kind: "http",
      bearerToken: { kind: "keep" },
      secretHeaders: {
        "X-Org-Secret": { kind: "keep" },
        "X-Optional": { kind: "literal", value: "opt-val" },
      },
    });
  });
});
