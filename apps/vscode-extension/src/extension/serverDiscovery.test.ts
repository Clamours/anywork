import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyConfigureConnectionInput,
  DEFAULT_LOCAL_SERVER_ORIGIN,
  deriveCliPairingLocation,
  discoverLiveLocalServer,
  normalizeServerOrigin,
  parsePairingInput,
  readLocalDevAuthToken,
  resolveEffectiveServerOrigin,
  resolveSaveConnectionUpdate,
} from "./serverDiscovery.ts";

describe("serverDiscovery", () => {
  it("parses pairing URLs with hash or query tokens and plain credentials", () => {
    expect(parsePairingInput("http://127.0.0.1:3774/pair#token=abc123")).toEqual({
      serverOrigin: "http://127.0.0.1:3774",
      credential: "abc123",
    });
    expect(parsePairingInput("https://dev.example.ts.net/pair?token=tok_xyz")).toEqual({
      serverOrigin: "https://dev.example.ts.net",
      credential: "tok_xyz",
    });
    expect(parsePairingInput("raw-token-value")).toEqual({
      serverOrigin: null,
      credential: "raw-token-value",
    });
    expect(parsePairingInput("   ")).toEqual({
      serverOrigin: null,
      credential: null,
    });
  });

  it("normalizes server origins and rejects non-http protocols", () => {
    expect(normalizeServerOrigin("127.0.0.1:3774/")).toBe("http://127.0.0.1:3774");
    expect(normalizeServerOrigin("https://anywork.ts.net/foo/bar")).toBe("https://anywork.ts.net");
    expect(normalizeServerOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeServerOrigin("")).toBeNull();
  });

  it("skips dead PIDs and prefers workspace runtime state over home userdata", () => {
    const workspaceRoot = "/repo/project";
    const homeDir = "/Users/dev";
    const wsState = NodePath.join(workspaceRoot, ".t3", "userdata", "server-runtime.json");
    const homeState = NodePath.join(homeDir, ".anywork", "userdata", "server-runtime.json");

    const files = new Map<string, string>([
      [wsState, JSON.stringify({ version: 1, pid: 111, origin: "http://127.0.0.1:4100" })],
      [homeState, JSON.stringify({ version: 1, pid: 222, origin: "http://127.0.0.1:3774" })],
    ]);

    const liveHomeOnly = discoverLiveLocalServer(
      { workspaceRoot },
      {
        homeDir,
        env: {},
        readFileSync: (p) => {
          const hit = files.get(p);
          if (!hit) throw new Error("ENOENT");
          return hit;
        },
        isProcessAlive: (pid) => pid === 222,
      },
    );
    expect(liveHomeOnly?.origin).toBe("http://127.0.0.1:3774");
    expect(liveHomeOnly?.pid).toBe(222);

    const liveWorkspace = discoverLiveLocalServer(
      { workspaceRoot },
      {
        homeDir,
        env: {},
        readFileSync: (p) => {
          const hit = files.get(p);
          if (!hit) throw new Error("ENOENT");
          return hit;
        },
        isProcessAlive: (pid) => pid === 111 || pid === 222,
      },
    );
    expect(liveWorkspace?.origin).toBe("http://127.0.0.1:4100");
  });

  it("only reads local dev auth token for loopback origins", () => {
    const readFileSync = () => 'T3CODE_DEV_AUTH_TOKEN="dev-secret"\n';
    expect(
      readLocalDevAuthToken(
        { workspaceRoot: "/repo", serverOrigin: "http://127.0.0.1:3774" },
        { readFileSync, env: {} },
      ),
    ).toBe("dev-secret");
    expect(
      readLocalDevAuthToken(
        { workspaceRoot: "/repo", serverOrigin: "https://remote.example.com" },
        { readFileSync, env: { T3CODE_DEV_AUTH_TOKEN: "dev-secret" } },
      ),
    ).toBeNull();
  });

  it("falls back to default local origin when nothing is configured or discovered", () => {
    const resolved = resolveEffectiveServerOrigin({
      configuredOrigin: "",
      autoDiscoverLocalServer: true,
      deps: {
        homeDir: "/Users/none",
        env: {},
        readFileSync: () => {
          throw new Error("ENOENT");
        },
      },
    });
    expect(resolved.origin).toBe(DEFAULT_LOCAL_SERVER_ORIGIN);
    expect(resolved.discovered).toBeNull();
  });

  it("distinguishes dev vs userdata server-runtime.json for CLI pairing location", () => {
    const devStatePath = NodePath.join("/Users/dev", ".t3", "dev", "server-runtime.json");
    const discovered = discoverLiveLocalServer(
      {},
      {
        homeDir: "/Users/dev",
        env: {},
        readFileSync: (p) => {
          if (p !== devStatePath) throw new Error("ENOENT");
          return JSON.stringify({
            version: 1,
            pid: 999,
            origin: "http://127.0.0.1:3888",
            devUrl: "http://localhost:5173",
          });
        },
        isProcessAlive: (pid) => pid === 999,
      },
    );
    expect(discovered?.isDevState).toBe(true);
    expect(deriveCliPairingLocation(discovered)).toEqual({
      baseDir: NodePath.join("/Users/dev", ".t3"),
      isDevState: true,
      devUrl: "http://localhost:5173",
    });
  });

  it("resolves save-connection updates without pinning ephemeral auto-discovered local origins", () => {
    // Clearing token omits serverOrigin so auto-discovery stays intact.
    expect(
      resolveSaveConnectionUpdate({
        clearToken: true,
        configuredServerOrigin: "",
        discoveredOrigin: "http://127.0.0.1:45678",
      }),
    ).toEqual({ clearToken: true });

    // Pasting a local discovered pairing URL in credential or origin box extracts token without pinning port.
    expect(
      resolveSaveConnectionUpdate({
        serverOrigin: "",
        credential: "http://127.0.0.1:45678/pair#token=tok-local",
        configuredServerOrigin: "",
        discoveredOrigin: "http://127.0.0.1:45678",
      }),
    ).toEqual({ credential: "tok-local" });

    expect(
      resolveSaveConnectionUpdate({
        serverOrigin: "http://127.0.0.1:45678/pair#token=tok-local-2",
        configuredServerOrigin: "",
        discoveredOrigin: "http://127.0.0.1:45678",
      }),
    ).toEqual({ credential: "tok-local-2" });

    // Pasting a remote pairing URL DOES save the remote origin alongside the extracted credential.
    expect(
      resolveSaveConnectionUpdate({
        credential: "https://remote.ts.net/pair#token=tok-remote",
        configuredServerOrigin: "",
        discoveredOrigin: "http://127.0.0.1:45678",
      }),
    ).toEqual({
      serverOrigin: "https://remote.ts.net",
      credential: "tok-remote",
    });

    // Clearing a previously configured origin writes empty string to restore auto-discovery.
    expect(
      resolveSaveConnectionUpdate({
        serverOrigin: "",
        configuredServerOrigin: "http://127.0.0.1:9999",
        discoveredOrigin: "http://127.0.0.1:45678",
      }),
    ).toEqual({ serverOrigin: "" });

    // Explicit manual URL override is normalized and persisted.
    expect(
      resolveSaveConnectionUpdate({
        serverOrigin: "192.168.1.50:3774",
        configuredServerOrigin: "",
        discoveredOrigin: null,
      }),
    ).toEqual({ serverOrigin: "http://192.168.1.50:3774" });
  });

  it("classifies configureConnection single-box input including MagicDNS host:port and raw tokens", () => {
    expect(classifyConfigureConnectionInput("")).toEqual({ serverOrigin: "" });
    expect(classifyConfigureConnectionInput("devbox:3774")).toEqual({
      serverOrigin: "http://devbox:3774",
    });
    expect(classifyConfigureConnectionInput("127.0.0.1:3774")).toEqual({
      serverOrigin: "http://127.0.0.1:3774",
    });
    expect(classifyConfigureConnectionInput("https://host.ts.net/pair#token=tok-1")).toEqual({
      serverOrigin: "https://host.ts.net/pair#token=tok-1",
      credential: "tok-1",
    });
    expect(classifyConfigureConnectionInput("opaque-pairing-token-123")).toEqual({
      credential: "opaque-pairing-token-123",
    });
  });
});
