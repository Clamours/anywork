import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  McpConnectorId,
  ProviderInstanceId,
  ThreadId,
  type McpConnectorView,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpConnectorProposalService from "../../../plugins/McpConnectorProposalService.ts";
import * as McpHubService from "../../../plugins/McpHubService.ts";
import * as McpRegistryClient from "../../../plugins/McpRegistryClient.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ConnectorHandlers from "./handlers.ts";
import { ConnectorToolkit } from "./tools.ts";

const decodeConnectorId = Schema.decodeSync(McpConnectorId);
const environmentId = EnvironmentId.make("environment:connectors");
const threadId = ThreadId.make("thread:connectors");

function makeConnector(id: string, name: string): McpConnectorView {
  return {
    id: decodeConnectorId(id),
    name,
    enabled: true,
    source: "custom",
    transport: {
      kind: "stdio",
      command: "/opt/homebrew/bin/node",
      args: ["server.js"],
      env: {},
      secretEnvKeys: [],
    },
    status: "connected",
    tools: [],
    toolCount: 4,
    uiAppCount: 0,
    updatedAt: "2026-12-14T00:00:00.000Z",
  };
}

describe("ConnectorToolkit handlers", () => {
  it.effect("lists connectors respecting allowedConnectorIds and proposes approval cards", () =>
    Effect.gen(function* () {
      const mail = makeConnector("apple-mail", "Apple Mail");
      const notion = makeConnector("notion", "Notion");
      const mcpHubMock = Layer.mock(McpHubService.McpHubService)({
        list: () => Effect.succeed({ connectors: [mail, notion], catalog: [] }),
      });
      const registryMock = Layer.mock(McpRegistryClient.McpRegistryClient)({
        search: (input) =>
          Effect.succeed({
            source: input.source,
            entries: [],
            fetchedAt: "2026-12-14T00:00:00.000Z",
            fromCache: false,
          }),
      });
      const proposalLayer = McpConnectorProposalService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            mcpHubMock,
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            NodeServices.layer,
          ),
        ),
      );
      const deps = Layer.mergeAll(
        mcpHubMock,
        registryMock,
        proposalLayer,
        NodeCrypto.layer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:connectors",
          thread: {
            threadId,
            providerSessionId: "provider:connectors",
            providerInstanceId: ProviderInstanceId.make("antigravity"),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          allowedConnectorIds: new Set([decodeConnectorId("apple-mail")]),
        }),
      );

      yield* Effect.gen(function* () {
        const toolkit = yield* ConnectorToolkit;

        const listed = yield* toolkit
          .handle("t3_connector_list", {})
          .pipe(Stream.unwrap, Stream.runCollect);
        const listResult = listed.at(-1)?.result as {
          readonly connectors: ReadonlyArray<{ readonly id: string }>;
        };
        expect(listResult.connectors.map((c) => c.id)).toEqual(["apple-mail"]);

        const proposed = yield* toolkit
          .handle("t3_connector_propose", {
            name: "Apple Mail",
            reason: "Expose local Mail.app tools",
            clientRequestId: "mail-install-1",
            transport: {
              kind: "stdio",
              command: "/opt/homebrew/bin/node",
              args: ["/opt/homebrew/lib/node_modules/apple-mail-mcp/build/index.js"],
            },
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const proposeResult = proposed.at(-1)?.result as {
          readonly connectorProposal: {
            readonly proposalId: string;
            readonly id: string;
            readonly threadId?: string;
            readonly replacesExisting?: boolean;
          };
          readonly alreadyConfigured: boolean;
        };
        expect(proposeResult.alreadyConfigured).toBe(true);
        expect(proposeResult.connectorProposal).toMatchObject({
          proposalId: "provider:connectors:mail-install-1",
          id: "apple-mail",
          threadId,
          replacesExisting: true,
        });
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(ConnectorHandlers.layer).pipe(Layer.provideMerge(deps)),
        ),
      );
    }),
  );
});
