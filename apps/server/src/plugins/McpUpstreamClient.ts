// Relay foreign upstream JSON-RPC verbatim; foreign schemas vary across MCP servers.
// @effect-diagnostics globalJsonInEffect:off
import { PluginError } from "@t3tools/contracts";
import { isRecordObject } from "@t3tools/shared/mcpHub";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const CLIENT_INFO = { name: "t3-work-mcp-hub", version: "1.0.0" } as const;
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const DEFAULT_INIT_TIMEOUT = Duration.seconds(20);
const DEFAULT_REQUEST_TIMEOUT = Duration.seconds(60);
const MAX_LIST_PAGES = 20;

const isPluginError = Schema.is(PluginError);

export interface UpstreamMcpTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: Record<string, unknown>;
  readonly _meta?: Record<string, unknown>;
}

export interface UpstreamCallToolResult {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly _meta?: unknown;
}

export interface UpstreamReadResourceResult {
  readonly contents: ReadonlyArray<unknown>;
}

export const UpstreamMcpAuthChallenge = Schema.Struct({
  resourceMetadataUrl: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  realm: Schema.optional(Schema.String),
});
export type UpstreamMcpAuthChallenge = typeof UpstreamMcpAuthChallenge.Type;

export class UpstreamMcpUnauthorizedError extends Schema.TaggedError<UpstreamMcpUnauthorizedError>()(
  "UpstreamMcpUnauthorizedError",
  {
    message: Schema.String,
    challenge: UpstreamMcpAuthChallenge,
  },
) {}
export const isUpstreamMcpUnauthorizedError = Schema.is(UpstreamMcpUnauthorizedError);

export interface UpstreamMcpSession {
  readonly listTools: () => Effect.Effect<
    ReadonlyArray<UpstreamMcpTool>,
    PluginError | UpstreamMcpUnauthorizedError
  >;
  readonly callTool: (
    name: string,
    args: Readonly<Record<string, unknown>>,
    options?: { readonly timeout?: Duration.Input | undefined },
  ) => Effect.Effect<UpstreamCallToolResult, PluginError | UpstreamMcpUnauthorizedError>;
  readonly readResource: (
    uri: string,
  ) => Effect.Effect<UpstreamReadResourceResult, PluginError | UpstreamMcpUnauthorizedError>;
}

export function parseWwwAuthenticateHeader(header: string | null): UpstreamMcpAuthChallenge {
  if (!header) return {};
  const result: { resourceMetadataUrl?: string; scope?: string; realm?: string } = {};
  const paramPattern = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^\s,]+))/g;
  for (const match of header.matchAll(paramPattern)) {
    const key = match[1]?.toLowerCase();
    const value = (match[2] ?? match[3] ?? "").trim();
    if (!value) continue;
    if (key === "resource_metadata") result.resourceMetadataUrl = value;
    else if (key === "scope") result.scope = value;
    else if (key === "realm") result.realm = value;
  }
  return result;
}

function parseUpstreamTool(raw: unknown): UpstreamMcpTool | undefined {
  if (!isRecordObject(raw) || typeof raw.name !== "string" || raw.name.trim() === "") {
    return undefined;
  }
  const inputSchema = isRecordObject(raw.inputSchema)
    ? raw.inputSchema
    : { type: "object", properties: {} };
  return {
    name: raw.name.trim(),
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    inputSchema,
    ...(isRecordObject(raw.annotations) ? { annotations: raw.annotations } : {}),
    ...(isRecordObject(raw._meta) ? { _meta: raw._meta } : {}),
  };
}

function parseCallToolResult(raw: unknown): UpstreamCallToolResult {
  if (!isRecordObject(raw)) {
    return { content: [{ type: "text", text: String(raw ?? "") }] };
  }
  return {
    content: Array.isArray(raw.content) ? raw.content : [],
    ...(raw.structuredContent !== undefined ? { structuredContent: raw.structuredContent } : {}),
    ...(typeof raw.isError === "boolean" ? { isError: raw.isError } : {}),
    ...(raw._meta !== undefined ? { _meta: raw._meta } : {}),
  };
}

function parseReadResourceResult(raw: unknown): UpstreamReadResourceResult {
  if (!isRecordObject(raw) || !Array.isArray(raw.contents)) {
    return { contents: [] };
  }
  return { contents: raw.contents };
}

function extractJsonRpcResult(
  payloads: ReadonlyArray<unknown>,
  expectedId: number,
): Effect.Effect<unknown, PluginError> {
  for (const entry of payloads) {
    if (!isRecordObject(entry)) continue;
    if (entry.id !== expectedId) continue;
    if (isRecordObject(entry.error)) {
      const message =
        typeof entry.error.message === "string"
          ? entry.error.message
          : "Upstream MCP server returned a JSON-RPC error.";
      return Effect.fail(new PluginError({ code: "transport_error", message }));
    }
    return Effect.succeed(entry.result);
  }
  return Effect.fail(
    new PluginError({
      code: "transport_error",
      message: "Upstream MCP server returned no JSON-RPC response matching the request.",
    }),
  );
}

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export interface HttpUpstreamMcpOptions {
  readonly url: string;
  readonly getHeaders: () => Effect.Effect<Record<string, string>, PluginError>;
  readonly fetchImplementation?: typeof fetch;
  /** Invoked when a persistent stream (legacy HTTP+SSE) closes unexpectedly. */
  readonly onClosed?: () => Effect.Effect<void>;
}

const LEGACY_SSE_FALLBACK_STATUSES = new Set([400, 404, 405, 406, 415, 501]);

function shouldFallbackToLegacySse(url: string, error: PluginError): boolean {
  const statusMatch = /HTTP (\d{3})\b/.exec(error.message);
  if (statusMatch?.[1]) {
    const status = Number(statusMatch[1]);
    if (LEGACY_SSE_FALLBACK_STATUSES.has(status)) return true;
  }
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname === "/sse" || pathname.endsWith("/sse")) return true;
  } catch {
    // Ignore malformed URL here; outer validation handles it.
  }
  return false;
}

function parseSseBlock(rawBlock: string): { readonly event: string; readonly data: string } {
  let event = "message";
  const dataLines: Array<string> = [];
  for (const rawLine of rawBlock.split(/\r\n|\r|\n/u)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("event:")) {
      const value = rawLine.slice("event:".length).trim();
      if (value) event = value;
    } else if (rawLine.startsWith("data:")) {
      const value = rawLine.slice("data:".length);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }
  return { event, data: dataLines.join("\n") };
}

const connectLegacySseUpstreamMcp = Effect.fn("McpUpstreamClient.connectLegacySse")(function* (
  options: HttpUpstreamMcpOptions,
): Effect.fn.Return<UpstreamMcpSession, PluginError | UpstreamMcpUnauthorizedError, Scope.Scope> {
  const fetchImpl = options.fetchImplementation ?? fetch;
  // @effect-diagnostics-next-line abortControllerInEffect:off -- SSE GET stream outlives the initial fetch and is aborted on Scope close.
  const abortController = new AbortController();
  yield* Effect.addFinalizer(() => Effect.sync(() => abortController.abort()));

  const initialHeaders = yield* options.getHeaders();
  const sseResponse = yield* Effect.tryPromise({
    try: () =>
      fetchImpl(options.url, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          "cache-control": "no-cache",
          ...initialHeaders,
        },
        signal: abortController.signal,
      }),
    catch: (cause) =>
      new PluginError({
        code: "transport_error",
        message:
          cause instanceof Error
            ? `Failed to open SSE MCP stream: ${cause.message}`
            : "Failed to open SSE MCP stream.",
        cause,
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: DEFAULT_INIT_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new PluginError({
            code: "transport_error",
            message: "Timed out opening SSE MCP stream.",
          }),
        ),
    }),
  );

  if (sseResponse.status === 401 || sseResponse.status === 403) {
    const challenge = parseWwwAuthenticateHeader(sseResponse.headers.get("www-authenticate"));
    yield* discardResponseBody(sseResponse);
    return yield* new UpstreamMcpUnauthorizedError({
      message: `Upstream MCP server requires authentication (HTTP ${sseResponse.status}).`,
      challenge,
    });
  }
  if (!sseResponse.ok || sseResponse.body === null) {
    const text = yield* Effect.tryPromise({
      try: () => sseResponse.text(),
      catch: () => "",
    }).pipe(Effect.orElseSucceed(() => ""));
    return yield* new PluginError({
      code: "transport_error",
      message: `Upstream SSE MCP server responded with HTTP ${sseResponse.status}${text.trim() ? `: ${text.trim().slice(0, 200)}` : "."}`,
    });
  }

  const endpointDeferred = yield* Deferred.make<string, PluginError>();
  const postEndpointRef = yield* Ref.make<string | null>(null);
  const pending = yield* Ref.make<ReadonlyMap<number, Deferred.Deferred<unknown, PluginError>>>(
    new Map(),
  );
  let nextId = 1;

  const postToSseEndpoint = Effect.fn("McpUpstreamClient.legacySsePost")(function* (
    endpointUrl: string,
    body: unknown,
    timeout: Duration.Input,
  ): Effect.fn.Return<Response, PluginError | UpstreamMcpUnauthorizedError> {
    const request = Effect.gen(function* () {
      const dynamicHeaders = yield* options.getHeaders();
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchImpl(endpointUrl, {
            method: "POST",
            headers: {
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
              ...dynamicHeaders,
            },
            body: JSON.stringify(body),
            signal,
          }),
        catch: (cause) =>
          new PluginError({
            code: "transport_error",
            message:
              cause instanceof Error
                ? `Failed to POST to SSE MCP endpoint: ${cause.message}`
                : "Failed to POST to SSE MCP endpoint.",
            cause,
          }),
      });
      if (response.status === 401 || response.status === 403) {
        const challenge = parseWwwAuthenticateHeader(response.headers.get("www-authenticate"));
        yield* discardResponseBody(response);
        return yield* new UpstreamMcpUnauthorizedError({
          message: `Upstream MCP server requires authentication (HTTP ${response.status}).`,
          challenge,
        });
      }
      return response;
    });
    return yield* request.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            new PluginError({
              code: "transport_error",
              message: "Upstream SSE MCP request timed out.",
            }),
          ),
      }),
    );
  });

  const handleSseEvent = Effect.fn("McpUpstreamClient.handleLegacySseEvent")(function* (
    rawBlock: string,
  ) {
    const { event, data } = parseSseBlock(rawBlock);
    const trimmedData = data.trim();
    if (!trimmedData) return;

    if (event === "endpoint") {
      const resolved = URL.parse(trimmedData, options.url);
      if (resolved === null) {
        yield* Deferred.fail(
          endpointDeferred,
          new PluginError({
            code: "transport_error",
            message: `Invalid SSE endpoint URL advertised by upstream MCP server: '${trimmedData}'.`,
          }),
        ).pipe(Effect.ignore);
        return;
      }
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        const endpointUrl = resolved.toString();
        yield* Ref.set(postEndpointRef, endpointUrl);
        yield* Deferred.succeed(endpointDeferred, endpointUrl).pipe(Effect.ignore);
      }
      return;
    }

    const decoded = decodeUnknownJsonOption(trimmedData);
    if (decoded._tag !== "Some" || !isRecordObject(decoded.value)) return;
    const parsed = decoded.value;
    if (parsed.method === "ping" && parsed.id !== undefined) {
      const endpointUrl = yield* Ref.get(postEndpointRef);
      if (endpointUrl !== null) {
        yield* postToSseEndpoint(
          endpointUrl,
          { jsonrpc: "2.0", id: parsed.id, result: {} },
          DEFAULT_INIT_TIMEOUT,
        ).pipe(Effect.flatMap(discardResponseBody), Effect.ignore);
      }
      return;
    }
    if (typeof parsed.id === "number") {
      const waiter = (yield* Ref.get(pending)).get(parsed.id);
      if (waiter) {
        yield* Ref.update(pending, (current) => {
          const copy = new Map(current);
          copy.delete(parsed.id as number);
          return copy;
        });
        if (isRecordObject(parsed.error)) {
          yield* Deferred.fail(
            waiter,
            new PluginError({
              code: "transport_error",
              message:
                typeof parsed.error.message === "string"
                  ? parsed.error.message
                  : "Upstream SSE MCP server returned a JSON-RPC error.",
            }),
          ).pipe(Effect.ignore);
        } else {
          yield* Deferred.succeed(waiter, parsed.result).pipe(Effect.ignore);
        }
      }
    }
  });

  const reader = sseResponse.body.getReader();
  let initialized = false;
  let closing = false;
  let closedUnexpectedly = false;
  const sseFiber = yield* Effect.gen(function* () {
    const decoder = new TextDecoder();
    let buffer = "";
    const separatorPattern = /(?:\r\n|\r(?!\n)|\n){2}/u;
    while (true) {
      const chunk = yield* Effect.tryPromise({
        try: () => reader.read(),
        catch: () => ({ done: true as const, value: undefined }),
      });
      if (chunk.done) break;
      if (chunk.value) {
        buffer += decoder.decode(chunk.value, { stream: true });
        let match = separatorPattern.exec(buffer);
        while (match !== null) {
          const block = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          yield* handleSseEvent(block);
          match = separatorPattern.exec(buffer);
        }
      }
    }
  }).pipe(
    Effect.onExit(() =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          reader
            .cancel()
            .catch(() => undefined)
            .then(() => {
              try {
                reader.releaseLock();
              } catch {
                // Ignore if already released.
              }
            }),
        );
        const failure = new PluginError({
          code: "transport_error",
          message: "Upstream SSE MCP connection closed.",
        });
        yield* Deferred.fail(endpointDeferred, failure).pipe(Effect.ignore);
        const waiters = yield* Ref.getAndSet(pending, new Map());
        for (const deferred of waiters.values()) {
          yield* Deferred.fail(deferred, failure).pipe(Effect.ignore);
        }
        if (!closing) {
          closedUnexpectedly = true;
          if (initialized && options.onClosed) {
            yield* Effect.forkDetach(options.onClosed().pipe(Effect.ignore));
          }
        }
      }),
    ),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closing = true;
    }).pipe(Effect.andThen(Fiber.interrupt(sseFiber).pipe(Effect.ignore))),
  );

  const postEndpoint = yield* Deferred.await(endpointDeferred).pipe(
    Effect.timeoutOrElse({
      duration: DEFAULT_INIT_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new PluginError({
            code: "transport_error",
            message: "Upstream SSE MCP server did not advertise a message endpoint in time.",
          }),
        ),
    }),
  );

  const rpcCall = Effect.fn("McpUpstreamClient.legacySseRpcCall")(function* (
    method: string,
    params: Record<string, unknown>,
    timeout: Duration.Input = DEFAULT_REQUEST_TIMEOUT,
  ): Effect.fn.Return<unknown, PluginError | UpstreamMcpUnauthorizedError> {
    const id = nextId++;
    const deferred = yield* Deferred.make<unknown, PluginError>();
    yield* Ref.update(pending, (current) => new Map(current).set(id, deferred));
    const responseAttempt = yield* postToSseEndpoint(
      postEndpoint,
      { jsonrpc: "2.0", id, method, params },
      timeout,
    ).pipe(Effect.result);
    if (responseAttempt._tag === "Failure") {
      yield* Ref.update(pending, (current) => {
        const copy = new Map(current);
        copy.delete(id);
        return copy;
      });
      return yield* responseAttempt.failure;
    }
    const response = responseAttempt.success;
    if (!response.ok) {
      yield* Ref.update(pending, (current) => {
        const copy = new Map(current);
        copy.delete(id);
        return copy;
      });
      const text = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: () => "",
      }).pipe(Effect.orElseSucceed(() => ""));
      return yield* new PluginError({
        code: "transport_error",
        message: `Upstream SSE MCP endpoint responded with HTTP ${response.status}${text.trim() ? `: ${text.trim().slice(0, 200)}` : "."}`,
      });
    }
    // Hybrid servers may return the JSON-RPC response inline on POST 200 instead of via SSE.
    if (response.status === 200) {
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        const text = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () => "",
        }).pipe(Effect.orElseSucceed(() => ""));
        const parsed = decodeUnknownJsonOption(text.trim());
        if (parsed._tag === "Some" && isRecordObject(parsed.value) && parsed.value.id === id) {
          yield* Ref.update(pending, (current) => {
            const copy = new Map(current);
            copy.delete(id);
            return copy;
          });
          return yield* extractJsonRpcResult([parsed.value], id);
        }
      } else {
        yield* discardResponseBody(response);
      }
    } else {
      yield* discardResponseBody(response);
    }

    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Ref.update(pending, (current) => {
            const copy = new Map(current);
            copy.delete(id);
            return copy;
          }).pipe(
            Effect.andThen(
              Effect.fail(
                new PluginError({
                  code: "transport_error",
                  message: `Upstream SSE MCP request '${method}' timed out.`,
                }),
              ),
            ),
          ),
      }),
    );
  });

  yield* rpcCall(
    "initialize",
    {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
    DEFAULT_INIT_TIMEOUT,
  );
  yield* postToSseEndpoint(
    postEndpoint,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    DEFAULT_INIT_TIMEOUT,
  ).pipe(Effect.flatMap(discardResponseBody), Effect.ignore);
  initialized = true;
  if (closedUnexpectedly && !closing && options.onClosed) {
    yield* Effect.forkDetach(options.onClosed().pipe(Effect.ignore));
  }

  const listTools = Effect.fn("McpUpstreamClient.legacySseListTools")(function* () {
    const tools: Array<UpstreamMcpTool> = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = yield* rpcCall("tools/list", cursor ? { cursor } : {});
      if (isRecordObject(result) && Array.isArray(result.tools)) {
        for (const item of result.tools) {
          const parsed = parseUpstreamTool(item);
          if (parsed) tools.push(parsed);
        }
      }
      const nextCursor =
        isRecordObject(result) &&
        typeof result.nextCursor === "string" &&
        result.nextCursor.trim() !== ""
          ? result.nextCursor
          : undefined;
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return tools as ReadonlyArray<UpstreamMcpTool>;
  });

  return {
    listTools,
    callTool: (name, args, callOptions) =>
      rpcCall("tools/call", { name, arguments: args }, callOptions?.timeout).pipe(
        Effect.map(parseCallToolResult),
      ),
    readResource: (uri) =>
      rpcCall("resources/read", { uri }).pipe(Effect.map(parseReadResourceResult)),
  };
});

export const connectHttpUpstreamMcp = Effect.fn("McpUpstreamClient.connectHttp")(function* (
  options: HttpUpstreamMcpOptions,
): Effect.fn.Return<UpstreamMcpSession, PluginError | UpstreamMcpUnauthorizedError, Scope.Scope> {
  const fetchImpl = options.fetchImplementation ?? fetch;
  let sessionId: string | null = null;
  let protocolVersion: string = PROTOCOL_VERSIONS[0];
  let nextId = 1;

  const postMessage = Effect.fn("McpUpstreamClient.httpPost")(function* (
    body: unknown,
    timeout: Duration.Input,
  ): Effect.fn.Return<ReadonlyArray<unknown>, PluginError | UpstreamMcpUnauthorizedError> {
    const request = Effect.gen(function* () {
      const dynamicHeaders = yield* options.getHeaders();
      const requestHeaders: Record<string, string> = {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...dynamicHeaders,
        ...(sessionId !== null ? { "mcp-session-id": sessionId } : {}),
        ...(protocolVersion ? { "mcp-protocol-version": protocolVersion } : {}),
      };
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchImpl(options.url, {
            method: "POST",
            headers: requestHeaders,
            body: JSON.stringify(body),
            signal,
          }),
        catch: (cause) =>
          new PluginError({
            code: "transport_error",
            message:
              cause instanceof Error
                ? `Failed to reach MCP server: ${cause.message}`
                : "Failed to reach MCP server.",
            cause,
          }),
      });
      const returnedSessionId = response.headers.get("mcp-session-id");
      if (returnedSessionId) sessionId = returnedSessionId;
      if (response.status === 401 || response.status === 403) {
        const challenge = parseWwwAuthenticateHeader(response.headers.get("www-authenticate"));
        yield* discardResponseBody(response);
        return yield* new UpstreamMcpUnauthorizedError({
          message: `Upstream MCP server requires authentication (HTTP ${response.status}).`,
          challenge,
        });
      }
      if (response.status === 202 || response.status === 204) {
        yield* discardResponseBody(response);
        return [] as ReadonlyArray<unknown>;
      }
      if (!response.ok) {
        const text = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () => "",
        }).pipe(Effect.orElseSucceed(() => ""));
        return yield* new PluginError({
          code: "transport_error",
          message: `Upstream MCP server responded with HTTP ${response.status}${text.trim() ? `: ${text.trim().slice(0, 200)}` : "."}`,
        });
      }
      const collected = yield* responsePayloads(
        response,
        (cause) =>
          new PluginError({
            code: "transport_error",
            message: "Could not decode upstream MCP server response.",
            cause,
          }),
      ).pipe(Stream.runCollect);
      return [...collected];
    });

    return yield* request.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            new PluginError({
              code: "transport_error",
              message: "Upstream MCP server request timed out.",
            }),
          ),
      }),
    );
  });

  const initialize = Effect.fn("McpUpstreamClient.httpInitialize")(function* () {
    sessionId = null;
    let lastError: PluginError | UpstreamMcpUnauthorizedError | undefined;
    for (const candidateVersion of PROTOCOL_VERSIONS) {
      protocolVersion = candidateVersion;
      const id = nextId++;
      const attempt = yield* postMessage(
        {
          jsonrpc: "2.0",
          id,
          method: "initialize",
          params: {
            protocolVersion: candidateVersion,
            capabilities: {},
            clientInfo: CLIENT_INFO,
          },
        },
        DEFAULT_INIT_TIMEOUT,
      ).pipe(
        Effect.flatMap((payloads) => extractJsonRpcResult(payloads, id)),
        Effect.result,
      );
      if (attempt._tag === "Success") {
        if (
          isRecordObject(attempt.success) &&
          typeof attempt.success.protocolVersion === "string" &&
          attempt.success.protocolVersion.trim() !== ""
        ) {
          protocolVersion = attempt.success.protocolVersion.trim();
        }
        yield* postMessage(
          { jsonrpc: "2.0", method: "notifications/initialized" },
          DEFAULT_INIT_TIMEOUT,
        ).pipe(Effect.ignore);
        return;
      }
      lastError = attempt.failure;
      if (isUpstreamMcpUnauthorizedError(attempt.failure)) {
        return yield* attempt.failure;
      }
    }
    return yield* (
      lastError ??
        new PluginError({
          code: "transport_error",
          message: "Could not initialize upstream MCP server.",
        })
    );
  });

  const rpcCall = Effect.fn("McpUpstreamClient.httpRpcCall")(function* (
    method: string,
    params: Record<string, unknown>,
    timeout: Duration.Input = DEFAULT_REQUEST_TIMEOUT,
  ): Effect.fn.Return<unknown, PluginError | UpstreamMcpUnauthorizedError> {
    const id = nextId++;
    const callOnce = () =>
      postMessage({ jsonrpc: "2.0", id, method, params }, timeout).pipe(
        Effect.flatMap((payloads) => extractJsonRpcResult(payloads, id)),
      );
    return yield* callOnce().pipe(
      Effect.catchIf(
        (error) => isPluginError(error) && error.message.includes("HTTP 404") && sessionId !== null,
        () => initialize().pipe(Effect.andThen(callOnce())),
      ),
    );
  });

  const streamableInit = yield* initialize().pipe(Effect.result);
  if (streamableInit._tag === "Failure") {
    if (
      isPluginError(streamableInit.failure) &&
      shouldFallbackToLegacySse(options.url, streamableInit.failure)
    ) {
      return yield* connectLegacySseUpstreamMcp(options);
    }
    return yield* streamableInit.failure;
  }

  const listTools = Effect.fn("McpUpstreamClient.httpListTools")(function* () {
    const tools: Array<UpstreamMcpTool> = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = yield* rpcCall("tools/list", cursor ? { cursor } : {});
      if (isRecordObject(result) && Array.isArray(result.tools)) {
        for (const item of result.tools) {
          const parsed = parseUpstreamTool(item);
          if (parsed) tools.push(parsed);
        }
      }
      const nextCursor =
        isRecordObject(result) &&
        typeof result.nextCursor === "string" &&
        result.nextCursor.trim() !== ""
          ? result.nextCursor
          : undefined;
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return tools as ReadonlyArray<UpstreamMcpTool>;
  });

  return {
    listTools,
    callTool: (name, args, callOptions) =>
      rpcCall("tools/call", { name, arguments: args }, callOptions?.timeout).pipe(
        Effect.map(parseCallToolResult),
      ),
    readResource: (uri) =>
      rpcCall("resources/read", { uri }).pipe(Effect.map(parseReadResourceResult)),
  };
});

export interface StdioUpstreamMcpOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  /** Invoked when the stdio subprocess exits so callers can drop stale sessions and reconnect. */
  readonly onClosed?: () => Effect.Effect<void>;
}

export const connectStdioUpstreamMcp = Effect.fn("McpUpstreamClient.connectStdio")(function* (
  options: StdioUpstreamMcpOptions,
): Effect.fn.Return<
  UpstreamMcpSession,
  PluginError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cmd = ChildProcess.make(options.command, [...options.args], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env,
    extendEnv: true,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const handle = yield* spawner.spawn(cmd).pipe(
    Effect.mapError(
      (cause) =>
        new PluginError({
          code: "transport_error",
          message: `Failed to spawn stdio MCP command '${options.command}'.`,
          cause,
        }),
    ),
  );

  const pending = yield* Ref.make<ReadonlyMap<number, Deferred.Deferred<unknown, PluginError>>>(
    new Map(),
  );
  let nextId = 1;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const outgoing = yield* Queue.unbounded<Uint8Array>();
  const stdinError = yield* Ref.make<PluginError | null>(null);

  const writeLine = Effect.fn("McpUpstreamClient.stdioWriteLine")(function* (
    payload: unknown,
  ): Effect.fn.Return<void, PluginError> {
    const existingError = yield* Ref.get(stdinError);
    if (existingError !== null) {
      return yield* existingError;
    }
    const encoded = encoder.encode(`${JSON.stringify(payload)}\n`);
    const accepted = yield* Queue.offer(outgoing, encoded);
    if (!accepted) {
      const failure =
        (yield* Ref.get(stdinError)) ??
        new PluginError({
          code: "transport_error",
          message: `Failed writing to stdio MCP server '${options.command}'.`,
        });
      return yield* failure;
    }
  });

  const stderrLines = yield* Ref.make<ReadonlyArray<string>>([]);
  const stderrFiber = yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Ref.update(stderrLines, (current) => [...current.slice(-19), line]),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );

  let buffer = "";
  let initialized = false;
  let closing = false;
  let closedUnexpectedly = false;
  const stdoutFiber = yield* handle.stdout.pipe(
    Stream.runForEach((chunk) =>
      Effect.gen(function* () {
        buffer += decoder.decode(chunk, { stream: true });
        let newlineIndex = buffer.indexOf("\n");
        while (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);
          newlineIndex = buffer.indexOf("\n");
          if (!line) continue;
          const decoded = decodeUnknownJsonOption(line);
          if (decoded._tag !== "Some" || !isRecordObject(decoded.value)) continue;
          const parsed = decoded.value;
          if (parsed.method === "ping" && parsed.id !== undefined) {
            yield* writeLine({ jsonrpc: "2.0", id: parsed.id, result: {} }).pipe(Effect.ignore);
            continue;
          }
          if (typeof parsed.id === "number") {
            const waiter = (yield* Ref.get(pending)).get(parsed.id);
            if (waiter) {
              yield* Ref.update(pending, (current) => {
                const copy = new Map(current);
                copy.delete(parsed.id as number);
                return copy;
              });
              if (isRecordObject(parsed.error)) {
                yield* Deferred.fail(
                  waiter,
                  new PluginError({
                    code: "transport_error",
                    message:
                      typeof parsed.error.message === "string"
                        ? parsed.error.message
                        : "Upstream stdio MCP server returned an error.",
                  }),
                );
              } else {
                yield* Deferred.succeed(waiter, parsed.result);
              }
            }
          }
        }
      }),
    ),
    Effect.onExit(() =>
      Effect.gen(function* () {
        const tail = (yield* Ref.get(stderrLines)).join("\n").trim();
        const waiters = yield* Ref.getAndSet(pending, new Map());
        const failure = new PluginError({
          code: "transport_error",
          message: tail
            ? `Stdio MCP server '${options.command}' exited unexpectedly: ${tail.slice(0, 300)}`
            : `Stdio MCP server '${options.command}' exited unexpectedly.`,
        });
        for (const deferred of waiters.values()) {
          yield* Deferred.fail(deferred, failure).pipe(Effect.ignore);
        }
        yield* Queue.shutdown(outgoing).pipe(Effect.ignore);
        if (!closing) {
          closedUnexpectedly = true;
          // Fork detached so Scope.close -> Fiber.interrupt(stdoutFiber) never deadlocks against a
          // caller holding a lock (e.g. SynchronizedRef) that options.onClosed acquires.
          if (initialized && options.onClosed) {
            yield* Effect.forkDetach(options.onClosed().pipe(Effect.ignore));
          }
        }
      }),
    ),
    Effect.forkScoped,
  );

  // Keep stdin open across requests; Stream.make(...).pipe(Stream.run(handle.stdin)) closes stdin after the first line.
  const stdinFiber = yield* Stream.fromQueue(outgoing).pipe(
    Stream.run(handle.stdin),
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const failure = new PluginError({
          code: "transport_error",
          message: `Failed writing to stdio MCP server '${options.command}'.`,
          cause: Cause.squash(cause),
        });
        yield* Ref.update(stdinError, (existing) => existing ?? failure);
        yield* Queue.shutdown(outgoing).pipe(Effect.ignore);
        const waiters = yield* Ref.getAndSet(pending, new Map());
        for (const deferred of waiters.values()) {
          yield* Deferred.fail(deferred, failure).pipe(Effect.ignore);
        }
      }),
    ),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closing = true;
    }).pipe(
      Effect.andThen(Queue.shutdown(outgoing).pipe(Effect.ignore)),
      Effect.andThen(
        Effect.all(
          [Fiber.interrupt(stdinFiber), Fiber.interrupt(stdoutFiber), Fiber.interrupt(stderrFiber)],
          {
            concurrency: "unbounded",
          },
        ).pipe(Effect.ignore),
      ),
    ),
  );

  const rpcCall = Effect.fn("McpUpstreamClient.stdioRpcCall")(function* (
    method: string,
    params: Record<string, unknown>,
    timeout: Duration.Input = DEFAULT_REQUEST_TIMEOUT,
  ): Effect.fn.Return<unknown, PluginError> {
    const id = nextId++;
    const deferred = yield* Deferred.make<unknown, PluginError>();
    yield* Ref.update(pending, (current) => new Map(current).set(id, deferred));
    yield* writeLine({ jsonrpc: "2.0", id, method, params }).pipe(
      Effect.tapError(() =>
        Ref.update(pending, (current) => {
          const copy = new Map(current);
          copy.delete(id);
          return copy;
        }),
      ),
    );
    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Ref.update(pending, (current) => {
            const copy = new Map(current);
            copy.delete(id);
            return copy;
          }).pipe(
            Effect.andThen(
              Effect.fail(
                new PluginError({
                  code: "transport_error",
                  message: `Stdio MCP request '${method}' timed out.`,
                }),
              ),
            ),
          ),
      }),
    );
  });

  yield* rpcCall(
    "initialize",
    {
      protocolVersion: PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
    DEFAULT_INIT_TIMEOUT,
  ).pipe(
    Effect.catchCause((cause) => {
      const failure = Cause.squash(cause);
      return Effect.fail(
        isPluginError(failure)
          ? failure
          : new PluginError({
              code: "transport_error",
              message: `Could not initialize stdio MCP server '${options.command}'.`,
              cause: failure,
            }),
      );
    }),
  );
  yield* writeLine({ jsonrpc: "2.0", method: "notifications/initialized" }).pipe(Effect.ignore);
  initialized = true;
  if (closedUnexpectedly && !closing && options.onClosed) {
    yield* Effect.forkDetach(options.onClosed().pipe(Effect.ignore));
  }

  const listTools = Effect.fn("McpUpstreamClient.stdioListTools")(function* () {
    const tools: Array<UpstreamMcpTool> = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = yield* rpcCall("tools/list", cursor ? { cursor } : {});
      if (isRecordObject(result) && Array.isArray(result.tools)) {
        for (const item of result.tools) {
          const parsed = parseUpstreamTool(item);
          if (parsed) tools.push(parsed);
        }
      }
      const nextCursor =
        isRecordObject(result) &&
        typeof result.nextCursor === "string" &&
        result.nextCursor.trim() !== ""
          ? result.nextCursor
          : undefined;
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return tools as ReadonlyArray<UpstreamMcpTool>;
  });

  return {
    listTools,
    callTool: (name, args, callOptions) =>
      rpcCall("tools/call", { name, arguments: args }, callOptions?.timeout).pipe(
        Effect.map(parseCallToolResult),
      ),
    readResource: (uri) =>
      rpcCall("resources/read", { uri }).pipe(Effect.map(parseReadResourceResult)),
  };
});
