import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { connectStdioUpstreamMcp } from "./McpUpstreamClient.ts";

const STDIO_ECHO_SERVER_SCRIPT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);
  if (req.method === "notifications/initialized") return;
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "stdio-test-mcp", version: "1.0.0" },
      },
    });
    return;
  }
  if (req.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        tools: [
          {
            name: "echo",
            description: "Echo input text",
            inputSchema: { type: "object", properties: { message: { type: "string" } } },
          },
        ],
      },
    });
    return;
  }
  if (req.method === "tools/call") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{ type: "text", text: "echo:" + String(req.params?.arguments?.message ?? "") }],
        isError: false,
      },
    });
  }
});
`;

describe("connectStdioUpstreamMcp", () => {
  it.live("keeps stdin open across initialize, tools/list, and multiple tool calls", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* connectStdioUpstreamMcp({
          command: process.execPath,
          args: ["-e", STDIO_ECHO_SERVER_SCRIPT],
          env: {},
        });

        const tools = yield* session.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(["echo"]);

        const first = yield* session.callTool("echo", { message: "hello" });
        const second = yield* session.callTool("echo", { message: "world" });
        expect(first.content).toEqual([{ type: "text", text: "echo:hello" }]);
        expect(second.content).toEqual([{ type: "text", text: "echo:world" }]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
