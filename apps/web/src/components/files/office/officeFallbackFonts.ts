import type { OfficeFallbackScript } from "./officeLocalFonts.logic";

export interface OfficeFallbackFontFace {
  readonly family: string;
  readonly metricCompatWith?: string;
  readonly weight: 400 | 700;
  readonly style: "normal" | "italic";
  readonly file: string;
  readonly byteLength: number;
  readonly script?: OfficeFallbackScript;
}

const BETTEROFFICE_FONTS_VERSION = "0.4.0";
const BETTEROFFICE_FONTS_CJK_VERSION = "0.4.0";

const DEFAULT_OFFICE_FONTS_BASE_URL = `https://assets.anywork.im/fonts/${BETTEROFFICE_FONTS_VERSION}/`;
const DEFAULT_OFFICE_FONTS_CJK_BASE_URL = `https://assets.anywork.im/fonts-cjk/${BETTEROFFICE_FONTS_CJK_VERSION}/`;

export const OFFICE_FONT_CACHE_NAME = "anywork-office-fonts-v1";
const REMOTE_FONT_FETCH_TIMEOUT_MS = 30_000;

function familyFaces(
  family: string,
  metricCompatWith: string,
  fileBase: string,
  byteLengths: readonly [number, number, number, number],
): ReadonlyArray<OfficeFallbackFontFace> {
  return [
    {
      family,
      metricCompatWith,
      weight: 400,
      style: "normal",
      file: `${fileBase}-Regular.ttf`,
      byteLength: byteLengths[0],
    },
    {
      family,
      metricCompatWith,
      weight: 700,
      style: "normal",
      file: `${fileBase}-Bold.ttf`,
      byteLength: byteLengths[1],
    },
    {
      family,
      metricCompatWith,
      weight: 400,
      style: "italic",
      file: `${fileBase}-Italic.ttf`,
      byteLength: byteLengths[2],
    },
    {
      family,
      metricCompatWith,
      weight: 700,
      style: "italic",
      file: `${fileBase}-BoldItalic.ttf`,
      byteLength: byteLengths[3],
    },
  ];
}

/**
 * Pure metadata manifest matching `@betteroffice/fonts@0.4.0` + `@betteroffice/fonts-cjk@0.4.0`.
 * Keeping only metadata here avoids importing static `.ttf`/`.otf` assets into the web/desktop
 * bundle (~50 MB raw / ~38 MB compressed saved); individual missing faces are fetched on demand
 * and persisted in browser Cache Storage.
 */
export const OFFICE_FALLBACK_FONTS: ReadonlyArray<OfficeFallbackFontFace> = [
  ...familyFaces("Carlito", "Calibri", "Carlito", [628032, 682468, 615236, 808508]),
  ...familyFaces("Caladea", "Cambria", "Caladea", [81600, 84492, 83780, 83356]),
  ...familyFaces("Liberation Sans", "Arial", "LiberationSans", [410712, 414456, 415816, 408996]),
  ...familyFaces(
    "Liberation Serif",
    "Times New Roman",
    "LiberationSerif",
    [393576, 370096, 375632, 376772],
  ),
  ...familyFaces(
    "Liberation Mono",
    "Courier New",
    "LiberationMono",
    [319508, 307996, 281536, 284068],
  ),
  ...familyFaces("Gelasio", "Georgia", "Gelasio", [107588, 107864, 107904, 107932]),
  ...familyFaces("Inter", "Inter", "Inter", [341396, 343104, 344784, 346628]),
  ...familyFaces("Roboto", "Roboto", "Roboto", [157584, 158316, 163212, 164100]),
  ...familyFaces(
    "Source Sans 3",
    "Source Sans Pro",
    "SourceSans3",
    [379576, 379468, 240444, 240384],
  ),
  ...familyFaces("DM Sans", "DM Sans", "DMSans", [56856, 56784, 61472, 61324]),
  ...familyFaces("Open Sans", "Open Sans", "OpenSans", [130484, 130504, 136020, 135700]),
  ...familyFaces("Montserrat", "Montserrat", "Montserrat", [374500, 374640, 384612, 384792]),
  ...familyFaces("Poppins", "Poppins", "Poppins", [28468, 28108, 30772, 30388]),
  {
    family: "Oswald",
    metricCompatWith: "Oswald",
    weight: 400,
    style: "normal",
    file: "Oswald-Regular.ttf",
    byteLength: 78404,
  },
  {
    family: "Oswald",
    metricCompatWith: "Oswald",
    weight: 700,
    style: "normal",
    file: "Oswald-Bold.ttf",
    byteLength: 78736,
  },
  {
    family: "Heebo",
    metricCompatWith: "Heebo",
    weight: 400,
    style: "normal",
    file: "Heebo-Regular.ttf",
    byteLength: 42368,
  },
  {
    family: "Heebo",
    metricCompatWith: "Heebo",
    weight: 700,
    style: "normal",
    file: "Heebo-Bold.ttf",
    byteLength: 42732,
  },
  {
    family: "DM Serif Display",
    metricCompatWith: "DM Serif Display",
    weight: 400,
    style: "normal",
    file: "DMSerifDisplay-Regular.ttf",
    byteLength: 70440,
  },
  {
    family: "DM Serif Display",
    metricCompatWith: "DM Serif Display",
    weight: 400,
    style: "italic",
    file: "DMSerifDisplay-Italic.ttf",
    byteLength: 68560,
  },
  {
    family: "Comic Relief",
    metricCompatWith: "Comic Sans MS",
    weight: 400,
    style: "normal",
    file: "ComicRelief-Regular.ttf",
    byteLength: 80324,
  },
  {
    family: "Comic Relief",
    metricCompatWith: "Comic Sans MS",
    weight: 700,
    style: "normal",
    file: "ComicRelief-Bold.ttf",
    byteLength: 94684,
  },
  {
    family: "Noto Sans Hebrew",
    weight: 400,
    style: "normal",
    file: "NotoSansHebrew-Regular.ttf",
    byteLength: 26860,
    script: "hebrew",
  },
  {
    family: "Noto Sans Hebrew",
    weight: 700,
    style: "normal",
    file: "NotoSansHebrew-Bold.ttf",
    byteLength: 26860,
    script: "hebrew",
  },
  {
    family: "Noto Sans Arabic",
    weight: 400,
    style: "normal",
    file: "NotoSansArabic-Regular.ttf",
    byteLength: 234892,
    script: "arabic",
  },
  {
    family: "Noto Sans Arabic",
    weight: 700,
    style: "normal",
    file: "NotoSansArabic-Bold.ttf",
    byteLength: 261460,
    script: "arabic",
  },
  {
    family: "Noto Naskh Arabic",
    weight: 400,
    style: "normal",
    file: "NotoNaskhArabic-Regular.ttf",
    byteLength: 247336,
    script: "arabic",
  },
  {
    family: "Noto Sans SC",
    metricCompatWith: "Microsoft YaHei",
    weight: 400,
    style: "normal",
    file: "NotoSansSC-Regular.otf",
    byteLength: 8331336,
    script: "cjk-sc",
  },
  {
    family: "Noto Serif SC",
    metricCompatWith: "SimSun",
    weight: 400,
    style: "normal",
    file: "NotoSerifSC-Regular.otf",
    byteLength: 11625800,
    script: "cjk-sc",
  },
  {
    family: "Noto Sans TC",
    metricCompatWith: "Microsoft JhengHei",
    weight: 400,
    style: "normal",
    file: "NotoSansTC-Regular.otf",
    byteLength: 5683368,
    script: "cjk-tc",
  },
  {
    family: "Noto Sans JP",
    metricCompatWith: "MS Gothic",
    weight: 400,
    style: "normal",
    file: "NotoSansJP-Regular.otf",
    byteLength: 4533028,
    script: "cjk-jp",
  },
  {
    family: "Noto Sans KR",
    metricCompatWith: "Malgun Gothic",
    weight: 400,
    style: "normal",
    file: "NotoSansKR-Regular.otf",
    byteLength: 4644748,
    script: "cjk-kr",
  },
];

const WORD_FAMILY_ALIASES: Readonly<Record<string, string>> = {
  helvetica: "arial",
  times: "times new roman",
  courier: "courier new",
  arimo: "arial",
  "liberation sans": "arial",
  "nimbus sans": "arial",
  "helvetica neue": "arial",
  carlito: "calibri",
  tinos: "times new roman",
  "liberation serif": "times new roman",
  "nimbus roman": "times new roman",
  cousine: "courier new",
  "liberation mono": "courier new",
  "nimbus mono ps": "courier new",
  caladea: "cambria",
  // Simplified Chinese — sans
  simhei: "microsoft yahei",
  dengxian: "microsoft yahei",
  微软雅黑: "microsoft yahei",
  黑体: "microsoft yahei",
  等线: "microsoft yahei",
  // Simplified Chinese — serif
  nsimsun: "simsun",
  fangsong: "simsun",
  kaiti: "simsun",
  宋体: "simsun",
  仿宋: "simsun",
  楷体: "simsun",
  // Traditional Chinese
  微軟正黑體: "microsoft jhenghei",
  pmingliu: "microsoft jhenghei",
  mingliu: "microsoft jhenghei",
  "dfkai-sb": "microsoft jhenghei",
  新細明體: "microsoft jhenghei",
  細明體: "microsoft jhenghei",
  標楷體: "microsoft jhenghei",
  // Japanese
  "ms pgothic": "ms gothic",
  meiryo: "ms gothic",
  "yu gothic": "ms gothic",
  "ｍｓ ゴシック": "ms gothic",
  "ｍｓ ｐゴシック": "ms gothic",
  メイリオ: "ms gothic",
  游ゴシック: "ms gothic",
  "ms mincho": "ms gothic",
  "ms pmincho": "ms gothic",
  "yu mincho": "ms gothic",
  "ｍｓ 明朝": "ms gothic",
  "ｍｓ ｐ明朝": "ms gothic",
  游明朝: "ms gothic",
  // Korean
  "맑은 고딕": "malgun gothic",
  gulim: "malgun gothic",
  dotum: "malgun gothic",
  batang: "malgun gothic",
  gungsuh: "malgun gothic",
  굴림: "malgun gothic",
  돋움: "malgun gothic",
  바탕: "malgun gothic",
  궁서: "malgun gothic",
};

const metricCompatByWordFamily = new Map<string, string>();
for (const face of OFFICE_FALLBACK_FONTS) {
  if (face.metricCompatWith !== undefined) {
    metricCompatByWordFamily.set(face.metricCompatWith.toLowerCase(), face.family);
  }
}

const fallbackFamilyByName = new Map(
  OFFICE_FALLBACK_FONTS.map((face) => [face.family.toLowerCase(), face.family] as const),
);

const UNVENDORED_NOTO_SERIF: Readonly<Record<string, string>> = {
  "noto serif tc": "Noto Sans TC",
  "noto serif jp": "Noto Sans JP",
  "noto serif kr": "Noto Sans KR",
};

function resolveMetricCompatFamily(wordFamily: string): string | undefined {
  const key = wordFamily.trim().toLowerCase();
  return metricCompatByWordFamily.get(WORD_FAMILY_ALIASES[key] ?? key);
}

export function resolveFallbackMetricCompatFace(
  wordFamily: string,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace | undefined {
  const family = resolveMetricCompatFamily(wordFamily);
  if (!family) return undefined;
  const faces = OFFICE_FALLBACK_FONTS.filter((face) => face.family === family);
  const weight = bold ? 700 : 400;
  const style = italic ? "italic" : "normal";
  return (
    faces.find((face) => face.weight === weight && face.style === style) ??
    faces.find((face) => face.weight === 400 && face.style === "normal")
  );
}

export function resolveFallbackFamilyFace(
  family: string,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace | undefined {
  const key = family.trim().toLowerCase();
  const target =
    fallbackFamilyByName.get(key) ??
    UNVENDORED_NOTO_SERIF[key] ??
    resolveMetricCompatFamily(family);
  if (!target) return undefined;
  const weight = bold ? 700 : 400;
  const style = italic ? "italic" : "normal";
  return OFFICE_FALLBACK_FONTS.find(
    (face) => face.family === target && face.weight === weight && face.style === style,
  );
}

export function resolveFallbackScriptFace(
  script: OfficeFallbackScript,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace | undefined {
  const faces = OFFICE_FALLBACK_FONTS.filter((face) => face.script === script);
  if (faces.length === 0) return undefined;
  const weight = bold ? 700 : 400;
  const style = italic ? "italic" : "normal";
  return (
    faces.find((face) => face.weight === weight && face.style === style) ??
    faces.find((face) => face.weight === weight && face.style === "normal") ??
    faces.find((face) => face.weight === 400 && face.style === "normal") ??
    faces[0]
  );
}

function looksSerif(family: string): boolean {
  const lower = family.toLowerCase();
  return (
    lower.includes("antiqua") ||
    lower.includes("bookman") ||
    lower.includes("calisto") ||
    lower.includes("schoolbook") ||
    lower.includes("goudy") ||
    lower.includes("perpetua") ||
    lower.includes("rockwell") ||
    lower.includes("caslon") ||
    lower.includes("constantia") ||
    lower.includes("didot") ||
    lower.includes("baskerville") ||
    lower.includes("times") ||
    lower.includes("georgia") ||
    lower.includes("garamond") ||
    lower.includes("palatino") ||
    lower.includes("bodoni") ||
    lower.includes("cambria") ||
    lower.includes("minion") ||
    lower.includes("mincho") ||
    lower.includes("明朝") ||
    lower.includes("明體") ||
    lower.includes("宋") ||
    lower.includes("ming") ||
    lower.includes("song") ||
    lower.includes("serif")
  );
}

function looksMono(family: string): boolean {
  const lower = family.toLowerCase();
  return (
    lower.includes("consolas") ||
    lower.includes("monaco") ||
    lower.includes("menlo") ||
    lower.includes("console") ||
    lower.includes("andale") ||
    lower.includes("inconsolata") ||
    lower.includes("cascadia") ||
    lower.includes("typewriter") ||
    /(^|[\s-])mono([\s-]|$)/u.test(lower)
  );
}

const LIGHTER_THAN_REGULAR = new Set([
  "thin",
  "hairline",
  "extralight",
  "ultralight",
  "semilight",
  "light",
  "medium",
]);

const HEAVIER_THAN_REGULAR = new Set([
  "black",
  "heavy",
  "extrabold",
  "ultrabold",
  "extrablack",
  "ultra",
]);

export function resolveFallbackLastResortFace(
  family: string,
  bold: boolean,
  italic: boolean,
  office: "word" | "powerpoint" = "powerpoint",
): OfficeFallbackFontFace {
  const words = family.trim().split(/[\s-]+/u);
  if (words.length >= 2) {
    const suffix = words[words.length - 1]!.toLowerCase();
    const stem = words.slice(0, -1).join(" ");
    if (LIGHTER_THAN_REGULAR.has(suffix)) {
      const light = resolveFallbackMetricCompatFace(stem, false, italic);
      if (light) return light;
    }
    if (HEAVIER_THAN_REGULAR.has(suffix)) {
      const heavy = resolveFallbackMetricCompatFace(stem, true, italic);
      if (heavy) return heavy;
    }
  }
  if (looksMono(family)) {
    return resolveFallbackMetricCompatFace("Courier New", bold, italic)!;
  }
  if (family.trim().toLowerCase() === "verdana") {
    return resolveFallbackMetricCompatFace("Montserrat", bold, italic)!;
  }
  const sans = office === "word" ? "Arial" : "Calibri";
  const base = looksSerif(family) ? "Times New Roman" : sans;
  return resolveFallbackMetricCompatFace(base, bold, italic)!;
}

export interface FallbackFontFetchOptions {
  readonly baseUrl?: string | undefined;
  readonly cjkBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly cacheStorage?: CacheStorage | null | undefined;
}

function normalizeBaseUrl(raw: string): string {
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function configuredFontBaseUrls(options?: FallbackFontFetchOptions): {
  readonly baseUrl: string;
  readonly cjkBaseUrl: string;
} {
  const envBase =
    typeof import.meta !== "undefined" ? import.meta.env.VITE_OFFICE_FONTS_BASE_URL?.trim() : "";
  const envCjkBase =
    typeof import.meta !== "undefined"
      ? import.meta.env.VITE_OFFICE_FONTS_CJK_BASE_URL?.trim()
      : "";
  const baseUrl = normalizeBaseUrl(options?.baseUrl || envBase || DEFAULT_OFFICE_FONTS_BASE_URL);
  const cjkBaseUrl = normalizeBaseUrl(
    options?.cjkBaseUrl || envCjkBase || options?.baseUrl || DEFAULT_OFFICE_FONTS_CJK_BASE_URL,
  );
  return { baseUrl, cjkBaseUrl };
}

export function buildFallbackFontUrl(
  face: OfficeFallbackFontFace,
  options?: FallbackFontFetchOptions,
): string {
  const { baseUrl, cjkBaseUrl } = configuredFontBaseUrls(options);
  const root = face.script?.startsWith("cjk-") ? cjkBaseUrl : baseUrl;
  return new URL(face.file, root).href;
}

function validateFallbackFontBytes(face: OfficeFallbackFontFace, bytes: ArrayBuffer): ArrayBuffer {
  if (bytes.byteLength !== face.byteLength) {
    throw new Error(
      `Office fallback font ${face.file} has ${bytes.byteLength} bytes; expected ${face.byteLength}.`,
    );
  }
  return bytes;
}

function fontContentType(fileName: string): string {
  return fileName.endsWith(".otf") ? "font/otf" : "font/ttf";
}

const inMemoryFallbackCache = new Map<string, Promise<ArrayBuffer>>();

async function openFontCache(cacheStorage: CacheStorage | null | undefined): Promise<Cache | null> {
  if (cacheStorage === null) return null;
  const target =
    cacheStorage ?? (typeof globalThis !== "undefined" ? globalThis.caches : undefined);
  if (!target) return null;
  try {
    return await target.open(OFFICE_FONT_CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchAndCacheFallbackFont(
  face: OfficeFallbackFontFace,
  url: string,
  options?: FallbackFontFetchOptions,
): Promise<ArrayBuffer> {
  const cache = await openFontCache(options?.cacheStorage);
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const cachedBytes = await hit.arrayBuffer();
        if (cachedBytes.byteLength === face.byteLength) {
          return cachedBytes;
        }
        await cache.delete(url).catch(() => undefined);
      }
    } catch {
      // Ignore Cache Storage read failures and fall back to network fetch.
    }
  }

  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error(`fetch is unavailable for Office fallback font ${face.file}.`);
  }

  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(REMOTE_FONT_FETCH_TIMEOUT_MS),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch Office fallback font ${face.file}: HTTP ${response.status}.`);
  }
  const bytes = validateFallbackFontBytes(face, await response.arrayBuffer());

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(bytes.slice(0), {
          headers: {
            "Content-Type": fontContentType(face.file),
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        }),
      );
    } catch {
      // Best-effort persistence: quota or opaque storage errors must never break rendering.
    }
  }

  return bytes;
}

/**
 * Fetches a single open-source fallback font on demand, validates its exact byte length, and
 * persists it in browser Cache Storage so subsequent opens stay instant and offline-capable.
 */
export function loadFallbackFontBytes(
  face: OfficeFallbackFontFace,
  options?: FallbackFontFetchOptions,
): Promise<ArrayBuffer> {
  const url = buildFallbackFontUrl(face, options);
  const useSharedCache = options?.fetchImpl === undefined && options?.cacheStorage === undefined;
  if (!useSharedCache) {
    return fetchAndCacheFallbackFont(face, url, options);
  }
  const cacheKey = `${url}|${face.byteLength}`;
  const existing = inMemoryFallbackCache.get(cacheKey);
  if (existing) return existing;

  const pending = fetchAndCacheFallbackFont(face, url, options);
  pending.catch(() => {
    if (inMemoryFallbackCache.get(cacheKey) === pending) {
      inMemoryFallbackCache.delete(cacheKey);
    }
  });
  inMemoryFallbackCache.set(cacheKey, pending);
  return pending;
}
