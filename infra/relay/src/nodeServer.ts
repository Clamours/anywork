// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalFetch:off globalDate:off - standalone Node.js HTTP entrypoint bridging Better Auth and Effect RelayApi.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { Pool } from "pg";

import { RelayApi } from "@t3tools/contracts/relay";

import * as RelayConfiguration from "./Config.ts";
import * as RelayDb from "./db.ts";
import * as WebCrypto from "./WebCrypto.ts";
import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "./agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "./agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "./agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "./agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as Devices from "./agentActivity/Devices.ts";
import * as FcmAssertionSigner from "./agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "./agentActivity/FcmClient.ts";
import * as FcmDeliveries from "./agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "./agentActivity/FcmDeliveryQueueSender.ts";
import { createInlinePushDispatcher } from "./agentActivity/InlinePushDispatcher.ts";
import type { SignedApnsDeliveryJob } from "./agentActivity/apnsDeliveryJobs.ts";
import * as LiveActivities from "./agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "./agentActivity/MobileRegistrations.ts";
import * as BetterAuth from "./auth/BetterAuth.ts";
import * as CloudMintSigner from "./auth/CloudMintSigner.ts";
import {
  DEVICE_PAGE_CSP,
  type DevicePageErrorCode,
  buildDevicePagePath,
  deviceCsrfCookieName,
  escapeHtml,
  formatDeviceCsrfSetCookie,
  isDevicePageErrorCode,
  isSameOriginDevicePost,
  readCookieValue,
  renderDevicePage,
  sanitizeDeviceUserCode,
  verifyDeviceCsrfToken,
} from "./auth/deviceAuthPage.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as RelayTokens from "./auth/RelayTokens.ts";
import * as EnvironmentConnector from "./environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "./environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "./environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "./environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "./environments/ManagedEndpointAllocations.ts";
import * as EnvironmentPublishSignatures from "./environments/EnvironmentPublishSignatures.ts";
import * as HeldHooks from "./hooks/HeldHooks.ts";
import * as HookForwarder from "./hooks/HookForwarder.ts";
import * as PostgresHookInbox from "./hooks/PostgresHookInbox.ts";
import * as RelayHttpApi from "./http/Api.ts";
import * as IrohManagedEndpointProvider from "./iroh/IrohManagedEndpointProvider.ts";
import * as IrohRegistry from "./iroh/IrohRegistry.ts";
import * as MobileTelemetry from "./mobileTelemetry/MobileTelemetry.ts";
import * as T3ChatAccounts from "./t3chat/T3ChatAccounts.ts";
import { runRelayMigrations } from "./migrate.ts";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseCsvEnv(name: string, fallback: ReadonlyArray<string> = []): ReadonlyArray<string> {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function constantTimeBearerEquals(header: string | undefined, expected: string): boolean {
  if (!header || !expected) return false;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  if (!match?.[1]) return false;
  const a = Buffer.from(match[1].trim(), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
}

async function readBodyText(req: NodeHttp.IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Array<Buffer> = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req: NodeHttp.IncomingMessage, maxBytes: number): Promise<unknown> {
  const text = (await readBodyText(req, maxBytes)).trim();
  return text.length === 0 ? {} : JSON.parse(text);
}

async function readFormBody(
  req: NodeHttp.IncomingMessage,
  maxBytes: number,
): Promise<URLSearchParams> {
  return new URLSearchParams(await readBodyText(req, maxBytes));
}

function writeJson(
  res: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(raw)),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(raw);
}

function writeHtml(
  res: NodeHttp.ServerResponse,
  status: number,
  html: string,
  options?: {
    readonly csp?: string;
    readonly setCookies?: ReadonlyArray<string>;
  },
): void {
  if (options?.setCookies && options.setCookies.length > 0) {
    res.setHeader("set-cookie", [...options.setCookies]);
  }
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": String(Buffer.byteLength(html)),
    "cache-control": "no-store",
    // Keep same-origin so browsers send a real `Origin` header (not `Origin: null`) on form POSTs
    // while still stripping `Referer` on all cross-origin navigations such as Google OAuth.
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "content-security-policy": options?.csp ?? "default-src 'none'; style-src 'unsafe-inline'",
  });
  res.end(html);
}

function writeRedirect(
  res: NodeHttp.ServerResponse,
  status: 302 | 303,
  location: string,
  setCookies?: ReadonlyArray<string>,
): void {
  if (setCookies && setCookies.length > 0) {
    res.setHeader("set-cookie", [...setCookies]);
  }
  res.writeHead(status, {
    location,
    "cache-control": "no-store",
    "referrer-policy": "same-origin",
  });
  res.end();
}

function renderDesktopAuthPage(input: {
  readonly title: string;
  readonly body: string;
  readonly actionHref?: string;
  readonly actionLabel?: string;
  readonly autoRedirectHref?: string;
}): string {
  const title = escapeHtml(input.title);
  const body = escapeHtml(input.body);
  const refreshTag = input.autoRedirectHref
    ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(input.autoRedirectHref)}" />`
    : "";
  const actionTag =
    input.actionHref && input.actionLabel
      ? `<p style="margin-top:20px"><a href="${escapeHtml(input.actionHref)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#111;color:#fff;text-decoration:none;font-weight:500;font-size:14px">${escapeHtml(input.actionLabel)}</a></p>`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
${refreshTag}
<title>${title}</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#fafafa;color:#111}
  main{max-width:420px;padding:32px;border:1px solid #e5e5e5;border-radius:12px;background:#fff;text-align:center}
  h1{margin:0 0 8px;font-size:18px;font-weight:600}
  p{margin:0;font-size:14px;line-height:1.5;color:#555}
  @media (prefers-color-scheme:dark){body{background:#0b0b0c;color:#f4f4f5}main{background:#141416;border-color:#27272a}p{color:#a1a1aa}a{background:#f4f4f5!important;color:#111!important}}
</style>
</head>
<body><main><h1>${title}</h1><p>${body}</p>${actionTag}</main></body>
</html>`;
}

function isTrustedOrigin(origin: string, trustedOrigins: ReadonlyArray<string>): boolean {
  return trustedOrigins.some((allowed) =>
    allowed.endsWith("://") ? origin.startsWith(allowed) : origin === allowed,
  );
}

function applyAuthCorsHeaders(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  trustedOrigins: ReadonlyArray<string>,
): boolean {
  const origin = req.headers.origin;
  if (origin && isTrustedOrigin(origin, trustedOrigins)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "access-control-allow-headers",
      "authorization,content-type,dpop,x-requested-with,traceparent,b3",
    );
    res.setHeader("access-control-expose-headers", "set-auth-token,traceparent,www-authenticate");
    res.setHeader("vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

const ALLOWED_DESKTOP_AUTH_SCHEMES = new Set([
  "anywork",
  "anywork-dev",
  "anywork-preview",
  "t3code",
]);
const DESKTOP_AUTH_STATE_PATTERN = /^[A-Za-z0-9._~-]{16,256}$/u;
const DESKTOP_AUTH_CODE_TTL_MS = 60_000;
const DESKTOP_AUTH_CODE_MAX_PENDING = 1024;

const layerWebcrypto = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const layerHttpPlatform = Layer.succeed(HttpPlatform.HttpPlatform, {
  platform: "node",
  compression: {
    algorithms: new Set<HttpPlatform.CompressionAlgorithm>(),
    compressResponse: (response) => Effect.succeed(response),
  },
  fileResponse: Effect.fn("HttpPlatform.fileResponse")(function () {
    return Effect.die("Relay API does not serve filesystem responses");
  }),
  fileWebResponse: Effect.fn("HttpPlatform.fileWebResponse")(function () {
    return Effect.die("Relay API does not serve file responses");
  }),
});

async function main() {
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
  const host = process.env.HOST?.trim() || "0.0.0.0";
  const databaseUrl = requireEnv("DATABASE_URL");
  const relayPublicOrigin = (
    process.env.RELAY_PUBLIC_ORIGIN?.trim() || "https://api.connect.anywork.im"
  ).replace(/\/+$/u, "");
  const managedEndpointBaseDomain =
    process.env.MANAGED_ENDPOINT_BASE_DOMAIN?.trim() || "connect.anywork.im";
  const managedEndpointNamespace = process.env.MANAGED_ENDPOINT_NAMESPACE?.trim() || "prod";
  const betterAuthSecret = requireEnv("BETTER_AUTH_SECRET");
  const betterAuthUrl = (process.env.BETTER_AUTH_URL?.trim() || relayPublicOrigin).replace(
    /\/+$/u,
    "",
  );
  const trustedOrigins = parseCsvEnv("BETTER_AUTH_TRUSTED_ORIGINS", [
    "https://app.anywork.im",
    "https://nightly.app.anywork.im",
    "https://anywork.im",
    "t3code://",
    "anywork://",
    "anywork-dev://",
    "anywork-preview://",
  ]);
  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || "";
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
  const cloudMintPrivateKey = requireEnv("CLOUD_MINT_PRIVATE_KEY");
  const cloudMintPublicKey = requireEnv("CLOUD_MINT_PUBLIC_KEY");
  const controlPlaneInternalToken = requireEnv("CONTROL_PLANE_INTERNAL_TOKEN");
  const relayAccessWebhookSecret = requireEnv("RELAY_ACCESS_WEBHOOK_SECRET");
  const irohRelayUrls = parseCsvEnv("IROH_RELAY_URLS", ["https://relay-sg.connect.anywork.im"]);
  const irohRelayAuthToken = process.env.IROH_RELAY_AUTH_TOKEN?.trim() || null;
  const edgeGatewayPublicKeys = parseCsvEnv("EDGE_GATEWAY_PUBLIC_KEYS");
  const edgeGatewayInternalUrl = process.env.EDGE_GATEWAY_INTERNAL_URL?.trim() || undefined;
  const edgeGatewayHttpBase = (
    process.env.EDGE_GATEWAY_HTTP_URL?.trim() || "http://edge-gateway:8080"
  ).replace(/\/+$/u, "");

  const pgPool = new Pool({ connectionString: databaseUrl });
  if (process.env.AUTO_MIGRATE !== "false") {
    const applied = await runRelayMigrations(pgPool);
    if (applied.length > 0) {
      console.log(`[control-plane] applied migrations: ${applied.join(", ")}`);
    }
  }

  const betterAuth = BetterAuth.createAnyWorkBetterAuth({
    pool: pgPool,
    baseUrl: betterAuthUrl,
    secret: betterAuthSecret,
    trustedOrigins,
    ...(googleClientId && googleClientSecret
      ? { google: { clientId: googleClientId, clientSecret: googleClientSecret } }
      : {}),
    deviceVerificationUri: process.env.DEVICE_VERIFICATION_URI?.trim() || `${betterAuthUrl}/device`,
  });
  const betterAuthHandler = BetterAuth.createBetterAuthNodeHandler(betterAuth);

  const apnsEnabled = process.env.APNS_ENABLED === "true";
  const apnsCredentials = apnsEnabled
    ? {
        environment: (process.env.APNS_ENVIRONMENT === "sandbox" ? "sandbox" : "production") as
          | "sandbox"
          | "production",
        teamId: requireEnv("APNS_TEAM_ID"),
        keyId: requireEnv("APNS_KEY_ID"),
        bundleId: requireEnv("APNS_BUNDLE_ID"),
        privateKey: Redacted.make(requireEnv("APNS_PRIVATE_KEY")),
      }
    : null;
  const fcmServiceAccount = process.env.FCM_SERVICE_ACCOUNT?.trim();
  const apnsDeliveryJobSigningSecret = Redacted.make(
    process.env.APNS_DELIVERY_JOB_SIGNING_SECRET?.trim() ||
      NodeCrypto.randomBytes(32).toString("hex"),
  );

  const layerConfig = RelayConfiguration.layer({
    relayIssuer: relayPublicOrigin,
    apns: apnsCredentials,
    ...(fcmServiceAccount ? { fcmServiceAccount: Redacted.make(fcmServiceAccount) } : {}),
    apnsDeliveryJobSigningSecret,
    cloudMintPrivateKey: Redacted.make(cloudMintPrivateKey),
    cloudMintPublicKey,
    managedEndpointBaseDomain,
    managedEndpointNamespace,
    iroh: {
      relayUrls: irohRelayUrls,
      relayAuthToken: irohRelayAuthToken ? Redacted.make(irohRelayAuthToken) : null,
      edgeGatewayPublicKeys,
      edgeGatewayInternalUrl,
      controlPlaneInternalToken: Redacted.make(controlPlaneInternalToken),
      relayAccessWebhookSecret: Redacted.make(relayAccessWebhookSecret),
    },
  });

  const layerPg = PgClient.layer({ url: Redacted.make(databaseUrl) });
  const layerDb = Layer.effect(RelayDb.RelayDb, PgDrizzle.makeWithDefaults()).pipe(
    Layer.provide(layerPg),
  );

  // Bounded in-process async push dispatchers replacing Cloudflare Queues in standalone Node.js mode.
  const apnsDispatcher = createInlinePushDispatcher<SignedApnsDeliveryJob>({
    label: "apns",
    maxQueued: 2_048,
    maxConcurrency: 16,
    maxAttempts: 3,
    baseRetryDelayMs: 500,
    onError: (error, job, attempt) => {
      console.warn(
        `[control-plane] APNs delivery attempt ${attempt} failed for device ${job.payload.target.deviceId}:`,
        error,
      );
    },
  });
  const fcmDispatcher = createInlinePushDispatcher<FcmDeliveries.FcmDeliveryJob>({
    label: "fcm",
    maxQueued: 2_048,
    maxConcurrency: 16,
    maxAttempts: 3,
    baseRetryDelayMs: 500,
    onError: (error, job, attempt) => {
      console.warn(
        `[control-plane] FCM delivery attempt ${attempt} failed for device ${job.deviceId}:`,
        error,
      );
    },
  });

  const layerApnsQueueNode = ApnsDeliveryQueue.layer.pipe(
    Layer.provide(
      Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
        send: Effect.fn("ApnsDeliveryQueueSender.node.send")(function* (body) {
          if (!apnsEnabled) return;
          if (!apnsDispatcher.enqueue(body)) {
            yield* Effect.logWarning("APNs inline queue full; dropped job", {
              jobId: body.payload.jobId,
              deviceId: body.payload.target.deviceId,
            });
          }
        }),
      }),
    ),
  );
  const layerFcmQueueNode = Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
    send: Effect.fn("FcmDeliveryQueueSender.node.send")(function* (body) {
      if (!fcmServiceAccount) return;
      if (!fcmDispatcher.enqueue(body)) {
        yield* Effect.logWarning("FCM inline queue full; dropped job", {
          deviceId: body.deviceId,
        });
      }
    }),
  });

  const layerHookRateLimiter = Layer.succeed(HookForwarder.HookRateLimiter, {
    allowHook: Effect.fn("HookForwarder.HookRateLimiter.allowHook")(() => Effect.succeed(true)),
    allowEndpoint: Effect.fn("HookForwarder.HookRateLimiter.allowEndpoint")(() =>
      Effect.succeed(true),
    ),
  });

  const layerBaseInfra = Layer.mergeAll(
    RelayDb.RelayTransactions.layer.pipe(Layer.provideMerge(layerDb)),
    BetterAuth.makeBetterAuthBearerVerifierLayer(betterAuth),
    layerConfig,
    layerWebcrypto,
    FetchHttpClient.layer,
    NodeServices.layer,
  );

  const layerStores = Layer.mergeAll(
    AgentActivityRows.layer,
    Devices.layer,
    PostgresHookInbox.hookInboxLayer.pipe(Layer.provideMerge(PostgresHookInbox.queueLayer)),
    EnvironmentCredentials.layer,
    EnvironmentLinks.layer,
    ManagedEndpointAllocations.layer,
    LiveActivities.layer,
    DeliveryAttempts.layer,
    DpopProofs.layer,
    IrohRegistry.layer,
    RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer)),
    T3ChatAccounts.layer,
  ).pipe(Layer.provideMerge(layerBaseInfra));

  const layerPushClients = Layer.mergeAll(
    ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer)),
    layerApnsQueueNode,
    FcmClient.layer.pipe(
      Layer.provide(FcmAssertionSigner.layer),
      Layer.provide(Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle })),
    ),
    layerFcmQueueNode,
  ).pipe(Layer.provideMerge(layerStores));

  const layerPushServices = Layer.mergeAll(ApnsDeliveries.layer, FcmDeliveries.layer).pipe(
    Layer.provideMerge(layerPushClients),
  );

  const layerDomainServices = Layer.mergeAll(
    EnvironmentPublishSignatures.layer,
    HeldHooks.layer,
    IrohManagedEndpointProvider.layer,
    AgentActivityPublisher.layer,
  ).pipe(Layer.provideMerge(layerPushServices));

  const layerCoreServices = Layer.mergeAll(
    MobileRegistrations.layer,
    EnvironmentConnector.layer,
    EnvironmentLinker.layer,
  ).pipe(Layer.provideMerge(layerDomainServices));

  const layerMobileTelemetryNoop = Layer.succeed(MobileTelemetry.MobileTelemetry, {
    handle: Effect.fn("MobileTelemetry.node.handle")(() =>
      Effect.succeed(HttpServerResponse.empty({ status: 204 })),
    ),
  });

  const layerRelayRoutes = HttpApiBuilder.layer(RelayApi).pipe(
    Layer.provide(
      Layer.mergeAll(
        RelayHttpApi.layerHealthApi,
        RelayHttpApi.layerMetadataApi,
        RelayHttpApi.layerMobileApi,
        RelayHttpApi.layerClientApi,
        RelayHttpApi.layerTokenApi,
        RelayHttpApi.layerDpopClientApi,
        RelayHttpApi.layerServerApi,
        HookForwarder.layerApi.pipe(
          Layer.provide(HookForwarder.layer.pipe(Layer.provide(layerHookRateLimiter))),
        ),
        MobileTelemetry.layerApi.pipe(Layer.provide(layerMobileTelemetryNoop)),
      ),
    ),
    Layer.provide(RelayHttpApi.layerClientAuth),
    Layer.provide(RelayHttpApi.layerEnvironmentAuth),
    Layer.provide(RelayHttpApi.layerDpopClientAuth),
    Layer.provideMerge(layerCoreServices),
  );

  const webApp = HttpRouter.toWebHandler(
    Layer.mergeAll(layerRelayRoutes, RelayHttpApi.layerCors, RelayHttpApi.layerNotFoundRoute).pipe(
      Layer.provide(layerHttpPlatform),
      Layer.provide(Etag.layerWeak),
    ),
    { routerConfig: RelayHttpApi.RELAY_HTTP_ROUTER_CONFIG },
  );

  const serviceRuntime = ManagedRuntime.make(layerCoreServices);
  apnsDispatcher.setHandler(async (job) => {
    await serviceRuntime.runPromise(
      ApnsDeliveries.ApnsDeliveries.pipe(Effect.flatMap((svc) => svc.processSignedJob(job))),
    );
  });
  fcmDispatcher.setHandler(async (job) => {
    await serviceRuntime.runPromise(
      FcmDeliveries.FcmDeliveries.pipe(Effect.flatMap((svc) => svc.process(job))),
    );
  });

  // Background worker draining offline held webhooks via Edge Gateway every 15 seconds.
  const drainTimer = setInterval(() => {
    void serviceRuntime
      .runPromise(
        Effect.gen(function* () {
          const queue = yield* PostgresHookInbox.PostgresWebhookQueue;
          yield* queue.pruneExpired();
          yield* queue.drainDue({
            deliver: async (row) => {
              const targetUrl = `${edgeGatewayHttpBase}${row.pathWithToken.startsWith("/api/hooks/") ? `/v1/hooks/${row.endpointKey}${row.pathWithToken.slice("/api/hooks".length)}` : row.pathWithToken}`;
              const resp = await fetch(targetUrl, {
                method: row.method,
                headers: {
                  ...row.headers,
                  "x-anywork-internal-token": controlPlaneInternalToken,
                  "x-t3-relay-delivery-id": row.deliveryId,
                },
                ...(row.method !== "GET" ? { body: Buffer.from(row.body) } : {}),
                redirect: "manual",
                signal: AbortSignal.timeout(15_000),
              });
              if (resp.status === 429 || resp.status === 409) return "busy";
              if (resp.status === 502 || resp.status === 503 || resp.status === 504)
                return "offline";
              return "delivered";
            },
          });
        }),
      )
      .catch((error) => {
        console.warn("[control-plane] webhook drain tick failed:", error);
      });
  }, 15_000);
  drainTimer.unref();

  // Short-lived single-use codes for Electron system-browser OAuth (e.g. Google sign-in)
  // so session bearer tokens never appear in OS protocol handler URLs or process argv.
  const desktopAuthCodes = new Map<
    string,
    { readonly token: string; readonly state: string; readonly expiresAt: number }
  >();
  const pruneExpiredDesktopCodes = () => {
    const now = Date.now();
    for (const [code, entry] of desktopAuthCodes) {
      if (entry.expiresAt <= now) desktopAuthCodes.delete(code);
    }
  };

  const server = NodeHttp.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", relayPublicOrigin);
      const pathname = reqUrl.pathname;
      const googleEnabled = Boolean(googleClientId && googleClientSecret);

      // 0. Built-in RFC 8628 headless CLI device authorization pages (/device*).
      // Zero inline JavaScript: pure server-rendered HTML forms guarded by same-origin + double-submit CSRF cookie.
      if (req.method === "GET" && pathname === "/device") {
        const statusParam = reqUrl.searchParams.get("status");
        if (statusParam === "approved" || statusParam === "denied") {
          writeHtml(res, 200, renderDevicePage({ mode: "completed", status: statusParam }), {
            csp: DEVICE_PAGE_CSP,
          });
          return;
        }
        const userCode = sanitizeDeviceUserCode(
          reqUrl.searchParams.get("user_code") ?? reqUrl.searchParams.get("code"),
        );
        const rawError = (reqUrl.searchParams.get("error") ?? "").trim();
        const error = isDevicePageErrorCode(rawError) ? rawError : undefined;
        const existingCsrf = readCookieValue(
          req.headers.cookie,
          deviceCsrfCookieName(betterAuthUrl),
        );
        const csrfToken =
          existingCsrf && existingCsrf.length >= 16
            ? existingCsrf
            : NodeCrypto.randomBytes(24).toString("base64url");
        const setCookies =
          existingCsrf === csrfToken ? [] : [formatDeviceCsrfSetCookie(betterAuthUrl, csrfToken)];
        const sessionHeaders = new Headers();
        if (typeof req.headers.cookie === "string") {
          sessionHeaders.set("cookie", req.headers.cookie);
        }
        const session = await betterAuth.api.getSession({ headers: sessionHeaders });
        if (session?.user?.id) {
          const accountLabel =
            session.user.email?.trim() || session.user.name?.trim() || session.user.id;
          writeHtml(
            res,
            200,
            renderDevicePage({
              mode: "review",
              userCode,
              csrfToken,
              accountLabel,
              ...(error ? { error } : {}),
            }),
            { csp: DEVICE_PAGE_CSP, setCookies },
          );
          return;
        }
        writeHtml(
          res,
          200,
          renderDevicePage({
            mode: "sign_in",
            userCode,
            csrfToken,
            googleEnabled,
            ...(error ? { error } : {}),
          }),
          { csp: DEVICE_PAGE_CSP, setCookies },
        );
        return;
      }

      if (req.method === "GET" && pathname === "/device/oauth-start") {
        const userCode = sanitizeDeviceUserCode(
          reqUrl.searchParams.get("user_code") ?? reqUrl.searchParams.get("code"),
        );
        if (!googleEnabled) {
          writeRedirect(res, 303, buildDevicePagePath({ userCode, error: "oauth_unavailable" }));
          return;
        }
        const startReq = new Request(`${betterAuthUrl}/api/auth/sign-in/social`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: betterAuthUrl,
          },
          body: JSON.stringify({
            provider: "google",
            callbackURL: `${betterAuthUrl}${buildDevicePagePath({ userCode })}`,
            errorCallbackURL: `${betterAuthUrl}${buildDevicePagePath({ userCode, error: "oauth_failed" })}`,
            disableRedirect: true,
          }),
        });
        const startRes = await betterAuth.handler(startReq);
        const startPayload = (await startRes.json().catch(() => null)) as {
          readonly url?: unknown;
        } | null;
        if (!startRes.ok || typeof startPayload?.url !== "string" || !startPayload.url) {
          writeRedirect(res, 303, buildDevicePagePath({ userCode, error: "oauth_failed" }));
          return;
        }
        writeRedirect(res, 302, startPayload.url, startRes.headers.getSetCookie());
        return;
      }

      if (
        req.method === "POST" &&
        (pathname === "/device/sign-in" ||
          pathname === "/device/sign-out" ||
          pathname === "/device/decision")
      ) {
        const form = await readFormBody(req, 8_192);
        const userCode = sanitizeDeviceUserCode(form.get("user_code"));
        const csrf = form.get("csrf") ?? "";
        const sameOrigin = isSameOriginDevicePost({
          origin: typeof req.headers.origin === "string" ? req.headers.origin : undefined,
          secFetchSite:
            typeof req.headers["sec-fetch-site"] === "string"
              ? req.headers["sec-fetch-site"]
              : undefined,
          expectedOrigin: betterAuthUrl,
        });
        const csrfOk = verifyDeviceCsrfToken(req.headers.cookie, csrf, betterAuthUrl);
        if (!sameOrigin || !csrfOk) {
          console.warn("[device] rejected POST", {
            pathname,
            sameOrigin,
            csrfOk,
            hasCookie: Boolean(req.headers.cookie),
            origin: typeof req.headers.origin === "string" ? req.headers.origin : null,
            secFetchSite:
              typeof req.headers["sec-fetch-site"] === "string"
                ? req.headers["sec-fetch-site"]
                : null,
          });
          // Preserve an existing CSRF cookie so cross-site POSTs cannot invalidate another tab;
          // redirect 303 (PRG) so signed-in users stay in review mode and can retry cleanly.
          const existingCsrf = readCookieValue(
            req.headers.cookie,
            deviceCsrfCookieName(betterAuthUrl),
          );
          const setCookies =
            existingCsrf && existingCsrf.length >= 16
              ? undefined
              : [
                  formatDeviceCsrfSetCookie(
                    betterAuthUrl,
                    NodeCrypto.randomBytes(24).toString("base64url"),
                  ),
                ];
          writeRedirect(
            res,
            303,
            buildDevicePagePath({ userCode, error: "invalid_request" }),
            setCookies,
          );
          return;
        }

        if (pathname === "/device/sign-in") {
          const email = (form.get("email") ?? "").trim();
          const password = form.get("password") ?? "";
          if (!email || !password) {
            writeRedirect(
              res,
              303,
              buildDevicePagePath({ userCode, error: "missing_credentials" }),
            );
            return;
          }
          const signInRes = await betterAuth.handler(
            new Request(`${betterAuthUrl}/api/auth/sign-in/email`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: betterAuthUrl,
              },
              body: JSON.stringify({ email, password }),
            }),
          );
          if (!signInRes.ok) {
            writeRedirect(
              res,
              303,
              buildDevicePagePath({ userCode, error: "invalid_credentials" }),
            );
            return;
          }
          writeRedirect(
            res,
            303,
            buildDevicePagePath({ userCode }),
            signInRes.headers.getSetCookie(),
          );
          return;
        }

        if (pathname === "/device/sign-out") {
          const signOutHeaders: Record<string, string> = {
            "content-type": "application/json",
            origin: betterAuthUrl,
          };
          if (typeof req.headers.cookie === "string") {
            signOutHeaders.cookie = req.headers.cookie;
          }
          const signOutRes = await betterAuth.handler(
            new Request(`${betterAuthUrl}/api/auth/sign-out`, {
              method: "POST",
              headers: signOutHeaders,
              body: "{}",
            }),
          );
          writeRedirect(
            res,
            303,
            buildDevicePagePath({ userCode }),
            signOutRes.headers.getSetCookie(),
          );
          return;
        }

        // POST /device/decision
        const action = form.get("action");
        if (action !== "approve" && action !== "deny") {
          writeRedirect(res, 303, buildDevicePagePath({ userCode, error: "invalid_request" }));
          return;
        }
        if (!userCode) {
          writeRedirect(res, 303, buildDevicePagePath({ error: "missing_code" }));
          return;
        }
        const authCookie = typeof req.headers.cookie === "string" ? req.headers.cookie : "";
        const session = await betterAuth.api.getSession({
          headers: authCookie ? new Headers({ cookie: authCookie }) : new Headers(),
        });
        if (!session?.user?.id) {
          writeRedirect(res, 303, buildDevicePagePath({ userCode, error: "session_expired" }));
          return;
        }
        // Better Auth 1.7 requires claiming the pending deviceCode record via GET /api/auth/device before approve/deny.
        const verifyRes = await betterAuth.handler(
          new Request(
            `${betterAuthUrl}/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
            {
              method: "GET",
              headers: {
                cookie: authCookie,
                origin: betterAuthUrl,
              },
            },
          ),
        );
        if (!verifyRes.ok) {
          const verifyErr = (await verifyRes.json().catch(() => null)) as {
            readonly error?: unknown;
          } | null;
          const mapped: DevicePageErrorCode =
            verifyErr?.error === "expired_token" ? "expired_code" : "invalid_code";
          writeRedirect(res, 303, buildDevicePagePath({ userCode, error: mapped }));
          return;
        }
        const decisionRes = await betterAuth.handler(
          new Request(`${betterAuthUrl}/api/auth/device/${action}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: authCookie,
              origin: betterAuthUrl,
            },
            body: JSON.stringify({ userCode }),
          }),
        );
        if (!decisionRes.ok) {
          const errPayload = (await decisionRes.json().catch(() => null)) as {
            readonly error?: unknown;
            readonly error_description?: unknown;
          } | null;
          const desc =
            typeof errPayload?.error_description === "string"
              ? errPayload.error_description.toLowerCase()
              : "";
          let mapped: DevicePageErrorCode = "decision_failed";
          if (decisionRes.status === 401) {
            mapped = "session_expired";
          } else if (decisionRes.status === 403 || errPayload?.error === "access_denied") {
            mapped = "not_authorized";
          } else if (errPayload?.error === "expired_token") {
            mapped = "expired_code";
          } else if (
            errPayload?.error === "device_code_already_processed" ||
            desc.includes("already")
          ) {
            mapped = "already_processed";
          }
          writeRedirect(res, 303, buildDevicePagePath({ userCode, error: mapped }));
          return;
        }
        writeRedirect(
          res,
          303,
          buildDevicePagePath({ status: action === "approve" ? "approved" : "denied" }),
        );
        return;
      }

      // 1a. External-browser OAuth entrypoint for Desktop & Mobile: runs in the browser's own
      // cookie jar so Better Auth's signed HttpOnly `state` cookie matches on OAuth callback.
      if (req.method === "GET" && pathname === "/api/auth/desktop-start") {
        const provider = (reqUrl.searchParams.get("provider") ?? "google").trim().toLowerCase();
        const scheme = (reqUrl.searchParams.get("scheme") ?? "").trim().toLowerCase();
        const state = (reqUrl.searchParams.get("state") ?? "").trim();
        const mode = reqUrl.searchParams.get("mode") === "redirect" ? "redirect" : "page";
        if (
          provider !== "google" ||
          !ALLOWED_DESKTOP_AUTH_SCHEMES.has(scheme) ||
          !DESKTOP_AUTH_STATE_PATTERN.test(state)
        ) {
          writeHtml(
            res,
            400,
            renderDesktopAuthPage({
              title: "Invalid sign-in request",
              body: "Please return to AnyWork and start signing in again.",
            }),
          );
          return;
        }
        if (!googleClientId || !googleClientSecret) {
          writeHtml(
            res,
            400,
            renderDesktopAuthPage({
              title: "Google sign-in unavailable",
              body: "Google OAuth is not configured on this AnyWork Connect server.",
            }),
          );
          return;
        }
        const callbackParams = new URLSearchParams({ scheme, state });
        if (mode === "redirect") callbackParams.set("mode", "redirect");
        const startReq = new Request(`${betterAuthUrl}/api/auth/sign-in/social`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: betterAuthUrl,
          },
          body: JSON.stringify({
            provider,
            callbackURL: `${betterAuthUrl}/api/auth/desktop-complete?${callbackParams.toString()}`,
            errorCallbackURL: `${betterAuthUrl}/api/auth/desktop-error`,
            disableRedirect: true,
          }),
        });
        const startRes = await betterAuth.handler(startReq);
        const startPayload = (await startRes.json().catch(() => null)) as {
          readonly url?: unknown;
          readonly message?: unknown;
        } | null;
        if (!startRes.ok || typeof startPayload?.url !== "string" || !startPayload.url) {
          writeHtml(
            res,
            502,
            renderDesktopAuthPage({
              title: "Could not start Google sign-in",
              body:
                typeof startPayload?.message === "string" && startPayload.message.trim()
                  ? startPayload.message.trim()
                  : "Please return to AnyWork and try again.",
            }),
          );
          return;
        }
        const cookies = startRes.headers.getSetCookie();
        if (cookies.length > 0) {
          res.setHeader("set-cookie", cookies);
        }
        res.writeHead(302, {
          location: startPayload.url,
          "cache-control": "no-store",
        });
        res.end();
        return;
      }

      // 1b. External-browser OAuth error landing page (avoids raw 404 when cancelled or expired).
      if (req.method === "GET" && pathname === "/api/auth/desktop-error") {
        const errorCode = (reqUrl.searchParams.get("error") ?? "").trim().slice(0, 128);
        const message =
          errorCode === "access_denied"
            ? "Sign-in was cancelled. You can close this tab and return to AnyWork."
            : errorCode
              ? `Sign-in failed (${errorCode}). Please close this tab and try again from AnyWork.`
              : "Sign-in could not be completed. Please close this tab and try again from AnyWork.";
        writeHtml(
          res,
          400,
          renderDesktopAuthPage({
            title: "Sign-in not completed",
            body: message,
          }),
        );
        return;
      }

      // 1c. Desktop/Mobile external-browser OAuth completion -> mint one-time code & return to custom scheme.
      if (req.method === "GET" && pathname === "/api/auth/desktop-complete") {
        const scheme = (reqUrl.searchParams.get("scheme") ?? "").trim().toLowerCase();
        const state = (reqUrl.searchParams.get("state") ?? "").trim();
        const mode = reqUrl.searchParams.get("mode") === "redirect" ? "redirect" : "page";
        if (!ALLOWED_DESKTOP_AUTH_SCHEMES.has(scheme) || !DESKTOP_AUTH_STATE_PATTERN.test(state)) {
          writeJson(res, 400, { error: "invalid_desktop_callback_request" });
          return;
        }
        const sessionHeaders = new Headers();
        if (typeof req.headers.cookie === "string")
          sessionHeaders.set("cookie", req.headers.cookie);
        if (typeof req.headers.authorization === "string") {
          sessionHeaders.set("authorization", req.headers.authorization);
        }
        const session = await betterAuth.api.getSession({ headers: sessionHeaders });
        const token = session?.session?.token;
        if (!token) {
          if (mode === "redirect") {
            writeJson(res, 401, { error: "not_signed_in" });
          } else {
            writeHtml(
              res,
              401,
              renderDesktopAuthPage({
                title: "Session not found",
                body: "Your sign-in session was not found. Please return to AnyWork and try again.",
              }),
            );
          }
          return;
        }
        pruneExpiredDesktopCodes();
        if (desktopAuthCodes.size >= DESKTOP_AUTH_CODE_MAX_PENDING) {
          const oldest = desktopAuthCodes.keys().next().value;
          if (oldest) desktopAuthCodes.delete(oldest);
        }
        const code = NodeCrypto.randomBytes(32).toString("base64url");
        desktopAuthCodes.set(code, {
          token,
          state,
          expiresAt: Date.now() + DESKTOP_AUTH_CODE_TTL_MS,
        });
        const redirectTarget = `${scheme}://app/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
        if (mode === "redirect") {
          res.writeHead(302, { location: redirectTarget, "cache-control": "no-store" });
          res.end();
          return;
        }
        writeHtml(
          res,
          200,
          renderDesktopAuthPage({
            title: "Signed in to AnyWork",
            body: "Returning you to AnyWork. You can close this tab once the app opens.",
            actionHref: redirectTarget,
            actionLabel: "Open AnyWork",
            autoRedirectHref: redirectTarget,
          }),
        );
        return;
      }

      // 1d. Desktop/Mobile one-time code exchange -> returns opaque Better Auth session bearer token.
      if (pathname === "/api/auth/desktop-exchange") {
        if (applyAuthCorsHeaders(req, res, trustedOrigins)) return;
        if (req.method !== "POST") {
          writeJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        pruneExpiredDesktopCodes();
        const body = (await readJsonBody(req, 8_192)) as Record<string, unknown>;
        const code = typeof body.code === "string" ? body.code.trim() : "";
        const state = typeof body.state === "string" ? body.state.trim() : "";
        const entry = desktopAuthCodes.get(code);
        desktopAuthCodes.delete(code);
        const stateMatches =
          entry !== undefined &&
          entry.expiresAt > Date.now() &&
          Buffer.byteLength(entry.state, "utf8") === Buffer.byteLength(state, "utf8") &&
          NodeCrypto.timingSafeEqual(Buffer.from(entry.state, "utf8"), Buffer.from(state, "utf8"));
        if (!stateMatches) {
          writeJson(res, 401, { error: "invalid_or_expired_code" });
          return;
        }
        writeJson(res, 200, { token: entry.token });
        return;
      }

      // 1. Better Auth endpoints (/api/auth/*)
      if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) {
        if (applyAuthCorsHeaders(req, res, trustedOrigins)) return;
        await betterAuthHandler(req, res);
        return;
      }

      // 2. Public auth capability descriptor (tells clients Google OAuth & relay map without secrets)
      if (req.method === "GET" && pathname === "/.well-known/anywork-connect") {
        if (applyAuthCorsHeaders(req, res, trustedOrigins)) return;
        writeJson(res, 200, {
          relayUrl: relayPublicOrigin,
          authBaseUrl: `${betterAuthUrl}/api/auth`,
          providerKind: "iroh",
          managedEndpointBaseDomain,
          irohRelayUrls,
          providers: {
            emailPassword: true,
            google: Boolean(googleClientId && googleClientSecret),
            deviceAuthorization: true,
          },
        });
        return;
      }

      // 3. iroh-relay 1.6 `[access.http]` admission control webhook
      // Contract: POST with `X-Iroh-Endpoint-Id` (and deprecated `X-Iroh-NodeId`); allows iff HTTP 200 and body === "true".
      if (pathname === "/v1/relay/access" && (req.method === "POST" || req.method === "GET")) {
        if (!constantTimeBearerEquals(req.headers.authorization, relayAccessWebhookSecret)) {
          res.writeHead(401, {
            "content-type": "text/plain; charset=utf-8",
            "content-length": "5",
            "cache-control": "no-store",
          });
          res.end("false");
          return;
        }
        const parsedBody =
          req.method === "POST"
            ? ((await readJsonBody(req, 16_384)) as Record<string, unknown>)
            : null;
        const endpointId = IrohRegistry.extractRelayAccessEndpointId({
          headers: req.headers,
          searchParams: reqUrl.searchParams,
          body: parsedBody,
        });
        const allowed = await serviceRuntime.runPromise(
          IrohRegistry.IrohRegistry.pipe(Effect.flatMap((reg) => reg.checkRelayAccess(endpointId))),
        );
        const text = allowed ? "true" : "false";
        res.writeHead(allowed ? 200 : 403, {
          "content-type": "text/plain; charset=utf-8",
          "content-length": String(text.length),
          "cache-control": "no-store",
        });
        res.end(text);
        return;
      }

      // 4. Internal Edge Gateway route resolution (blocked at Caddy from external callers)
      if (req.method === "GET" && pathname.startsWith("/v1/internal/gateway-routes/")) {
        if (!constantTimeBearerEquals(req.headers.authorization, controlPlaneInternalToken)) {
          writeJson(res, 401, { error: "unauthorized" });
          return;
        }
        const endpointKey = pathname.slice("/v1/internal/gateway-routes/".length);
        const route = await serviceRuntime.runPromise(
          IrohRegistry.IrohRegistry.pipe(
            Effect.flatMap((reg) => reg.resolveGatewayRoute(endpointKey)),
          ),
        );
        if (!route) {
          writeJson(res, 404, { error: "route_not_found" });
          return;
        }
        writeJson(res, 200, route);
        return;
      }

      // 5. Internal Edge Gateway offline webhook hold (<= 1 MiB decoded body)
      if (req.method === "POST" && pathname === "/v1/internal/webhooks/hold") {
        if (!constantTimeBearerEquals(req.headers.authorization, controlPlaneInternalToken)) {
          writeJson(res, 401, { error: "unauthorized" });
          return;
        }
        const body = (await readJsonBody(
          req,
          2 * 1024 * 1024,
        )) as PostgresHookInbox.HoldRawWebhookInput;
        const result = await serviceRuntime.runPromise(
          PostgresHookInbox.PostgresWebhookQueue.pipe(Effect.flatMap((q) => q.holdRaw(body))),
        );
        if (result === "too_large") {
          writeJson(res, 413, { error: "payload_too_large" });
          return;
        }
        if (result === "full") {
          writeJson(res, 429, { error: "inbox_full" });
          return;
        }
        writeJson(res, 202, { held: true, deliveryId: body.deliveryId });
        return;
      }

      // 6. Effect RelayApi routes (/health, /.well-known/*, /v1/*, /v2/*)
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else if (typeof value === "string") {
          headers.set(key, value);
        }
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const bodyChunks: Array<Buffer> = [];
      if (hasBody) {
        for await (const chunk of req) {
          bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
      }
      const webRequest = new Request(reqUrl.toString(), {
        method: req.method ?? "GET",
        headers,
        ...(hasBody ? { body: Buffer.concat(bodyChunks) } : {}),
      });
      const webResponse = await webApp.handler(webRequest);
      res.statusCode = webResponse.status;
      webResponse.headers.forEach((val, key) => {
        res.setHeader(key, val);
      });
      const responseBuf = Buffer.from(await webResponse.arrayBuffer());
      res.end(responseBuf);
    } catch (error) {
      const status =
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        typeof error.statusCode === "number"
          ? error.statusCode
          : 500;
      console.error("[control-plane] request error:", error);
      if (!res.headersSent) {
        writeJson(res, status, { error: status === 413 ? "payload_too_large" : "internal_error" });
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  console.log(
    JSON.stringify({
      event: "ready",
      service: "anywork-control-plane",
      listen: `${host}:${port}`,
      origin: relayPublicOrigin,
      baseDomain: managedEndpointBaseDomain,
      irohRelayUrls,
      googleOAuthEnabled: Boolean(googleClientId && googleClientSecret),
    }),
  );

  const shutdown = async () => {
    clearInterval(drainTimer);
    apnsDispatcher.close();
    fcmDispatcher.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.all([apnsDispatcher.drain(), fcmDispatcher.drain()]);
    await webApp.dispose();
    await serviceRuntime.dispose();
    await pgPool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main().catch((error) => {
  console.error("[control-plane] fatal startup error:", error);
  process.exit(1);
});
