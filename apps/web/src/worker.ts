export const APPLE_APP_SITE_ASSOCIATION_PATH = "/.well-known/apple-app-site-association";
export const APPLE_APP_SITE_ASSOCIATION_ASSET_PATH = "/.well-known/apple-app-site-association.json";
export const CHUNKED_ASSETS_MANIFEST_PATH = "/_cf_chunks/manifest.json";

export interface AssetsFetcher {
  fetch(input: Request | URL | string): Promise<Response>;
}

export interface WorkerEnv {
  readonly ASSETS: AssetsFetcher;
}

export interface ChunkedAssetEntry {
  readonly contentType: string;
  readonly size: number;
  readonly etag: string;
  readonly parts: ReadonlyArray<string>;
}

export type ChunkedAssetsManifest = Readonly<Record<string, ChunkedAssetEntry>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseChunkedAssetsManifest(raw: unknown): ChunkedAssetsManifest {
  if (!isRecord(raw)) return {};
  const entries: Record<string, ChunkedAssetEntry> = {};
  for (const [pathname, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) continue;
    const { contentType, size, etag, parts } = entry;
    if (
      typeof contentType !== "string" ||
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size < 0 ||
      typeof etag !== "string" ||
      !Array.isArray(parts) ||
      parts.length === 0 ||
      !parts.every((part): part is string => typeof part === "string" && part.startsWith("/"))
    ) {
      continue;
    }
    entries[pathname] = { contentType, size, etag, parts };
  }
  return entries;
}

function matchesIfNoneMatch(headerValue: string | null, etag: string): boolean {
  if (headerValue === null) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const normalizedTarget = etag.replace(/^W\//u, "");
  return trimmed
    .split(",")
    .some((candidate) => candidate.trim().replace(/^W\//u, "") === normalizedTarget);
}

function createSequentialAssetStream(
  firstBody: ReadableStream<Uint8Array>,
  remainingPartUrls: ReadonlyArray<string>,
  assets: AssetsFetcher,
): ReadableStream<Uint8Array> {
  let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = firstBody.getReader();
  let nextPartIndex = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        if (currentReader === null) {
          const nextUrl = remainingPartUrls[nextPartIndex];
          if (nextUrl === undefined) {
            controller.close();
            return;
          }
          nextPartIndex += 1;
          const partResponse = await assets.fetch(new Request(nextUrl, { method: "GET" }));
          if (!partResponse.ok || partResponse.body === null) {
            controller.error(
              new Error(`Failed to fetch asset chunk ${nextUrl}: HTTP ${partResponse.status}`),
            );
            return;
          }
          currentReader = partResponse.body.getReader();
        }
        const chunk = await currentReader.read();
        if (chunk.done) {
          currentReader.releaseLock();
          currentReader = null;
          continue;
        }
        controller.enqueue(chunk.value);
        return;
      }
    },
    async cancel(reason) {
      if (currentReader !== null) {
        await currentReader.cancel(reason).catch(() => undefined);
        currentReader.releaseLock();
        currentReader = null;
      }
    },
  });
}

async function serveAppleAppSiteAssociation(
  request: Request,
  url: URL,
  assets: AssetsFetcher,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const targetUrl = new URL(APPLE_APP_SITE_ASSOCIATION_ASSET_PATH, url.origin);
  const response = await assets.fetch(new Request(targetUrl, { method: request.method }));
  if (!response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(request.method === "HEAD" ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveChunkedAsset(
  request: Request,
  url: URL,
  entry: ChunkedAssetEntry,
  assets: AssetsFetcher,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const cacheControl = "public, max-age=31536000, immutable";
  if (matchesIfNoneMatch(request.headers.get("if-none-match"), entry.etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: entry.etag,
        "Cache-Control": cacheControl,
      },
    });
  }
  const headers = new Headers({
    "Content-Type": entry.contentType,
    "Content-Length": String(entry.size),
    ETag: entry.etag,
    "Cache-Control": cacheControl,
  });
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const partUrls = entry.parts.map((part) => new URL(part, url.origin).href);
  const [firstPartUrl, ...remainingPartUrls] = partUrls;
  if (firstPartUrl === undefined) {
    return new Response("Asset chunk manifest is empty.", { status: 500 });
  }

  const firstResponse = await assets.fetch(new Request(firstPartUrl, { method: "GET" }));
  if (!firstResponse.ok || firstResponse.body === null) {
    return new Response("Failed to load chunked asset.", { status: 502 });
  }

  const stream =
    remainingPartUrls.length === 0
      ? firstResponse.body
      : createSequentialAssetStream(firstResponse.body, remainingPartUrls, assets);
  return new Response(stream, { status: 200, headers });
}

export function createWebWorker() {
  let cachedManifest: ChunkedAssetsManifest | null = null;

  const loadManifest = async (
    origin: string,
    assets: AssetsFetcher,
  ): Promise<ChunkedAssetsManifest> => {
    if (cachedManifest !== null) return cachedManifest;
    const response = await assets.fetch(
      new Request(new URL(CHUNKED_ASSETS_MANIFEST_PATH, origin), { method: "GET" }),
    );
    if (!response.ok) return {};
    const parsed = parseChunkedAssetsManifest(await response.json().catch(() => null));
    cachedManifest = parsed;
    return parsed;
  };

  return {
    async fetch(request: Request, env: WorkerEnv): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === APPLE_APP_SITE_ASSOCIATION_PATH) {
        return serveAppleAppSiteAssociation(request, url, env.ASSETS);
      }
      const manifest = await loadManifest(url.origin, env.ASSETS);
      const chunked = Object.hasOwn(manifest, url.pathname) ? manifest[url.pathname] : undefined;
      if (chunked !== undefined) {
        return serveChunkedAsset(request, url, chunked, env.ASSETS);
      }
      return env.ASSETS.fetch(request);
    },
  };
}

export default createWebWorker();
