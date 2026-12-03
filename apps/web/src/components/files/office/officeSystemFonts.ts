import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OfficeSystemFontFace } from "@t3tools/contracts";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { officeEnvironment } from "~/state/office";
import { readPreparedConnection } from "~/state/session";

import { buildHostSystemFontIndex, type HostSystemFontIndex } from "./officeSystemFonts.logic";

const CATALOG_FETCH_TIMEOUT_MS = 2_500;
const FONT_FETCH_TIMEOUT_MS = 5_000;
const MAX_CACHED_FONT_BUFFERS = 24;

export interface OfficeSystemFontSource {
  readonly environmentId: EnvironmentId;
  readonly index: HostSystemFontIndex;
  readonly loadFaceBytes: (face: OfficeSystemFontFace) => Promise<ArrayBuffer>;
}

const sourceByEnvironment = new Map<
  EnvironmentId,
  {
    readonly faces: ReadonlyArray<OfficeSystemFontFace>;
    readonly source: OfficeSystemFontSource;
  }
>();

const fontBufferCache = new Map<string, Promise<ArrayBuffer>>();

function setCachedFontBuffer(key: string, pending: Promise<ArrayBuffer>): void {
  fontBufferCache.delete(key);
  fontBufferCache.set(key, pending);
  while (fontBufferCache.size > MAX_CACHED_FONT_BUFFERS) {
    const oldestKey = fontBufferCache.keys().next().value;
    if (oldestKey === undefined) break;
    fontBufferCache.delete(oldestKey);
  }
}

async function fetchHostFontBytes(
  environmentId: EnvironmentId,
  face: OfficeSystemFontFace,
): Promise<ArrayBuffer> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) {
    throw new Error("Environment connection is unavailable for host font lookup.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FONT_FETCH_TIMEOUT_MS);
  try {
    const minted = await executeAtomQuery(
      appAtomRegistry,
      assetEnvironment.createUrl({
        environmentId,
        input: {
          resource: {
            _tag: "office-system-font",
            fontId: face.fontId,
          },
        },
      }),
      {
        label: "office-system-fonts:asset-url",
        reportFailure: false,
        reportDefect: false,
        signal: controller.signal,
      },
    );
    if (minted._tag !== "Success") {
      throw new Error("Could not issue signed asset URL for host font.");
    }
    const url = resolveAssetUrl(prepared.httpBaseUrl, minted.value.relativeUrl);
    if (!url) {
      throw new Error("Could not resolve host font URL.");
    }
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Host font fetch failed: HTTP ${response.status}`);
    }
    return await response.arrayBuffer();
  } finally {
    clearTimeout(timeout);
  }
}

function createFontSource(
  environmentId: EnvironmentId,
  faces: ReadonlyArray<OfficeSystemFontFace>,
): OfficeSystemFontSource {
  const index = buildHostSystemFontIndex(faces);
  return {
    environmentId,
    index,
    loadFaceBytes: (face) => {
      const cacheKey = `${environmentId}:${face.fontId}`;
      const existing = fontBufferCache.get(cacheKey);
      if (existing) {
        // Refresh LRU order while preserving the exact ArrayBuffer promise/instance for WASM dedupe.
        fontBufferCache.delete(cacheKey);
        fontBufferCache.set(cacheKey, existing);
        return existing;
      }
      const pending = fetchHostFontBytes(environmentId, face);
      pending.catch(() => {
        if (fontBufferCache.get(cacheKey) === pending) {
          fontBufferCache.delete(cacheKey);
        }
      });
      setCachedFontBuffer(cacheKey, pending);
      return pending;
    },
  };
}

/**
 * Loads the host environment's system font catalog once (cached by `officeEnvironment.listSystemFonts`)
 * with a short timeout so offline, remote, or older servers never delay opening an Office document.
 */
export async function loadOfficeSystemFontSource(
  environmentId: EnvironmentId | null | undefined,
  signal?: AbortSignal,
): Promise<OfficeSystemFontSource | null> {
  if (!environmentId || signal?.aborted) return null;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), CATALOG_FETCH_TIMEOUT_MS);

  try {
    const result = await executeAtomQuery(
      appAtomRegistry,
      officeEnvironment.listSystemFonts({ environmentId, input: {} }),
      {
        label: "office-system-fonts:list",
        reportFailure: false,
        reportDefect: false,
        signal: controller.signal,
      },
    );
    if (result._tag !== "Success" || result.value.faces.length === 0) {
      return null;
    }
    const cached = sourceByEnvironment.get(environmentId);
    if (cached && cached.faces === result.value.faces) {
      return cached.source;
    }
    const source = createFontSource(environmentId, result.value.faces);
    sourceByEnvironment.set(environmentId, { faces: result.value.faces, source });
    return source;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onParentAbort);
  }
}
