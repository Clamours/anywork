import {
  McpConnectorAuthMode,
  McpConnectorOAuthConfig,
  McpConnectorProposal,
  McpConnectorProposalSecretSlot,
  McpRegistryServerEntry,
  McpRegistrySource,
  McpRegistryTransportFilter,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, SecureRandom.SecureRandom],
};

const ConnectorListItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  status: Schema.String,
  transportKind: Schema.Literals(["http", "stdio"]),
  summary: Schema.String,
  toolCount: Schema.Int,
  errorMessage: Schema.optional(Schema.String),
  oauthConnected: Schema.optional(Schema.Boolean),
  source: Schema.String,
});

const ConnectorCatalogSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  url: Schema.String,
  defaultAuthMode: McpConnectorAuthMode,
  docsUrl: Schema.String,
});

const ConnectorListTool = Tool.make("t3_connector_list", {
  ...shared,
  description:
    "List MCP connectors configured in AnyWork with status and tool counts (no secrets). Pass includeCatalog:true to also list built-in remote connectors.",
  parameters: Schema.Struct({
    includeCatalog: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    connectors: Schema.Array(ConnectorListItem),
    catalog: Schema.optional(Schema.Array(ConnectorCatalogSummary)),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ConnectorSearchRegistryTool = Tool.make("t3_connector_search_registry", {
  ...shared,
  description:
    "Search MCP connector registries (github or official) for remote or local MCP servers and their install options.",
  parameters: Schema.Struct({
    source: Schema.optional(McpRegistrySource),
    query: Schema.optional(Schema.String),
    transport: Schema.optional(McpRegistryTransportFilter),
    limit: Schema.optional(Schema.Int),
  }),
  success: Schema.Struct({
    source: McpRegistrySource,
    entries: Schema.Array(McpRegistryServerEntry),
    warning: Schema.optional(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ConnectorProposeStdioTransportInput = Schema.Struct({
  kind: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString,
  args: Schema.optional(Schema.Array(Schema.String)),
  cwd: Schema.optional(TrimmedNonEmptyString),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  secretEnv: Schema.optional(Schema.Array(McpConnectorProposalSecretSlot)),
});

const ConnectorProposeHttpTransportInput = Schema.Struct({
  kind: Schema.Literal("http"),
  url: TrimmedNonEmptyString,
  authMode: McpConnectorAuthMode,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  secretHeaders: Schema.optional(Schema.Array(McpConnectorProposalSecretSlot)),
  bearerDescription: Schema.optional(Schema.String),
  oauth: Schema.optional(McpConnectorOAuthConfig),
});

const ConnectorProposeTool = Tool.make("t3_connector_propose", {
  ...shared,
  description:
    "Propose adding or updating an AnyWork MCP connector. Renders an inline one-click approval card in chat instead of asking the user to fill out Settings manually. Never pass secrets in env/headers; list secret key names in secretEnv/secretHeaders (or use authMode:'bearer'/'oauth'). Once approved and connected, you are woken automatically and its ext__* tools work immediately via tool_search/tool_call.",
  parameters: Schema.Struct({
    id: Schema.optional(TrimmedNonEmptyString),
    name: TrimmedNonEmptyString,
    description: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    docsUrl: Schema.optional(TrimmedNonEmptyString),
    catalogId: Schema.optional(TrimmedNonEmptyString),
    registrySource: Schema.optional(McpRegistrySource),
    registryServerName: Schema.optional(TrimmedNonEmptyString),
    registryVersion: Schema.optional(TrimmedNonEmptyString),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    transport: Schema.Union([
      ConnectorProposeStdioTransportInput,
      ConnectorProposeHttpTransportInput,
    ]),
  }),
  success: Schema.Struct({
    connectorProposal: McpConnectorProposal,
    alreadyConfigured: Schema.Boolean,
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ConnectorToolkit = Toolkit.make(
  ConnectorListTool,
  ConnectorSearchRegistryTool,
  ConnectorProposeTool,
);
