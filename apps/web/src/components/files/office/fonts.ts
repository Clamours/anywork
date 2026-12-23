// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { BundledFontProvider } from "@betteroffice/docx/layout";

import {
  loadFallbackFontBytes,
  resolveFallbackFamilyFace,
  resolveFallbackLastResortFace,
  resolveFallbackMetricCompatFace,
  resolveFallbackScriptFace,
  type FallbackFontFetchOptions,
  type OfficeFallbackFontFace,
} from "./officeFallbackFonts";
import type { OfficeLocalFontSource } from "./officeLocalFonts";
import {
  resolveChineseFallbackAlias,
  resolveLocalFont,
  resolveLocalLastResort,
  resolveLocalScriptFallback,
  type OfficeFallbackScript,
} from "./officeLocalFonts.logic";

// Two-tier client font resolution (zero static Office/CJK fonts bundled in the app):
//   1. Client OS fonts via Chromium's Local Font Access API (`window.queryLocalFonts()`).
//   2. On-demand single-face open-source fallback fetched once and cached permanently in
//      browser Cache Storage.

const LOCAL_NATIVE_MEASURE_KEY = "__host_native__";

function resolveFallbackWordFace(
  family: string,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace | undefined {
  const direct = resolveFallbackMetricCompatFace(family, bold, italic);
  if (direct) return direct;
  const chineseAlias = resolveChineseFallbackAlias(family);
  return chineseAlias ? resolveFallbackMetricCompatFace(chineseAlias, bold, italic) : undefined;
}

function resolveFallbackFamilyWithAliases(
  family: string,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace | undefined {
  const direct = resolveFallbackFamilyFace(family, bold, italic);
  if (direct) return direct;
  const chineseAlias = resolveChineseFallbackAlias(family);
  return chineseAlias ? resolveFallbackFamilyFace(chineseAlias, bold, italic) : undefined;
}

function isSupportedFallbackScript(script: string): script is OfficeFallbackScript {
  return (
    script === "hebrew" ||
    script === "arabic" ||
    script === "cjk-sc" ||
    script === "cjk-tc" ||
    script === "cjk-jp" ||
    script === "cjk-kr"
  );
}

/**
 * The faces Word uses for a document's fonts: local OS faces first when available, then
 * on-demand cached metric-compatible and CJK fallback faces, then Word's last-resort fallbacks.
 */
export function wordFonts(
  localFonts?: OfficeLocalFontSource | null,
  fallbackOptions?: FallbackFontFetchOptions,
): BundledFontProvider {
  const loadFallback = (face: OfficeFallbackFontFace) =>
    loadFallbackFontBytes(face, fallbackOptions);
  const loader = (face: OfficeFallbackFontFace | undefined) =>
    face ? () => loadFallback(face) : undefined;

  return {
    resolve: (family, bold, italic) => {
      const localFace = resolveLocalFont(localFonts?.index, family, bold, italic);
      if (localFace && localFonts) {
        const fallbackFace = resolveFallbackWordFace(family, bold, italic);
        const localLoader = () =>
          localFonts.loadFaceBytes(localFace).catch(() => {
            if (fallbackFace) return loadFallback(fallbackFace);
            return loadFallback(resolveFallbackLastResortFace(family, bold, italic, "word"));
          });
        // Preserve the real OS face's own vertical metrics and advance widths instead of applying
        // BetterOffice's substitute-font warp table.
        return Object.assign(localLoader, { measureAs: LOCAL_NATIVE_MEASURE_KEY });
      }
      return loader(resolveFallbackWordFace(family, bold, italic));
    },
    resolveFamily: (family, bold, italic) => {
      const localFace = resolveLocalFont(localFonts?.index, family, bold, italic);
      if (localFace && localFonts) {
        const fallbackFace = resolveFallbackFamilyWithAliases(family, bold, italic);
        const localLoader = () =>
          localFonts.loadFaceBytes(localFace).catch(() => {
            if (fallbackFace) return loadFallback(fallbackFace);
            return loadFallback(resolveFallbackLastResortFace(family, bold, italic, "word"));
          });
        return Object.assign(localLoader, { measureAs: LOCAL_NATIVE_MEASURE_KEY });
      }
      return loader(resolveFallbackFamilyWithAliases(family, bold, italic));
    },
    resolveScriptFallback: (script, bold, italic) => {
      if (!isSupportedFallbackScript(script)) return undefined;
      const localFace = resolveLocalScriptFallback(localFonts?.index, script, bold, italic);
      const fallbackFace = resolveFallbackScriptFace(script, bold, italic);
      if (localFace && localFonts) {
        return () =>
          localFonts.loadFaceBytes(localFace).catch(() => {
            if (fallbackFace) return loadFallback(fallbackFace);
            throw new Error(`No fallback font available for script ${script}.`);
          });
      }
      return loader(fallbackFace);
    },
    resolveLastResort: (family, bold, italic) => {
      const localFace = resolveLocalLastResort(localFonts?.index, family, bold, italic);
      const fallbackFace = resolveFallbackLastResortFace(family, bold, italic, "word");
      if (localFace && localFonts) {
        return () => localFonts.loadFaceBytes(localFace).catch(() => loadFallback(fallbackFace));
      }
      return () => loadFallback(fallbackFace);
    },
  };
}

/** The on-demand open-source face PowerPoint uses when no compatible local OS face is available. */
export function presentationFace(
  family: string,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace {
  return (
    resolveFallbackWordFace(family, bold, italic) ??
    resolveFallbackFamilyWithAliases(family, bold, italic) ??
    resolveFallbackLastResortFace(family, bold, italic, "powerpoint")
  );
}

/** The on-demand open-source face Excel uses when no compatible local OS face is available. */
export function sheetFace(
  family: string,
  bold: boolean,
  italic: boolean,
): OfficeFallbackFontFace | undefined {
  return (
    resolveFallbackWordFace(family, bold, italic) ??
    resolveFallbackFamilyWithAliases(family, bold, italic) ??
    resolveFallbackFamilyWithAliases(family, bold, false) ??
    resolveFallbackFamilyWithAliases(family, false, false)
  );
}

/** Loads a single Tier 2 fallback face on demand (cached in memory + browser Cache Storage). */
export function loadFace(face: OfficeFallbackFontFace, options?: FallbackFontFetchOptions) {
  return loadFallbackFontBytes(face, options);
}
