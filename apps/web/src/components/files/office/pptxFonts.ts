import type { PptxFontFace } from "@betteroffice/pptx";
import type { PptxAsyncEditorApi } from "@betteroffice/pptx-react";
import { resolveScriptFallbackFace, type BundledFontFace } from "@betteroffice/fonts";
import type { OfficeSystemFontFace } from "@t3tools/contracts";
import JSZip from "jszip";
import { loadFace, presentationFace } from "./fonts";
import type { OfficeSystemFontSource } from "./officeSystemFonts";
import { resolveHostSystemFont } from "./officeSystemFonts.logic";

type FallbackScript = "hebrew" | "arabic" | "cjk-jp" | "cjk-kr" | "cjk-sc";

export interface PreparedPptxFonts {
  readonly fonts: readonly PptxFontFace[];
  readonly fallbackFonts: readonly PptxFontFace[];
}

const SCRIPT_RANGES: readonly (readonly [FallbackScript, RegExp])[] = [
  ["hebrew", /[\u0590-\u05FF\uFB1D-\uFB4F]/u],
  ["arabic", /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u],
  ["cjk-jp", /[\u3040-\u30FF\u31F0-\u31FF\uFF66-\uFF9F]/u],
  ["cjk-kr", /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u],
];

const HAN_RANGE = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/u;
const TYPEFACE_ATTR_RE = /\btypeface="([^"]+)"/g;
const TEXT_NODE_RE = /<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g;
const XML_TEXT_SCAN_LIMIT = 40;
const MAX_CUSTOM_FAMILIES = 14;

const bundledBytesCache = new Map<string, Promise<Uint8Array | undefined>>();
const registeredBrowserFallbackKeys = new Set<string>();

function bundledFaceKey(face: BundledFontFace): string {
  return `${face.family}|${face.weight}|${face.style}`;
}

function loadCachedBundledBytes(face: BundledFontFace): Promise<Uint8Array | undefined> {
  const key = bundledFaceKey(face);
  const existing = bundledBytesCache.get(key);
  if (existing) return existing;
  const pending = loadFace(face)
    .then((buffer) => new Uint8Array(buffer))
    .catch(() => undefined);
  bundledBytesCache.set(key, pending);
  return pending;
}

function detectScripts(text: string): FallbackScript[] {
  const found: FallbackScript[] = [];
  for (const [script, regex] of SCRIPT_RANGES) {
    if (regex.test(text)) found.push(script);
  }
  if (HAN_RANGE.test(text) && !found.some((script) => script.startsWith("cjk-"))) {
    found.push("cjk-sc");
  }
  return found;
}

function isRealFontFamilyName(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("+") || trimmed.startsWith("@")) return false;
  return trimmed.length <= 80;
}

async function inspectPptxFontsFromZip(bytes: ArrayBuffer): Promise<{
  readonly families: readonly string[];
  readonly scripts: readonly FallbackScript[];
}> {
  const families: string[] = [];
  const seenFamilies = new Set<string>();
  const addFamily = (raw: string) => {
    const trimmed = raw.trim();
    if (!isRealFontFamilyName(trimmed)) return;
    const lower = trimmed.toLowerCase();
    if (seenFamilies.has(lower)) return;
    seenFamilies.add(lower);
    families.push(trimmed);
  };

  let collectedText = "";
  try {
    const zip = await JSZip.loadAsync(bytes);
    const themeAndMasterEntries = Object.keys(zip.files)
      .filter(
        (name) =>
          (name.startsWith("ppt/theme/theme") && name.endsWith(".xml")) ||
          (name.startsWith("ppt/slideMasters/slideMaster") && name.endsWith(".xml")) ||
          (name.startsWith("ppt/slideLayouts/slideLayout") && name.endsWith(".xml")),
      )
      .slice(0, 16);
    const slideEntries = Object.keys(zip.files)
      .filter((name) => name.startsWith("ppt/slides/slide") && name.endsWith(".xml"))
      .slice(0, XML_TEXT_SCAN_LIMIT);

    const xmlParts = await Promise.all(
      [...themeAndMasterEntries, ...slideEntries].map(async (name) => {
        const entry = zip.file(name);
        if (!entry) return "";
        try {
          return await entry.async("string");
        } catch {
          return "";
        }
      }),
    );

    for (const xml of xmlParts) {
      if (!xml) continue;
      for (const match of xml.matchAll(TYPEFACE_ATTR_RE)) {
        const family = match[1];
        if (family) addFamily(family);
        if (families.length >= MAX_CUSTOM_FAMILIES) break;
      }
      if (collectedText.length < 24_000) {
        for (const match of xml.matchAll(TEXT_NODE_RE)) {
          const text = match[1];
          if (text) collectedText += text;
          if (collectedText.length >= 24_000) break;
        }
      }
    }
  } catch {
    // Fall back to default PowerPoint faces if zip pre-scan fails.
  }

  if (families.length === 0) {
    addFamily("Calibri");
  } else if (!seenFamilies.has("calibri")) {
    addFamily("Calibri");
  }

  const scripts = detectScripts(collectedText);
  return { families: families.slice(0, MAX_CUSTOM_FAMILIES), scripts };
}

/**
 * Loads host system fonts (when available) plus bundled Latin + CJK/RTL fallback fonts needed by
 * `@betteroffice/pptx-react`'s `<PptxEditor />` without running a second PPTX WASM instance on
 * the main thread.
 */
export async function preparePptxFonts(
  bytes: ArrayBuffer,
  systemFonts?: OfficeSystemFontSource | null,
): Promise<PreparedPptxFonts> {
  const { families, scripts } = await inspectPptxFontsFromZip(bytes);

  const fontRequests: Array<{
    readonly family: string;
    readonly bold: boolean;
    readonly italic: boolean;
    readonly hostFace?: OfficeSystemFontFace;
    readonly source: BundledFontFace;
  }> = [];

  const seenFamilyStyle = new Set<string>();
  const addStyleVariants = (family: string, includeItalic: boolean) => {
    const styles: readonly { readonly bold: boolean; readonly italic: boolean }[] = includeItalic
      ? [
          { bold: false, italic: false },
          { bold: true, italic: false },
          { bold: false, italic: true },
          { bold: true, italic: true },
        ]
      : [
          { bold: false, italic: false },
          { bold: true, italic: false },
        ];
    for (const requested of styles) {
      const hostFace = resolveHostSystemFont(
        systemFonts?.index,
        family,
        requested.bold,
        requested.italic,
      );
      const source = presentationFace(family, requested.bold, requested.italic);
      const actualBold = hostFace
        ? requested.bold && hostFace.weight >= 600
        : requested.bold && source.weight === 700;
      const actualItalic = hostFace
        ? requested.italic && hostFace.italic
        : requested.italic && source.style === "italic";
      const dedupeKey = `${family.toLowerCase()}|${actualBold}|${actualItalic}`;
      if (seenFamilyStyle.has(dedupeKey)) continue;
      seenFamilyStyle.add(dedupeKey);
      fontRequests.push({
        family,
        bold: actualBold,
        italic: actualItalic,
        ...(hostFace ? { hostFace } : {}),
        source,
      });
    }
  };

  families.forEach((family, index) => {
    // Load full regular/bold/italic set for the deck's primary families, regular+bold for the rest.
    addStyleVariants(family, index < 4);
  });

  // Always include Simplified Chinese fallback so users can type Chinese into any deck cleanly,
  // plus any other scripts detected in the deck (Japanese, Korean, Arabic, Hebrew).
  const fallbackScripts: FallbackScript[] = scripts.includes("cjk-sc")
    ? [...scripts]
    : [...scripts, "cjk-sc"];

  const fallbackRequests: Array<{
    readonly family: string;
    readonly bold: boolean;
    readonly italic: boolean;
    readonly source: BundledFontFace;
  }> = [];

  for (const script of fallbackScripts) {
    const regular = resolveScriptFallbackFace(script, false, false);
    if (regular) {
      fallbackRequests.push({
        family: `t3-pptx-fallback-${script}`,
        bold: false,
        italic: false,
        source: regular,
      });
    }
  }

  const [loadedFonts, loadedFallbacks] = await Promise.all([
    Promise.all(
      fontRequests.map(async (request): Promise<PptxFontFace | null> => {
        if (request.hostFace && systemFonts) {
          const hostBytes = await systemFonts
            .loadFaceBytes(request.hostFace)
            .then((buffer) => new Uint8Array(buffer))
            .catch(() => undefined);
          if (hostBytes) {
            return {
              family: request.family,
              bold: request.bold,
              italic: request.italic,
              bytes: hostBytes,
            };
          }
        }
        const fontBytes = await loadCachedBundledBytes(request.source);
        if (!fontBytes) return null;
        return {
          family: request.family,
          bold: request.bold,
          italic: request.italic,
          bytes: fontBytes,
        };
      }),
    ),
    Promise.all(
      fallbackRequests.map(async (request): Promise<PptxFontFace | null> => {
        const fontBytes = await loadCachedBundledBytes(request.source);
        if (!fontBytes) return null;
        return {
          family: request.family,
          bold: request.bold,
          italic: request.italic,
          bytes: fontBytes,
        };
      }),
    ),
  ]);

  const fonts = loadedFonts.filter((face): face is PptxFontFace => face !== null);
  const fallbackFonts = loadedFallbacks.filter((face): face is PptxFontFace => face !== null);

  return { fonts, fallbackFonts };
}

/** Registers CJK/RTL fallback faces with both the browser FontFaceSet and the PPTX worker. */
export async function registerPptxFallbackFonts(
  api: PptxAsyncEditorApi,
  fallbackFonts: readonly PptxFontFace[],
): Promise<void> {
  if (fallbackFonts.length === 0) return;

  if (typeof document !== "undefined" && typeof FontFace !== "undefined") {
    await Promise.all(
      fallbackFonts.map(async (face) => {
        const key = `${face.family}|${Boolean(face.bold)}|${Boolean(face.italic)}`;
        if (registeredBrowserFallbackKeys.has(key)) return;
        try {
          const browserFace = await new FontFace(face.family, face.bytes.slice().buffer, {
            weight: face.bold ? "700" : "400",
            style: face.italic ? "italic" : "normal",
          }).load();
          document.fonts.add(browserFace);
          registeredBrowserFallbackKeys.add(key);
        } catch {
          // Ignore browser face registration error; worker fallback registration can still proceed.
        }
      }),
    );
  }

  try {
    const access = await api.handleAsync();
    for (const face of fallbackFonts) {
      await access.registerFallbackFont({
        family: face.family,
        ...(face.bold !== undefined ? { bold: face.bold } : {}),
        ...(face.italic !== undefined ? { italic: face.italic } : {}),
        bytes: face.bytes.slice(),
      });
    }
    await api.refresh();
  } catch {
    // Non-fatal if the presentation was closed or replaced while fallbacks were registering.
  }
}
