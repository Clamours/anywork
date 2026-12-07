// @effect-diagnostics nodeBuiltinImport:off globalFetch:off - live loopback HTTP proxy isolation test.
import * as NodeHttp from "node:http";
import { describe, expect, it } from "@effect/vitest";

import {
  INTERNAL_REMOTE_CHANNEL_HEADER,
  INTERNAL_REMOTE_INGRESS_HEADER,
  isGatewayRouteAllowed,
  startIrohLoopbackProxies,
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

  it("strips spoofed ingress headers and isolates device vs gateway loopback listeners", async () => {
    const received: Array<{
      url: string;
      secret: string | undefined;
      channel: string | undefined;
    }> = [];
    const upstream = NodeHttp.createServer((req, res) => {
      received.push({
        url: req.url ?? "",
        secret: req.headers[INTERNAL_REMOTE_INGRESS_HEADER] as string | undefined,
        channel: req.headers[INTERNAL_REMOTE_CHANNEL_HEADER] as string | undefined,
      });
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamAddr = upstream.address();
    if (!upstreamAddr || typeof upstreamAddr === "string") throw new Error("missing port");

    let capabilities = { webhooks: true, guestLinks: false, hostedWeb: false };
    const proxies = await startIrohLoopbackProxies({
      upstreamHost: "127.0.0.1",
      upstreamPort: upstreamAddr.port,
      getCapabilities: () => capabilities,
    });
    try {
      // Gateway blocks unenabled routes with 403 without hitting upstream.
      const denied = await fetch(`http://${proxies.gatewayAddr}/api/guest/history?share=1`);
      expect(denied.status).toBe(403);
      expect(received).toHaveLength(0);

      // Gateway allows webhooks and overwrites spoofed internal headers.
      const allowedHook = await fetch(`http://${proxies.gatewayAddr}/api/hooks/h1/tok`, {
        method: "POST",
        headers: {
          [INTERNAL_REMOTE_INGRESS_HEADER]: "spoofed",
          [INTERNAL_REMOTE_CHANNEL_HEADER]: "device",
        },
        body: "{}",
      });
      expect(allowedHook.status).toBe(200);
      expect(received[0]).toEqual({
        url: "/api/hooks/h1/tok",
        secret: proxies.ingressSecret,
        channel: "gateway",
      });

      // Dynamic toggle immediately takes effect on gateway.
      capabilities = { webhooks: false, guestLinks: true, hostedWeb: false };
      const nowDenied = await fetch(`http://${proxies.gatewayAddr}/api/hooks/h1/tok`, {
        method: "POST",
      });
      expect(nowDenied.status).toBe(403);

      // Device listener forwards full routes and stamps `device` channel.
      const devResp = await fetch(`http://${proxies.deviceAddr}/api/connect/link-state`);
      expect(devResp.status).toBe(200);
      expect(received[1]).toEqual({
        url: "/api/connect/link-state",
        secret: proxies.ingressSecret,
        channel: "device",
      });
    } finally {
      await proxies.close();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });
});
