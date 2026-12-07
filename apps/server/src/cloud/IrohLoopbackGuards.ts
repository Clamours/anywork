// @effect-diagnostics nodeBuiltinImport:off - loopback ingress proxy guards sit at the Node HTTP/TCP boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { GUEST_ROUTE_PREFIX } from "@t3tools/contracts";
import type { RelayGatewayCapabilities } from "@t3tools/contracts/relay";

const WEBHOOK_ROUTE_PREFIX = "/api/hooks";
const WELL_KNOWN_ENVIRONMENT_PATH = "/.well-known/t3/environment";

export const INTERNAL_REMOTE_INGRESS_HEADER = "x-anywork-remote-ingress";
export const INTERNAL_REMOTE_CHANNEL_HEADER = "x-anywork-remote-channel";

const STATIC_GUEST_ASSET_PREFIXES = ["/assets/", "/fonts/", "/_vite/"] as const;
const STATIC_GUEST_EXACT_PATHS = new Set([
  "/guest",
  "/favicon.ico",
  "/favicon.svg",
  "/favicon.png",
  "/manifest.webmanifest",
]);

const GATEWAY_ALWAYS_DENIED_PREFIXES = [
  "/api/connect/link-proof",
  "/api/connect/relay-config",
  "/api/connect/unlink",
  "/api/auth/bootstrap",
  "/api/internal/",
] as const;

function normalizeRequestPathname(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.startsWith("/")) return null;
  try {
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    // Reject path traversal sequences before checking route prefixes.
    const decoded = decodeURIComponent(parsed.pathname);
    if (decoded.includes("\0") || decoded.split("/").includes("..")) {
      return null;
    }
    return parsed.pathname;
  } catch {
    return null;
  }
}

function isGuestStaticPath(pathname: string): boolean {
  if (STATIC_GUEST_EXACT_PATHS.has(pathname)) return true;
  if (pathname.startsWith("/guest/")) return true;
  return STATIC_GUEST_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Authorizes an incoming request arriving over the `anywork/http-gateway/1` Iroh ALPN
 * against the host's local capability switches. Denied requests never reach the main app server.
 */
export function isGatewayRouteAllowed(input: {
  readonly rawUrl: string | undefined;
  readonly method: string | undefined;
  readonly isUpgrade: boolean;
  readonly capabilities: RelayGatewayCapabilities;
}): boolean {
  const { capabilities } = input;
  if (!capabilities.webhooks && !capabilities.guestLinks && !capabilities.hostedWeb) {
    return false;
  }
  const pathname = normalizeRequestPathname(input.rawUrl);
  if (pathname === null) {
    return false;
  }
  const method = (input.method ?? "GET").toUpperCase();

  if (
    GATEWAY_ALWAYS_DENIED_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(prefix),
    )
  ) {
    return false;
  }

  if (capabilities.webhooks && !input.isUpgrade) {
    if (
      (method === "POST" || method === "PUT" || method === "PATCH" || method === "GET") &&
      (pathname === WEBHOOK_ROUTE_PREFIX || pathname.startsWith(`${WEBHOOK_ROUTE_PREFIX}/`))
    ) {
      return true;
    }
  }

  if (capabilities.guestLinks) {
    if (pathname === GUEST_ROUTE_PREFIX || pathname.startsWith(`${GUEST_ROUTE_PREFIX}/`)) {
      return true;
    }
    if (
      !input.isUpgrade &&
      (method === "GET" || method === "HEAD") &&
      isGuestStaticPath(pathname)
    ) {
      return true;
    }
    if (!input.isUpgrade && method === "GET" && pathname === WELL_KNOWN_ENVIRONMENT_PATH) {
      return true;
    }
  }

  if (capabilities.hostedWeb) {
    return true;
  }

  return false;
}

export interface IrohLoopbackProxies {
  readonly deviceAddr: string;
  readonly gatewayAddr: string;
  readonly ingressSecret: string;
  readonly close: () => Promise<void>;
}

function sanitizeAndMarkHeaders(
  rawHeaders: NodeHttp.IncomingHttpHeaders,
  channel: "device" | "gateway",
  ingressSecret: string,
): NodeHttp.OutgoingHttpHeaders {
  const out: NodeHttp.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (
      lower === INTERNAL_REMOTE_INGRESS_HEADER ||
      lower === INTERNAL_REMOTE_CHANNEL_HEADER ||
      lower === "x-anywork-gateway-channel" ||
      (channel === "device" && lower.startsWith("x-forwarded-"))
    ) {
      continue;
    }
    out[key] = Array.isArray(value) ? [...value] : value;
  }
  out[INTERNAL_REMOTE_INGRESS_HEADER] = ingressSecret;
  out[INTERNAL_REMOTE_CHANNEL_HEADER] = channel;
  return out;
}

function createGuardedProxyServer(input: {
  readonly upstreamHost: string;
  readonly upstreamPort: number;
  readonly channel: "device" | "gateway";
  readonly ingressSecret: string;
  readonly allowRequest: (req: NodeHttp.IncomingMessage, isUpgrade: boolean) => boolean;
}): NodeHttp.Server {
  const server = NodeHttp.createServer((req, res) => {
    if (!input.allowRequest(req, false)) {
      const body = JSON.stringify({ error: "forbidden_gateway_route" });
      res.writeHead(403, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
        "cache-control": "no-store",
        connection: "close",
      });
      res.end(body);
      return;
    }
    const headers = sanitizeAndMarkHeaders(req.headers, input.channel, input.ingressSecret);
    const upstreamReq = NodeHttp.request(
      {
        host: input.upstreamHost,
        port: input.upstreamPort,
        method: req.method,
        path: req.url,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify({ error: "upstream_unavailable" }));
      } else {
        res.destroy();
      }
    });
    req.on("error", () => upstreamReq.destroy());
    req.pipe(upstreamReq);
  });

  server.on("upgrade", (req, clientSocket, head) => {
    if (!input.allowRequest(req, true)) {
      clientSocket.write(
        "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
      );
      clientSocket.destroy();
      return;
    }
    const upstreamSocket = NodeNet.connect(input.upstreamPort, input.upstreamHost, () => {
      const lines: Array<string> = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const val = req.rawHeaders[i + 1] ?? "";
        if (!name) continue;
        const lower = name.toLowerCase();
        if (
          lower === INTERNAL_REMOTE_INGRESS_HEADER ||
          lower === INTERNAL_REMOTE_CHANNEL_HEADER ||
          lower === "x-anywork-gateway-channel"
        ) {
          continue;
        }
        lines.push(`${name}: ${val}`);
      }
      lines.push(`${INTERNAL_REMOTE_INGRESS_HEADER}: ${input.ingressSecret}`);
      lines.push(`${INTERNAL_REMOTE_CHANNEL_HEADER}: ${input.channel}`);
      lines.push("", "");
      upstreamSocket.write(lines.join("\r\n"));
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
    upstreamSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstreamSocket.destroy());
  });

  return server;
}

function listenLoopback(server: NodeHttp.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to resolve ephemeral loopback address"));
        return;
      }
      resolve(`127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server: NodeHttp.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

/**
 * Starts dedicated `remote-device` and `remote-gateway` loopback listeners for `anywork-tunnel host`.
 * Both mark requests as remote (preventing loopback privilege escalation); `gateway` additionally
 * enforces hard route allowlists derived from the host's active capability toggles.
 */
export async function startIrohLoopbackProxies(input: {
  readonly upstreamHost: string;
  readonly upstreamPort: number;
  readonly getCapabilities: () => RelayGatewayCapabilities;
  readonly ingressSecret?: string;
}): Promise<IrohLoopbackProxies> {
  const ingressSecret = input.ingressSecret ?? NodeCrypto.randomBytes(24).toString("hex");
  const deviceServer = createGuardedProxyServer({
    upstreamHost: input.upstreamHost,
    upstreamPort: input.upstreamPort,
    channel: "device",
    ingressSecret,
    allowRequest: () => true,
  });
  const gatewayServer = createGuardedProxyServer({
    upstreamHost: input.upstreamHost,
    upstreamPort: input.upstreamPort,
    channel: "gateway",
    ingressSecret,
    allowRequest: (req, isUpgrade) =>
      isGatewayRouteAllowed({
        rawUrl: req.url,
        method: req.method,
        isUpgrade,
        capabilities: input.getCapabilities(),
      }),
  });

  try {
    const [deviceAddr, gatewayAddr] = await Promise.all([
      listenLoopback(deviceServer),
      listenLoopback(gatewayServer),
    ]);
    return {
      deviceAddr,
      gatewayAddr,
      ingressSecret,
      close: async () => {
        await Promise.all([closeServer(deviceServer), closeServer(gatewayServer)]);
      },
    };
  } catch (error) {
    await Promise.all([closeServer(deviceServer), closeServer(gatewayServer)]);
    throw error;
  }
}
