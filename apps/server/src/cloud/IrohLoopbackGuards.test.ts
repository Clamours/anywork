// @effect-diagnostics nodeBuiltinImport:off -- live loopback HTTP/WS proxy isolation test.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import {
  INTERNAL_REMOTE_CHANNEL_HEADER,
  INTERNAL_REMOTE_INGRESS_HEADER,
  acquireIrohLoopbackProxies,
  isGatewayRouteAllowed,
  verifyIrohRemoteIngressHeader,
} from "./IrohLoopbackGuards.ts";

describe("IrohLoopbackGuards", () => {
  it("enforces strict per-capability route scoping and blocks path traversal & admin routes", () => {
    const allOff = { webhooks: false, guestLinks: false, hostedWeb: false };
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/hooks/h1/tok",
        method: "POST",
        isUpgrade: false,
        capabilities: allOff,
      }),
    ).toBe(false);

    const webhooksOnly = { webhooks: true, guestLinks: false, hostedWeb: false };
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/hooks/h1/tok?x=1",
        method: "POST",
        isUpgrade: false,
        capabilities: webhooksOnly,
      }),
    ).toBe(true);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/hooks/h1/tok",
        method: "DELETE",
        isUpgrade: false,
        capabilities: webhooksOnly,
      }),
    ).toBe(false);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/hooks/../../api/connect/unlink",
        method: "POST",
        isUpgrade: false,
        capabilities: webhooksOnly,
      }),
    ).toBe(false);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/guest/history?share=1",
        method: "GET",
        isUpgrade: false,
        capabilities: webhooksOnly,
      }),
    ).toBe(false);

    const guestOnly = { webhooks: false, guestLinks: true, hostedWeb: false };
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/guest/history?share=s1",
        method: "GET",
        isUpgrade: false,
        capabilities: guestOnly,
      }),
    ).toBe(true);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/guest?share=s1",
        method: "GET",
        isUpgrade: false,
        capabilities: guestOnly,
      }),
    ).toBe(true);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/ws",
        method: "GET",
        isUpgrade: true,
        capabilities: guestOnly,
      }),
    ).toBe(false);

    // Even with hostedWeb enabled, privileged link-mutation routes stay blocked on the gateway channel.
    const hosted = { webhooks: false, guestLinks: false, hostedWeb: true };
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/connect/link-proof",
        method: "POST",
        isUpgrade: false,
        capabilities: hosted,
      }),
    ).toBe(false);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/api/connect/unlink",
        method: "POST",
        isUpgrade: false,
        capabilities: hosted,
      }),
    ).toBe(false);
    expect(
      isGatewayRouteAllowed({
        rawUrl: "/ws",
        method: "GET",
        isUpgrade: true,
        capabilities: hosted,
      }),
    ).toBe(true);
  });

  it("verifies remote ingress headers in constant time", () => {
    const secret = "a1b2c3d4e5f60718293a4b5c";
    expect(
      verifyIrohRemoteIngressHeader(
        {
          [INTERNAL_REMOTE_INGRESS_HEADER]: secret,
          [INTERNAL_REMOTE_CHANNEL_HEADER]: "device",
        },
        secret,
      ),
    ).toBe("device");
    expect(
      verifyIrohRemoteIngressHeader(
        {
          [INTERNAL_REMOTE_INGRESS_HEADER]: secret,
          [INTERNAL_REMOTE_CHANNEL_HEADER]: "gateway",
        },
        secret,
      ),
    ).toBe("gateway");
    expect(
      verifyIrohRemoteIngressHeader(
        {
          [INTERNAL_REMOTE_INGRESS_HEADER]: "wrong",
          [INTERNAL_REMOTE_CHANNEL_HEADER]: "device",
        },
        secret,
      ),
    ).toBeNull();
    expect(
      verifyIrohRemoteIngressHeader(
        {
          [INTERNAL_REMOTE_INGRESS_HEADER]: secret,
          [INTERNAL_REMOTE_CHANNEL_HEADER]: "invalid",
        },
        secret,
      ),
    ).toBeNull();
    expect(
      verifyIrohRemoteIngressHeader(
        {
          [INTERNAL_REMOTE_INGRESS_HEADER]: secret,
          [INTERNAL_REMOTE_CHANNEL_HEADER]: "device",
        },
        null,
      ),
    ).toBeNull();
  });

  it.live(
    "strips spoofed ingress and x-forwarded headers on both HTTP and WebSocket upgrades",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const http = yield* HttpClient.HttpClient;
          const received: Array<{
            readonly url: string;
            readonly secret: string | undefined;
            readonly channel: string | undefined;
            readonly forwardedFor: string | undefined;
            readonly forwardedProto: string | undefined;
          }> = [];
          const receivedUpgradeHeaders: Array<NodeHttp.IncomingHttpHeaders> = [];

          const upstream = NodeHttp.createServer((req, res) => {
            received.push({
              url: req.url ?? "",
              secret: req.headers[INTERNAL_REMOTE_INGRESS_HEADER] as string | undefined,
              channel: req.headers[INTERNAL_REMOTE_CHANNEL_HEADER] as string | undefined,
              forwardedFor: req.headers["x-forwarded-for"] as string | undefined,
              forwardedProto: req.headers["x-forwarded-proto"] as string | undefined,
            });
            res.writeHead(200, { "content-type": "text/plain" });
            res.end("ok");
          });
          upstream.on("upgrade", (req, socket) => {
            receivedUpgradeHeaders.push(req.headers);
            socket.write(
              "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            );
            socket.end();
          });

          const upstreamPort = yield* Effect.acquireRelease(
            Effect.promise(
              () =>
                new Promise<number>((resolve) => {
                  upstream.listen(0, "127.0.0.1", () => {
                    const addr = upstream.address();
                    if (!addr || typeof addr === "string") {
                      throw new Error("missing port");
                    }
                    resolve(addr.port);
                  });
                }),
            ),
            () =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    upstream.close(() => resolve());
                    upstream.closeAllConnections?.();
                  }),
              ),
          );

          let capabilities = { webhooks: true, guestLinks: false, hostedWeb: false };
          const proxies = yield* acquireIrohLoopbackProxies({
            upstreamHost: "127.0.0.1",
            upstreamPort,
            getCapabilities: () => capabilities,
          });

          // Gateway blocks unenabled routes with 403 without hitting upstream.
          const denied = yield* http.get(`http://${proxies.gatewayAddr}/api/guest/history?share=1`);
          expect(denied.status).toBe(403);
          expect(received).toHaveLength(0);

          // Gateway allows webhooks and overwrites spoofed internal headers.
          const allowedHook = yield* http.execute(
            HttpClientRequest.post(`http://${proxies.gatewayAddr}/api/hooks/h1/tok`).pipe(
              HttpClientRequest.setHeaders({
                [INTERNAL_REMOTE_INGRESS_HEADER]: "spoofed",
                [INTERNAL_REMOTE_CHANNEL_HEADER]: "device",
                "x-forwarded-for": "203.0.113.10",
              }),
              HttpClientRequest.bodyText("{}", "application/json"),
            ),
          );
          expect(allowedHook.status).toBe(200);
          expect(received[0]).toEqual({
            url: "/api/hooks/h1/tok",
            secret: proxies.ingressSecret,
            channel: "gateway",
            forwardedFor: "203.0.113.10",
            forwardedProto: undefined,
          });

          // Dynamic toggle immediately takes effect on gateway.
          capabilities = { webhooks: false, guestLinks: true, hostedWeb: false };
          const nowDenied = yield* http.post(`http://${proxies.gatewayAddr}/api/hooks/h1/tok`);
          expect(nowDenied.status).toBe(403);

          // Device listener strips spoofed x-forwarded-* and stamps `device` channel.
          const devResp = yield* http.execute(
            HttpClientRequest.get(`http://${proxies.deviceAddr}/api/connect/link-state`).pipe(
              HttpClientRequest.setHeaders({
                [INTERNAL_REMOTE_INGRESS_HEADER]: "spoofed",
                [INTERNAL_REMOTE_CHANNEL_HEADER]: "gateway",
                "x-forwarded-for": "10.0.0.1",
                "x-forwarded-proto": "https",
              }),
            ),
          );
          expect(devResp.status).toBe(200);
          expect(received[1]).toEqual({
            url: "/api/connect/link-state",
            secret: proxies.ingressSecret,
            channel: "device",
            forwardedFor: undefined,
            forwardedProto: undefined,
          });

          // Device WebSocket upgrade strips x-forwarded-* and spoofed internal headers identically.
          const [devHost, devPortRaw] = proxies.deviceAddr.split(":");
          const upgradeResponse = yield* Effect.promise(
            () =>
              new Promise<string>((resolve, reject) => {
                const socket = NodeNet.connect(Number(devPortRaw), devHost!, () => {
                  socket.write(
                    [
                      "GET /ws HTTP/1.1",
                      `Host: ${proxies.deviceAddr}`,
                      "Connection: Upgrade",
                      "Upgrade: websocket",
                      `${INTERNAL_REMOTE_INGRESS_HEADER}: spoofed`,
                      `${INTERNAL_REMOTE_CHANNEL_HEADER}: gateway`,
                      "X-Forwarded-For: 10.0.0.2",
                      "X-Forwarded-Host: evil.example",
                      "X-Forwarded-Proto: https",
                      "",
                      "",
                    ].join("\r\n"),
                  );
                });
                let data = "";
                socket.setEncoding("utf8");
                socket.on("data", (chunk) => {
                  data += chunk;
                });
                socket.on("end", () => resolve(data));
                socket.on("error", reject);
              }),
          );
          expect(upgradeResponse).toContain("101 Switching Protocols");
          expect(receivedUpgradeHeaders).toHaveLength(1);
          expect(receivedUpgradeHeaders[0]?.[INTERNAL_REMOTE_INGRESS_HEADER]).toBe(
            proxies.ingressSecret,
          );
          expect(receivedUpgradeHeaders[0]?.[INTERNAL_REMOTE_CHANNEL_HEADER]).toBe("device");
          expect(receivedUpgradeHeaders[0]?.["x-forwarded-for"]).toBeUndefined();
          expect(receivedUpgradeHeaders[0]?.["x-forwarded-host"]).toBeUndefined();
          expect(receivedUpgradeHeaders[0]?.["x-forwarded-proto"]).toBeUndefined();
        }),
      ).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});
