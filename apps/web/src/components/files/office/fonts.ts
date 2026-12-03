// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { BundledFontProvider } from "@betteroffice/docx/layout";
import {
  loadBundledFontBytes,
  resolveBundledFamilyFace,
  resolveLastResortFace,
  resolveMetricCompatFace,
  resolveScriptFallbackFace,
  type BundledFontFace,
} from "@betteroffice/fonts";

import type { OfficeSystemFontSource } from "./officeSystemFonts";
import { resolveChineseBundledAlias, resolveHostSystemFont } from "./officeSystemFonts.logic";

// Bundled faces load from the app's own files (no third-party CDN requests). When a host
// environment's system font catalog is available, `wordFonts` / `presentationFace` / `sheetFace`
// prefer real host OS faces first (served via authenticated `/api/assets` URLs) and fall back
// transparently to bundled metric-compatible and CJK coverage faces.

const HOST_NATIVE_MEASURE_KEY = "__host_native__";

function resolveBundledWordFace(
  family: string,
  bold: boolean,
  italic: boolean,
): BundledFontFace | undefined {
  const direct = resolveMetricCompatFace(family, bold, italic);
  if (direct) return direct;
  const chineseAlias = resolveChineseBundledAlias(family);
  return chineseAlias ? resolveMetricCompatFace(chineseAlias, bold, italic) : undefined;
}

function resolveBundledFamilyWithAliases(
  family: string,
  bold: boolean,
  italic: boolean,
): BundledFontFace | undefined {
  const direct = resolveBundledFamilyFace(family, bold, italic);
  if (direct) return direct;
  const chineseAlias = resolveChineseBundledAlias(family);
  return chineseAlias ? resolveBundledFamilyFace(chineseAlias, bold, italic) : undefined;
}

/**
 * The faces Word uses for a document's fonts: host OS system faces first when available, then
 * bundled metric-compatible and expanded CJK alias faces, then Word's own fallbacks.
 */
export function wordFonts(systemFonts?: OfficeSystemFontSource | null): BundledFontProvider {
  const loader = (face: BundledFontFace | undefined) => (face ? () => loadFace(face) : undefined);

  return {
    resolve: (family, bold, italic) => {
      const hostFace = resolveHostSystemFont(systemFonts?.index, family, bold, italic);
      if (hostFace && systemFonts) {
        const bundledFallback = resolveBundledWordFace(family, bold, italic);
        const hostLoader = () =>
          systemFonts.loadFaceBytes(hostFace).catch(() => {
            if (bundledFallback) return loadFace(bundledFallback);
            return loadFace(resolveLastResortFace(family, bold, italic, "word"));
          });
        // Preserve the real host face's own vertical metrics and advance widths instead of applying
        // BetterOffice's substitute-font warp table.
        return Object.assign(hostLoader, { measureAs: HOST_NATIVE_MEASURE_KEY });
      }
      return loader(resolveBundledWordFace(family, bold, italic));
    },
    resolveFamily: (family, bold, italic) =>
      loader(resolveBundledFamilyWithAliases(family, bold, italic)),
    resolveScriptFallback: (script, bold, italic) =>
      loader(resolveScriptFallbackFace(script, bold, italic)),
    resolveLastResort: (family, bold, italic) => () =>
      loadFace(resolveLastResortFace(family, bold, italic, "word")),
  };
}

/** The bundled face PowerPoint draws a family with when no host system face is available. */
export function presentationFace(family: string, bold: boolean, italic: boolean): BundledFontFace {
  return (
    resolveBundledWordFace(family, bold, italic) ??
    resolveBundledFamilyWithAliases(family, bold, italic) ??
    resolveLastResortFace(family, bold, italic, "powerpoint")
  );
}

/** The bundled face Excel's cells draw a family with when no host system face is available. */
export function sheetFace(family: string, bold: boolean, italic: boolean) {
  return (
    resolveBundledWordFace(family, bold, italic) ??
    resolveBundledFamilyWithAliases(family, bold, italic) ??
    resolveBundledFamilyWithAliases(family, bold, false) ??
    resolveBundledFamilyWithAliases(family, false, false)
  );
}

/**
 * A bundled face's bytes. The font package caches them per worker, so a face loads once per open file; the browser's
 * caches, which every worker shares, serve the files to the next.
 */
export function loadFace(face: BundledFontFace) {
  return loadBundledFontBytes(face);
}
