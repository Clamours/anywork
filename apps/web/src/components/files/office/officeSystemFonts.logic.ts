import type { OfficeSystemFontFace } from "@t3tools/contracts";

/**
 * Normalizes a Word/PowerPoint/Excel font family name for case- and whitespace-insensitive lookup.
 */
export function normalizeOfficeFontName(family: string): string {
  return family
    .trim()
    .replace(/^['"]+|['"]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Additional Chinese/CJK family aliases that `@betteroffice/fonts` omits from `WORD_FAMILY_ALIASES`.
 * Maps serif/Kai/FangSong/Zhongsong families to `"SimSun"` (`Noto Serif SC`) and sans families to
 * `"Microsoft YaHei"` (`Noto Sans SC`) so offline/Linux fallbacks preserve serif vs sans distinction.
 */
const CHINESE_BUNDLED_FALLBACK_ALIASES: Readonly<Record<string, "SimSun" | "Microsoft YaHei">> = {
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
 * Resolves a Chinese/CJK family name that `@betteroffice/fonts` does not recognize into one of its
 * known bundled CJK metric-compat aliases (`"SimSun"` or `"Microsoft YaHei"`).
 */
export function resolveChineseBundledAlias(
  family: string,
): "SimSun" | "Microsoft YaHei" | undefined {
  const key = normalizeOfficeFontName(family);
  const direct = CHINESE_BUNDLED_FALLBACK_ALIASES[key];
  if (direct) return direct;

  // Heuristic for regional/Foundry Chinese variants (e.g., 方正小标宋, 华文中宋, *_GB2312).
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
 * Latin families that `@betteroffice/fonts` already ships with complete 4-style metric-compatible
 * substitutes. For these families, only prefer a host face when it matches the requested bold and
 * italic style so a Regular-only host install never strips bold or italic formatting.
 */
const FULL_BUNDLED_LATIN_FAMILIES = new Set([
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

const SONG_HOST_CHAIN = [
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

const ZHONGSONG_HOST_CHAIN = [
  "stzhongsong",
  "华文中宋",
  "方正小标宋简体",
  "方正小标宋_gbk",
  ...SONG_HOST_CHAIN,
] as const;

const KAITI_HOST_CHAIN = [
  "kaiti_gb2312",
  "楷体_gb2312",
  "kaiti",
  "楷体",
  "kaiti sc",
  "楷体-简",
  "stkaiti",
  "华文楷体",
] as const;

const FANGSONG_HOST_CHAIN = [
  "fangsong_gb2312",
  "仿宋_gb2312",
  "fangsong",
  "仿宋",
  "stfangsong",
  "华文仿宋",
  ...SONG_HOST_CHAIN,
] as const;

const HEITI_HOST_CHAIN = [
  "simhei",
  "黑体",
  "heiti sc",
  "黑体-简",
  "stheiti",
  "华文黑体",
  "stxihei",
  "华文细黑",
  "pingfang sc",
  "苹方-简",
  "microsoft yahei",
  "微软雅黑",
] as const;

const YAHEI_HOST_CHAIN = [
  "microsoft yahei",
  "微软雅黑",
  "dengxian",
  "等线",
  "pingfang sc",
  "苹方-简",
  "hiragino sans gb",
  "冬青黑体简体中文",
  "heiti sc",
  "simhei",
  "黑体",
] as const;

const CROSS_OS_HOST_CHAINS: Readonly<Record<string, ReadonlyArray<string>>> = {
  // Song
  simsun: SONG_HOST_CHAIN,
  宋体: SONG_HOST_CHAIN,
  nsimsun: SONG_HOST_CHAIN,
  新宋体: SONG_HOST_CHAIN,
  "simsun-extb": SONG_HOST_CHAIN,
  "songti sc": SONG_HOST_CHAIN,
  "宋体-简": SONG_HOST_CHAIN,
  stsong: SONG_HOST_CHAIN,
  华文宋体: SONG_HOST_CHAIN,
  方正书宋简体: SONG_HOST_CHAIN,
  方正书宋_gbk: SONG_HOST_CHAIN,
  方正宋体: SONG_HOST_CHAIN,
  // Zhongsong / Xiaobiaosong
  华文中宋: ZHONGSONG_HOST_CHAIN,
  stzhongsong: ZHONGSONG_HOST_CHAIN,
  方正小标宋简体: ZHONGSONG_HOST_CHAIN,
  方正小标宋_gbk: ZHONGSONG_HOST_CHAIN,
  "fzxiaobiaosong-b05s": ZHONGSONG_HOST_CHAIN,
  // KaiTi
  楷体: KAITI_HOST_CHAIN,
  kaiti: KAITI_HOST_CHAIN,
  楷体_gb2312: KAITI_HOST_CHAIN,
  kaiti_gb2312: KAITI_HOST_CHAIN,
  楷体_gbk: KAITI_HOST_CHAIN,
  kaiti_gbk: KAITI_HOST_CHAIN,
  "kaiti sc": KAITI_HOST_CHAIN,
  "楷体-简": KAITI_HOST_CHAIN,
  华文楷体: KAITI_HOST_CHAIN,
  stkaiti: KAITI_HOST_CHAIN,
  方正楷体简体: KAITI_HOST_CHAIN,
  方正楷体_gbk: KAITI_HOST_CHAIN,
  // FangSong
  仿宋: FANGSONG_HOST_CHAIN,
  fangsong: FANGSONG_HOST_CHAIN,
  仿宋_gb2312: FANGSONG_HOST_CHAIN,
  fangsong_gb2312: FANGSONG_HOST_CHAIN,
  仿宋_gbk: FANGSONG_HOST_CHAIN,
  fangsong_gbk: FANGSONG_HOST_CHAIN,
  华文仿宋: FANGSONG_HOST_CHAIN,
  stfangsong: FANGSONG_HOST_CHAIN,
  方正仿宋简体: FANGSONG_HOST_CHAIN,
  方正仿宋_gbk: FANGSONG_HOST_CHAIN,
  // HeiTi
  黑体: HEITI_HOST_CHAIN,
  simhei: HEITI_HOST_CHAIN,
  华文黑体: HEITI_HOST_CHAIN,
  stheiti: HEITI_HOST_CHAIN,
  华文细黑: HEITI_HOST_CHAIN,
  stxihei: HEITI_HOST_CHAIN,
  "heiti sc": HEITI_HOST_CHAIN,
  "黑体-简": HEITI_HOST_CHAIN,
  方正黑体简体: HEITI_HOST_CHAIN,
  方正黑体_gbk: HEITI_HOST_CHAIN,
  // YaHei / DengXian / PingFang
  微软雅黑: YAHEI_HOST_CHAIN,
  "microsoft yahei": YAHEI_HOST_CHAIN,
  "microsoft yahei ui": YAHEI_HOST_CHAIN,
  等线: YAHEI_HOST_CHAIN,
  dengxian: YAHEI_HOST_CHAIN,
  苹方: YAHEI_HOST_CHAIN,
  "苹方-简": YAHEI_HOST_CHAIN,
  "pingfang sc": YAHEI_HOST_CHAIN,
  冬青黑体简体中文: YAHEI_HOST_CHAIN,
  "hiragino sans gb": YAHEI_HOST_CHAIN,
};

export interface HostSystemFontIndex {
  readonly faces: ReadonlyArray<OfficeSystemFontFace>;
  readonly byName: ReadonlyMap<string, ReadonlyArray<OfficeSystemFontFace>>;
}

export function buildHostSystemFontIndex(
  faces: ReadonlyArray<OfficeSystemFontFace>,
): HostSystemFontIndex {
  const mutable = new Map<string, OfficeSystemFontFace[]>();
  const addKey = (raw: string, face: OfficeSystemFontFace) => {
    const key = normalizeOfficeFontName(raw);
    if (!key) return;
    const list = mutable.get(key);
    if (list) {
      if (!list.includes(face)) list.push(face);
    } else {
      mutable.set(key, [face]);
    }
  };
  for (const face of faces) {
    addKey(face.family, face);
    for (const alias of face.names) {
      addKey(alias, face);
    }
  }
  return { faces, byName: mutable };
}

function isBoldWeight(weight: number): boolean {
  return weight >= 600;
}

function scoreHostFace(face: OfficeSystemFontFace, bold: boolean, italic: boolean): number {
  const targetWeight = bold ? 700 : 400;
  let penalty = 0;
  if (face.italic !== italic) {
    penalty += 10_000;
  }
  if (isBoldWeight(face.weight) !== bold) {
    penalty += 2_000;
  }
  penalty += Math.abs(face.weight - targetWeight);
  // Prefer TTF slightly over OTF on exact ties because TrueType outlines are faster to rasterize.
  if (face.format === "otf") {
    penalty += 1;
  }
  return penalty;
}

function pickBestFace(
  candidates: ReadonlyArray<OfficeSystemFontFace>,
  bold: boolean,
  italic: boolean,
  requireExactStyle: boolean,
): OfficeSystemFontFace | undefined {
  let best: OfficeSystemFontFace | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const face of candidates) {
    if (requireExactStyle && (face.italic !== italic || isBoldWeight(face.weight) !== bold)) {
      continue;
    }
    const score = scoreHostFace(face, bold, italic);
    if (score < bestScore) {
      best = face;
      bestScore = score;
    }
  }
  return best;
}

function lookupCandidateKeys(key: string): ReadonlyArray<string> {
  const keys: string[] = [key];
  const stripped = key.replace(/(?:_gb2312|_gbk|简体)$/u, "").trim();
  if (stripped && stripped !== key) {
    keys.push(stripped);
  }
  const chain = CROSS_OS_HOST_CHAINS[key] ?? CROSS_OS_HOST_CHAINS[stripped];
  if (chain) {
    for (const alias of chain) {
      if (!keys.includes(alias)) keys.push(alias);
    }
  }
  return keys;
}

/**
 * Matches a document-requested font family against the host system font catalog, supporting exact
 * localized names (e.g. `华文中宋` / `STZhongsong`) and cross-OS CJK equivalents (e.g. Windows
 * `SimSun`/`楷体_GB2312`/`仿宋_GB2312` mapped to macOS `Songti SC`/`Kaiti SC`/`STFangsong`).
 */
export function resolveHostSystemFont(
  index: HostSystemFontIndex | null | undefined,
  family: string,
  bold: boolean,
  italic: boolean,
): OfficeSystemFontFace | undefined {
  if (!index || index.faces.length === 0) return undefined;
  const key = normalizeOfficeFontName(family);
  if (!key) return undefined;

  const requireExactStyle = FULL_BUNDLED_LATIN_FAMILIES.has(key);
  for (const candidateKey of lookupCandidateKeys(key)) {
    const matches = index.byName.get(candidateKey);
    if (!matches || matches.length === 0) continue;
    const picked = pickBestFace(matches, bold, italic, requireExactStyle);
    if (picked) return picked;
  }
  return undefined;
}
