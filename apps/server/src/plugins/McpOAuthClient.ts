// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous PKCE S256 digest & state generation.
import * as NodeCrypto from "node:crypto";
import {
  type McpConnectorId,
  type McpConnectorOAuthConfig,
  type McpConnectorOAuthStartResult,
  type McpConnectorOAuthStateView,
  PluginError,
} from "@t3tools/contracts";
import { isRecordObject } from "@t3tools/shared/mcpHub";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServer from "effect/http/HttpServer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { parseWwwAuthenticateHeader } from "./McpUpstreamClient.ts";

export const MCP_CONNECTOR_OAUTH_CALLBACK_PATH = "/oauth/mcp-connector/callback";
const PENDING_FLOW_TTL_MS = 10 * 60 * 1000;
const REFRESH_SKEW_MS = 60 * 1000;
const HTTP_TIMEOUT = Duration.seconds(20);

const StoredOAuthTokens = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.optional(Schema.String),
  tokenType: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.String),
  scopes: Schema.Array(Schema.String),
  authorizationServer: Schema.optional(Schema.String),
  tokenEndpoint: Schema.optional(Schema.String),
  clientId: Schema.optional(Schema.String),
  clientSecret: Schema.optional(Schema.String),
});
type StoredOAuthTokens = typeof StoredOAuthTokens.Type;

const StoredOAuthDcrClient = Schema.Struct({
  authorizationServer: Schema.String,
  redirectUri: Schema.String,
  clientId: Schema.String,
  clientSecret: Schema.optional(Schema.String),
});
type StoredOAuthDcrClient = typeof StoredOAuthDcrClient.Type;

const decodeStoredTokens = Schema.decodeUnknownOption(Schema.fromJsonString(StoredOAuthTokens));
const encodeStoredTokens = Schema.encodeSync(Schema.fromJsonString(StoredOAuthTokens));
const decodeStoredDcrClient = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredOAuthDcrClient),
);
const encodeStoredDcrClient = Schema.encodeSync(Schema.fromJsonString(StoredOAuthDcrClient));
const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface DiscoveredAuthServer {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  readonly scopesSupported?: ReadonlyArray<string>;
}

interface PendingOAuthFlow {
  readonly connectorId: McpConnectorId;
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly tokenEndpoint: string;
  readonly authorizationServer: string;
  readonly resourceUrl: string;
  readonly scopes: ReadonlyArray<string>;
  readonly createdAtMs: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function oauthSecretName(connectorId: string): string {
  return `mcp-connector-oauth-${Buffer.from(connectorId, "utf8").toString("base64url")}`;
}

function oauthDcrSecretName(connectorId: string): string {
  return `mcp-connector-oauth-dcr-${Buffer.from(connectorId, "utf8").toString("base64url")}`;
}

function generatePkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = NodeCrypto.randomBytes(32).toString("base64url");
  const challenge = NodeCrypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function parseUrlOption(raw: string): Option.Option<URL> {
  try {
    return Option.some(new URL(raw));
  } catch {
    return Option.none();
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderMcpConnectorOAuthHtml(input: {
  readonly ok: boolean;
  readonly title: string;
  readonly detail: string;
}): string {
  const accent = input.ok ? "#16a34a" : "#dc2626";
  const badge = input.ok ? "Connected" : "Authorization Failed";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(input.title)} - AnyWork</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; display: grid; place-items: center; min-height: 100vh; background: canvas; color: canvastext; }
    main { max-width: 440px; padding: 28px; border-radius: 16px; border: 1px solid color-mix(in srgb, canvastext 14%, transparent); box-shadow: 0 8px 30px color-mix(in srgb, canvastext 8%, transparent); }
    .badge { display: inline-block; font-size: 12px; font-weight: 600; color: ${accent}; margin-bottom: 10px; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; font-size: 14px; line-height: 1.5; opacity: 0.8; }
  </style>
</head>
<body>
  <main>
    <div class="badge">${escapeHtml(badge)}</div>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.detail)}</p>
  </main>
</body>
</html>`;
}

export class McpOAuthClient extends Context.Service<
  McpOAuthClient,
  {
    readonly getState: (
      connectorId: McpConnectorId,
    ) => Effect.Effect<McpConnectorOAuthStateView | undefined>;
    readonly getAccessToken: (
      connectorId: McpConnectorId,
    ) => Effect.Effect<Option.Option<string>, PluginError>;
    readonly startFlow: (input: {
      readonly connectorId: McpConnectorId;
      readonly connectorName: string;
      readonly resourceUrl: string;
      readonly oauth?: McpConnectorOAuthConfig;
      readonly callbackOrigin?: string;
    }) => Effect.Effect<McpConnectorOAuthStartResult, PluginError>;
    readonly completeCallback: (input: {
      readonly state: string;
      readonly code?: string;
      readonly error?: string;
      readonly errorDescription?: string;
      readonly expectedConnectorId?: McpConnectorId;
    }) => Effect.Effect<{ readonly connectorId: McpConnectorId }, PluginError>;
    readonly completeFromCallbackUrl: (
      connectorId: McpConnectorId,
      callbackUrl: string,
    ) => Effect.Effect<void, PluginError>;
    readonly disconnect: (connectorId: McpConnectorId) => Effect.Effect<void, PluginError>;
    readonly registerCompletionListener: (
      listener: (connectorId: McpConnectorId) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
  }
>()("t3/plugins/McpOAuthClient") {}

export const make = Effect.gen(function* () {
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const httpClient = yield* HttpClient.HttpClient;
  const httpServerOption = yield* Effect.serviceOption(HttpServer.HttpServer);
  const pendingFlows = yield* Ref.make<ReadonlyMap<string, PendingOAuthFlow>>(new Map());
  const refreshSemaphores = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map());
  const completionListeners = yield* Ref.make<
    ReadonlyArray<(connectorId: McpConnectorId) => Effect.Effect<void>>
  >([]);

  const getSemaphore = Effect.fn("McpOAuthClient.getSemaphore")(function* (connectorId: string) {
    const current = (yield* Ref.get(refreshSemaphores)).get(connectorId);
    if (current) return current;
    const created = yield* Semaphore.make(1);
    yield* Ref.update(refreshSemaphores, (map) => new Map(map).set(connectorId, created));
    return created;
  });

  const executeJson = Effect.fn("McpOAuthClient.executeJson")(function* (
    request: HttpClientRequest.HttpClientRequest,
    urlForError: string,
  ): Effect.fn.Return<
    {
      readonly status: number;
      readonly json: unknown;
      readonly headers: Readonly<Record<string, string>>;
    },
    PluginError
  > {
    const work = Effect.gen(function* () {
      const response = yield* httpClient.execute(request).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "oauth_error",
              message: `OAuth network request to ${urlForError} failed.`,
              cause,
            }),
        ),
      );
      const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      const json = Option.getOrUndefined(decodeUnknownJsonOption(text));
      return {
        status: response.status,
        json: json ?? null,
        headers: response.headers as Readonly<Record<string, string>>,
      };
    });
    return yield* work.pipe(
      Effect.timeoutOrElse({
        duration: HTTP_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new PluginError({
              code: "oauth_error",
              message: `OAuth request to ${urlForError} timed out.`,
            }),
          ),
      }),
    );
  });

  const readStoredTokens = (connectorId: string): Effect.Effect<Option.Option<StoredOAuthTokens>> =>
    secretStore.get(oauthSecretName(connectorId)).pipe(
      Effect.map(Option.flatMap((bytes) => decodeStoredTokens(textDecoder.decode(bytes)))),
      Effect.orElseSucceed(() => Option.none()),
    );

  const writeStoredTokens = (
    connectorId: string,
    tokens: StoredOAuthTokens,
  ): Effect.Effect<void, PluginError> =>
    secretStore
      .set(oauthSecretName(connectorId), textEncoder.encode(encodeStoredTokens(tokens)))
      .pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "oauth_error",
              message: `Could not persist OAuth tokens for connector '${connectorId}'.`,
              cause,
            }),
        ),
      );

  const discoverAuthServerMetadata = Effect.fn("McpOAuthClient.discoverAuthServerMetadata")(
    function* (issuerUrl: string): Effect.fn.Return<DiscoveredAuthServer, PluginError> {
      const parsedOpt = parseUrlOption(issuerUrl);
      if (Option.isNone(parsedOpt)) {
        return yield* new PluginError({
          code: "oauth_error",
          message: `Invalid OAuth authorization server URL: '${issuerUrl}'.`,
        });
      }
      const parsed = parsedOpt.value;
      const normalizedPath = parsed.pathname.replace(/\/+$/, "");
      const candidates = [
        `${parsed.origin}/.well-known/oauth-authorization-server${normalizedPath}`,
        `${parsed.origin}/.well-known/oauth-authorization-server`,
        `${parsed.origin}/.well-known/openid-configuration${normalizedPath}`,
        `${parsed.origin}/.well-known/openid-configuration`,
      ];
      for (const candidate of candidates) {
        const res = yield* executeJson(
          HttpClientRequest.get(candidate).pipe(
            HttpClientRequest.setHeader("accept", "application/json"),
          ),
          candidate,
        ).pipe(Effect.orElseSucceed(() => null));
        if (
          res !== null &&
          res.status >= 200 &&
          res.status < 300 &&
          isRecordObject(res.json) &&
          typeof res.json.authorization_endpoint === "string" &&
          typeof res.json.token_endpoint === "string"
        ) {
          return {
            issuer:
              typeof res.json.issuer === "string"
                ? res.json.issuer
                : parsed.origin + normalizedPath,
            authorizationEndpoint: res.json.authorization_endpoint,
            tokenEndpoint: res.json.token_endpoint,
            ...(typeof res.json.registration_endpoint === "string"
              ? { registrationEndpoint: res.json.registration_endpoint }
              : {}),
            ...(Array.isArray(res.json.scopes_supported)
              ? {
                  scopesSupported: res.json.scopes_supported.filter(
                    (s): s is string => typeof s === "string",
                  ),
                }
              : {}),
          };
        }
      }
      return yield* new PluginError({
        code: "oauth_error",
        message: `Could not discover OAuth 2.1 authorization metadata for '${issuerUrl}'.`,
      });
    },
  );

  const discoverProtectedResource = Effect.fn("McpOAuthClient.discoverProtectedResource")(
    function* (
      resourceUrl: string,
      explicitAuthServer?: string,
    ): Effect.fn.Return<
      {
        readonly authServer: DiscoveredAuthServer;
        readonly defaultScopes: ReadonlyArray<string>;
      },
      PluginError
    > {
      if (explicitAuthServer) {
        const authServer = yield* discoverAuthServerMetadata(explicitAuthServer);
        return { authServer, defaultScopes: [] };
      }

      const parsedOpt = parseUrlOption(resourceUrl);
      if (Option.isNone(parsedOpt)) {
        return yield* new PluginError({
          code: "oauth_error",
          message: `Invalid MCP server URL: '${resourceUrl}'.`,
        });
      }
      const parsedResource = parsedOpt.value;

      let metadataHintUrl: string | undefined;
      let challengeScopes: ReadonlyArray<string> = [];
      const probeBody = encodeUnknownJson({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "t3-work-mcp-hub", version: "1.0.0" },
        },
      });
      const probe = yield* executeJson(
        HttpClientRequest.post(resourceUrl).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          }),
          HttpClientRequest.setBody(HttpBody.text(probeBody, "application/json")),
        ),
        resourceUrl,
      ).pipe(Effect.orElseSucceed(() => null));
      if (probe !== null && (probe.status === 401 || probe.status === 403)) {
        const challenge = parseWwwAuthenticateHeader(probe.headers["www-authenticate"] ?? null);
        metadataHintUrl = challenge.resourceMetadataUrl;
        if (challenge.scope) {
          challengeScopes = challenge.scope.split(/\s+/).filter(Boolean);
        }
      }

      const resourcePath = parsedResource.pathname.replace(/\/+$/, "");
      const prmCandidates = [
        ...(metadataHintUrl ? [metadataHintUrl] : []),
        `${parsedResource.origin}/.well-known/oauth-protected-resource${resourcePath}`,
        `${parsedResource.origin}/.well-known/oauth-protected-resource`,
      ];

      let authorizationServerUrl: string | undefined;
      let prmScopes: ReadonlyArray<string> = [];
      for (const candidate of prmCandidates) {
        const res = yield* executeJson(
          HttpClientRequest.get(candidate).pipe(
            HttpClientRequest.setHeader("accept", "application/json"),
          ),
          candidate,
        ).pipe(Effect.orElseSucceed(() => null));
        if (res !== null && res.status >= 200 && res.status < 300 && isRecordObject(res.json)) {
          if (
            Array.isArray(res.json.authorization_servers) &&
            typeof res.json.authorization_servers[0] === "string"
          ) {
            authorizationServerUrl = res.json.authorization_servers[0];
          }
          if (Array.isArray(res.json.scopes_supported)) {
            prmScopes = res.json.scopes_supported.filter(
              (item): item is string => typeof item === "string",
            );
          }
          if (authorizationServerUrl) break;
        }
      }

      const authServer = yield* discoverAuthServerMetadata(
        authorizationServerUrl ?? parsedResource.origin,
      );
      return {
        authServer,
        defaultScopes: challengeScopes.length > 0 ? challengeScopes : prmScopes,
      };
    },
  );

  const registerClientDcr = Effect.fn("McpOAuthClient.registerClientDcr")(function* (input: {
    readonly registrationEndpoint: string;
    readonly redirectUri: string;
    readonly connectorName: string;
  }): Effect.fn.Return<{ readonly clientId: string; readonly clientSecret?: string }, PluginError> {
    const body = encodeUnknownJson({
      client_name: `AnyWork (${input.connectorName})`,
      redirect_uris: [input.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    const response = yield* executeJson(
      HttpClientRequest.post(input.registrationEndpoint).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json",
          "content-type": "application/json",
        }),
        HttpClientRequest.setBody(HttpBody.text(body, "application/json")),
      ),
      input.registrationEndpoint,
    );
    if (
      response.status < 200 ||
      response.status >= 300 ||
      !isRecordObject(response.json) ||
      typeof response.json.client_id !== "string" ||
      response.json.client_id.trim() === ""
    ) {
      return yield* new PluginError({
        code: "oauth_error",
        message: `Dynamic OAuth client registration failed (HTTP ${response.status}). Provide a custom Client ID in connector settings if this server does not support DCR.`,
      });
    }
    return {
      clientId: response.json.client_id.trim(),
      ...(typeof response.json.client_secret === "string" &&
      response.json.client_secret.trim() !== ""
        ? { clientSecret: response.json.client_secret.trim() }
        : {}),
    };
  });

  const exchangeTokenForm = Effect.fn("McpOAuthClient.exchangeTokenForm")(function* (
    tokenEndpoint: string,
    form: URLSearchParams,
  ): Effect.fn.Return<
    {
      readonly accessToken: string;
      readonly refreshToken?: string;
      readonly tokenType?: string;
      readonly expiresAt?: string;
      readonly scopes: ReadonlyArray<string>;
    },
    PluginError
  > {
    const response = yield* executeJson(
      HttpClientRequest.post(tokenEndpoint).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        }),
        HttpClientRequest.setBody(
          HttpBody.text(form.toString(), "application/x-www-form-urlencoded"),
        ),
      ),
      tokenEndpoint,
    );
    if (
      response.status < 200 ||
      response.status >= 300 ||
      !isRecordObject(response.json) ||
      typeof response.json.access_token !== "string" ||
      response.json.access_token.trim() === ""
    ) {
      const errorText =
        isRecordObject(response.json) && typeof response.json.error_description === "string"
          ? response.json.error_description
          : isRecordObject(response.json) && typeof response.json.error === "string"
            ? response.json.error
            : `HTTP ${response.status}`;
      return yield* new PluginError({
        code: "oauth_error",
        message: `OAuth token exchange failed: ${errorText}`,
      });
    }
    const expiresIn =
      typeof response.json.expires_in === "number" && Number.isFinite(response.json.expires_in)
        ? response.json.expires_in
        : undefined;
    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAt =
      expiresIn !== undefined
        ? DateTime.formatIso(DateTime.makeUnsafe(nowMs + Math.max(0, expiresIn) * 1000))
        : undefined;
    const scopeStr = typeof response.json.scope === "string" ? response.json.scope : "";
    return {
      accessToken: response.json.access_token,
      ...(typeof response.json.refresh_token === "string" && response.json.refresh_token !== ""
        ? { refreshToken: response.json.refresh_token }
        : {}),
      ...(typeof response.json.token_type === "string"
        ? { tokenType: response.json.token_type }
        : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      scopes: scopeStr.split(/\s+/).filter(Boolean),
    };
  });

  const pruneExpiredFlows = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.update(pendingFlows, (current) => {
      const next = new Map<string, PendingOAuthFlow>();
      for (const [key, flow] of current) {
        if (now - flow.createdAtMs <= PENDING_FLOW_TTL_MS) {
          next.set(key, flow);
        }
      }
      return next;
    });
  });

  const readStoredDcrClient = (
    connectorId: string,
  ): Effect.Effect<Option.Option<StoredOAuthDcrClient>> =>
    secretStore.get(oauthDcrSecretName(connectorId)).pipe(
      Effect.map(Option.flatMap((bytes) => decodeStoredDcrClient(textDecoder.decode(bytes)))),
      Effect.orElseSucceed(() => Option.none()),
    );

  const writeStoredDcrClient = (
    connectorId: string,
    client: StoredOAuthDcrClient,
  ): Effect.Effect<void> =>
    secretStore
      .set(oauthDcrSecretName(connectorId), textEncoder.encode(encodeStoredDcrClient(client)))
      .pipe(Effect.ignore);

  const resolveBoundPort = (): number => {
    if (Option.isSome(httpServerOption)) {
      const address = httpServerOption.value.address;
      if (
        typeof address !== "string" &&
        "port" in address &&
        typeof address.port === "number" &&
        address.port > 0
      ) {
        return address.port;
      }
    }
    return serverConfig.port;
  };

  const resolveCallbackOrigin = (requested?: string): string => {
    if (requested) {
      const parsed = parseUrlOption(requested);
      if (
        Option.isSome(parsed) &&
        (parsed.value.protocol === "http:" || parsed.value.protocol === "https:")
      ) {
        return parsed.value.origin;
      }
    }
    return `http://127.0.0.1:${resolveBoundPort()}`;
  };

  const getState: McpOAuthClient["Service"]["getState"] = Effect.fn("McpOAuthClient.getState")(
    function* (connectorId) {
      const existing = yield* readStoredTokens(connectorId);
      if (Option.isNone(existing)) return undefined;
      const tokens = existing.value;
      const nowMs = yield* Clock.currentTimeMillis;
      const expiresAtMs = tokens.expiresAt ? Date.parse(tokens.expiresAt) : Number.NaN;
      const isExpired = Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
      const canRefresh = Boolean(tokens.refreshToken && tokens.tokenEndpoint && tokens.clientId);
      return {
        connected: tokens.accessToken.length > 0 && (!isExpired || canRefresh),
        ...(isExpired ? { expired: true } : {}),
        ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
        scopes: [...tokens.scopes],
        ...(tokens.authorizationServer !== undefined
          ? { authorizationServer: tokens.authorizationServer }
          : {}),
      } satisfies McpConnectorOAuthStateView;
    },
  );

  const getAccessToken: McpOAuthClient["Service"]["getAccessToken"] = Effect.fn(
    "McpOAuthClient.getAccessToken",
  )(function* (connectorId) {
    const existing = yield* readStoredTokens(connectorId);
    if (Option.isNone(existing)) return Option.none();
    const tokens = existing.value;
    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAtMs = tokens.expiresAt ? Date.parse(tokens.expiresAt) : Number.NaN;
    if (!Number.isFinite(expiresAtMs) || expiresAtMs - nowMs > REFRESH_SKEW_MS) {
      return Option.some(tokens.accessToken);
    }
    if (!tokens.refreshToken || !tokens.tokenEndpoint || !tokens.clientId) {
      // Already expired with no way to refresh: force re-authentication rather than sending a dead token.
      return expiresAtMs <= nowMs ? Option.none() : Option.some(tokens.accessToken);
    }
    const semaphore = yield* getSemaphore(connectorId);
    return yield* semaphore.withPermits(1)(
      Effect.gen(function* () {
        const latest = yield* readStoredTokens(connectorId);
        if (Option.isNone(latest)) return Option.none();
        const latestTokens = latest.value;
        const freshNowMs = yield* Clock.currentTimeMillis;
        const latestExpMs = latestTokens.expiresAt
          ? Date.parse(latestTokens.expiresAt)
          : Number.NaN;
        if (!Number.isFinite(latestExpMs) || latestExpMs - freshNowMs > REFRESH_SKEW_MS) {
          return Option.some(latestTokens.accessToken);
        }
        if (!latestTokens.refreshToken || !latestTokens.tokenEndpoint || !latestTokens.clientId) {
          return Option.some(latestTokens.accessToken);
        }
        const form = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: latestTokens.refreshToken,
          client_id: latestTokens.clientId,
        });
        if (latestTokens.clientSecret) {
          form.set("client_secret", latestTokens.clientSecret);
        }
        const refreshed = yield* exchangeTokenForm(latestTokens.tokenEndpoint, form);
        const updated: StoredOAuthTokens = {
          ...latestTokens,
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken ?? latestTokens.refreshToken,
          ...(refreshed.expiresAt !== undefined ? { expiresAt: refreshed.expiresAt } : {}),
          ...(refreshed.scopes.length > 0 ? { scopes: [...refreshed.scopes] } : {}),
        };
        yield* writeStoredTokens(connectorId, updated);
        return Option.some(updated.accessToken);
      }),
    );
  });

  const startFlow: McpOAuthClient["Service"]["startFlow"] = Effect.fn("McpOAuthClient.startFlow")(
    function* (input) {
      yield* pruneExpiredFlows;
      const { authServer, defaultScopes } = yield* discoverProtectedResource(
        input.resourceUrl,
        input.oauth?.authorizationServerUrl,
      );
      const origin = resolveCallbackOrigin(input.callbackOrigin);
      const redirectUri = `${origin}${MCP_CONNECTOR_OAUTH_CALLBACK_PATH}`;

      let clientId = input.oauth?.clientId;
      let clientSecret: string | undefined;
      if (!clientId) {
        const cachedDcr = yield* readStoredDcrClient(input.connectorId);
        if (
          Option.isSome(cachedDcr) &&
          cachedDcr.value.authorizationServer === authServer.issuer &&
          cachedDcr.value.redirectUri === redirectUri
        ) {
          clientId = cachedDcr.value.clientId;
          clientSecret = cachedDcr.value.clientSecret;
        } else {
          if (!authServer.registrationEndpoint) {
            return yield* new PluginError({
              code: "oauth_error",
              message:
                "This MCP server does not advertise Dynamic Client Registration. Supply a Client ID in connector settings.",
            });
          }
          const registered = yield* registerClientDcr({
            registrationEndpoint: authServer.registrationEndpoint,
            redirectUri,
            connectorName: input.connectorName,
          });
          clientId = registered.clientId;
          clientSecret = registered.clientSecret;
          yield* writeStoredDcrClient(input.connectorId, {
            authorizationServer: authServer.issuer,
            redirectUri,
            clientId,
            ...(clientSecret !== undefined ? { clientSecret } : {}),
          });
        }
      }

      const scopes =
        input.oauth?.scopes && input.oauth.scopes.length > 0 ? input.oauth.scopes : defaultScopes;
      const state = NodeCrypto.randomBytes(24).toString("base64url");
      const pkce = generatePkcePair();

      const authUrl = new URL(authServer.authorizationEndpoint);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("code_challenge", pkce.challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("resource", input.resourceUrl);
      if (scopes.length > 0) {
        authUrl.searchParams.set("scope", scopes.join(" "));
      }

      const nowMs = yield* Clock.currentTimeMillis;
      const flow: PendingOAuthFlow = {
        connectorId: input.connectorId,
        state,
        codeVerifier: pkce.verifier,
        redirectUri,
        clientId,
        ...(clientSecret !== undefined ? { clientSecret } : {}),
        tokenEndpoint: authServer.tokenEndpoint,
        authorizationServer: authServer.issuer,
        resourceUrl: input.resourceUrl,
        scopes,
        createdAtMs: nowMs,
      };
      yield* Ref.update(pendingFlows, (current) => new Map(current).set(state, flow));

      return {
        connectorId: input.connectorId,
        authorizationUrl: authUrl.toString(),
        state,
        redirectUri,
      };
    },
  );

  const completeCallback: McpOAuthClient["Service"]["completeCallback"] = Effect.fn(
    "McpOAuthClient.completeCallback",
  )(function* (input) {
    yield* pruneExpiredFlows;
    const flow = (yield* Ref.get(pendingFlows)).get(input.state);
    if (!flow) {
      return yield* new PluginError({
        code: "oauth_error",
        message: "OAuth sign-in session expired or was not found. Start authorization again.",
      });
    }
    if (input.expectedConnectorId && flow.connectorId !== input.expectedConnectorId) {
      return yield* new PluginError({
        code: "oauth_error",
        message: "OAuth callback state does not match the selected connector.",
      });
    }
    yield* Ref.update(pendingFlows, (current) => {
      const next = new Map(current);
      next.delete(input.state);
      return next;
    });
    if (input.error) {
      return yield* new PluginError({
        code: "oauth_error",
        message: input.errorDescription
          ? `${input.error}: ${input.errorDescription}`
          : `Authorization rejected: ${input.error}`,
      });
    }
    if (!input.code || input.code.trim() === "") {
      return yield* new PluginError({
        code: "oauth_error",
        message: "OAuth callback did not contain an authorization code.",
      });
    }

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: flow.redirectUri,
      client_id: flow.clientId,
      code_verifier: flow.codeVerifier,
      resource: flow.resourceUrl,
    });
    if (flow.clientSecret) {
      form.set("client_secret", flow.clientSecret);
    }
    const exchanged = yield* exchangeTokenForm(flow.tokenEndpoint, form);
    yield* writeStoredTokens(flow.connectorId, {
      accessToken: exchanged.accessToken,
      ...(exchanged.refreshToken !== undefined ? { refreshToken: exchanged.refreshToken } : {}),
      ...(exchanged.tokenType !== undefined ? { tokenType: exchanged.tokenType } : {}),
      ...(exchanged.expiresAt !== undefined ? { expiresAt: exchanged.expiresAt } : {}),
      scopes: exchanged.scopes.length > 0 ? [...exchanged.scopes] : [...flow.scopes],
      authorizationServer: flow.authorizationServer,
      tokenEndpoint: flow.tokenEndpoint,
      clientId: flow.clientId,
      ...(flow.clientSecret !== undefined ? { clientSecret: flow.clientSecret } : {}),
    });

    const listeners = yield* Ref.get(completionListeners);
    for (const listener of listeners) {
      yield* listener(flow.connectorId).pipe(Effect.ignore);
    }
    return { connectorId: flow.connectorId };
  });

  const completeFromCallbackUrl: McpOAuthClient["Service"]["completeFromCallbackUrl"] = Effect.fn(
    "McpOAuthClient.completeFromCallbackUrl",
  )(function* (connectorId, callbackUrl) {
    const parsedOpt = parseUrlOption(callbackUrl.trim());
    if (Option.isNone(parsedOpt)) {
      return yield* new PluginError({
        code: "invalid_input",
        message: "Paste the complete OAuth callback URL starting with http:// or https://.",
      });
    }
    const parsed = parsedOpt.value;
    const state = parsed.searchParams.get("state")?.trim() ?? "";
    const code = parsed.searchParams.get("code")?.trim() ?? undefined;
    const error = parsed.searchParams.get("error")?.trim() ?? undefined;
    const errorDescription = parsed.searchParams.get("error_description")?.trim() ?? undefined;
    if (!state) {
      return yield* new PluginError({
        code: "oauth_error",
        message: "The callback URL is missing the OAuth 'state' parameter.",
      });
    }
    yield* completeCallback({
      state,
      ...(code !== undefined ? { code } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(errorDescription !== undefined ? { errorDescription } : {}),
      expectedConnectorId: connectorId,
    });
  });

  const disconnect: McpOAuthClient["Service"]["disconnect"] = Effect.fn(
    "McpOAuthClient.disconnect",
  )(function* (connectorId) {
    yield* secretStore.remove(oauthDcrSecretName(connectorId)).pipe(Effect.ignore);
    yield* secretStore.remove(oauthSecretName(connectorId)).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "oauth_error",
            message: `Failed to remove OAuth credentials for '${connectorId}'.`,
            cause,
          }),
      ),
    );
  });

  const registerCompletionListener: McpOAuthClient["Service"]["registerCompletionListener"] = (
    listener,
  ) => Ref.update(completionListeners, (current) => [...current, listener]);

  return McpOAuthClient.of({
    getState,
    getAccessToken,
    startFlow,
    completeCallback,
    completeFromCallbackUrl,
    disconnect,
    registerCompletionListener,
  });
});

export const layer = Layer.effect(McpOAuthClient, make);
