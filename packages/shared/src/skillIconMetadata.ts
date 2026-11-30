import { parse as parseYamlDocument } from "yaml";

export const SKILL_ICON_IMAGE_EXTENSIONS = [
  ".svg",
  ".png",
  ".webp",
  ".jpg",
  ".jpeg",
  ".ico",
  ".gif",
  ".avif",
] as const;

export const SKILL_ICON_CANDIDATE_RELATIVE_PATHS = [
  "icon.svg",
  "icon.png",
  "icon.webp",
  "icon.ico",
  "logo.svg",
  "logo.png",
  "logo.webp",
  "assets/icon.svg",
  "assets/icon.png",
  "assets/icon.webp",
  "assets/logo.svg",
  "assets/logo.png",
  "assets/icon-small.svg",
  "assets/icon-small.png",
  "assets/icon-large.svg",
  "assets/icon-large.png",
] as const;

const HEX_COLOR_3 = /^#([0-9a-fA-F]{3})$/;
const HEX_COLOR_6 = /^#([0-9a-fA-F]{6})$/;
const NAMED_SKILL_COLORS = new Set([
  "slate",
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
]);

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSkillIconImagePath(filePath: string): boolean {
  const trimmed = filePath.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) return false;
  const lower = trimmed.toLowerCase();
  return SKILL_ICON_IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function sanitizeSkillBrandColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 32) return undefined;
  const shortHex = HEX_COLOR_3.exec(trimmed);
  if (shortHex?.[1]) {
    const [r, g, b] = shortHex[1];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  if (HEX_COLOR_6.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const lower = trimmed.toLowerCase();
  if (NAMED_SKILL_COLORS.has(lower)) {
    return lower;
  }
  return undefined;
}

export function sanitizeSkillIconUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return undefined;
  const parsed = URL.parse(trimmed);
  if (parsed === null || parsed.protocol !== "https:" || parsed.hostname.length === 0) {
    return undefined;
  }
  return parsed.toString();
}

export function sanitizeSkillIconToken(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return undefined;
  if (/[\x00-\x1f\x7f<>]/.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizeSkillIconPathHint(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512 || trimmed.includes("\0")) return undefined;
  if (!isSkillIconImagePath(trimmed)) return undefined;
  return trimmed;
}

export interface ExtractedSkillIconFrontmatter {
  readonly icon?: string;
  readonly iconPathHint?: string;
  readonly iconUrl?: string;
  readonly brandColor?: string;
}

function firstDefinedString(
  sources: ReadonlyArray<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
): string | undefined {
  for (const source of sources) {
    for (const key of keys) {
      const value = source[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  return undefined;
}

/**
 * Extracts icon metadata from parsed SKILL.md YAML frontmatter records.
 * Supports top-level fields as well as nested `metadata` and `interface` maps.
 */
export function extractSkillIconFrontmatter(
  record: Record<string, unknown>,
): ExtractedSkillIconFrontmatter {
  const sources: Array<Record<string, unknown>> = [record];
  if (isRecordObject(record.interface)) sources.push(record.interface);
  if (isRecordObject(record.metadata)) sources.push(record.metadata);

  const brandColor = sanitizeSkillBrandColor(
    firstDefinedString(sources, ["brand-color", "brandColor", "brand_color", "color"]),
  );

  let iconUrl = sanitizeSkillIconUrl(
    firstDefinedString(sources, [
      "icon-url",
      "iconUrl",
      "icon_url",
      "icon-small-url",
      "iconSmallUrl",
      "icon_small_url",
      "icon-large-url",
      "iconLargeUrl",
      "icon_large_url",
      "logo-url",
      "logoUrl",
    ]),
  );

  let iconPathHint = sanitizeSkillIconPathHint(
    firstDefinedString(sources, [
      "icon-path",
      "iconPath",
      "icon_path",
      "icon-small",
      "iconSmall",
      "icon_small",
      "icon-large",
      "iconLarge",
      "icon_large",
      "logo",
    ]),
  );

  let icon: string | undefined;
  const rawIcon = firstDefinedString(sources, ["icon", "emoji"]);
  if (rawIcon !== undefined) {
    const asUrl = sanitizeSkillIconUrl(rawIcon);
    if (asUrl !== undefined) {
      iconUrl ??= asUrl;
    } else if (isSkillIconImagePath(rawIcon)) {
      iconPathHint ??= rawIcon;
    } else {
      icon = sanitizeSkillIconToken(rawIcon);
    }
  }

  return {
    ...(icon !== undefined ? { icon } : {}),
    ...(iconPathHint !== undefined ? { iconPathHint } : {}),
    ...(iconUrl !== undefined ? { iconUrl } : {}),
    ...(brandColor !== undefined ? { brandColor } : {}),
  };
}

export interface ParsedOpenAiSkillInterface {
  readonly displayName?: string;
  readonly shortDescription?: string;
  readonly icon?: string;
  readonly iconPathHint?: string;
  readonly iconUrl?: string;
  readonly brandColor?: string;
}

export const PLUGIN_MANIFEST_CANDIDATE_RELATIVE_PATHS = [
  ".codex-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  "plugin.json",
] as const;

export interface ParsedPluginManifestIconMetadata {
  readonly icon?: string;
  readonly iconPathHint?: string;
  readonly iconUrl?: string;
  readonly brandColor?: string;
  readonly skillsRoots?: ReadonlyArray<string>;
}

/**
 * Parses plugin package manifests (`.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`,
 * or `plugin.json`) to extract plugin-level logo/icon metadata and declared skill roots.
 */
export function parsePluginManifestIconMetadata(
  rawJson: string,
): ParsedPluginManifestIconMetadata | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return undefined;
  }
  if (!isRecordObject(parsed)) return undefined;

  const sources: Array<Record<string, unknown>> = [];
  if (isRecordObject(parsed.interface)) sources.push(parsed.interface);
  sources.push(parsed);

  const brandColor = sanitizeSkillBrandColor(
    firstDefinedString(sources, ["brandColor", "brand_color", "brand-color", "color"]),
  );

  let iconUrl = sanitizeSkillIconUrl(
    firstDefinedString(sources, [
      "logoUrl",
      "logo_url",
      "logo-url",
      "composerIconUrl",
      "composer_icon_url",
      "iconUrl",
      "icon_url",
      "icon-url",
      "iconSmallUrl",
      "icon_small_url",
      "iconLargeUrl",
      "icon_large_url",
    ]),
  );

  let iconPathHint: string | undefined;
  const rawImageCandidates = [
    firstDefinedString(sources, ["logo"]),
    firstDefinedString(sources, ["composerIcon", "composer_icon", "composer-icon"]),
    firstDefinedString(sources, [
      "iconPath",
      "icon_path",
      "icon-path",
      "iconSmall",
      "icon_small",
      "icon-small",
      "iconLarge",
      "icon_large",
      "icon-large",
    ]),
  ];
  for (const candidate of rawImageCandidates) {
    if (candidate === undefined) continue;
    const asUrl = sanitizeSkillIconUrl(candidate);
    if (asUrl !== undefined) {
      iconUrl ??= asUrl;
      continue;
    }
    const asPath = sanitizeSkillIconPathHint(candidate);
    if (asPath !== undefined) {
      iconPathHint ??= asPath;
      break;
    }
  }

  let icon: string | undefined;
  const rawIcon = firstDefinedString(sources, ["icon", "emoji"]);
  if (rawIcon !== undefined) {
    const asUrl = sanitizeSkillIconUrl(rawIcon);
    if (asUrl !== undefined) {
      iconUrl ??= asUrl;
    } else if (isSkillIconImagePath(rawIcon)) {
      iconPathHint ??= sanitizeSkillIconPathHint(rawIcon);
    } else {
      icon = sanitizeSkillIconToken(rawIcon);
    }
  }

  let skillsRoots: ReadonlyArray<string> | undefined;
  const rawSkills = parsed.skills;
  if (typeof rawSkills === "string" && rawSkills.trim().length > 0) {
    skillsRoots = [rawSkills.trim()];
  } else if (Array.isArray(rawSkills)) {
    const valid = rawSkills
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim());
    if (valid.length > 0) {
      skillsRoots = valid;
    }
  }

  return {
    ...(icon !== undefined ? { icon } : {}),
    ...(iconPathHint !== undefined ? { iconPathHint } : {}),
    ...(iconUrl !== undefined ? { iconUrl } : {}),
    ...(brandColor !== undefined ? { brandColor } : {}),
    ...(skillsRoots !== undefined ? { skillsRoots } : {}),
  };
}

/**
 * Parses Codex-compatible `agents/openai.yaml` metadata files beside `SKILL.md`.
 */
export function parseOpenAiSkillYamlInterface(rawYaml: string): ParsedOpenAiSkillInterface {
  let parsed: unknown;
  try {
    parsed = parseYamlDocument(rawYaml);
  } catch {
    return {};
  }
  if (!isRecordObject(parsed)) return {};
  const iface = isRecordObject(parsed.interface) ? parsed.interface : parsed;
  const extracted = extractSkillIconFrontmatter(iface);
  const displayName = firstDefinedString([iface], ["display_name", "displayName"]);
  const shortDescription = firstDefinedString([iface], ["short_description", "shortDescription"]);
  return {
    ...(displayName !== undefined ? { displayName } : {}),
    ...(shortDescription !== undefined ? { shortDescription } : {}),
    ...extracted,
  };
}
