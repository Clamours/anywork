import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  McpConnectorId,
  ThreadId,
  type McpConnectorView,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpConnectorProposalService from "./McpConnectorProposalService.ts";
import * as McpHubService from "./McpHubService.ts";

const decodeConnectorId = Schema.decodeSync(McpConnectorId);
const threadId = ThreadId.make("thread:connector-proposal");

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
    tools: [
      {
        name: "doctor",
        proxyToolName: "ext__apple-mail__doctor",
        hasUiApp: false,
      },
    ],
    toolCount: 1,
    uiAppCount: 0,
    updatedAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

describe("McpConnectorProposalService", () => {
  it.effect("validates proposals, detects existing connectors, and blocks plaintext secrets", () =>
    Effect.gen(function* () {
      const existing = makeConnectorView();
      const layer = McpConnectorProposalService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(McpHubService.McpHubService)({
              list: () => Effect.succeed({ connectors: [existing], catalog: [] }),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            NodeServices.layer,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const service = yield* McpConnectorProposalService.McpConnectorProposalService;

        const proposed = yield* service.propose({
          proposalId: "connector:1",
          name: "Apple Mail",
          reason: "Connect local Apple Mail MCP",
          threadId,
          transport: {
            kind: "stdio",
            command: "/opt/homebrew/bin/node",
            args: ["/opt/homebrew/lib/node_modules/apple-mail-mcp/build/index.js"],
          },
        });
        expect(proposed.alreadyConfigured).toBe(true);
        expect(proposed.connectorProposal.id).toBe("apple-mail");
        expect(proposed.connectorProposal.replacesExisting).toBe(true);
        expect(proposed.connectorProposal.threadId).toBe(threadId);

        const secretEnvErr = yield* service
          .propose({
            proposalId: "connector:2",
            name: "Secret Tool",
            transport: {
              kind: "stdio",
              command: "/usr/bin/node",
              args: [],
              env: { OPENAI_API_KEY: "sk-leaked" },
            },
          })
          .pipe(Effect.flip);
        expect(secretEnvErr.code).toBe("invalid_input");
        expect(secretEnvErr.message).toContain("secretEnv");

        const secretHeaderErr = yield* service
          .propose({
            proposalId: "connector:3",
            name: "Remote Tool",
            transport: {
              kind: "http",
              url: "https://mcp.example.com/mcp",
              authMode: "headers",
              headers: { Authorization: "Bearer secret" },
            },
          })
          .pipe(Effect.flip);
        expect(secretHeaderErr.code).toBe("invalid_input");
        expect(secretHeaderErr.message).toContain("secretHeaders");

        const relCwdErr = yield* service
          .propose({
            proposalId: "connector:4",
            name: "Relative Cwd",
            transport: {
              kind: "stdio",
              command: "/usr/bin/node",
              args: [],
              cwd: "./relative",
            },
          })
          .pipe(Effect.flip);
        expect(relCwdErr.code).toBe("invalid_input");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "approves a proposal, wakes the thread with connected tool details, and skips wake when OAuth or disallowed",
    () =>
      Effect.gen(function* () {
        const dispatchedRef = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);
        const shellRef = yield* Ref.make<OrchestrationV2ThreadShell | null>(
          liveThreadShell(threadId),
        );
        const upsertResultRef = yield* Ref.make<McpConnectorView>(makeConnectorView());

        const layer = McpConnectorProposalService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(McpHubService.McpHubService)({
                upsert: () => Ref.get(upsertResultRef),
              }),
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                getThreadShell: () => Ref.get(shellRef),
                dispatch: (command) =>
                  Ref.update(dispatchedRef, (items) => [...items, command]).pipe(
                    Effect.as(
                      undefined as unknown as Effect.Success<
                        ReturnType<
                          ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
                        >
                      >,
                    ),
                  ),
              }),
              NodeServices.layer,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* McpConnectorProposalService.McpConnectorProposalService;

          const baseInput = {
            proposalId: "proposal-apple-mail",
            threadId,
            connector: {
              id: decodeConnectorId("apple-mail"),
              name: "Apple Mail",
              enabled: true,
              transport: {
                kind: "stdio" as const,
                command: "/opt/homebrew/bin/node",
                args: ["/opt/homebrew/lib/node_modules/apple-mail-mcp/build/index.js"],
              },
            },
          };

          const approved = yield* service.approve(baseInput, { allowThreadWake: true });
          expect(approved.wokeThread).toBe(true);
          const dispatched = yield* Ref.get(dispatchedRef);
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]).toMatchObject({
            type: "message.dispatch",
            threadId,
            commandId: "connector-proposal:proposal-apple-mail:connected",
            messageId: "message:connector-proposal:proposal-apple-mail:connected",
            notification: {
              source: {
                kind: "connector",
                connectorId: "apple-mail",
                connectorName: "Apple Mail",
                toolCount: 1,
              },
              outcome: "completed",
            },
          });

          // Skip wake when allowThreadWake is false (missing operate scope).
          const noOperate = yield* service.approve(baseInput, { allowThreadWake: false });
          expect(noOperate.wokeThread).toBe(false);
          expect((yield* Ref.get(dispatchedRef)).length).toBe(1);

          // Skip wake when connector requires OAuth sign-in first.
          yield* Ref.set(
            upsertResultRef,
            makeConnectorView({ status: "auth_required", toolCount: 0, tools: [] }),
          );
          const oauthPending = yield* service.approve(baseInput, { allowThreadWake: true });
          expect(oauthPending.wokeThread).toBe(false);
          expect((yield* Ref.get(dispatchedRef)).length).toBe(1);
        }).pipe(Effect.provide(layer));
      }),
  );
});
