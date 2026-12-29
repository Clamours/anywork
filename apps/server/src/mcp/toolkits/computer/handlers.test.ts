import {
  type ComputerSnapshotResult,
  type ComputerWindowInfo,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ComputerAutomationBroker from "../../../computer/ComputerAutomationBroker.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("env-computer-test");
const threadId = ThreadId.make("thread-computer-test");

const makeInvocation = (capabilities: ReadonlyArray<McpInvocationContext.McpCapability>) =>
  ({
    environmentId,
    requestNamespace: "session-computer-test",
    thread: {
      threadId,
      providerSessionId: "provider-session-computer",
      providerInstanceId: ProviderInstanceId.make("claude"),
    },
    client: undefined,
    capabilities: new Set(capabilities),
    issuedAt: 0,
  }) satisfies McpInvocationContext.McpThreadInvocationScope;

const testClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "test-client", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const SAMPLE_WINDOW: ComputerWindowInfo = {
  windowId: "101",
  pid: 1001,
  appName: "Slack",
  appKey: "com.tinyspeck.slackmacgap",
  bundleId: "com.tinyspeck.slackmacgap",
  title: "#general",
  isFrontmost: true,
};

const SAMPLE_PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x08,
]).toString("base64");

function makeBrokerLayer(options?: { readonly onSnapshot?: (input: unknown) => void }) {
  return Layer.mock(ComputerAutomationBroker.ComputerAutomationBroker)({
    listWindows: () =>
      Effect.succeed({
        windows: [SAMPLE_WINDOW],
        hiddenProtectedCount: 0,
      }),
    snapshot: (_caller, input) => {
      options?.onSnapshot?.(input);
      const needsPixels = input.includeImage === true || input.save === true;
      const result: ComputerSnapshotResult = {
        window: SAMPLE_WINDOW,
        snapshotId: "s00000001",
        captureId: needsPixels ? "cap_1" : null,
        accessibilityTree: "button 'Send' [s00000001:4]",
        truncated: false,
        ...(needsPixels
          ? {
              screenshot: {
                mimeType: "image/png",
                data: SAMPLE_PNG_BASE64,
                width: 16,
                height: 8,
              },
            }
          : {}),
      };
      return Effect.succeed(result);
    },
  });
}

describe("computer MCP toolkit", () => {
  it.effect("refuses calls when the session does not hold the computer capability", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({ name: "computer_list_windows", arguments: {} })
        .pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            makeInvocation(["preview"]),
          ),
          Effect.provideService(McpSchema.McpServerClient, testClient),
        );
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("Computer Use is not available");
      // None of the Computer Use tools should force eager loading on Claude Code.
      expect(
        server.tools.filter(({ tool }) => tool._meta?.["anthropic/alwaysLoad"] !== undefined),
      ).toEqual([]);
      expect(server.tools.some(({ tool }) => tool.name === "computer_batch")).toBe(true);
    }).pipe(
      Effect.provide(
        McpHttpServer.layerComputerToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provideMerge(makeBrokerLayer()),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-computer-mcp-test-" }),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect(
    "keeps computer_snapshot text-only by default, returns image blocks only when requested, and saves PNG on disk with save=true",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "computer-mcp-snapshot-" });

          const testLayer = McpHttpServer.layerComputerToolkit.pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provideMerge(makeBrokerLayer()),
            Layer.provideMerge(
              ServerConfig.layerTest(tempDir, { prefix: "computer-mcp-snapshot-" }),
            ),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          );

          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const invocation = makeInvocation(["computer"]);
            const callSnapshot = (args: Record<string, unknown>) =>
              server
                .callTool({ name: "computer_snapshot", arguments: args })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
                  Effect.provideService(McpSchema.McpServerClient, testClient),
                );

            // Default: includeImage omitted -> text-only, no image block, includes snapshotId.
            const textOnly = yield* callSnapshot({ windowId: "101" });
            expect(textOnly.isError).toBe(false);
            expect(textOnly.content.some((block) => block.type === "image")).toBe(false);
            expect(JSON.stringify(textOnly.content)).toContain("button 'Send'");
            expect(
              (textOnly.structuredContent as { readonly snapshotId?: string | null }).snapshotId,
            ).toBe("s00000001");

            // Explicit includeImage: true -> returns PNG image content block.
            const withImage = yield* callSnapshot({ windowId: "101", includeImage: true });
            expect(withImage.isError).toBe(false);
            const imageBlock = withImage.content.find((block) => block.type === "image");
            expect(imageBlock).toBeDefined();
            if (imageBlock && imageBlock.type === "image") {
              expect(imageBlock.mimeType).toBe("image/png");
            }

            // Explicit save: true without includeImage -> writes PNG file under stateDir/computer-artifacts and omits raw image block.
            const saved = yield* callSnapshot({ windowId: "101", save: true });
            expect(saved.isError).toBe(false);
            expect(saved.content.some((block) => block.type === "image")).toBe(false);
            const structured = saved.structuredContent as { readonly screenshotPath?: string };
            expect(structured.screenshotPath).toBeDefined();
            expect(structured.screenshotPath).toContain("computer-artifacts");
            expect(yield* fs.exists(structured.screenshotPath!)).toBe(true);
          }).pipe(Effect.provide(testLayer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
