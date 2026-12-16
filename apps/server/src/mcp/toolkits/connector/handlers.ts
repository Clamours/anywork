import {
  OrchestratorMcpFailure,
  type McpConnectorProposalTransport,
  type McpConnectorView,
  type PluginError,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpConnectorProposalService from "../../../plugins/McpConnectorProposalService.ts";
import * as McpHubService from "../../../plugins/McpHubService.ts";
import * as McpRegistryClient from "../../../plugins/McpRegistryClient.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ConnectorToolkit } from "./tools.ts";

function mapPluginError(error: PluginError): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({
    code: error.code === "invalid_input" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });
}

function summarizeConnectorTransport(connector: McpConnectorView): string {
  if (connector.transport.kind === "http") {
    return connector.transport.url;
  }
  const args = connector.transport.args;
  return args.length > 0
    ? `${connector.transport.command} ${args.join(" ")}`.slice(0, 240)
    : connector.transport.command;
}

const handlers = {
  t3_connector_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const hubOption = yield* Effect.serviceOption(McpHubService.McpHubService);
      if (Option.isNone(hubOption)) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "MCP connector hub is unavailable in this environment.",
        });
      }
      const listed = yield* hubOption.value.list().pipe(Effect.mapError(mapPluginError));
      const allowed = scope.allowedConnectorIds;
      const visible =
        allowed !== undefined && allowed !== null
          ? listed.connectors.filter((connector) => allowed.has(connector.id))
          : listed.connectors;
      return {
        connectors: visible.map((connector) => ({
          id: connector.id,
          name: connector.name,
          ...(connector.description !== undefined ? { description: connector.description } : {}),
          enabled: connector.enabled,
          status: connector.status,
          transportKind: connector.transport.kind,
          summary: summarizeConnectorTransport(connector),
          toolCount: connector.toolCount,
          ...(connector.errorMessage !== undefined ? { errorMessage: connector.errorMessage } : {}),
          ...(connector.oauthState !== undefined
            ? { oauthConnected: connector.oauthState.connected }
            : {}),
          source: connector.source,
        })),
        ...(input.includeCatalog
          ? {
              catalog: listed.catalog.map((entry) => ({
                id: entry.id,
                name: entry.name,
                description: entry.description,
                url: entry.url,
                defaultAuthMode: entry.defaultAuthMode,
                docsUrl: entry.docsUrl,
              })),
            }
          : {}),
      };
    }),
  ),
  t3_connector_search_registry: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const registryOption = yield* Effect.serviceOption(McpRegistryClient.McpRegistryClient);
      if (Option.isNone(registryOption)) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "MCP connector registry search is unavailable in this environment.",
        });
      }
      const source = input.source ?? "github";
      const result = yield* registryOption.value
        .search({
          source,
          ...(input.query !== undefined ? { query: input.query } : {}),
          ...(input.transport !== undefined ? { transport: input.transport } : {}),
          limit: input.limit !== undefined ? Math.max(1, Math.min(20, input.limit)) : 10,
        })
        .pipe(Effect.mapError(mapPluginError));
      return {
        source: result.source,
        entries: result.entries,
        ...(result.warning !== undefined ? { warning: result.warning } : {}),
      };
    }),
  ),
  t3_connector_propose: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const random = yield* SecureRandom.SecureRandom;
      const proposalServiceOption = yield* Effect.serviceOption(
        McpConnectorProposalService.McpConnectorProposalService,
      );
      if (Option.isNone(proposalServiceOption)) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "MCP connector proposals are unavailable in this environment.",
        });
      }
      const proposalId =
        input.clientRequestId !== undefined
          ? `${scope.requestNamespace}:${input.clientRequestId}`.slice(0, 200)
          : `connector:${yield* random.uuidV4()}`;
      const transport: McpConnectorProposalTransport =
        input.transport.kind === "stdio"
          ? {
              kind: "stdio",
              command: input.transport.command,
              args: input.transport.args ?? [],
              ...(input.transport.cwd !== undefined ? { cwd: input.transport.cwd } : {}),
              ...(input.transport.env !== undefined ? { env: input.transport.env } : {}),
              ...(input.transport.secretEnv !== undefined
                ? { secretEnv: input.transport.secretEnv }
                : {}),
            }
          : {
              kind: "http",
              url: input.transport.url,
              authMode: input.transport.authMode,
              ...(input.transport.headers !== undefined
                ? { headers: input.transport.headers }
                : {}),
              ...(input.transport.secretHeaders !== undefined
                ? { secretHeaders: input.transport.secretHeaders }
                : {}),
              ...(input.transport.bearerDescription !== undefined
                ? { bearerDescription: input.transport.bearerDescription }
                : {}),
              ...(input.transport.oauth !== undefined ? { oauth: input.transport.oauth } : {}),
            };
      const result = yield* proposalServiceOption.value
        .propose({
          proposalId,
          ...(input.id !== undefined ? { id: input.id } : {}),
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(input.docsUrl !== undefined ? { docsUrl: input.docsUrl } : {}),
          ...(input.catalogId !== undefined ? { catalogId: input.catalogId } : {}),
          ...(input.registrySource !== undefined ? { registrySource: input.registrySource } : {}),
          ...(input.registryServerName !== undefined
            ? { registryServerName: input.registryServerName }
            : {}),
          ...(input.registryVersion !== undefined
            ? { registryVersion: input.registryVersion }
            : {}),
          ...(scope.thread?.threadId !== undefined ? { threadId: scope.thread.threadId } : {}),
          transport,
        })
        .pipe(Effect.mapError(mapPluginError));
      return {
        connectorProposal: result.connectorProposal,
        alreadyConfigured: result.alreadyConfigured,
        message:
          "Connector approval card shown to the user. Stop and wait for the user to approve it in the card; once connected, you will be notified automatically and its ext__* tools will be available immediately via tool_search and tool_call.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ConnectorToolkit.tools>;

export const layer = McpToolAccess.toLayer(ConnectorToolkit, handlers);
