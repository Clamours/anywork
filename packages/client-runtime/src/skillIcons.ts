import { sanitizeSkillBrandColor, sanitizeSkillIconUrl } from "@t3tools/shared/skillIconMetadata";

export interface SkillTilePalette {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
}

export type ResolvedSkillIconGraphic =
  | {
      readonly kind: "emoji";
      readonly emoji: string;
      readonly palette: SkillTilePalette;
    }
  | {
      readonly kind: "lucide";
      readonly name: string;
      readonly palette: SkillTilePalette;
    }
  | {
      readonly kind: "monogram";
      readonly letters: string;
      readonly palette: SkillTilePalette;
    };

export type ResolvedSkillIcon =
  | {
      readonly kind: "image";
      readonly source: "local";
      readonly skillPath: string;
      readonly iconPath: string;
      readonly palette: SkillTilePalette;
      readonly fallback: ResolvedSkillIconGraphic;
    }
  | {
      readonly kind: "image";
      readonly source: "remote";
      readonly iconUrl: string;
      readonly palette: SkillTilePalette;
      readonly fallback: ResolvedSkillIconGraphic;
    }
  | ResolvedSkillIconGraphic;

export interface SkillIconInput {
  readonly name: string;
  readonly displayName?: string | undefined;
  readonly description?: string | undefined;
  readonly path?: string | undefined;
  readonly icon?: string | undefined;
  readonly brandColor?: string | undefined;
  readonly iconPath?: string | undefined;
  readonly iconUrl?: string | undefined;
}

const NAMED_PALETTES: Readonly<Record<string, SkillTilePalette>> = {
  slate: { bg: "#475569", fg: "#FFFFFF", border: "rgba(255,255,255,0.16)" },
  gray: { bg: "#52525B", fg: "#FFFFFF", border: "rgba(255,255,255,0.16)" },
  red: { bg: "#DC2626", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  orange: { bg: "#EA580C", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  amber: { bg: "#D97706", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  yellow: { bg: "#EAB308", fg: "#18181B", border: "rgba(24,24,27,0.14)" },
  lime: { bg: "#65A30D", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  green: { bg: "#16A34A", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  emerald: { bg: "#059669", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  teal: { bg: "#0D9488", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  cyan: { bg: "#0891B2", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  sky: { bg: "#0284C7", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  blue: { bg: "#2563EB", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  indigo: { bg: "#4F46E5", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  violet: { bg: "#7C3AED", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  purple: { bg: "#9333EA", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  fuchsia: { bg: "#C026D3", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  pink: { bg: "#DB2777", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
  rose: { bg: "#E11D48", fg: "#FFFFFF", border: "rgba(255,255,255,0.18)" },
};

const DETERMINISTIC_PALETTES: ReadonlyArray<SkillTilePalette> = [
  NAMED_PALETTES.blue!,
  NAMED_PALETTES.emerald!,
  NAMED_PALETTES.violet!,
  NAMED_PALETTES.orange!,
  NAMED_PALETTES.cyan!,
  NAMED_PALETTES.rose!,
  NAMED_PALETTES.indigo!,
  NAMED_PALETTES.teal!,
  NAMED_PALETTES.amber!,
  NAMED_PALETTES.fuchsia!,
  NAMED_PALETTES.sky!,
  NAMED_PALETTES.green!,
];

const LUCIDE_NAME_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;
const CJK_CHARACTER_PATTERN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

function hexChannel(hex: string, offset: number): number {
  return Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
}

function relativeLuminance(hex: string): number {
  const linearize = (channel: number) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const r = linearize(hexChannel(hex, 1));
  const g = linearize(hexChannel(hex, 3));
  const b = linearize(hexChannel(hex, 5));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function skillPaletteFromColor(rawColor: string | undefined): SkillTilePalette | undefined {
  const sanitized = sanitizeSkillBrandColor(rawColor);
  if (sanitized === undefined) return undefined;
  const named = NAMED_PALETTES[sanitized];
  if (named) return named;
  if (sanitized.startsWith("#") && sanitized.length === 7) {
    const isLight = relativeLuminance(sanitized) > 0.42;
    return {
      bg: sanitized,
      fg: isLight ? "#18181B" : "#FFFFFF",
      border: isLight ? "rgba(24,24,27,0.14)" : "rgba(255,255,255,0.18)",
    };
  }
  return undefined;
}

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function deterministicPalette(seed: string): SkillTilePalette {
  const index = hashSeed(seed) % DETERMINISTIC_PALETTES.length;
  return DETERMINISTIC_PALETTES[index] ?? NAMED_PALETTES.blue!;
}

function normalizeExplicitLucideName(raw: string): string | undefined {
  const normalized = raw
    .trim()
    .replace(/^lucide:/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
  if (!LUCIDE_NAME_PATTERN.test(normalized)) return undefined;
  return normalized;
}

function resolveExplicitGraphic(
  rawIcon: string | undefined,
  palette: SkillTilePalette,
): ResolvedSkillIconGraphic | undefined {
  const trimmed = rawIcon?.trim();
  if (!trimmed) return undefined;
  if (EMOJI_PATTERN.test(trimmed)) {
    return { kind: "emoji", emoji: trimmed, palette };
  }
  const lucide = normalizeExplicitLucideName(trimmed);
  if (lucide !== undefined) {
    return { kind: "lucide", name: lucide, palette };
  }
  return undefined;
}

function buildSkillMonogram(label: string): string {
  const trimmed = label.normalize("NFKC").trim();
  if (!trimmed) return "SK";

  // Drop namespace prefix (e.g. `plugin:code-review` -> `code-review`) when present.
  const colonIndex = trimmed.lastIndexOf(":");
  const unwrapped =
    colonIndex !== -1 && trimmed.slice(colonIndex + 1).trim().length > 0
      ? trimmed.slice(colonIndex + 1).trim()
      : trimmed;

  // Insert word boundaries for camelCase / acronym transitions before splitting.
  const separated = unwrapped
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

  const words = separated.match(/[\p{L}\p{N}]+/gu) ?? [];
  const firstWord = words[0];
  if (!firstWord) return "SK";

  const firstGlyphs = Array.from(firstWord);
  const firstChar = firstGlyphs[0] ?? "S";
  if (CJK_CHARACTER_PATTERN.test(firstChar)) {
    return firstChar;
  }

  if (words.length >= 2) {
    const secondChar = Array.from(words[1] ?? "")[0] ?? "";
    return `${firstChar}${secondChar}`.toUpperCase();
  }

  return firstGlyphs.slice(0, 2).join("").toUpperCase();
}

/** Resolves a skill icon from authoritative local/remote/frontmatter metadata, falling back to a monogram. */
export function resolveSkillIcon(input: SkillIconInput): ResolvedSkillIcon {
  const label = input.displayName?.trim() || input.name.trim();
  const seed = (input.name.trim() || label || input.path?.trim() || "skill").toLowerCase();
  const palette = skillPaletteFromColor(input.brandColor) ?? deterministicPalette(seed);
  const explicitGraphic = resolveExplicitGraphic(input.icon, palette);
  const fallback: ResolvedSkillIconGraphic = explicitGraphic ?? {
    kind: "monogram",
    letters: buildSkillMonogram(label),
    palette,
  };

  const localIconPath = input.iconPath?.trim();
  const skillPath = input.path?.trim();
  if (localIconPath && skillPath) {
    return {
      kind: "image",
      source: "local",
      skillPath,
      iconPath: localIconPath,
      palette,
      fallback,
    };
  }

  const remoteUrl = sanitizeSkillIconUrl(input.iconUrl);
  if (remoteUrl !== undefined) {
    return {
      kind: "image",
      source: "remote",
      iconUrl: remoteUrl,
      palette,
      fallback,
    };
  }

  return fallback;
}
