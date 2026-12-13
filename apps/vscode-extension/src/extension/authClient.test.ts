import { describe, expect, it } from "vite-plus/test";

import {
  authenticateAnyworkConnection,
  buildAnyworkSocketUrl,
  buildCliPairingArgs,
  extractCredentialFromCliJson,
  type AuthFetch,
} from "./authClient.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("authClient", () => {
  it("builds ws and wss URLs with orchestrationProtocol=2 and optional ticket", () => {
    expect(
      buildAnyworkSocketUrl({ serverOrigin: "http://127.0.0.1:3774", wsTicket: "tkt_1" }),
    ).toBe(
      "ws://127.0.0.1:3774/ws?orchestrationProtocol=2&clientSurface=web&clientDeviceType=desktop&wsTicket=tkt_1",
    );
    expect(buildAnyworkSocketUrl({ serverOrigin: "https://host.ts.net" })).toBe(
      "wss://host.ts.net/ws?orchestrationProtocol=2&clientSurface=web&clientDeviceType=desktop",
    );
  });

  it("uses an existing bearer token directly to mint a ws ticket", async () => {
    const calls: Array<string> = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return jsonResponse({ ticket: "ws-ticket-123" }, 200);
    }) as AuthFetch;

    const result = await authenticateAnyworkConnection({
      serverOrigin: "http://127.0.0.1:3774",
      credential: "bearer-existing",
      fetchFn,
    });

    expect(result).toEqual({
      ok: true,
      wsTicket: "ws-ticket-123",
      bearerToken: "bearer-existing",
      exchangedNewToken: false,
    });
    expect(calls).toEqual(["POST http://127.0.0.1:3774/api/auth/websocket-ticket/rpc"]);
  });

  it("exchanges a one-time pairing token via /oauth/token and mints a ws ticket", async () => {
    const calls: Array<string> = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/api/auth/websocket-ticket/rpc")) {
        const authHeader =
          init?.headers && !Array.isArray(init.headers)
            ? (init.headers as Record<string, string>).Authorization
            : "";
        if (authHeader === "Bearer one-time-pairing") {
          return jsonResponse({ code: "auth_invalid" }, 401);
        }
        if (authHeader === "Bearer long-lived-bearer") {
          return jsonResponse({ ticket: "ws-ticket-exchanged" }, 200);
        }
      }
      if (url.endsWith("/oauth/token")) {
        return jsonResponse({ access_token: "long-lived-bearer" }, 200);
      }
      return jsonResponse({}, 404);
    }) as AuthFetch;

    const result = await authenticateAnyworkConnection({
      serverOrigin: "http://127.0.0.1:3774",
      credential: "one-time-pairing",
      fetchFn,
    });

    expect(result).toEqual({
      ok: true,
      wsTicket: "ws-ticket-exchanged",
      bearerToken: "long-lived-bearer",
      exchangedNewToken: true,
    });
    expect(calls).toEqual([
      "POST http://127.0.0.1:3774/api/auth/websocket-ticket/rpc",
      "POST http://127.0.0.1:3774/oauth/token",
      "POST http://127.0.0.1:3774/api/auth/websocket-ticket/rpc",
    ]);
  });

  it("handles unauthenticated local servers and auth-required servers without credential", async () => {
    const noAuthFetch = (async () => jsonResponse({ authenticated: true }, 200)) as AuthFetch;
    const noAuthResult = await authenticateAnyworkConnection({
      serverOrigin: "http://127.0.0.1:3774",
      credential: null,
      fetchFn: noAuthFetch,
    });
    expect(noAuthResult).toEqual({
      ok: true,
      bearerToken: null,
      exchangedNewToken: false,
    });

    const authReqFetch = (async () => jsonResponse({ authenticated: false }, 200)) as AuthFetch;
    const authReqResult = await authenticateAnyworkConnection({
      serverOrigin: "http://127.0.0.1:3774",
      credential: null,
      fetchFn: authReqFetch,
    });
    expect(authReqResult.ok).toBe(false);
    if (!authReqResult.ok) {
      expect(authReqResult.kind).toBe("auth_required");
    }
  });

  it("reports unreachable errors when fetch rejects", async () => {
    const failFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as AuthFetch;
    const result = await authenticateAnyworkConnection({
      serverOrigin: "http://127.0.0.1:3774",
      credential: null,
      fetchFn: failFetch,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("unreachable");
      expect(result.message).toContain("ECONNREFUSED");
    }
  });

  it("extracts credentials from CLI JSON output", () => {
    expect(extractCredentialFromCliJson('{"id":"p1","credential":"pair_secret_1"}')).toBe(
      "pair_secret_1",
    );
    expect(extractCredentialFromCliJson('{"token":"tok_2"}')).toBe("tok_2");
    expect(extractCredentialFromCliJson("not json")).toBeNull();
  });

  it("omits --base-dir and passes --dev-url when pairing against an implicit-home dev state directory", () => {
    expect(buildCliPairingArgs({ baseDir: "/home/dev/.t3", isDevState: false })).toEqual([
      "auth",
      "pairing",
      "create",
      "--label",
      "AnyWork for VS Code",
      "--json",
      "--base-dir",
      "/home/dev/.t3",
    ]);
    // Explicit --base-dir with devUrl in userdata (e.g. linked worktree .t3/userdata) still uses --base-dir.
    expect(
      buildCliPairingArgs({
        baseDir: "/repo/.t3",
        isDevState: false,
        devUrl: "http://localhost:5173",
      }),
    ).toEqual([
      "auth",
      "pairing",
      "create",
      "--label",
      "AnyWork for VS Code",
      "--json",
      "--base-dir",
      "/repo/.t3",
    ]);
    // Implicit-home dev/ directory omits --base-dir so ServerConfig.deriveServerPaths resolves dev/.
    expect(buildCliPairingArgs({ baseDir: "/home/dev/.t3", isDevState: true })).toEqual([
      "auth",
      "pairing",
      "create",
      "--label",
      "AnyWork for VS Code",
      "--json",
      "--dev-url",
      "http://localhost",
    ]);
    expect(
      buildCliPairingArgs({
        baseDir: "/home/dev/.t3",
        isDevState: true,
        devUrl: "http://127.0.0.1:5173",
      }),
    ).toEqual([
      "auth",
      "pairing",
      "create",
      "--label",
      "AnyWork for VS Code",
      "--json",
      "--dev-url",
      "http://127.0.0.1:5173",
    ]);
  });
});
