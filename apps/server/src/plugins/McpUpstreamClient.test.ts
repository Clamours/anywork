import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SynchronizedRef from "effect/SynchronizedRef";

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

  it.live(
    "does not deadlock SynchronizedRef on startup failure or scope close, and fires onClosed on unexpected exit",
    () =>
      Effect.gen(function* () {
        const lockRef = yield* SynchronizedRef.make<string | null>(null);
        const onClosedCount = yield* Ref.make(0);

        // 1. Subprocess exits immediately during initialize while caller holds SynchronizedRef
        // and closes sessionScope inside tapError (the CuaDriverAdapter deadlock scenario).
        const startupError = yield* SynchronizedRef.modifyEffect(lockRef, () =>
          Effect.gen(function* () {
            const sessionScope = yield* Scope.make();
            const session = yield* connectStdioUpstreamMcp({
              command: process.execPath,
              args: ["-e", 'process.stderr.write("unsupported flag\\n"); process.exit(2);'],
              env: {},
              onClosed: () =>
                Ref.update(onClosedCount, (n) => n + 1).pipe(
                  Effect.andThen(SynchronizedRef.update(lockRef, () => null)),
                ),
            }).pipe(
              Effect.provideService(Scope.Scope, sessionScope),
              Effect.tapError(() => Scope.close(sessionScope, Exit.void).pipe(Effect.ignore)),
            );
            return [session, "connected"] as const;
          }),
        ).pipe(Effect.flip);
        expect(startupError.message).toContain("unsupported flag");
        expect(yield* Ref.get(onClosedCount)).toBe(0);

        // 2. Intentional Scope.close while holding SynchronizedRef must not invoke onClosed or deadlock.
        yield* SynchronizedRef.modifyEffect(lockRef, () =>
          Effect.gen(function* () {
            const sessionScope = yield* Scope.make();
            yield* connectStdioUpstreamMcp({
              command: process.execPath,
              args: ["-e", STDIO_ECHO_SERVER_SCRIPT],
              env: {},
              onClosed: () =>
                Ref.update(onClosedCount, (n) => n + 1).pipe(
                  Effect.andThen(SynchronizedRef.update(lockRef, () => null)),
                ),
            }).pipe(Effect.provideService(Scope.Scope, sessionScope));
            yield* Scope.close(sessionScope, Exit.void);
            return [undefined, null] as const;
          }),
        );
        expect(yield* Ref.get(onClosedCount)).toBe(0);

        // 3. Unexpected crash after initialization fires onClosed asynchronously without deadlocking.
        const CRASH_ON_CALL_SCRIPT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } });
  } else if (req.method === "tools/call") {
    process.stderr.write("boom\\n");
    process.exit(1);
  }
});
`;
        const closedSignal = yield* Deferred.make<void>();
        const liveScope = yield* Scope.make();
        const liveSession = yield* SynchronizedRef.modifyEffect(lockRef, () =>
          connectStdioUpstreamMcp({
            command: process.execPath,
            args: ["-e", CRASH_ON_CALL_SCRIPT],
            env: {},
            onClosed: () =>
              SynchronizedRef.update(lockRef, () => null).pipe(
                Effect.andThen(Deferred.succeed(closedSignal, undefined)),
                Effect.asVoid,
              ),
          }).pipe(
            Effect.provideService(Scope.Scope, liveScope),
            Effect.map((session) => [session, "live"] as const),
          ),
        );

        const crashErr = yield* liveSession.callTool("echo", {}).pipe(Effect.flip);
        expect(crashErr.message).toContain("boom");
        yield* Deferred.await(closedSignal);
        expect(yield* SynchronizedRef.get(lockRef)).toBeNull();
        yield* Scope.close(liveScope, Exit.void);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
