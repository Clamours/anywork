import {
  buildLocalFontIndex,
  parseLocalFontStyle,
  type LocalFontFace,
  type LocalFontIndex,
} from "./officeLocalFonts.logic";

interface ChromiumFontData {
  readonly family: string;
  readonly fullName: string;
  readonly postscriptName: string;
  readonly style: string;
  readonly blob: () => Promise<Blob>;
}

type QueryLocalFontsFn = () => Promise<ReadonlyArray<ChromiumFontData>>;

interface WindowWithLocalFonts extends Window {
  readonly queryLocalFonts?: QueryLocalFontsFn;
}

const CATALOG_QUERY_TIMEOUT_MS = 2_500;
const MAX_CACHED_FONT_BUFFERS = 16;

export interface OfficeLocalFontSource {
  readonly index: LocalFontIndex;
  readonly loadFaceBytes: (face: LocalFontFace) => Promise<ArrayBuffer>;
  readonly loadFaceBytesBounded: (
    face: LocalFontFace,
    maxBytes: number,
  ) => Promise<ArrayBuffer | null>;
}

let cachedSourcePromise: Promise<OfficeLocalFontSource | null> | null = null;

async function isLocalFontsPermissionDenied(): Promise<boolean> {
  if (typeof navigator === "undefined" || typeof navigator.permissions?.query !== "function") {
    return false;
  }
  try {
    const status = await navigator.permissions.query({
      // `"local-fonts"` is supported by Chromium/Electron but absent from TS's standard PermissionName union.
      name: "local-fonts" as PermissionName,
    });
    return status.state === "denied";
  } catch {
    return false;
  }
}

function createLocalFontSource(entries: ReadonlyArray<ChromiumFontData>): OfficeLocalFontSource {
  const faces: LocalFontFace[] = [];
  const dataById = new Map<string, ChromiumFontData>();
  const bufferCache = new Map<string, Promise<ArrayBuffer>>();
  const knownBlobSizes = new Map<string, number>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const baseId = entry.postscriptName.trim() || `${entry.family}|${entry.style}`;
    const id = dataById.has(baseId) ? `${baseId}#${i}` : baseId;
    const { weight, italic } = parseLocalFontStyle(
      entry.style,
      entry.postscriptName,
      entry.fullName,
    );
    const face: LocalFontFace = {
      id,
      family: entry.family,
      fullName: entry.fullName,
      postscriptName: entry.postscriptName,
      style: entry.style,
      weight,
      italic,
    };
    faces.push(face);
    dataById.set(id, entry);
  }

  const index = buildLocalFontIndex(faces);

  const setCachedBuffer = (id: string, pending: Promise<ArrayBuffer>) => {
    bufferCache.delete(id);
    bufferCache.set(id, pending);
    while (bufferCache.size > MAX_CACHED_FONT_BUFFERS) {
      const oldest = bufferCache.keys().next().value;
      if (oldest === undefined) break;
      bufferCache.delete(oldest);
    }
  };

  const loadFaceBytes = (face: LocalFontFace): Promise<ArrayBuffer> => {
    const existing = bufferCache.get(face.id);
    if (existing) {
      bufferCache.delete(face.id);
      bufferCache.set(face.id, existing);
      return existing;
    }
    const fontData = dataById.get(face.id);
    if (!fontData) {
      return Promise.reject(new Error(`Local font face is unavailable: ${face.id}`));
    }
    const pending = fontData.blob().then((blob) => {
      knownBlobSizes.set(face.id, blob.size);
      return blob.arrayBuffer();
    });
    pending.catch(() => {
      if (bufferCache.get(face.id) === pending) {
        bufferCache.delete(face.id);
      }
    });
    setCachedBuffer(face.id, pending);
    return pending;
  };

  const loadFaceBytesBounded = async (
    face: LocalFontFace,
    maxBytes: number,
  ): Promise<ArrayBuffer | null> => {
    const knownSize = knownBlobSizes.get(face.id);
    if (knownSize !== undefined && knownSize > maxBytes) {
      return null;
    }
    const existing = bufferCache.get(face.id);
    if (existing) {
      const bytes = await existing;
      return bytes.byteLength <= maxBytes ? bytes : null;
    }
    const fontData = dataById.get(face.id);
    if (!fontData) return null;
    const blob = await fontData.blob();
    knownBlobSizes.set(face.id, blob.size);
    // Skip copying oversized faces (e.g. macOS 52.8 MB Heiti SC or 36 MB Kaiti Bold) into an
    // ArrayBuffer when the caller (PPTX WASM) enforces a strict 32 MiB per-font ceiling.
    if (blob.size > maxBytes) {
      return null;
    }
    const pending = blob.arrayBuffer();
    pending.catch(() => {
      if (bufferCache.get(face.id) === pending) {
        bufferCache.delete(face.id);
      }
    });
    setCachedBuffer(face.id, pending);
    return pending;
  };

  return {
    index,
    loadFaceBytes,
    loadFaceBytesBounded,
  };
}

async function queryLocalFontSource(): Promise<OfficeLocalFontSource | null> {
  if (typeof window === "undefined") return null;
  const queryLocalFonts = (window as WindowWithLocalFonts).queryLocalFonts;
  if (typeof queryLocalFonts !== "function") return null;
  if (await isLocalFontsPermissionDenied()) return null;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const entries = await Promise.race([
      queryLocalFonts(),
      new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => resolve(null), CATALOG_QUERY_TIMEOUT_MS);
      }),
    ]);
    if (!entries || entries.length === 0) return null;
    return createLocalFontSource(entries);
  } catch {
    // Non-Electron browsers without user activation or denied permission gracefully fall through
    // to Tier 2 on-demand cached CDN fonts.
    return null;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

/**
 * Queries the client device's OS font catalog via Chromium's Local Font Access API
 * (`window.queryLocalFonts()`). Cached once per session; falls back cleanly to `null` when
 * unavailable or unpermitted so callers fall through to on-demand cached open-source fonts.
 */
export async function loadOfficeLocalFontSource(
  signal?: AbortSignal,
): Promise<OfficeLocalFontSource | null> {
  if (signal?.aborted) return null;
  if (!cachedSourcePromise) {
    const pending = queryLocalFontSource().then((source) => {
      // Do not permanently memoize null so granting permission later in a Web session takes effect.
      if (source === null && cachedSourcePromise === pending) {
        cachedSourcePromise = null;
      }
      return source;
    });
    cachedSourcePromise = pending;
  }
  const source = await cachedSourcePromise;
  return signal?.aborted ? null : source;
}
