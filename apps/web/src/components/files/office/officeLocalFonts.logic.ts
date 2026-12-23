export const PPTX_MAX_FONT_BYTES = 32 * 1024 * 1024;

export type OfficeFallbackScript = "hebrew" | "arabic" | "cjk-sc" | "cjk-tc" | "cjk-jp" | "cjk-kr";

export interface LocalFontFace {
  readonly id: string;
  readonly family: string;
  readonly fullName: string;
  readonly postscriptName: string;
  readonly style: string;
  readonly weight: number;
  readonly italic: boolean;
}

export interface LocalFontIndex {
  readonly faces: ReadonlyArray<LocalFontFace>;
  readonly byName: ReadonlyMap<string, ReadonlyArray<LocalFontFace>>;
  readonly exactFamilies: ReadonlySet<string>;
}

/**
 * Normalizes a Word/PowerPoint/Excel font family name for case- and whitespace-insensitive lookup.
 */
function normalizeOfficeFontName(family: string): string {
  return family
    .trim()
    .replace(/^['"]+|['"]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const HIRAGINO_WEIGHT_MAP: Readonly<Record<string, number>> = {
  w0: 100,
  w1: 200,
  w2: 250,
  w3: 400,
  w4: 450,
  w5: 500,
  w6: 600,
  w7: 700,
  w8: 800,
  w9: 900,
};

/**
 * Parses `FontData.style` (plus optional `postscriptName` / `fullName` cues) from the Chromium
 * Local Font Access API into a numeric CSS weight (100..900) and italic flag.
 */
export function parseLocalFontStyle(
  style: string,
  postscriptName = "",
  fullName = "",
): { readonly weight: number; readonly italic: boolean } {
  const lowerStyle = style.trim().toLowerCase();
  const lowerPs = postscriptName.trim().toLowerCase();
  const combined = `${lowerStyle} ${lowerPs} ${fullName.trim().toLowerCase()}`;

  const italic =
    /\b(?:italic|oblique|slanted)\b/u.test(lowerStyle) ||
    /(?:italic|oblique|slanted|斜体)/u.test(combined);

  // Japanese/CJK W0..W9 weights (e.g. Hiragino Sans GB W3 / W6).
  const wMatch = /\b(w[0-9])\b/u.exec(lowerStyle) ?? /[-_](w[0-9])$/u.exec(lowerPs);
  if (wMatch?.[1] && HIRAGINO_WEIGHT_MAP[wMatch[1]] !== undefined) {
    return { weight: HIRAGINO_WEIGHT_MAP[wMatch[1]]!, italic };
  }

  const normalized = lowerStyle.replace(/[\s_-]+/gu, "");
  if (normalized.includes("extrablack") || normalized.includes("ultrablack")) {
    return { weight: 950, italic };
  }
  if (normalized.includes("black") || normalized.includes("heavy")) {
    return { weight: 900, italic };
  }
  if (normalized.includes("extrabold") || normalized.includes("ultrabold")) {
    return { weight: 800, italic };
  }
  if (normalized.includes("semibold") || normalized.includes("demibold") || normalized === "demi") {
    return { weight: 600, italic };
  }
  if (normalized.includes("bold")) {
    return { weight: 700, italic };
  }
  if (normalized.includes("medium")) {
    return { weight: 500, italic };
  }
  if (normalized.includes("extralight") || normalized.includes("ultralight")) {
    return { weight: 200, italic };
  }
  if (normalized.includes("thin") || normalized.includes("hairline")) {
    return { weight: 100, italic };
  }
  if (normalized.includes("semilight")) {
    return { weight: 350, italic };
  }
  if (normalized.includes("light")) {
    return { weight: 300, italic };
  }
  if (
    normalized === "" ||
    normalized === "regular" ||
    normalized === "normal" ||
    normalized === "roman" ||
    normalized === "book" ||
    normalized === "standard" ||
    normalized === "italic" ||
    normalized === "oblique"
  ) {
    return { weight: 400, italic };
  }

  // Fallback to localized Chinese cues in fullName when style is non-standard.
  if (fullName.includes("特黑") || fullName.includes("超粗")) return { weight: 900, italic };
  if (fullName.includes("粗体")) return { weight: 700, italic };
  if (fullName.includes("中粗")) return { weight: 600, italic };
  if (fullName.includes("中黑") || fullName.includes("中等")) return { weight: 500, italic };
  if (fullName.includes("纤黑") || fullName.includes("细体")) return { weight: 300, italic };

  return { weight: 400, italic };
}

const TRAILING_STYLE_SUFFIX_RE =
  /\s+(?:regular|normal|roman|book|bold(?:\s+italic)?|italic|oblique|light|extralight|ultralight|thin|medium|semibold|demibold|extrabold|ultrabold|heavy|black|w[0-9]|常规体?|标准体?|粗体|细体|极细体?|纤黑|中黑体?|中粗体?|特黑|中等|黑体|斜体)$/iu;

function stripTrailingStyleFromFullName(fullName: string, style: string): string | null {
  const trimmedFull = fullName.trim();
  if (!trimmedFull) return null;

  const trimmedStyle = style.trim();
  if (trimmedStyle) {
    const suffix = ` ${trimmedStyle}`;
    if (trimmedFull.toLowerCase().endsWith(suffix.toLowerCase())) {
      const stripped = trimmedFull.slice(0, -suffix.length).trim();
      if (stripped) return stripped;
    }
  }

  const strippedByPattern = trimmedFull.replace(TRAILING_STYLE_SUFFIX_RE, "").trim();
  if (strippedByPattern && strippedByPattern !== trimmedFull) {
    return strippedByPattern;
  }

  return null;
}

/**
 * Extracts all normalized lookup aliases for a `LocalFontFace`.
 * On macOS `FontData.family` is always English (e.g. `PingFang SC`, `STHeiti`), while localized
 * Chinese names appear in `fullName` (e.g. `苹方-简 常规体`, `华文细黑`) and distinct faces like
 * `STXihei` share `family: "STHeiti"` and are identified by `postscriptName`/`fullName`.
 */
export function extractLocalFontAliases(
  face: Pick<LocalFontFace, "family" | "fullName" | "postscriptName" | "style">,
): ReadonlyArray<string> {
  const keys = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    const normalized = normalizeOfficeFontName(raw);
    if (normalized) keys.add(normalized);
  };

  add(face.family);
  add(face.postscriptName);
  add(face.fullName);
  add(stripTrailingStyleFromFullName(face.fullName, face.style));
  return [...keys];
}

/**
 * Additional Chinese/CJK family aliases that BetterOffice's core alias table omits.
 * Maps serif/Kai/FangSong/Zhongsong families to `"SimSun"` (`Noto Serif SC`) and sans families to
 * `"Microsoft YaHei"` (`Noto Sans SC`) so Tier 2 CDN fallbacks preserve serif vs sans distinction.
 */
const CHINESE_FALLBACK_ALIASES: Readonly<Record<string, "SimSun" | "Microsoft YaHei">> = {
  // Serif / Song / Zhongsong
  华文中宋: "SimSun",
  stzhongsong: "SimSun",
  华文宋体: "SimSun",
  stsong: "SimSun",
  新宋体: "SimSun",
  "simsun-extb": "SimSun",
  "songti sc": "SimSun",
  "songti tc": "SimSun",
  "宋体-简": "SimSun",
  "宋体-繁": "SimSun",
  思源宋体: "SimSun",
  "source han serif": "SimSun",
  "source han serif sc": "SimSun",
  "source han serif cn": "SimSun",
  "noto serif sc": "SimSun",
  "noto serif cjk sc": "SimSun",
  方正小标宋简体: "SimSun",
  方正小标宋_gbk: "SimSun",
  方正书宋简体: "SimSun",
  方正书宋_gbk: "SimSun",
  方正宋体: "SimSun",
  "fzxiaobiaosong-b05s": "SimSun",
  "fzshusong-z01s": "SimSun",
  // FangSong
  仿宋_gb2312: "SimSun",
  fangsong_gb2312: "SimSun",
  仿宋_gbk: "SimSun",
  fangsong_gbk: "SimSun",
  华文仿宋: "SimSun",
  stfangsong: "SimSun",
  方正仿宋简体: "SimSun",
  方正仿宋_gbk: "SimSun",
  "fzfangsong-z02s": "SimSun",
  // KaiTi / Calligraphy / Lishu
  楷体_gb2312: "SimSun",
  kaiti_gb2312: "SimSun",
  楷体_gbk: "SimSun",
  kaiti_gbk: "SimSun",
  "kaiti sc": "SimSun",
  "kaiti tc": "SimSun",
  "楷体-简": "SimSun",
  "楷体-繁": "SimSun",
  华文楷体: "SimSun",
  stkaiti: "SimSun",
  标楷体: "SimSun",
  方正楷体简体: "SimSun",
  方正楷体_gbk: "SimSun",
  "fzkaiti-z03s": "SimSun",
  华文行楷: "SimSun",
  stxingkai: "SimSun",
  华文新魏: "SimSun",
  stxinwei: "SimSun",
  华文隶书: "SimSun",
  stliti: "SimSun",
  隶书: "SimSun",
  lisu: "SimSun",
  // Sans / Hei / YaHei / PingFang / DengXian
  "microsoft yahei ui": "Microsoft YaHei",
  "microsoft yahei light": "Microsoft YaHei",
  "微软雅黑 light": "Microsoft YaHei",
  "dengxian light": "Microsoft YaHei",
  "等线 light": "Microsoft YaHei",
  华文黑体: "Microsoft YaHei",
  stheiti: "Microsoft YaHei",
  华文细黑: "Microsoft YaHei",
  stxihei: "Microsoft YaHei",
  "heiti sc": "Microsoft YaHei",
  "heiti tc": "Microsoft YaHei",
  "黑体-简": "Microsoft YaHei",
  "黑体-繁": "Microsoft YaHei",
  苹方: "Microsoft YaHei",
  "苹方-简": "Microsoft YaHei",
  "苹方-繁": "Microsoft YaHei",
  "pingfang sc": "Microsoft YaHei",
  "pingfang tc": "Microsoft YaHei",
  "pingfang hk": "Microsoft YaHei",
  冬青黑体简体中文: "Microsoft YaHei",
  "hiragino sans gb": "Microsoft YaHei",
  幼圆: "Microsoft YaHei",
  youyuan: "Microsoft YaHei",
  方正黑体简体: "Microsoft YaHei",
  方正黑体_gbk: "Microsoft YaHei",
  方正兰亭黑简体: "Microsoft YaHei",
  "fzhei-b01s": "Microsoft YaHei",
  思源黑体: "Microsoft YaHei",
  "source han sans": "Microsoft YaHei",
  "source han sans sc": "Microsoft YaHei",
  "source han sans cn": "Microsoft YaHei",
  "noto sans sc": "Microsoft YaHei",
  "noto sans cjk sc": "Microsoft YaHei",
};

/**
 * Resolves a Chinese/CJK family name that BetterOffice's core alias table does not recognize into
 * one of its known CJK metric-compat aliases (`"SimSun"` or `"Microsoft YaHei"`).
 */
export function resolveChineseFallbackAlias(
  family: string,
): "SimSun" | "Microsoft YaHei" | undefined {
  const key = normalizeOfficeFontName(family);
  const direct = CHINESE_FALLBACK_ALIASES[key];
  if (direct) return direct;

  if (
    key.includes("宋") ||
    key.includes("楷") ||
    key.includes("隶") ||
    key.includes("魏") ||
    key.includes("song") ||
    key.includes("kaiti") ||
    key.includes("fangsong")
  ) {
    return "SimSun";
  }
  if (
    key.includes("黑") ||
    key.includes("雅黑") ||
    key.includes("等线") ||
    key.includes("苹方") ||
    key.includes("幼圆") ||
    key.includes("heiti") ||
    key.includes("yahei") ||
    key.includes("pingfang") ||
    key.includes("dengxian")
  ) {
    return "Microsoft YaHei";
  }
  return undefined;
}

/**
 * Latin families with complete 4-style metric-compatible open-source substitutes.
 * For these families, only prefer a local OS face when it matches the requested bold/italic style
 * so a Regular-only install never strips bold or italic formatting.
 */
const FULL_FOUR_STYLE_LATIN_FAMILIES = new Set([
  "calibri",
  "carlito",
  "cambria",
  "caladea",
  "arial",
  "helvetica",
  "helvetica neue",
  "liberation sans",
  "times new roman",
  "times",
  "liberation serif",
  "courier new",
  "courier",
  "liberation mono",
  "georgia",
  "gelasio",
  "inter",
  "roboto",
  "source sans pro",
  "source sans 3",
  "dm sans",
  "open sans",
  "montserrat",
  "poppins",
]);

const SONG_LOCAL_CHAIN = [
  "simsun",
  "宋体",
  "songti sc",
  "宋体-简",
  "stsong",
  "华文宋体",
  "nsimsun",
  "新宋体",
  "noto serif sc",
  "source han serif sc",
] as const;

const ZHONGSONG_LOCAL_CHAIN = [
  "stzhongsong",
  "华文中宋",
  "方正小标宋简体",
  "方正小标宋_gbk",
  ...SONG_LOCAL_CHAIN,
] as const;

const KAITI_LOCAL_CHAIN = [
  "kaiti_gb2312",
  "楷体_gb2312",
  "kaiti",
  "楷体",
  "kaiti sc",
  "楷体-简",
  "stkaiti",
  "华文楷体",
] as const;

const FANGSONG_LOCAL_CHAIN = [
  "fangsong_gb2312",
  "仿宋_gb2312",
  "fangsong",
  "仿宋",
  "stfangsong",
  "华文仿宋",
  ...SONG_LOCAL_CHAIN,
] as const;

// Prefer STHeiti (13 MB) and PingFang SC (12.6 MB) ahead of Heiti SC (52.8 MB, which exceeds
// BetterOffice PPTX WASM's 32 MiB per-font resource limit on macOS).
const HEITI_LOCAL_CHAIN = [
  "simhei",
  "黑体",
  "stheiti",
  "华文黑体",
  "stxihei",
  "华文细黑",
  "pingfang sc",
  "苹方-简",
  "microsoft yahei",
  "微软雅黑",
  "heiti sc",
  "黑体-简",
] as const;

const YAHEI_LOCAL_CHAIN = [
  "microsoft yahei",
  "微软雅黑",
  "dengxian",
  "等线",
  "pingfang sc",
  "苹方-简",
  "hiragino sans gb",
  "冬青黑体简体中文",
  "stheiti",
  "simhei",
  "黑体",
  "heiti sc",
] as const;

const TC_LOCAL_CHAIN = [
  "microsoft jhenghei",
  "微軟正黑體",
  "pingfang tc",
  "苹方-繁",
  "pingfang hk",
  "songti tc",
  "heiti tc",
  "noto sans tc",
] as const;

const JP_SANS_LOCAL_CHAIN = [
  "yu gothic",
  "游ゴシック",
  "meiryo",
  "メイリオ",
  "ms pgothic",
  "ms gothic",
  "hiragino sans",
  "hiragino kaku gothic pron",
  "noto sans jp",
] as const;

const JP_SERIF_LOCAL_CHAIN = [
  "yu mincho",
  "游明朝",
  "ms pmincho",
  "ms mincho",
  "hiragino mincho pron",
  ...JP_SANS_LOCAL_CHAIN,
] as const;

const KR_LOCAL_CHAIN = [
  "malgun gothic",
  "맑은 고딕",
  "apple sd gothic neo",
  "gulim",
  "dotum",
  "noto sans kr",
] as const;

const CROSS_OS_LOCAL_CHAINS: Readonly<Record<string, ReadonlyArray<string>>> = {
  // Song
  simsun: SONG_LOCAL_CHAIN,
  宋体: SONG_LOCAL_CHAIN,
  nsimsun: SONG_LOCAL_CHAIN,
  新宋体: SONG_LOCAL_CHAIN,
  "simsun-extb": SONG_LOCAL_CHAIN,
  "songti sc": SONG_LOCAL_CHAIN,
  "宋体-简": SONG_LOCAL_CHAIN,
  stsong: SONG_LOCAL_CHAIN,
  华文宋体: SONG_LOCAL_CHAIN,
  方正书宋简体: SONG_LOCAL_CHAIN,
  方正书宋_gbk: SONG_LOCAL_CHAIN,
  方正宋体: SONG_LOCAL_CHAIN,
  // Zhongsong / Xiaobiaosong
  华文中宋: ZHONGSONG_LOCAL_CHAIN,
  stzhongsong: ZHONGSONG_LOCAL_CHAIN,
  方正小标宋简体: ZHONGSONG_LOCAL_CHAIN,
  方正小标宋_gbk: ZHONGSONG_LOCAL_CHAIN,
  "fzxiaobiaosong-b05s": ZHONGSONG_LOCAL_CHAIN,
  // KaiTi
  楷体: KAITI_LOCAL_CHAIN,
  kaiti: KAITI_LOCAL_CHAIN,
  楷体_gb2312: KAITI_LOCAL_CHAIN,
  kaiti_gb2312: KAITI_LOCAL_CHAIN,
  楷体_gbk: KAITI_LOCAL_CHAIN,
  kaiti_gbk: KAITI_LOCAL_CHAIN,
  "kaiti sc": KAITI_LOCAL_CHAIN,
  "楷体-简": KAITI_LOCAL_CHAIN,
  华文楷体: KAITI_LOCAL_CHAIN,
  stkaiti: KAITI_LOCAL_CHAIN,
  方正楷体简体: KAITI_LOCAL_CHAIN,
  方正楷体_gbk: KAITI_LOCAL_CHAIN,
  // FangSong
  仿宋: FANGSONG_LOCAL_CHAIN,
  fangsong: FANGSONG_LOCAL_CHAIN,
  仿宋_gb2312: FANGSONG_LOCAL_CHAIN,
  fangsong_gb2312: FANGSONG_LOCAL_CHAIN,
  仿宋_gbk: FANGSONG_LOCAL_CHAIN,
  fangsong_gbk: FANGSONG_LOCAL_CHAIN,
  华文仿宋: FANGSONG_LOCAL_CHAIN,
  stfangsong: FANGSONG_LOCAL_CHAIN,
  方正仿宋简体: FANGSONG_LOCAL_CHAIN,
  方正仿宋_gbk: FANGSONG_LOCAL_CHAIN,
  // HeiTi
  黑体: HEITI_LOCAL_CHAIN,
  simhei: HEITI_LOCAL_CHAIN,
  华文黑体: HEITI_LOCAL_CHAIN,
  stheiti: HEITI_LOCAL_CHAIN,
  华文细黑: HEITI_LOCAL_CHAIN,
  stxihei: HEITI_LOCAL_CHAIN,
  "heiti sc": HEITI_LOCAL_CHAIN,
  "黑体-简": HEITI_LOCAL_CHAIN,
  方正黑体简体: HEITI_LOCAL_CHAIN,
  方正黑体_gbk: HEITI_LOCAL_CHAIN,
  // YaHei / DengXian / PingFang
  微软雅黑: YAHEI_LOCAL_CHAIN,
  "microsoft yahei": YAHEI_LOCAL_CHAIN,
  "microsoft yahei ui": YAHEI_LOCAL_CHAIN,
  等线: YAHEI_LOCAL_CHAIN,
  dengxian: YAHEI_LOCAL_CHAIN,
  苹方: YAHEI_LOCAL_CHAIN,
  "苹方-简": YAHEI_LOCAL_CHAIN,
  "pingfang sc": YAHEI_LOCAL_CHAIN,
  冬青黑体简体中文: YAHEI_LOCAL_CHAIN,
  "hiragino sans gb": YAHEI_LOCAL_CHAIN,
  // Traditional Chinese
  "microsoft jhenghei": TC_LOCAL_CHAIN,
  微軟正黑體: TC_LOCAL_CHAIN,
  pmingliu: TC_LOCAL_CHAIN,
  mingliu: TC_LOCAL_CHAIN,
  新細明體: TC_LOCAL_CHAIN,
  細明體: TC_LOCAL_CHAIN,
  標楷體: ["biaukaitc", "biaukaihk", "kaiti tc", ...TC_LOCAL_CHAIN],
  "dfkai-sb": ["biaukaitc", "biaukaihk", "kaiti tc", ...TC_LOCAL_CHAIN],
  // Japanese
  "yu gothic": JP_SANS_LOCAL_CHAIN,
  游ゴシック: JP_SANS_LOCAL_CHAIN,
  meiryo: JP_SANS_LOCAL_CHAIN,
  メイリオ: JP_SANS_LOCAL_CHAIN,
  "ms gothic": JP_SANS_LOCAL_CHAIN,
  "ms pgothic": JP_SANS_LOCAL_CHAIN,
  "yu mincho": JP_SERIF_LOCAL_CHAIN,
  游明朝: JP_SERIF_LOCAL_CHAIN,
  "ms mincho": JP_SERIF_LOCAL_CHAIN,
  "ms pmincho": JP_SERIF_LOCAL_CHAIN,
  // Korean
  "malgun gothic": KR_LOCAL_CHAIN,
  "맑은 고딕": KR_LOCAL_CHAIN,
  gulim: KR_LOCAL_CHAIN,
  dotum: KR_LOCAL_CHAIN,
  batang: KR_LOCAL_CHAIN,
  gungsuh: KR_LOCAL_CHAIN,
};

const SCRIPT_LOCAL_CHAINS: Readonly<Record<OfficeFallbackScript, ReadonlyArray<string>>> = {
  "cjk-sc": [
    "microsoft yahei",
    "pingfang sc",
    "stheiti",
    "hiragino sans gb",
    "dengxian",
    "songti sc",
    "simsun",
    "noto sans sc",
    "source han sans sc",
  ],
  "cjk-tc": [
    "microsoft jhenghei",
    "pingfang tc",
    "pingfang hk",
    "songti tc",
    "noto sans tc",
    "source han sans tc",
  ],
  "cjk-jp": [
    "yu gothic",
    "meiryo",
    "hiragino sans",
    "hiragino kaku gothic pron",
    "ms gothic",
    "hiragino mincho pron",
    "noto sans jp",
    "source han sans jp",
  ],
  "cjk-kr": ["malgun gothic", "apple sd gothic neo", "gulim", "noto sans kr", "source han sans kr"],
  arabic: ["geeza pro", "segoe ui", "tahoma", "arial", "noto sans arabic"],
  hebrew: ["arial hebrew", "lucida grande", "arial", "tahoma", "noto sans hebrew"],
};

export function buildLocalFontIndex(faces: ReadonlyArray<LocalFontFace>): LocalFontIndex {
  const byName = new Map<string, LocalFontFace[]>();
  const exactFamilies = new Set<string>();

  const addKey = (key: string, face: LocalFontFace) => {
    const list = byName.get(key);
    if (list) {
      if (!list.includes(face)) list.push(face);
    } else {
      byName.set(key, [face]);
    }
  };

  for (const face of faces) {
    const normalizedFamily = normalizeOfficeFontName(face.family);
    if (normalizedFamily) exactFamilies.add(normalizedFamily);
    for (const alias of extractLocalFontAliases(face)) {
      addKey(alias, face);
    }
  }

  return { faces, byName, exactFamilies };
}

function isBoldWeight(weight: number): boolean {
  return weight >= 600;
}

function scoreLocalFace(face: LocalFontFace, bold: boolean, italic: boolean): number {
  const targetWeight = bold ? 700 : 400;
  let penalty = 0;
  if (face.italic !== italic) {
    penalty += 10_000;
  }
  if (isBoldWeight(face.weight) !== bold) {
    penalty += 2_000;
  }
  penalty += Math.abs(face.weight - targetWeight);
  return penalty;
}

function rankLocalFaces(
  candidates: ReadonlyArray<LocalFontFace>,
  bold: boolean,
  italic: boolean,
  requireExactStyle: boolean,
): ReadonlyArray<LocalFontFace> {
  const filtered = requireExactStyle
    ? candidates.filter((face) => face.italic === italic && isBoldWeight(face.weight) === bold)
    : [...candidates];
  return filtered.toSorted(
    (left, right) => scoreLocalFace(left, bold, italic) - scoreLocalFace(right, bold, italic),
  );
}

function lookupCandidateKeys(key: string): ReadonlyArray<string> {
  const keys: string[] = [key];
  const stripped = key.replace(/(?:_gb2312|_gbk|简体)$/u, "").trim();
  if (stripped && stripped !== key) {
    keys.push(stripped);
  }
  const chain = CROSS_OS_LOCAL_CHAINS[key] ?? CROSS_OS_LOCAL_CHAINS[stripped];
  if (chain) {
    for (const alias of chain) {
      if (!keys.includes(alias)) keys.push(alias);
    }
  }
  return keys;
}

/**
 * Returns ordered local OS font candidates matching a document-requested family.
 * Used by both Word (takes the best match) and PowerPoint (walks candidates so a >32 MiB bold face
 * like macOS `Kaiti SC Bold` falls back cleanly to `Kaiti SC Regular` or the next family).
 */
export function resolveLocalFontCandidates(
  index: LocalFontIndex | null | undefined,
  family: string,
  bold: boolean,
  italic: boolean,
): ReadonlyArray<LocalFontFace> {
  if (!index || index.faces.length === 0) return [];
  const key = normalizeOfficeFontName(family);
  if (!key) return [];

  const requireExactStyle = FULL_FOUR_STYLE_LATIN_FAMILIES.has(key);
  const ordered: LocalFontFace[] = [];
  const seenIds = new Set<string>();

  for (const candidateKey of lookupCandidateKeys(key)) {
    const matches = index.byName.get(candidateKey);
    if (!matches || matches.length === 0) continue;
    for (const face of rankLocalFaces(matches, bold, italic, requireExactStyle)) {
      if (seenIds.has(face.id)) continue;
      seenIds.add(face.id);
      ordered.push(face);
    }
  }

  return ordered;
}

export function resolveLocalFont(
  index: LocalFontIndex | null | undefined,
  family: string,
  bold: boolean,
  italic: boolean,
): LocalFontFace | undefined {
  return resolveLocalFontCandidates(index, family, bold, italic)[0];
}

export function resolveLocalScriptFallbackCandidates(
  index: LocalFontIndex | null | undefined,
  script: OfficeFallbackScript,
  bold: boolean,
  italic: boolean,
): ReadonlyArray<LocalFontFace> {
  if (!index || index.faces.length === 0) return [];
  const ordered: LocalFontFace[] = [];
  const seenIds = new Set<string>();

  for (const candidateKey of SCRIPT_LOCAL_CHAINS[script]) {
    const matches = index.byName.get(candidateKey);
    if (!matches || matches.length === 0) continue;
    for (const face of rankLocalFaces(matches, bold, italic, false)) {
      if (seenIds.has(face.id)) continue;
      seenIds.add(face.id);
      ordered.push(face);
    }
  }

  return ordered;
}

export function resolveLocalScriptFallback(
  index: LocalFontIndex | null | undefined,
  script: OfficeFallbackScript,
  bold: boolean,
  italic: boolean,
): LocalFontFace | undefined {
  return resolveLocalScriptFallbackCandidates(index, script, bold, italic)[0];
}

function looksMonoFamily(family: string): boolean {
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

function looksSerifFamily(family: string): boolean {
  const lower = family.toLowerCase();
  return (
    lower.includes("times") ||
    lower.includes("georgia") ||
    lower.includes("garamond") ||
    lower.includes("palatino") ||
    lower.includes("baskerville") ||
    lower.includes("cambria") ||
    lower.includes("mincho") ||
    lower.includes("明朝") ||
    lower.includes("明體") ||
    lower.includes("宋") ||
    lower.includes("song") ||
    lower.includes("serif")
  );
}

/**
 * Picks a locally installed OS last-resort Latin face (mono, serif, or sans) so unknown document
 * families stay local and avoid unnecessary network fetches when the OS already ships core fonts.
 */
export function resolveLocalLastResort(
  index: LocalFontIndex | null | undefined,
  family: string,
  bold: boolean,
  italic: boolean,
): LocalFontFace | undefined {
  if (!index || index.faces.length === 0) return undefined;
  const chain = looksMonoFamily(family)
    ? ["courier new", "menlo", "consolas", "liberation mono"]
    : looksSerifFamily(family)
      ? ["times new roman", "georgia", "liberation serif"]
      : ["arial", "helvetica neue", "segoe ui", "liberation sans"];

  for (const candidateKey of chain) {
    const matches = index.byName.get(candidateKey);
    if (!matches || matches.length === 0) continue;
    const exact = rankLocalFaces(matches, bold, italic, true)[0];
    if (exact) return exact;
  }
  return undefined;
}

/**
 * Returns true when the browser/OS natively has the exact requested CSS family name installed,
 * letting Canvas-based viewers (like Excel) use the OS font directly without cloning into
 * `document.fonts`.
 */
export function hasExactLocalFamily(
  index: LocalFontIndex | null | undefined,
  family: string,
): boolean {
  if (!index) return false;
  const key = normalizeOfficeFontName(family);
  return key.length > 0 && index.exactFamilies.has(key);
}
