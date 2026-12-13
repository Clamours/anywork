import {
  type McpRegistrySearchInput,
  type McpRegistrySearchResult,
  McpRegistryServerEntry,
  type McpRegistrySource,
  type McpRegistryTransportFilter,
  PluginError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerConfig from "../config.ts";
import { parseRegistryPageResponse, type ParsedRegistryPage } from "./McpRegistrySchema.ts";

const REGISTRY_ENDPOINTS: Record<McpRegistrySource, string> = {
  github: "https://api.mcp.github.com/v0.1/servers",
  official: "https://registry.modelcontextprotocol.io/v0.1/servers",
};

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 50;
const OFFICIAL_MIN_QUERY_CHARS = 3;
const HTTP_TIMEOUT = Duration.seconds(12);
// GitHub's registry embeds full README markdown inside each record, so a 24-item page can reach ~1-3 MiB.
// README text is stripped immediately upon parsing and never cached or sent over WebSocket.
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
const GITHUB_DISK_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const GITHUB_DISK_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
const MEMORY_CACHE_TTL_MS: Record<McpRegistrySource, number> = {
  github: 30 * 60 * 1000,
  official: 5 * 60 * 1000,
};
const MAX_MEMORY_CACHE_ENTRIES = 64;
const MAX_FILTER_LOOKAHEAD_PAGES = 2;

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const DiskCachedGitHubLanding = Schema.Struct({
  version: Schema.Literal(1),
  fetchedAt: Schema.String,
  fetchedAtMs: Schema.Number,
  limit: Schema.Int,
  entries: Schema.Array(McpRegistryServerEntry),
  nextCursor: Schema.optional(Schema.String),
  totalCount: Schema.optional(Schema.Int),
});
type DiskCachedGitHubLanding = typeof DiskCachedGitHubLanding.Type;

const decodeDiskCache = Schema.decodeUnknownOption(fromJsonStringPretty(DiskCachedGitHubLanding));
const encodeDiskCache = Schema.encodeSync(fromJsonStringPretty(DiskCachedGitHubLanding));

interface MemoryCacheEntry {
  readonly result: McpRegistrySearchResult;
  readonly cachedAtMs: number;
}

class UpstreamRateLimitedError extends Schema.TaggedError<UpstreamRateLimitedError>()(
  "UpstreamRateLimitedError",
  {
    source: Schema.String,
  },
) {}

class UpstreamFetchError extends Schema.TaggedError<UpstreamFetchError>()("UpstreamFetchError", {
  source: Schema.String,
  status: Schema.optional(Schema.Number),
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const isUpstreamFetchError = Schema.is(UpstreamFetchError);

export class McpRegistryClient extends Context.Service<
  McpRegistryClient,
  {
    readonly search: (
      input: McpRegistrySearchInput,
    ) => Effect.Effect<McpRegistrySearchResult, PluginError>;
  }
>()("t3/plugins/McpRegistryClient") {}

function clampLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.trunc(raw)));
}

function unicodeCharLength(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

function matchesTransportFilter(
  entry: McpRegistryServerEntry,
  transport: McpRegistryTransportFilter,
): boolean {
  if (transport === "remote") return entry.hasRemote;
  if (transport === "local") return entry.hasLocal;
  return true;
}

function buildCacheKey(input: {
  readonly source: McpRegistrySource;
  readonly query: string;
  readonly transport: McpRegistryTransportFilter;
  readonly cursor: string;
  readonly limit: number;
}): string {
  return `${input.source}\0${input.transport}\0${input.limit}\0${input.query.toLowerCase()}\0${input.cursor}`;
}

function buildUpstreamUrl(input: {
  readonly source: McpRegistrySource;
  readonly query: string;
  readonly cursor: string | undefined;
  readonly limit: number;
}): string {
  const url = new URL(REGISTRY_ENDPOINTS[input.source]);
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", String(input.limit));
  if (input.query.length > 0) {
    url.searchParams.set("search", input.query);
  }
  if (input.cursor) {
    url.searchParams.set("cursor", input.cursor);
  }
  return url.toString();
}

const textDecoder = new TextDecoder();

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const serverConfig = yield* ServerConfig.ServerConfig;

  const cacheDir = path.join(serverConfig.providerStatusCacheDir, "mcp-registry");
  const githubLandingCachePath = path.join(cacheDir, "github-landing-v0.1.json");

  const memoryCacheRef = yield* Ref.make<ReadonlyMap<string, MemoryCacheEntry>>(new Map());
  const inflightSemaphoresRef = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(
    new Map(),
  );

  // Already covered by the enclosing `McpRegistryClient.search` span.
  const getKeySemaphore = Effect.fnUntraced(function* (key: string) {
    const existing = (yield* Ref.get(inflightSemaphoresRef)).get(key);
    if (existing) return existing;
    const created = yield* Semaphore.make(1);
    yield* Ref.update(inflightSemaphoresRef, (current) => {
      const next = new Map(current);
      if (next.size >= MAX_MEMORY_CACHE_ENTRIES * 2) {
        const firstKey = next.keys().next().value;
        if (firstKey !== undefined) next.delete(firstKey);
      }
      next.set(key, created);
      return next;
    });
    return created;
  });

  const putMemoryCache = (key: string, result: McpRegistrySearchResult, cachedAtMs: number) =>
    Ref.update(memoryCacheRef, (current) => {
      const next = new Map(current);
      next.delete(key);
      next.set(key, { result, cachedAtMs });
      while (next.size > MAX_MEMORY_CACHE_ENTRIES) {
        const oldestKey = next.keys().next().value;
        if (oldestKey === undefined) break;
        next.delete(oldestKey);
      }
      return next;
    });

  const readGitHubDiskCache = Effect.fn("McpRegistryClient.readGitHubDiskCache")(function* () {
    const raw = yield* fileSystem
      .readFileString(githubLandingCachePath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (raw === undefined) return undefined;
    return Option.getOrUndefined(decodeDiskCache(raw));
  });

  const writeGitHubDiskCache = Effect.fn("McpRegistryClient.writeGitHubDiskCache")(function* (
    payload: DiskCachedGitHubLanding,
  ) {
    yield* fileSystem.makeDirectory(cacheDir, { recursive: true }).pipe(Effect.ignore);
    yield* writeFileStringAtomically({
      filePath: githubLandingCachePath,
      contents: encodeDiskCache(payload),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.ignore,
    );
  });

  const fetchRawPage = Effect.fn("McpRegistryClient.fetchRawPage")(function* (input: {
    readonly source: McpRegistrySource;
    readonly query: string;
    readonly cursor: string | undefined;
    readonly limit: number;
  }): Effect.fn.Return<ParsedRegistryPage, UpstreamRateLimitedError | UpstreamFetchError> {
    const url = buildUpstreamUrl(input);
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.setHeader("user-agent", "AnyWork-MCP-Hub/1.0"),
    );

    const work = Effect.gen(function* () {
      const response = yield* httpClient.execute(request).pipe(
        Effect.mapError(
          (cause) =>
            new UpstreamFetchError({
              source: input.source,
              reason: "network_error",
              cause,
            }),
        ),
      );
      if (response.status === 429) {
        return yield* new UpstreamRateLimitedError({ source: input.source });
      }
      const remainingHeader = response.headers["x-ratelimit-remaining"];
      if (response.status === 403 && remainingHeader === "0") {
        return yield* new UpstreamRateLimitedError({ source: input.source });
      }
      if (response.status < 200 || response.status >= 300) {
        return yield* new UpstreamFetchError({
          source: input.source,
          status: response.status,
          reason: "http_error",
        });
      }

      const contentLengthHeader = response.headers["content-length"];
      if (contentLengthHeader !== undefined) {
        const declaredBytes = Number(contentLengthHeader);
        if (Number.isFinite(declaredBytes) && declaredBytes > MAX_RESPONSE_BYTES) {
          return yield* new UpstreamFetchError({
            source: input.source,
            reason: "response_too_large",
          });
        }
      }

      const bodyState = yield* response.stream.pipe(
        Stream.runFoldEffect(
          () => ({ chunks: [] as Array<Uint8Array>, totalBytes: 0 }),
          (acc, chunk) => {
            const nextBytes = acc.totalBytes + chunk.byteLength;
            if (nextBytes > MAX_RESPONSE_BYTES) {
              return Effect.fail(
                new UpstreamFetchError({
                  source: input.source,
                  reason: "response_too_large",
                }),
              );
            }
            acc.chunks.push(chunk);
            return Effect.succeed({ chunks: acc.chunks, totalBytes: nextBytes });
          },
        ),
        Effect.mapError((err) =>
          isUpstreamFetchError(err)
            ? err
            : new UpstreamFetchError({
                source: input.source,
                reason: "stream_error",
                cause: err,
              }),
        ),
      );

      const merged = new Uint8Array(bodyState.totalBytes);
      let offset = 0;
      for (const chunk of bodyState.chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const text = textDecoder.decode(merged);
      const decodedJson = decodeUnknownJsonOption(text);
      if (Option.isNone(decodedJson)) {
        return yield* new UpstreamFetchError({
          source: input.source,
          reason: "invalid_json",
        });
      }
      const parsed = parseRegistryPageResponse(decodedJson.value, input.source);
      if (!parsed) {
        return yield* new UpstreamFetchError({
          source: input.source,
          reason: "invalid_payload",
        });
      }
      return parsed;
    });

    return yield* work.pipe(
      Effect.timeoutOrElse({
        duration: HTTP_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new UpstreamFetchError({
              source: input.source,
              reason: "timeout",
            }),
          ),
      }),
    );
  });

  const toPluginError = (
    source: McpRegistrySource,
    error: UpstreamRateLimitedError | UpstreamFetchError,
  ): PluginError => {
    const label = source === "github" ? "GitHub MCP Registry" : "Official MCP Registry";
    if (error._tag === "UpstreamRateLimitedError") {
      return new PluginError({
        code: "transport_error",
        message: `${label} rate limit reached. Please try again in a moment.`,
        cause: error,
      });
    }
    if (error.reason === "timeout") {
      return new PluginError({
        code: "transport_error",
        message: `Request to ${label} timed out.`,
        cause: error,
      });
    }
    if (error.status !== undefined) {
      return new PluginError({
        code: "transport_error",
        message: `${label} returned HTTP ${error.status}.`,
        cause: error,
      });
    }
    return new PluginError({
      code: "transport_error",
      message: `Unable to reach ${label}.`,
      cause: error,
    });
  };

  const search: McpRegistryClient["Service"]["search"] = Effect.fn("McpRegistryClient.search")(
    function* (input) {
      const source = input.source;
      const query = (input.query ?? "").trim();
      const transport: McpRegistryTransportFilter = input.transport ?? "all";
      const cursor = input.cursor?.trim() || undefined;
      const limit = clampLimit(input.limit);
      const forceRefresh = input.forceRefresh === true;

      yield* Effect.annotateCurrentSpan({
        "mcp_registry.source": source,
        "mcp_registry.transport": transport,
        "mcp_registry.has_query": query.length > 0,
        "mcp_registry.query_length": unicodeCharLength(query),
        "mcp_registry.has_cursor": cursor !== undefined,
        "mcp_registry.limit": limit,
        "mcp_registry.force_refresh": forceRefresh,
      });

      const nowMs = yield* Clock.currentTimeMillis;
      const fetchedAtNow = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

      if (source === "official" && unicodeCharLength(query) < OFFICIAL_MIN_QUERY_CHARS) {
        return {
          source,
          entries: [],
          fetchedAt: fetchedAtNow,
          fromCache: false,
          ...(query.length > 0 ? { warning: "query_too_short" as const } : {}),
        };
      }

      const cacheKey = buildCacheKey({
        source,
        query,
        transport,
        cursor: cursor ?? "",
        limit,
      });
      const isGitHubLanding = source === "github" && query.length === 0 && cursor === undefined;

      const semaphore = yield* getKeySemaphore(cacheKey);
      return yield* semaphore.withPermits(1)(
        Effect.gen(function* () {
          const checkMs = yield* Clock.currentTimeMillis;
          const memEntry = (yield* Ref.get(memoryCacheRef)).get(cacheKey);
          const ttlMs = MEMORY_CACHE_TTL_MS[source];
          if (!forceRefresh && memEntry && checkMs - memEntry.cachedAtMs < ttlMs) {
            return {
              ...memEntry.result,
              fromCache: true,
              stale: false,
            };
          }

          let diskLanding: DiskCachedGitHubLanding | undefined;
          if (isGitHubLanding) {
            diskLanding = yield* readGitHubDiskCache();
            if (
              !forceRefresh &&
              diskLanding &&
              diskLanding.limit === limit &&
              checkMs - diskLanding.fetchedAtMs < GITHUB_DISK_CACHE_TTL_MS
            ) {
              const filtered = diskLanding.entries.filter((entry) =>
                matchesTransportFilter(entry, transport),
              );
              const cachedResult: McpRegistrySearchResult = {
                source,
                entries: filtered.slice(0, limit),
                ...(diskLanding.nextCursor !== undefined
                  ? { nextCursor: diskLanding.nextCursor }
                  : {}),
                ...(diskLanding.totalCount !== undefined
                  ? { totalCount: diskLanding.totalCount }
                  : {}),
                fetchedAt: diskLanding.fetchedAt,
                fromCache: true,
              };
              yield* putMemoryCache(cacheKey, cachedResult, diskLanding.fetchedAtMs);
              return cachedResult;
            }
          }

          // When filtering by transport on a single GitHub request, fetch at most one page
          // to respect GitHub's tight anonymous rate limit (x-ratelimit-limit: 10).
          const maxPages =
            transport === "all" ? 1 : source === "github" ? 1 : 1 + MAX_FILTER_LOOKAHEAD_PAGES;

          const collected: Array<McpRegistryServerEntry> = [];
          const rawLandingEntries: Array<McpRegistryServerEntry> = [];
          const seenNames = new Set<string>();
          let nextCursor = cursor;
          let totalCount: number | undefined;
          let firstFailure: UpstreamRateLimitedError | UpstreamFetchError | undefined;

          for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
            const attempt = yield* fetchRawPage({
              source,
              query,
              cursor: nextCursor,
              limit,
            }).pipe(Effect.result);

            if (attempt._tag === "Failure") {
              if (pageIndex === 0) {
                firstFailure = attempt.failure;
              }
              break;
            }

            const page = attempt.success;
            if (pageIndex === 0 && isGitHubLanding) {
              rawLandingEntries.push(...page.entries);
            }
            if (page.totalCount !== undefined) {
              totalCount = page.totalCount;
            }
            for (const entry of page.entries) {
              if (seenNames.has(entry.serverName)) continue;
              seenNames.add(entry.serverName);
              if (matchesTransportFilter(entry, transport)) {
                collected.push(entry);
              }
            }
            nextCursor = page.nextCursor;
            if (!nextCursor || collected.length >= limit) {
              break;
            }
          }

          if (firstFailure !== undefined) {
            const warning =
              firstFailure._tag === "UpstreamRateLimitedError"
                ? ("rate_limited" as const)
                : ("upstream_unavailable_using_cache" as const);

            if (memEntry) {
              return {
                ...memEntry.result,
                fromCache: true,
                stale: true,
                warning,
              };
            }
            if (
              isGitHubLanding &&
              diskLanding &&
              checkMs - diskLanding.fetchedAtMs < GITHUB_DISK_STALE_MAX_MS
            ) {
              return {
                source,
                entries: diskLanding.entries
                  .filter((entry) => matchesTransportFilter(entry, transport))
                  .slice(0, limit),
                ...(diskLanding.nextCursor !== undefined
                  ? { nextCursor: diskLanding.nextCursor }
                  : {}),
                ...(diskLanding.totalCount !== undefined
                  ? { totalCount: diskLanding.totalCount }
                  : {}),
                fetchedAt: diskLanding.fetchedAt,
                fromCache: true,
                stale: true,
                warning,
              };
            }
            // If a GitHub landing page cache exists and the user searched while offline/rate-limited,
            // filter the cached landing entries instead of failing with an empty screen.
            if (source === "github" && query.length > 0 && cursor === undefined) {
              const fallbackDisk = yield* readGitHubDiskCache();
              if (fallbackDisk && checkMs - fallbackDisk.fetchedAtMs < GITHUB_DISK_STALE_MAX_MS) {
                const needle = query.toLowerCase();
                const matched = fallbackDisk.entries.filter(
                  (entry) =>
                    matchesTransportFilter(entry, transport) &&
                    `${entry.title} ${entry.serverName} ${entry.description}`
                      .toLowerCase()
                      .includes(needle),
                );
                return {
                  source,
                  entries: matched.slice(0, limit),
                  fetchedAt: fallbackDisk.fetchedAt,
                  fromCache: true,
                  stale: true,
                  warning,
                };
              }
            }
            return yield* toPluginError(source, firstFailure);
          }

          const completedMs = yield* Clock.currentTimeMillis;
          const completedIso = DateTime.formatIso(DateTime.makeUnsafe(completedMs));

          if (isGitHubLanding && rawLandingEntries.length > 0) {
            yield* writeGitHubDiskCache({
              version: 1,
              fetchedAt: completedIso,
              fetchedAtMs: completedMs,
              limit,
              entries: rawLandingEntries,
              ...(nextCursor !== undefined ? { nextCursor } : {}),
              ...(totalCount !== undefined ? { totalCount } : {}),
            });
          }

          const freshResult: McpRegistrySearchResult = {
            source,
            entries: collected,
            ...(nextCursor !== undefined ? { nextCursor } : {}),
            ...(totalCount !== undefined ? { totalCount } : {}),
            fetchedAt: completedIso,
            fromCache: false,
          };
          yield* putMemoryCache(cacheKey, freshResult, completedMs);
          return freshResult;
        }),
      );
    },
  );

  return McpRegistryClient.of({ search });
});

export const layer = Layer.effect(McpRegistryClient, make);
