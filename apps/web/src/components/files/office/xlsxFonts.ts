import JSZip from "jszip";

import { loadFace, sheetFace } from "./fonts";
import type { OfficeSystemFontSource } from "./officeSystemFonts";
import { resolveHostSystemFont } from "./officeSystemFonts.logic";

const EXCEL_FONT_NAME_RE = /<name\b[^>]*\bval="([^"]+)"/g;
const THEME_TYPEFACE_RE = /\btypeface="([^"]+)"/g;
const MAX_WORKBOOK_FAMILIES = 12;

const registeredXlsxFaces = new Map<string, Promise<void>>();

function isRealFontFamilyName(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("+") || trimmed.startsWith("@")) return false;
  return trimmed.length <= 80;
}

async function inspectXlsxFontFamilies(bytes: ArrayBuffer): Promise<readonly string[]> {
  const families: string[] = [];
  const seen = new Set<string>();
  const addFamily = (raw: string) => {
    const trimmed = raw.trim();
    if (!isRealFontFamilyName(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    families.push(trimmed);
  };

  try {
    const zip = await JSZip.loadAsync(bytes);
    const stylesXml = await zip.file("xl/styles.xml")?.async("string");
    if (stylesXml) {
      for (const match of stylesXml.matchAll(EXCEL_FONT_NAME_RE)) {
        const family = match[1];
        if (family) addFamily(family);
        if (families.length >= MAX_WORKBOOK_FAMILIES) break;
      }
    }
    if (families.length < MAX_WORKBOOK_FAMILIES) {
      const themeXml = await zip.file("xl/theme/theme1.xml")?.async("string");
      if (themeXml) {
        for (const match of themeXml.matchAll(THEME_TYPEFACE_RE)) {
          const family = match[1];
          if (family) addFamily(family);
          if (families.length >= MAX_WORKBOOK_FAMILIES) break;
        }
      }
    }
  } catch {
    // Fall back to default workbook font if pre-scan fails.
  }

  return families.slice(0, MAX_WORKBOOK_FAMILIES);
}

function registerDocumentFontFace(input: {
  readonly family: string;
  readonly weight: number;
  readonly italic: boolean;
  readonly cacheTag: string;
  readonly loadBytes: () => Promise<ArrayBuffer>;
}): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") {
    return Promise.resolve();
  }
  const key = `${input.cacheTag}|${input.family.toLowerCase()}|${input.weight}|${input.italic ? "italic" : "normal"}`;
  const existing = registeredXlsxFaces.get(key);
  if (existing) return existing;

  const pending = input
    .loadBytes()
    .then(async (buffer) => {
      const face = new FontFace(input.family, buffer.slice(0), {
        weight: String(input.weight),
        style: input.italic ? "italic" : "normal",
      });
      await face.load();
      document.fonts.add(face);
    })
    .catch(() => {
      if (registeredXlsxFaces.get(key) === pending) {
        registeredXlsxFaces.delete(key);
      }
    });

  registeredXlsxFaces.set(key, pending);
  return pending;
}

/**
 * Registers host system fonts (or bundled metric-compatible/CJK fallbacks) used by an `.xlsx`
 * workbook into `document.fonts` under each workbook family name before `<XlsxEditor />` paints.
 */
export async function prepareXlsxFonts(
  bytes: ArrayBuffer,
  systemFonts?: OfficeSystemFontSource | null,
): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") return;
  const families = await inspectXlsxFontFamilies(bytes);
  if (families.length === 0) return;

  const tasks: Array<Promise<void>> = [];
  for (const family of families) {
    for (const bold of [false, true] as const) {
      const hostFace = resolveHostSystemFont(systemFonts?.index, family, bold, false);
      if (hostFace && systemFonts) {
        tasks.push(
          registerDocumentFontFace({
            family,
            weight: hostFace.weight >= 600 ? 700 : 400,
            italic: hostFace.italic,
            cacheTag: `host:${systemFonts.environmentId}:${hostFace.fontId}`,
            loadBytes: () =>
              systemFonts.loadFaceBytes(hostFace).catch(() => {
                const fallback = sheetFace(family, bold, false);
                if (!fallback) throw new Error("No bundled spreadsheet font fallback.");
                return loadFace(fallback);
              }),
          }),
        );
        continue;
      }

      const bundled = sheetFace(family, bold, false);
      if (bundled) {
        tasks.push(
          registerDocumentFontFace({
            family,
            weight: bundled.weight === 700 ? 700 : 400,
            italic: bundled.style === "italic",
            cacheTag: `bundled:${bundled.file}`,
            loadBytes: () => loadFace(bundled),
          }),
        );
      }
    }
  }

  await Promise.all(tasks);
}
