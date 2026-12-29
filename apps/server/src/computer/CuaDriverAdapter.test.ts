import { IsoDateTime, type ComputerRuntimeStatus } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ComputerRuntimeService } from "./ComputerRuntimeService.ts";
import { CuaDriverAdapter, layer as adapterLayer } from "./CuaDriverAdapter.ts";

const FAKE_DRIVER_PATH = "/fake/bin/cua-driver";

interface RecordedSpawn {
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>> | undefined;
}

function toStringArgs(args: ReadonlyArray<unknown>): ReadonlyArray<string> {
  return args.map((arg) => (typeof arg === "string" ? arg : String(arg)));
}

function toStringEnv(
  env: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, string | undefined>> | undefined {
  if (env === undefined) return undefined;
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    out[key] = value === undefined ? undefined : typeof value === "string" ? value : String(value);
  }
  return out;
}

const FAKE_CUA_DRIVER_SCRIPT = `
const fs = require("node:fs");
const readline = require("node:readline");

const mode = process.env.FAKE_CUA_MODE || "normal";
const logFile = process.env.FAKE_CUA_LOG_FILE;
const args = process.argv.slice(2);

if (mode === "reject-direct" && args.includes("--direct")) {
  process.stderr.write("unknown flag: --direct\\n");
  process.exit(2);
}

const record = (entry) => {
  if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + "\\n");
};

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let crashOnceDone = false;

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);
  if (req.method === "notifications/initialized") return;
  if (req.method === "initialize") {
    record({ event: "initialize", args, permissionMode: process.env.CUA_DRIVER_PERMISSION_MODE });
    if (mode === "hang-on-init") {
      return;
    }
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-cua-driver", version: "0.88.0" },
      },
    });
    return;
  }
  if (req.method === "tools/call") {
    const { name, arguments: toolArgs } = req.params;
    record({ event: "call", name, args: toolArgs });
    if (mode === "crash-on-first-call" && !crashOnceDone && name === "list_windows" && !fs.existsSync(logFile + ".crashed")) {
      crashOnceDone = true;
      fs.writeFileSync(logFile + ".crashed", "1");
      process.stderr.write("simulated crash\\n");
      process.exit(1);
    }
    if (mode === "hover-overlay-error" && name === "hover") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          isError: true,
          content: [{ type: "text", text: "facility_unavailable: macOS agent cursor overlay is unavailable (macos_cursor_overlay)." }],
        },
      });
      return;
    }
    if (mode === "unknown-tool-error" && name === "hover") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32602,
          message: "Unknown tool: hover",
        },
      });
      return;
    }
    if (name === "list_windows") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "Found 3 window(s)." }],
          structuredContent: {
            windows: [
              {
                window_id: 10,
                pid: 500,
                app_name: "WeChat",
                bundle_id: "com.tencent.xinWeChat",
                title: "WeChat",
                bounds: { x: 0, y: 0, width: 900, height: 700 },
                layer: 0,
                z_index: 5,
                is_on_screen: true,
              },
              {
                window_id: 11,
                pid: 500,
                app_name: "WeChat",
                title: "Screen Sharing",
                kind: "window_sharing_indicator",
                layer: 0,
                z_index: 99,
              },
              {
                window_id: 20,
                pid: 600,
                app_name: "Notes",
                bundle_id: "com.apple.Notes",
                title: "Scratchpad",
                layer: 0,
                z_index: 2,
                is_on_screen: true,
              },
            ],
          },
        },
      });
      return;
    }
    if (name === "get_window_state") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "fallback text" }],
          structuredContent: {
            snapshot_id: "s00000001",
            capture_id: "cap_win_1",
            since_status: toolArgs?.since ? "diff" : undefined,
            tree_markdown: "[1] button Send [s00000001:1]",
            window: { window_id: 10, pid: 500, app_name: "WeChat", title: "WeChat" },
          },
        },
      });
      return;
    }
    if (name === "get_desktop_state") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "Desktop 1920x1080" }],
          structuredContent: {
            capture_id: "cap_desk_1",
            tree_markdown: "Desktop 1920x1080",
          },
        },
      });
      return;
    }
    if (name === "run_steps") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            completed_steps: Array.isArray(toolArgs?.steps) ? toolArgs.steps.length : 0,
            observation: {
              snapshot_id: "s00000002",
              tree_markdown: "+ [2] staticText Sent",
            },
            _note: "Batch completed.",
          },
        },
      });
      return;
    }
    if (name === "press_key" && toolArgs?.key === "f" && Array.isArray(toolArgs?.modifiers)) {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            effect: "unverifiable",
            escalation: { recommended: "foreground", reason: "Background shortcut was not verified." },
          },
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ ok: true, tool: name }) }],
        structuredContent: { ok: true, effect: "confirmed" },
        isError: false,
      },
    });
  }
});
`;

const READY_STATUS: ComputerRuntimeStatus = {
  available: true,
  platform: "darwin",
  binarySource: "remote",
  binaryPath: FAKE_DRIVER_PATH,
  remoteAvailable: true,
  provisioning: false,
  downloadProgress: null,
  version: "cua-driver 0.88.0",
  permissions: {
    accessibility: true,
    screenRecording: true,
    macTccOwnerHint: "desktop-app",
    uiaReady: null,
    atSpiReady: null,
  },
  capabilities: {
    backgroundDelivery: true,
    accessibilityTree: true,
    screenshot: true,
  },
  effectiveDeliveryMode: "background",
  degradedReason: null,
  diagnostics: [],
  checkedAt: IsoDateTime.make("2026-12-28T00:00:00.000Z"),
};

function makeRedirectSpawnerLayer(input: {
  readonly scriptPath: string;
  readonly logFile: string;
  readonly mode:
    | "normal"
    | "reject-direct"
    | "crash-on-first-call"
    | "hang-on-init"
    | "hover-overlay-error"
    | "unknown-tool-error";
  readonly spawns: Array<RecordedSpawn>;
}) {
  return Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command) && command.command === FAKE_DRIVER_PATH) {
          input.spawns.push({
            args: toStringArgs(command.args),
            env: toStringEnv(command.options.env),
          });
          return realSpawner.spawn(
            ChildProcess.make(process.execPath, [input.scriptPath, ...command.args], {
              ...command.options,
              env: {
                ...command.options.env,
                FAKE_CUA_MODE: input.mode,
                FAKE_CUA_LOG_FILE: input.logFile,
              },
            }),
          );
        }
        return realSpawner.spawn(command);
      });
    }),
  ).pipe(Layer.provide(NodeServices.layer));
}

function makeAdapterTestLayer(input: {
  readonly scriptPath: string;
  readonly logFile: string;
  readonly mode:
    | "normal"
    | "reject-direct"
    | "crash-on-first-call"
    | "hang-on-init"
    | "hover-overlay-error"
    | "unknown-tool-error";
  readonly spawns: Array<RecordedSpawn>;
  readonly platform?: NodeJS.Platform;
}) {
  return adapterLayer.pipe(
    Layer.provide(
      Layer.succeed(ComputerRuntimeService, {
        resolveBinary: Effect.succeed({ source: "remote" as const, path: FAKE_DRIVER_PATH }),
        ensureBinary: Effect.succeed({ source: "remote" as const, path: FAKE_DRIVER_PATH }),
        prepare: () => Effect.succeed(READY_STATUS),
        getStatus: () => Effect.succeed(READY_STATUS),
      }),
    ),
    Layer.provide(Layer.succeed(HostProcess.Platform, input.platform ?? "darwin")),
    Layer.provide(makeRedirectSpawnerLayer(input)),
  );
}

describe("CuaDriverAdapter", () => {
  it.live(
    "falls back from --direct --embedded to plain mcp without deadlocking and recovers after crash",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "cua-adapter-fallback-" });
        const scriptPath = path.join(tmp, "fake-cua-driver.cjs");
        const fallbackLog = path.join(tmp, "fallback.ndjson");
        yield* fs.writeFileString(scriptPath, FAKE_CUA_DRIVER_SCRIPT);

        const fallbackSpawns: Array<RecordedSpawn> = [];
        const windows = yield* Effect.scoped(
          Effect.gen(function* () {
            const adapter = yield* CuaDriverAdapter;
            return yield* adapter.listWindows();
          }).pipe(
            Effect.provide(
              makeAdapterTestLayer({
                scriptPath,
                logFile: fallbackLog,
                mode: "reject-direct",
                spawns: fallbackSpawns,
              }),
            ),
          ),
        );

        expect(fallbackSpawns.map((s) => s.args)).toEqual([
          ["mcp", "--direct", "--embedded"],
          ["mcp"],
        ]);
        expect(fallbackSpawns[0]?.env).toMatchObject({
          CUA_DRIVER_PERMISSION_MODE: "standard",
          CUA_DRIVER_RS_UPDATE_CHECK: "0",
          CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
        });
        expect(windows.map((w) => w.windowId)).toEqual(["10", "20"]);

        const crashLog = path.join(tmp, "crash.ndjson");
        const crashSpawns: Array<RecordedSpawn> = [];
        const recoveredWindows = yield* Effect.scoped(
          Effect.gen(function* () {
            const adapter = yield* CuaDriverAdapter;
            const err = yield* adapter.listWindows().pipe(Effect.flip);
            expect(err.code).toBe("protocol_error");
            expect(err.detail).toContain("simulated crash");
            return yield* adapter.listWindows();
          }).pipe(
            Effect.provide(
              makeAdapterTestLayer({
                scriptPath,
                logFile: crashLog,
                mode: "crash-on-first-call",
                spawns: crashSpawns,
              }),
            ),
          ),
        );
        expect(crashSpawns).toHaveLength(2);
        expect(recoveredWindows).toHaveLength(2);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "maps windows, snapshots, 0.88 actions, run_steps batches, feedback, and error hints",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "cua-adapter-protocol-" });
        const scriptPath = path.join(tmp, "fake-cua-driver.cjs");
        const modernLog = path.join(tmp, "modern.ndjson");
        const overlayLog = path.join(tmp, "overlay.ndjson");
        const outdatedLog = path.join(tmp, "outdated.ndjson");
        yield* fs.writeFileString(scriptPath, FAKE_CUA_DRIVER_SCRIPT);

        // A. Consolidated cua-driver 0.88.0 protocol (click, hover, press_key, run_steps, region, coordinate_space).
        const modernSpawns: Array<RecordedSpawn> = [];
        yield* Effect.scoped(
          Effect.gen(function* () {
            const adapter = yield* CuaDriverAdapter;

            const windows = yield* adapter.listWindows();
            expect(windows).toHaveLength(2);
            expect(windows[0]).toMatchObject({
              windowId: "10",
              pid: 500,
              appName: "WeChat",
              isFrontmost: true,
            });
            const wechatWindow = windows[0]!;

            const windowSnap = yield* adapter.getWindowState({
              windowId: "10",
              pid: 500,
              query: "Send",
              maxElements: 50,
              includeScreenshot: false,
              since: "latest",
              region: { x: 10, y: 20, width: 200, height: 100 },
              captureId: "cap_prev",
              coordinateSpace: { width: 1000, height: 600 },
              sessionLabel: "thread-1",
            });
            expect(windowSnap.snapshotId).toBe("s00000001");
            expect(windowSnap.captureId).toBe("cap_win_1");
            expect(windowSnap.sinceStatus).toBe("diff");
            expect(windowSnap.accessibilityTree).toBe("[1] button Send [s00000001:1]");

            const desktopSnap = yield* adapter.getWindowState({ includeScreenshot: false });
            expect(desktopSnap.captureId).toBe("cap_desk_1");
            expect(desktopSnap.accessibilityTree).toBe("Desktop 1920x1080");

            yield* adapter.act({
              action: "double_click",
              window: wechatWindow,
              elementToken: "s00000001:1",
              deliveryMode: "background",
              sessionLabel: "thread-1",
            });
            yield* adapter.act({
              action: "right_click",
              window: wechatWindow,
              x: 100,
              y: 200,
              coordinateSpace: { width: 1366, height: 795 },
              captureId: "cap_win_1",
              deliveryMode: "background",
              sessionLabel: "thread-1",
            });
            yield* adapter.act({
              action: "move",
              window: wechatWindow,
              x: 50,
              y: 60,
              deliveryMode: "foreground",
              sessionLabel: "thread-1",
            });
            const hotkeyOutcome = yield* adapter.act({
              action: "hotkey",
              window: wechatWindow,
              keys: ["cmd", "f"],
              deliveryMode: "background",
              sessionLabel: "thread-1",
            });
            expect(hotkeyOutcome).toMatchObject({
              effect: "unverifiable",
              recommendedDeliveryMode: "foreground",
              note: "Background shortcut was not verified.",
            });

            const batchOutcome = yield* adapter.runSteps({
              window: wechatWindow,
              deliveryMode: "background",
              foregroundFallback: true,
              delayMs: 50,
              observe: true,
              sessionLabel: "thread-1",
              steps: [
                {
                  action: "click",
                  window: wechatWindow,
                  x: 190,
                  y: 85,
                  deliveryMode: "background",
                  sessionLabel: "thread-1",
                },
                {
                  action: "type",
                  window: wechatWindow,
                  text: "hello",
                  deliveryMode: "background",
                  sessionLabel: "thread-1",
                },
                {
                  action: "hotkey",
                  window: wechatWindow,
                  keys: ["cmd", "return"],
                  deliveryMode: "background",
                  sessionLabel: "thread-1",
                },
              ],
            });
            expect(batchOutcome).toMatchObject({
              completedSteps: 3,
              observation: {
                snapshotId: "s00000002",
                accessibilityTree: "+ [2] staticText Sent",
              },
              note: "Batch completed.",
            });

            yield* adapter.manageApp({
              action: "hide",
              pid: 500,
              windowId: "10",
              appName: "WeChat",
              sessionLabel: "thread-1",
            });
            yield* adapter.manageApp({
              action: "quit",
              pid: 500,
              windowId: "10",
              appName: "WeChat",
              sessionLabel: "thread-1",
            });
            yield* adapter.endSession("thread-1");
          }).pipe(
            Effect.provide(
              makeAdapterTestLayer({
                scriptPath,
                logFile: modernLog,
                mode: "normal",
                spawns: modernSpawns,
              }),
            ),
          ),
        );

        const modernCalls = (yield* fs.readFileString(modernLog))
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as { event: string; name?: string; args?: Record<string, unknown> },
          )
          .filter((entry) => entry.event === "call");

        const winSnapCall = modernCalls.find((c) => c.name === "get_window_state");
        expect(winSnapCall?.args).toMatchObject({
          pid: 500,
          window_id: 10,
          since: "latest",
          region: { x: 10, y: 20, width: 200, height: 100 },
          capture_id: "cap_prev",
          coordinate_space: { width: 1000, height: 600 },
          session: "thread-1",
        });

        const clickCalls = modernCalls.filter((c) => c.name === "click");
        expect(clickCalls[0]?.args).toEqual({
          target: { kind: "window", pid: 500, window_id: 10 },
          delivery_mode: "background",
          session: "thread-1",
          count: 2,
          element_token: "s00000001:1",
        });
        expect(clickCalls[1]?.args).toEqual({
          target: { kind: "window", pid: 500, window_id: 10 },
          delivery_mode: "background",
          session: "thread-1",
          button: "right",
          capture_id: "cap_win_1",
          coordinate_space: { width: 1366, height: 795 },
          x: 100,
          y: 200,
        });

        const hoverCall = modernCalls.find((c) => c.name === "hover");
        expect(hoverCall?.args).toEqual({
          target: { kind: "window", pid: 500, window_id: 10 },
          delivery_mode: "foreground",
          session: "thread-1",
          x: 50,
          y: 60,
        });

        const pressCalls = modernCalls.filter((c) => c.name === "press_key");
        expect(pressCalls.map((c) => [c.args?.key, c.args?.modifiers])).toEqual([
          ["f", ["cmd"]],
          ["h", ["cmd"]],
          ["q", ["cmd"]],
        ]);

        const runStepsCall = modernCalls.find((c) => c.name === "run_steps");
        expect(runStepsCall?.args).toMatchObject({
          pid: 500,
          window_id: 10,
          delivery_mode: "background",
          foreground_fallback: true,
          delay_ms: 50,
          session: "thread-1",
          observe: {},
        });
        expect(
          (runStepsCall?.args?.steps as ReadonlyArray<{ tool: string }> | undefined)?.map(
            (s) => s.tool,
          ),
        ).toEqual(["click", "type_text", "press_key"]);

        // B. Hover cursor overlay refusal adds guidance so models do not abandon click(x, y).
        const overlayErr = yield* Effect.scoped(
          Effect.gen(function* () {
            const adapter = yield* CuaDriverAdapter;
            const [wechatWindow] = yield* adapter.listWindows();
            return yield* adapter
              .act({
                action: "move",
                window: wechatWindow!,
                x: 50,
                y: 60,
                deliveryMode: "background",
                sessionLabel: "thread-overlay",
              })
              .pipe(Effect.flip);
          }).pipe(
            Effect.provide(
              makeAdapterTestLayer({
                scriptPath,
                logFile: overlayLog,
                mode: "hover-overlay-error",
                spawns: [],
              }),
            ),
          ),
        );
        expect(overlayErr.detail).toContain("click, type, press, drag, and scroll do not depend");

        // C. Unknown-tool errors from an outdated manual/PATH binary include an explicit upgrade hint.
        const outdatedErr = yield* Effect.scoped(
          Effect.gen(function* () {
            const adapter = yield* CuaDriverAdapter;
            const [wechatWindow] = yield* adapter.listWindows();
            return yield* adapter
              .act({
                action: "move",
                window: wechatWindow!,
                x: 50,
                y: 60,
                deliveryMode: "background",
                sessionLabel: "thread-outdated",
              })
              .pipe(Effect.flip);
          }).pipe(
            Effect.provide(
              makeAdapterTestLayer({
                scriptPath,
                logFile: outdatedLog,
                mode: "unknown-tool-error",
                spawns: [],
              }),
            ),
          ),
        );
        expect(outdatedErr.detail).toContain("Upgrade cua-driver to 0.88.0+");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("shuts down immediately without blocking when openSession is hung on initialize", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "cua-adapter-hang-" });
      const scriptPath = path.join(tmp, "fake-cua-driver.cjs");
      const logFile = path.join(tmp, "hang.ndjson");
      yield* fs.writeFileString(scriptPath, FAKE_CUA_DRIVER_SCRIPT);

      const spawned = yield* Deferred.make<void>();
      const spawns: Array<RecordedSpawn> = [];
      const spawnerLayer = Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.gen(function* () {
          const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          return ChildProcessSpawner.make((command) => {
            if (ChildProcess.isStandardCommand(command) && command.command === FAKE_DRIVER_PATH) {
              spawns.push({
                args: toStringArgs(command.args),
                env: toStringEnv(command.options.env),
              });
              return Deferred.succeed(spawned, undefined).pipe(
                Effect.andThen(
                  realSpawner.spawn(
                    ChildProcess.make(process.execPath, [scriptPath, ...command.args], {
                      ...command.options,
                      env: {
                        ...command.options.env,
                        FAKE_CUA_MODE: "hang-on-init",
                        FAKE_CUA_LOG_FILE: logFile,
                      },
                    }),
                  ),
                ),
              );
            }
            return realSpawner.spawn(command);
          });
        }),
      ).pipe(Layer.provide(NodeServices.layer));

      const layer = adapterLayer.pipe(
        Layer.provide(
          Layer.succeed(ComputerRuntimeService, {
            resolveBinary: Effect.succeed({ source: "remote" as const, path: FAKE_DRIVER_PATH }),
            ensureBinary: Effect.succeed({ source: "remote" as const, path: FAKE_DRIVER_PATH }),
            prepare: () => Effect.succeed(READY_STATUS),
            getStatus: () => Effect.succeed(READY_STATUS),
          }),
        ),
        Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
        Layer.provide(spawnerLayer),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const adapter = yield* CuaDriverAdapter;
          const callFiber = yield* Effect.forkChild(adapter.listWindows());
          yield* Deferred.await(spawned);
          // Must tear down immediately instead of waiting for MCP's 20s init timeout or falling back to plain mcp.
          yield* adapter.shutdown;
          const err = yield* Fiber.join(callFiber).pipe(Effect.flip);
          expect(err._tag).toBe("ComputerAutomationDriverError");
          expect(spawns).toHaveLength(1);
        }).pipe(Effect.provide(layer)),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
