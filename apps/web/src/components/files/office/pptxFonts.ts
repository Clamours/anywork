import type { PptxFontFace } from "@betteroffice/pptx";
import type { PptxAsyncEditorApi } from "@betteroffice/pptx-react";
import JSZip from "jszip";

import { loadFace, presentationFace } from "./fonts";
import { resolveFallbackScriptFace, type OfficeFallbackFontFace } from "./officeFallbackFonts";
import type { OfficeLocalFontSource } from "./officeLocalFonts";
import {
  PPTX_MAX_FONT_BYTES,
  resolveLocalFontCandidates,
  resolveLocalScriptFallbackCandidates,
  type LocalFontFace,
  type OfficeFallbackScript,
} from "./officeLocalFonts.logic";

export interface PreparedPptxFonts {
  readonly fonts: readonly PptxFontFace[];
  readonly fallbackFonts: readonly PptxFontFace[];
}

const SCRIPT_RANGES: readonly (readonly [OfficeFallbackScript, RegExp])[] = [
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

const fallbackBytesCache = new Map<string, Promise<Uint8Array | undefined>>();
const registeredBrowserFallbackKeys = new Set<string>();

function fallbackFaceKey(face: OfficeFallbackFontFace): string {
  return `${face.family}|${face.weight}|${face.style}`;
}

function loadCachedFallbackBytes(face: OfficeFallbackFontFace): Promise<Uint8Array | undefined> {
  const key = fallbackFaceKey(face);
  const existing = fallbackBytesCache.get(key);
  if (existing) return existing;
  const pending = loadFace(face)
    .then((buffer) => new Uint8Array(buffer))
    .catch(() => undefined);
  fallbackBytesCache.set(key, pending);
  return pending;
}

async function loadFirstBoundedLocalCandidate(
  localFonts: OfficeLocalFontSource | null | undefined,
  candidates: ReadonlyArray<LocalFontFace>,
): Promise<{ readonly face: LocalFontFace; readonly bytes: Uint8Array } | null> {
  if (!localFonts || candidates.length === 0) return null;
  for (const candidate of candidates) {
    try {
      const buffer = await localFonts.loadFaceBytesBounded(candidate, PPTX_MAX_FONT_BYTES);
      if (buffer) {
        return { face: candidate, bytes: new Uint8Array(buffer) };
      }
    } catch {
      // Try next local candidate before falling back to Tier 2 CDN.
    }
  }
  return null;
}

function detectScripts(text: string): OfficeFallbackScript[] {
  const found: OfficeFallbackScript[] = [];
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
  readonly scripts: readonly OfficeFallbackScript[];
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
 * Loads client OS fonts (filtered to PPTX WASM's 32 MiB per-font ceiling) plus on-demand cached
 * Latin + CJK/RTL fallback fonts needed by `@betteroffice/pptx-react`'s `<PptxEditor />` without
 * running a second PPTX WASM instance on the main thread.
 */
export async function preparePptxFonts(
  bytes: ArrayBuffer,
  localFonts?: OfficeLocalFontSource | null,
): Promise<PreparedPptxFonts> {
  const { families, scripts } = await inspectPptxFontsFromZip(bytes);

  const fontRequests: Array<{
    readonly family: string;
    readonly requestedBold: boolean;
    readonly requestedItalic: boolean;
    readonly localCandidates: ReadonlyArray<LocalFontFace>;
    readonly fallbackSource: OfficeFallbackFontFace;
  }> = [];

  families.forEach((family, index) => {
    // Load full regular/bold/italic set for the deck's primary families, regular+bold for the rest.
    const styles: readonly { readonly bold: boolean; readonly italic: boolean }[] =
      index < 4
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
      fontRequests.push({
        family,
        requestedBold: requested.bold,
        requestedItalic: requested.italic,
        localCandidates: resolveLocalFontCandidates(
          localFonts?.index,
          family,
          requested.bold,
          requested.italic,
        ),
        fallbackSource: presentationFace(family, requested.bold, requested.italic),
      });
    }
  });

  // Always include Simplified Chinese fallback so users can type Chinese into any deck cleanly,
  // plus any other scripts detected in the deck (Japanese, Korean, Arabic, Hebrew).
  const fallbackScripts: OfficeFallbackScript[] = scripts.includes("cjk-sc")
    ? [...scripts]
    : [...scripts, "cjk-sc"];

  const [loadedFontsRaw, loadedFallbacksRaw] = await Promise.all([
    Promise.all(
      fontRequests.map(async (request): Promise<PptxFontFace | null> => {
        const localHit = await loadFirstBoundedLocalCandidate(localFonts, request.localCandidates);
        if (localHit) {
          return {
            family: request.family,
            bold: request.requestedBold && localHit.face.weight >= 600,
            italic: request.requestedItalic && localHit.face.italic,
            bytes: localHit.bytes,
          };
        }
        const fontBytes = await loadCachedFallbackBytes(request.fallbackSource);
        if (!fontBytes) return null;
        return {
          family: request.family,
          bold: request.requestedBold && request.fallbackSource.weight === 700,
          italic: request.requestedItalic && request.fallbackSource.style === "italic",
          bytes: fontBytes,
        };
      }),
    ),
    Promise.all(
      fallbackScripts.map(async (script): Promise<PptxFontFace | null> => {
        const localHit = await loadFirstBoundedLocalCandidate(
          localFonts,
          resolveLocalScriptFallbackCandidates(localFonts?.index, script, false, false),
        );
        if (localHit) {
          return {
            family: `t3-pptx-fallback-${script}`,
            bold: false,
            italic: false,
            bytes: localHit.bytes,
          };
        }
        const fallbackFace = resolveFallbackScriptFace(script, false, false);
        if (!fallbackFace) return null;
        const fontBytes = await loadCachedFallbackBytes(fallbackFace);
        if (!fontBytes) return null;
        return {
          family: `t3-pptx-fallback-${script}`,
          bold: false,
          italic: false,
          bytes: fontBytes,
        };
      }),
    ),
  ]);

  const seenFamilyStyle = new Set<string>();
  const fonts: PptxFontFace[] = [];
  for (const face of loadedFontsRaw) {
    if (!face) continue;
    const dedupeKey = `${face.family.toLowerCase()}|${Boolean(face.bold)}|${Boolean(face.italic)}`;
    if (seenFamilyStyle.has(dedupeKey)) continue;
    seenFamilyStyle.add(dedupeKey);
    fonts.push(face);
  }

  const fallbackFonts = loadedFallbacksRaw.filter((face): face is PptxFontFace => face !== null);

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
