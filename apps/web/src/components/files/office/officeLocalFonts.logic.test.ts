import JSZip from "jszip";
import { describe, expect, it, vi } from "vite-plus/test";

import { sheetFace, wordFonts } from "./fonts";
import {
  buildFallbackFontUrl,
  loadFallbackFontBytes,
  OFFICE_FALLBACK_FONTS,
  OFFICE_FONT_CACHE_NAME,
} from "./officeFallbackFonts";
import type { OfficeLocalFontSource } from "./officeLocalFonts";
import {
  buildLocalFontIndex,
  extractLocalFontAliases,
  hasExactLocalFamily,
  parseLocalFontStyle,
  PPTX_MAX_FONT_BYTES,
  resolveChineseFallbackAlias,
  resolveLocalFont,
  resolveLocalFontCandidates,
  resolveLocalLastResort,
  resolveLocalScriptFallback,
  type LocalFontFace,
} from "./officeLocalFonts.logic";
import { preparePptxFonts } from "./pptxFonts";

function localFace(
  family: string,
  style: string,
  postscriptName: string,
  fullName = `${family} ${style}`,
): LocalFontFace {
  const { weight, italic } = parseLocalFontStyle(style, postscriptName, fullName);
  return {
    id: postscriptName,
    family,
    fullName,
    postscriptName,
    style,
    weight,
    italic,
  };
}

function makeFakeCacheStorage(): {
  readonly storage: CacheStorage;
  readonly store: Map<string, Response>;
} {
  const store = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (key: RequestInfo | URL) => {
      const url = typeof key === "string" ? key : key instanceof URL ? key.href : key.url;
      return store.get(url)?.clone();
    }),
    put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
      const url = typeof key === "string" ? key : key instanceof URL ? key.href : key.url;
      store.set(url, response.clone());
    }),
    delete: vi.fn(async (key: RequestInfo | URL) => {
      const url = typeof key === "string" ? key : key instanceof URL ? key.href : key.url;
      return store.delete(url);
    }),
  } as unknown as Cache;

  const storage = {
    open: vi.fn(async (name: string) => {
      expect(name).toBe(OFFICE_FONT_CACHE_NAME);
      return cache;
    }),
  } as unknown as CacheStorage;

  return { storage, store };
}

describe("officeLocalFonts.logic", () => {
  it("parses Chromium Local Font Access style strings including W0..W9 and localized cues", () => {
    expect(parseLocalFontStyle("Regular")).toEqual({ weight: 400, italic: false });
    expect(parseLocalFontStyle("Semibold")).toEqual({ weight: 600, italic: false });
    expect(parseLocalFontStyle("Bold Italic")).toEqual({ weight: 700, italic: true });
    expect(parseLocalFontStyle("W3", "HiraginoSansGB-W3")).toEqual({ weight: 400, italic: false });
    expect(parseLocalFontStyle("W6", "HiraginoSansGB-W6")).toEqual({ weight: 600, italic: false });
    expect(parseLocalFontStyle("Extralight")).toEqual({ weight: 200, italic: false });
    expect(parseLocalFontStyle("Heavy")).toEqual({ weight: 900, italic: false });
  });

  it("indexes English family, postscriptName, and localized Chinese fullName stem on macOS", () => {
    const pingFang = localFace("PingFang SC", "Regular", "PingFangSC-Regular", "苹方-简 常规体");
    const xihei = localFace("STHeiti", "Light", "STXihei", "华文细黑");
    const hiragino = localFace(
      "Hiragino Sans GB",
      "W3",
      "HiraginoSansGB-W3",
      "冬青黑体简体中文 W3",
    );

    expect(extractLocalFontAliases(pingFang)).toEqual(
      expect.arrayContaining(["pingfang sc", "pingfangsc-regular", "苹方-简"]),
    );
    expect(extractLocalFontAliases(xihei)).toEqual(
      expect.arrayContaining(["stheiti", "stxihei", "华文细黑"]),
    );
    expect(extractLocalFontAliases(hiragino)).toEqual(
      expect.arrayContaining(["hiragino sans gb", "hiraginosansgb-w3", "冬青黑体简体中文"]),
    );
  });

  it("resolves cross-OS Chinese families and prefers STHeiti/PingFang ahead of 52 MB Heiti SC", () => {
    const songtiReg = localFace("Songti SC", "Regular", "STSongti-SC-Regular", "宋体-简 常规体");
    const songtiBold = localFace("Songti SC", "Bold", "STSongti-SC-Bold", "宋体-简 粗体");
    const kaitiReg = localFace("Kaiti SC", "Regular", "STKaitiSC-Regular", "楷体-简 常规体");
    const kaitiBold = localFace("Kaiti SC", "Bold", "STKaitiSC-Bold", "楷体-简 粗体");
    const fangsong = localFace("STFangsong", "Regular", "STFangsong", "华文仿宋");
    const stHeiti = localFace("STHeiti", "Regular", "STHeiti", "华文黑体");
    const heitiSc = localFace("Heiti SC", "Medium", "STHeitiSC-Medium", "黑体-简 中等");
    const pingFangReg = localFace("PingFang SC", "Regular", "PingFangSC-Regular", "苹方-简 常规体");
    const pingFangSemi = localFace(
      "PingFang SC",
      "Semibold",
      "PingFangSC-Semibold",
      "苹方-简 中粗体",
    );
    const index = buildLocalFontIndex([
      songtiReg,
      songtiBold,
      kaitiReg,
      kaitiBold,
      fangsong,
      stHeiti,
      heitiSc,
      pingFangReg,
      pingFangSemi,
    ]);

    expect(resolveLocalFont(index, "宋体", false, false)).toBe(songtiReg);
    expect(resolveLocalFont(index, "宋体", true, false)).toBe(songtiBold);
    expect(resolveLocalFont(index, "楷体_GB2312", false, false)).toBe(kaitiReg);
    expect(resolveLocalFont(index, "仿宋_GB2312", false, false)).toBe(fangsong);
    expect(resolveLocalFont(index, "微软雅黑", true, false)).toBe(pingFangSemi);
    expect(resolveLocalFont(index, "黑体", false, false)).toBe(stHeiti);

    // Bold Kaiti candidates include Regular immediately after Bold so PPTX can skip >32 MiB Bold.
    expect(resolveLocalFontCandidates(index, "楷体", true, false).slice(0, 2)).toEqual([
      kaitiBold,
      kaitiReg,
    ]);
    expect(resolveLocalScriptFallback(index, "cjk-sc", false, false)).toBe(pingFangReg);
    expect(hasExactLocalFamily(index, "PingFang SC")).toBe(true);
    expect(hasExactLocalFamily(index, "微软雅黑")).toBe(false);
  });

  it("requires exact bold/italic match for 4-style Latin families and resolves local last-resort faces", () => {
    const timesReg = localFace("Times New Roman", "Regular", "TimesNewRomanPSMT");
    const arialReg = localFace("Arial", "Regular", "ArialMT");
    const arialBold = localFace("Arial", "Bold", "Arial-BoldMT");
    const index = buildLocalFontIndex([timesReg, arialReg, arialBold]);

    expect(resolveLocalFont(index, "Times New Roman", false, false)).toBe(timesReg);
    expect(resolveLocalFont(index, "Times New Roman", true, false)).toBeUndefined();
    expect(resolveLocalLastResort(index, "Unknown Sans", true, false)).toBe(arialBold);
    expect(resolveLocalLastResort(index, "Unknown Serif", false, false)).toBe(timesReg);
  });

  it("maps unbundled Chinese names to SimSun or Microsoft YaHei for Tier 2 CDN fallbacks", () => {
    expect(resolveChineseFallbackAlias("华文中宋")).toBe("SimSun");
    expect(resolveChineseFallbackAlias("楷体_GB2312")).toBe("SimSun");
    expect(resolveChineseFallbackAlias("仿宋_GB2312")).toBe("SimSun");
    expect(resolveChineseFallbackAlias("PingFang SC")).toBe("Microsoft YaHei");
    expect(resolveChineseFallbackAlias("华文细黑")).toBe("Microsoft YaHei");
    expect(resolveChineseFallbackAlias("Calibri")).toBeUndefined();
  });
});

describe("officeFallbackFonts + unified Office font resolution", () => {
  it("fetches a missing fallback font once, validates byte length, and serves offline from Cache Storage", async () => {
    const face = OFFICE_FALLBACK_FONTS.find(
      (entry) => entry.file === "NotoSansHebrew-Regular.ttf",
    )!;
    const validBytes = new Uint8Array(face.byteLength);
    validBytes[0] = 0x00;
    validBytes[1] = 0x01;
    const { storage } = makeFakeCacheStorage();
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(validBytes.buffer, {
          status: 200,
          headers: { "Content-Type": "font/ttf" },
        }),
    );

    const first = await loadFallbackFontBytes(face, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      cacheStorage: storage,
    });
    expect(first.byteLength).toBe(face.byteLength);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://assets.anywork.im/fonts/0.4.0/NotoSansHebrew-Regular.ttf",
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(buildFallbackFontUrl(face));

    // Second call hits Cache Storage without touching the network.
    const second = await loadFallbackFontBytes(face, {
      fetchImpl: vi.fn(async () => {
        throw new Error("should not fetch when cached");
      }) as unknown as typeof fetch,
      cacheStorage: storage,
    });
    expect(second.byteLength).toBe(face.byteLength);

    // Corrupted / truncated responses are rejected.
    const { storage: emptyStorage } = makeFakeCacheStorage();
    await expect(
      loadFallbackFontBytes(face, {
        fetchImpl: (async () =>
          new Response(new Uint8Array(12).buffer, { status: 200 })) as unknown as typeof fetch,
        cacheStorage: emptyStorage,
      }),
    ).rejects.toThrow(/expected/);
  });

  it("routes Word resolve, script fallback, and last resort through local OS fonts before CDN", async () => {
    const pingFang = localFace("PingFang SC", "Regular", "PingFangSC-Regular", "苹方-简 常规体");
    const arial = localFace("Arial", "Regular", "ArialMT");
    const index = buildLocalFontIndex([pingFang, arial]);
    const localBytes = new Uint8Array([0x4f, 0x54, 0x54, 0x4f]).buffer;
    const loadFaceBytes = vi.fn(async () => localBytes);
    const localSource: OfficeLocalFontSource = {
      index,
      loadFaceBytes,
      loadFaceBytesBounded: async () => localBytes,
    };
    const fetchNever = vi.fn(async () => {
      throw new Error("CDN must not be called when local OS font satisfies the request");
    });

    const provider = wordFonts(localSource, {
      fetchImpl: fetchNever as unknown as typeof fetch,
      cacheStorage: null,
    });

    expect(await provider.resolve("微软雅黑", false, false)?.()).toBe(localBytes);
    expect(await provider.resolveScriptFallback?.("cjk-sc", false, false)?.()).toBe(localBytes);
    expect(await provider.resolveLastResort?.("Unknown Sans", false, false, "word")?.()).toBe(
      localBytes,
    );
    expect(fetchNever).not.toHaveBeenCalled();

    // Missing non-local face falls back cleanly to Tier 2 CDN (verifying exact URL selection).
    const notoSerifSc = OFFICE_FALLBACK_FONTS.find((f) => f.file === "NotoSerifSC-Regular.otf")!;
    const fetchedUrls: string[] = [];
    const fallbackOnlyProvider = wordFonts(null, {
      fetchImpl: (async (url: RequestInfo | URL) => {
        fetchedUrls.push(String(url));
        return new Response(new Uint8Array(notoSerifSc.byteLength).buffer, { status: 200 });
      }) as unknown as typeof fetch,
      cacheStorage: null,
    });
    const resolvedBytes = await fallbackOnlyProvider.resolve("华文中宋", false, false)?.();
    expect(resolvedBytes?.byteLength).toBe(notoSerifSc.byteLength);
    expect(fetchedUrls[0]).toBe(
      "https://assets.anywork.im/fonts-cjk/0.4.0/NotoSerifSC-Regular.otf",
    );
  });

  it("skips oversized >32 MiB local bold faces in PPTX and falls back to the in-budget local face", async () => {
    const kaitiBold = localFace("Kaiti SC", "Bold", "STKaitiSC-Bold", "楷体-简 粗体");
    const kaitiReg = localFace("Kaiti SC", "Regular", "STKaitiSC-Regular", "楷体-简 常规体");
    const pingFang = localFace("PingFang SC", "Regular", "PingFangSC-Regular", "苹方-简 常规体");
    const index = buildLocalFontIndex([kaitiBold, kaitiReg, pingFang]);

    const regBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00]).buffer;
    const pingFangBytes = new Uint8Array([0x4f, 0x54, 0x54, 0x4f]).buffer;
    const localSource: OfficeLocalFontSource = {
      index,
      loadFaceBytes: async () => regBytes,
      loadFaceBytesBounded: vi.fn(async (face, maxBytes) => {
        expect(maxBytes).toBe(PPTX_MAX_FONT_BYTES);
        if (face.id === kaitiBold.id) return null; // Simulates macOS 36 MB Kaiti SC Bold > 32 MiB.
        if (face.id === kaitiReg.id) return regBytes;
        if (face.id === pingFang.id) return pingFangBytes;
        return null;
      }),
    };

    const zip = new JSZip();
    zip.file(
      "ppt/slides/slide1.xml",
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><a:rPr><a:ea typeface="楷体"/></a:rPr><a:t>测试</a:t></p:sld>`,
    );
    const pptxBytes = await zip.generateAsync({ type: "arraybuffer" });

    const prepared = await preparePptxFonts(pptxBytes, localSource);
    const kaitiEntry = prepared.fonts.find((entry) => entry.family === "楷体");
    expect(kaitiEntry).toBeDefined();
    expect(kaitiEntry?.bold).toBe(false);
    expect(Array.from(kaitiEntry?.bytes ?? [])).toEqual([0x00, 0x01, 0x00, 0x00]);
    expect(prepared.fallbackFonts.some((entry) => entry.family === "t3-pptx-fallback-cjk-sc")).toBe(
      true,
    );
  });

  it.each([false, true])(
    "uses the available Comic Relief face for italic spreadsheet text (bold: %s)",
    (bold) => {
      expect(sheetFace("Comic Relief", bold, true)).toMatchObject({
        family: "Comic Relief",
        weight: bold ? 700 : 400,
        style: "normal",
      });
    },
  );
});
