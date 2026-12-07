// @effect-diagnostics nodeBuiltinImport:off - Node stream/event fakes for testing the desktop Iroh dialer supervisor.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createDesktopIrohDialer,
  filterValidSocketAddrs,
  isValidIrohEndpointId,
} from "./DesktopIrohDialer.ts";

const CLIENT_ID = "1".repeat(64);
const HOST_ID = "a".repeat(64);

function createFakeChild() {
  const emitter = new NodeEvents.EventEmitter();
  const stdout = new NodeStream.PassThrough();
  const stderr = new NodeStream.PassThrough();
  let exitCode: number | null = null;
  let killed = false;
  const child = Object.assign(emitter, {
    stdin: null,
    stdout,
    stderr,
    get exitCode() {
      return exitCode;
    },
    get killed() {
      return killed;
    },
    kill: vi.fn((signal?: NodeJS.Signals) => {
      killed = true;
      exitCode = 0;
      emitter.emit("exit", 0, signal ?? "SIGTERM");
      return true;
    }),
  });
  return child as unknown as NodeChildProcess.ChildProcessByStdio<
    null,
    NodeStream.Readable,
    NodeStream.Readable
  > & {
    readonly stdout: NodeStream.PassThrough;
    readonly stderr: NodeStream.PassThrough;
    readonly kill: ReturnType<typeof vi.fn>;
  };
}

const tempDirs: Array<string> = [];
function makeStateDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "anywork-iroh-dial-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("DesktopIrohDialer", () => {
  it("validates 64-hex endpoint IDs and filters direct socket addresses", () => {
    expect(isValidIrohEndpointId(HOST_ID)).toBe(true);
    expect(isValidIrohEndpointId("not-hex")).toBe(false);
    expect(isValidIrohEndpointId("a".repeat(63))).toBe(false);
    expect(
      filterValidSocketAddrs([
        "192.168.1.20:41641",
        " [fe80::1]:51820 ",
        "https://desk.example.com",
        "localhost:3000",
      ]),
    ).toEqual(["192.168.1.20:41641", "[fe80::1]:51820"]);
  });

  it("reports unavailable cleanly when the sidecar binary is missing", async () => {
    const dialer = createDesktopIrohDialer({
      stateDir: makeStateDir(),
      resolveBinary: () => null,
    });
    expect(await dialer.getStatus()).toEqual({
      available: false,
      running: false,
      endpointId: null,
      reason: "binary_not_found",
    });
  });

  it("serializes startup, authenticates admin calls, filters addrs, and shuts down cleanly", async () => {
    const requests: Array<{
      readonly url: string;
      readonly method: string;
      readonly auth: string | null;
      readonly body: string | null;
    }> = [];
    let spawnCount = 0;
    let adminTokenFromEnv: string | undefined;
    const fakeChild = createFakeChild();

    const dialer = createDesktopIrohDialer({
      stateDir: makeStateDir(),
      resolveBinary: () => "/opt/bin/anywork-tunnel",
      spawnImpl: (_cmd, _args, opts) => {
        spawnCount += 1;
        adminTokenFromEnv = opts.env?.ANYWORK_TUNNEL_ADMIN_TOKEN;
        queueMicrotask(() => {
          fakeChild.stdout.write(
            `${JSON.stringify({
              event: "ready",
              mode: "dial",
              endpointId: CLIENT_ID,
              adminAddr: "127.0.0.1:49111",
            })}\n`,
          );
        });
        return fakeChild;
      },
      fetchImpl: (async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        requests.push({
          url,
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
          body: typeof init?.body === "string" ? init.body : null,
        });
        if (url.endsWith("/forwards") && init?.method === "POST") {
          return Response.json({
            endpointId: HOST_ID,
            listenAddr: "127.0.0.1:49222",
            relayUrl: "https://sg.relay.anywork.im",
          });
        }
        return new Response(null, { status: 204 });
      }) as typeof globalThis.fetch,
    });

    const [s1, s2] = await Promise.all([dialer.getStatus(), dialer.getStatus()]);
    expect(spawnCount).toBe(1);
    expect(adminTokenFromEnv).toMatch(/^[0-9a-f]{64}$/);
    expect(s1).toEqual({ available: true, running: true, endpointId: CLIENT_ID });
    expect(s2).toEqual(s1);

    await expect(dialer.ensureForward({ endpointId: "invalid" })).rejects.toThrow(
      "Invalid Iroh endpointId",
    );

    const forward = await dialer.ensureForward({
      endpointId: HOST_ID.toUpperCase(),
      relayUrl: "https://sg.relay.anywork.im",
      directAddrs: ["192.168.1.10:4000", "https://ignored.example.test"],
    });
    expect(forward).toEqual({
      endpointId: HOST_ID,
      clientEndpointId: CLIENT_ID,
      listenAddr: "127.0.0.1:49222",
      httpBaseUrl: "http://127.0.0.1:49222",
      wsBaseUrl: "ws://127.0.0.1:49222",
    });
    expect(requests[0]).toEqual({
      url: "http://127.0.0.1:49111/forwards",
      method: "POST",
      auth: `Bearer ${adminTokenFromEnv}`,
      body: JSON.stringify({
        endpointId: HOST_ID,
        relayUrl: "https://sg.relay.anywork.im",
        directAddrs: ["192.168.1.10:4000"],
      }),
    });

    await dialer.notifyNetworkChange();
    await dialer.removeForward(HOST_ID);
    await dialer.stop();

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST http://127.0.0.1:49111/forwards",
      "POST http://127.0.0.1:49111/network-change",
      `DELETE http://127.0.0.1:49111/forwards/${HOST_ID}`,
      "POST http://127.0.0.1:49111/shutdown",
    ]);
    expect(fakeChild.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("refuses a non-loopback adminAddr emitted by the sidecar", async () => {
    const fakeChild = createFakeChild();
    const dialer = createDesktopIrohDialer({
      stateDir: makeStateDir(),
      resolveBinary: () => "/opt/bin/anywork-tunnel",
      spawnImpl: () => {
        queueMicrotask(() => {
          fakeChild.stdout.write(
            `${JSON.stringify({
              event: "ready",
              mode: "dial",
              endpointId: CLIENT_ID,
              adminAddr: "0.0.0.0:49111",
            })}\n`,
          );
        });
        return fakeChild;
      },
    });

    const status = await dialer.getStatus();
    expect(status.available).toBe(false);
    expect(status.reason).toContain("non-loopback");
    expect(fakeChild.kill).toHaveBeenCalledWith("SIGTERM");
  });
});
