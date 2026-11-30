// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local loopback TLS static + WS proxy runs in the Electron main process.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local loopback TLS static + WS proxy runs in the Electron main process.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local loopback TLS static + WS proxy runs in the Electron main process.
import * as NodeHttp from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local loopback TLS static + WS proxy runs in the Electron main process.
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";

import { OFFICE_ADDIN_DEFAULT_LOCAL_HTTPS_PORT } from "@t3tools/shared/officeAddinManifest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-office-addin-host");

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const ALLOWED_HTTP_PROXY_PATHS = new Set<string>([
  "/api/office-addin/manifest.xml",
  "/api/auth/websocket-ticket/rpc",
  "/api/auth/websocket-ticket",
  "/api/auth/browser-session",
]);

const ATTACHMENT_UPLOAD_PROXY_PATH_PATTERN =
  /^\/api\/attachments\/upload\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const PUBLIC_HTTP_PROXY_PATHS = new Set<string>(["/api/office-addin/manifest.xml"]);

function isAllowedHttpProxyPath(pathname: string): boolean {
  return (
    ALLOWED_HTTP_PROXY_PATHS.has(pathname) || ATTACHMENT_UPLOAD_PROXY_PATH_PATTERN.test(pathname)
  );
}

export function isOfficeAddinProxyPath(pathname: string): boolean {
  return pathname === "/ws" || isAllowedHttpProxyPath(pathname);
}

export function isOfficeAddinHttpProxyAllowed(input: {
  readonly pathname: string;
  readonly method: string | undefined;
  readonly originHeader: string | undefined;
  readonly port: number;
}): boolean {
  if (!isAllowedHttpProxyPath(input.pathname)) {
    return false;
  }
  if (PUBLIC_HTTP_PROXY_PATHS.has(input.pathname)) {
    return (
      (input.method === "GET" || input.method === "HEAD") &&
      isAllowedOfficeAddinOrigin(input.originHeader, input.port)
    );
  }
  // Auth and signed attachment upload endpoints require an explicit same-origin browser/webview Origin header and never receive Desktop's local bearer token.
  return (
    input.method === "POST" &&
    isAllowedOfficeAddinOrigin(input.originHeader, input.port, { requirePresent: true })
  );
}

export function isAllowedOfficeAddinOrigin(
  originHeader: string | undefined,
  port: number,
  options?: { readonly requirePresent?: boolean },
): boolean {
  if (!originHeader || originHeader.trim().length === 0) {
    return options?.requirePresent !== true;
  }
  const normalized = originHeader.trim().toLowerCase();
  return (
    normalized === `https://localhost:${port}` ||
    normalized === `https://127.0.0.1:${port}` ||
    normalized === `https://[::1]:${port}`
  );
}

export function resolveContainedStaticAssetPath(
  pathApi: Path.Path,
  distDir: string,
  rawUrlPath: string,
): string | null {
  const pathname = rawUrlPath.split("?", 1)[0] ?? "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }
  const trimmed = decoded.replace(/^\/+/, "");
  const relative = trimmed.length === 0 ? "index.html" : trimmed;
  const root = pathApi.resolve(distDir);
  const candidate = pathApi.resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(`${root}${pathApi.sep}`)) {
    return null;
  }
  return candidate;
}

export async function resolveRealStaticAssetFile(
  pathApi: Path.Path,
  distDir: string,
  rawUrlPath: string,
): Promise<
  | { readonly status: "ok"; readonly filePath: string }
  | { readonly status: "forbidden" }
  | { readonly status: "not_found" }
> {
  const candidate = resolveContainedStaticAssetPath(pathApi, distDir, rawUrlPath);
  if (!candidate) {
    return { status: "forbidden" };
  }
  let realRoot: string;
  try {
    realRoot = await NodeFSP.realpath(distDir);
  } catch {
    return { status: "not_found" };
  }

  const isContained = (target: string) =>
    target === realRoot || target.startsWith(`${realRoot}${pathApi.sep}`);

  const tryFile = async (target: string): Promise<string | "forbidden" | null> => {
    try {
      const realTarget = await NodeFSP.realpath(target);
      if (!isContained(realTarget)) {
        return "forbidden";
      }
      const stat = await NodeFSP.stat(realTarget);
      if (!stat.isFile()) {
        return null;
      }
      return realTarget;
    } catch {
      return null;
    }
  };

  const resolvedFile = await tryFile(candidate);
  if (resolvedFile === "forbidden") {
    return { status: "forbidden" };
  }
  if (resolvedFile !== null) {
    return { status: "ok", filePath: resolvedFile };
  }

  if (pathApi.extname(candidate).length > 0) {
    return { status: "not_found" };
  }

  const fallback = await tryFile(pathApi.join(realRoot, "index.html"));
  if (fallback === "forbidden") {
    return { status: "forbidden" };
  }
  if (fallback !== null) {
    return { status: "ok", filePath: fallback };
  }
  return { status: "not_found" };
}

export interface DesktopOfficeAddinHostOptions {
  readonly port?: number;
  readonly devCertDir?: string;
  readonly distDir?: string;
}

interface RunningServers {
  readonly servers: ReadonlyArray<NodeHttps.Server>;
  readonly port: number;
}

export class DesktopOfficeAddinHost extends Context.Service<
  DesktopOfficeAddinHost,
  {
    readonly ensureStarted: Effect.Effect<boolean>;
    readonly isRunning: Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/app/DesktopOfficeAddinHost") {}

function listenServer(
  server: NodeHttps.Server,
  host: string,
  port: number,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly code?: string; readonly message: string }
> {
  return new Promise((resolve) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.removeListener("listening", onListening);
      resolve({ ok: false, ...(error.code ? { code: error.code } : {}), message: error.message });
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve({ ok: true });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host, port, ...(host === "::1" ? { ipv6Only: true } : {}) });
  });
}

function closeServer(server: NodeHttps.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function requestJsonPost(
  target: URL,
  bearerToken: string,
): Promise<{ readonly statusCode: number; readonly body: string } | null> {
  return new Promise((resolve) => {
    const transport = target.protocol === "https:" ? NodeHttps : NodeHttp;
    const req = transport.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Length": "0",
        },
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", () => resolve(null));
    req.end();
  });
}

async function mintWsTicket(backendBaseUrl: URL, bearerToken: string): Promise<string | null> {
  for (const endpoint of ["/api/auth/websocket-ticket/rpc", "/api/auth/websocket-ticket"]) {
    try {
      const target = new URL(endpoint, backendBaseUrl);
      const response = await requestJsonPost(target, bearerToken);
      if (!response || response.statusCode < 200 || response.statusCode >= 300) continue;
      const payload = JSON.parse(response.body) as { readonly ticket?: unknown };
      if (typeof payload.ticket === "string" && payload.ticket.length > 0) {
        return payload.ticket;
      }
    } catch {
      // Try next endpoint.
    }
  }
  return null;
}

export const make = Effect.fn("DesktopOfficeAddinHost.make")(function* (
  options?: DesktopOfficeAddinHostOptions,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const localAuth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const pathApi = environment.path;

  const port = options?.port ?? OFFICE_ADDIN_DEFAULT_LOCAL_HTTPS_PORT;
  const devCertDir =
    options?.devCertDir ?? pathApi.join(environment.homeDirectory, ".office-addin-dev-certs");
  const runningRef = yield* Ref.make<RunningServers | null>(null);
  const mutex = yield* Semaphore.make(1);
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);

  const exists = (target: string) => fs.exists(target).pipe(Effect.orElseSucceed(() => false));

  const resolveDistDir = Effect.fn("DesktopOfficeAddinHost.resolveDistDir")(function* () {
    const candidates = [
      ...(options?.distDir ? [options.distDir] : []),
      pathApi.join(environment.rootDir, "apps", "office-addin", "dist"),
      pathApi.join(environment.appRoot, "apps", "office-addin", "dist"),
      pathApi.join(environment.resourcesPath, "office-addin"),
    ];
    for (const candidate of candidates) {
      if (yield* exists(pathApi.join(candidate, "index.html"))) {
        return candidate;
      }
    }
    return null;
  });

  const resolvePrimaryBackend = Effect.fn("DesktopOfficeAddinHost.resolvePrimaryBackend")(
    function* () {
      const primary = yield* pool.primary.pipe(Effect.option);
      if (Option.isNone(primary)) return null;
      const configOption = yield* primary.value.currentConfig;
      if (Option.isNone(configOption)) return null;
      return configOption.value.httpBaseUrl;
    },
  );

  const resolveBearerToken = () =>
    runPromise(localAuth.getBearerToken.pipe(Effect.orElseSucceed(() => null)));

  const handleHttpRequest = (
    distDir: string,
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ) => {
    const rawUrl = req.url ?? "/";
    const pathname = rawUrl.split("?", 1)[0] ?? "/";

    if (isOfficeAddinProxyPath(pathname) && pathname !== "/ws") {
      if (
        !isOfficeAddinHttpProxyAllowed({
          pathname,
          method: req.method,
          originHeader: req.headers.origin,
          port,
        })
      ) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      // Pause incoming request body (e.g. binary attachment uploads) while resolving the backend URL.
      req.pause();
      void (async () => {
        const backendUrl = await runPromise(resolvePrimaryBackend());
        if (req.destroyed || res.destroyed) {
          return;
        }
        if (!backendUrl) {
          res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Local T3 backend is not ready yet." }));
          return;
        }
        // Never inject Desktop's privileged local bearer token onto HTTP proxy requests;
        // same-origin WebSocket upgrades mint a one-time wsTicket in handleWsUpgrade.
        const headers: Record<string, string | string[] | undefined> = {
          ...req.headers,
          host: backendUrl.host,
        };
        const transport = backendUrl.protocol === "https:" ? NodeHttps : NodeHttp;
        const upstream = transport.request(
          {
            hostname: backendUrl.hostname,
            port: backendUrl.port || (backendUrl.protocol === "https:" ? 443 : 80),
            path: rawUrl,
            method: req.method,
            headers,
          },
          (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
          },
        );
        upstream.on("error", () => {
          if (!res.headersSent) {
            res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
          }
          res.end(JSON.stringify({ error: "Failed to reach local T3 backend." }));
        });
        req.pipe(upstream);
      })();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    void (async () => {
      const asset = await resolveRealStaticAssetFile(pathApi, distDir, rawUrl);
      if (asset.status === "forbidden") {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      if (asset.status === "not_found") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      const ext = pathApi.extname(asset.filePath).toLowerCase();
      const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = NodeFS.createReadStream(asset.filePath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
      stream.pipe(res);
    })();
  };

  const handleWsUpgrade = (req: NodeHttp.IncomingMessage, socket: NodeNet.Socket, head: Buffer) => {
    const rawUrl = req.url ?? "/";
    const pathname = rawUrl.split("?", 1)[0] ?? "/";
    if (
      pathname !== "/ws" ||
      !isAllowedOfficeAddinOrigin(req.headers.origin, port, { requirePresent: true })
    ) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    void (async () => {
      const backendUrl = await runPromise(resolvePrimaryBackend());
      if (!backendUrl) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      const upstreamUrl = new URL(rawUrl, backendUrl);
      const forwardHeaders: Record<string, string | string[] | undefined> = {
        ...req.headers,
        host: backendUrl.host,
      };
      if (!upstreamUrl.searchParams.has("wsTicket")) {
        const token = await resolveBearerToken();
        if (token) {
          const ticket = await mintWsTicket(backendUrl, token);
          if (ticket) {
            upstreamUrl.searchParams.set("wsTicket", ticket);
          } else {
            forwardHeaders.authorization = `Bearer ${token}`;
          }
        }
      }

      const transport = backendUrl.protocol === "https:" ? NodeHttps : NodeHttp;
      const upstreamReq = transport.request({
        hostname: backendUrl.hostname,
        port: backendUrl.port || (backendUrl.protocol === "https:" ? 443 : 80),
        path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
        method: "GET",
        headers: forwardHeaders,
      });

      upstreamReq.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
        const headerLines = [`HTTP/1.1 ${upstreamRes.statusCode ?? 101} Switching Protocols`];
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) headerLines.push(`${key}: ${item}`);
          } else {
            headerLines.push(`${key}: ${value}`);
          }
        }
        socket.write(`${headerLines.join("\r\n")}\r\n\r\n`);
        if (upstreamHead.length > 0) socket.write(upstreamHead);
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(socket);
        socket.pipe(upstreamSocket);

        const cleanup = () => {
          if (!upstreamSocket.destroyed) upstreamSocket.destroy();
          if (!socket.destroyed) socket.destroy();
        };
        upstreamSocket.on("error", cleanup);
        socket.on("error", cleanup);
        upstreamSocket.on("close", cleanup);
        socket.on("close", cleanup);
      });

      upstreamReq.on("response", (upstreamRes) => {
        const status = upstreamRes.statusCode ?? 502;
        socket.write(
          `HTTP/1.1 ${status} ${upstreamRes.statusMessage ?? "Error"}\r\nConnection: close\r\n\r\n`,
        );
        socket.destroy();
      });

      upstreamReq.on("error", () => {
        socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        socket.destroy();
      });

      upstreamReq.end();
    })();
  };

  const ensureStarted: DesktopOfficeAddinHost["Service"]["ensureStarted"] = mutex.withPermits(1)(
    Effect.gen(function* () {
      const existing = yield* Ref.get(runningRef);
      if (existing !== null) {
        return true;
      }

      const certPath = pathApi.join(devCertDir, "localhost.crt");
      const keyPath = pathApi.join(devCertDir, "localhost.key");
      if (!(yield* exists(certPath)) || !(yield* exists(keyPath))) {
        yield* logInfo("skipping local Office add-in HTTPS host: dev certs not installed", {
          devCertDir,
        });
        return false;
      }

      const distDir = yield* resolveDistDir();
      if (!distDir) {
        yield* logWarning("skipping local Office add-in HTTPS host: built add-in assets not found");
        return false;
      }

      const cert = yield* fs.readFileString(certPath).pipe(Effect.orElseSucceed(() => null));
      const key = yield* fs.readFileString(keyPath).pipe(Effect.orElseSucceed(() => null));
      if (!cert || !key) {
        return false;
      }

      const makeHttpsServer = () => {
        const server = NodeHttps.createServer({ cert, key }, (req, res) =>
          handleHttpRequest(distDir, req, res),
        );
        server.on("upgrade", (req, socket, head) => {
          if (socket instanceof NodeNet.Socket) {
            handleWsUpgrade(req, socket, head);
          } else {
            socket.destroy();
          }
        });
        return server;
      };

      const servers: Array<NodeHttps.Server> = [];
      const ipv4Server = makeHttpsServer();
      const ipv4Result = yield* Effect.promise(() => listenServer(ipv4Server, "127.0.0.1", port));
      if (!ipv4Result.ok) {
        yield* logInfo("local Office add-in HTTPS host did not bind 127.0.0.1", {
          port,
          reason: ipv4Result.message,
        });
        return false;
      }
      servers.push(ipv4Server);

      // Also listen on IPv6 loopback (::1) because macOS WKWebView resolves localhost to ::1 first.
      const ipv6Server = makeHttpsServer();
      const ipv6Result = yield* Effect.promise(() => listenServer(ipv6Server, "::1", port));
      if (ipv6Result.ok) {
        servers.push(ipv6Server);
      }

      yield* Ref.set(runningRef, { servers, port });
      yield* logInfo("started local Office add-in HTTPS host", {
        url: `https://localhost:${port}`,
        distDir,
        listeners: servers.length,
      });
      return true;
    }),
  );

  const isRunning: DesktopOfficeAddinHost["Service"]["isRunning"] = Ref.get(runningRef).pipe(
    Effect.map((running) => running !== null),
  );

  yield* Effect.addFinalizer(() =>
    Ref.getAndSet(runningRef, null).pipe(
      Effect.flatMap((running) =>
        running === null
          ? Effect.void
          : Effect.promise(async () => {
              await Promise.all(running.servers.map(closeServer));
            }),
      ),
    ),
  );

  return DesktopOfficeAddinHost.of({ ensureStarted, isRunning });
});

export const layer = Layer.effect(DesktopOfficeAddinHost, make());
