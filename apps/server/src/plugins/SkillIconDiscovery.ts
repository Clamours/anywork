import type { ManagedSkillSummary, ServerProvider, ServerProviderSkill } from "@t3tools/contracts";
import {
  isSkillIconImagePath,
  parseOpenAiSkillYamlInterface,
  parsePluginManifestIconMetadata,
  PLUGIN_MANIFEST_CANDIDATE_RELATIVE_PATHS,
  sanitizeSkillBrandColor,
  sanitizeSkillIconToken,
  sanitizeSkillIconUrl,
  SKILL_ICON_CANDIDATE_RELATIVE_PATHS,
  type ParsedPluginManifestIconMetadata,
} from "@t3tools/shared/skillIconMetadata";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isInsideDirectory } from "./SkillDirectoryAssets.ts";

const MAX_SKILL_ICON_BYTES = 2 * 1024 * 1024;
const MAX_OPENAI_YAML_BYTES = 64 * 1024;
const MAX_PLUGIN_MANIFEST_BYTES = 128 * 1024;
const MAX_PLUGIN_ANCESTOR_DEPTH = 3;

export interface ProbedSkillIconMetadata {
  readonly icon?: string;
  readonly brandColor?: string;
  readonly iconPath?: string;
  /** Canonical containment root for `iconPath` (either `skillDir` or a verified owning plugin root). */
  readonly iconRootDir?: string;
  readonly iconUrl?: string;
  readonly displayName?: string;
  readonly shortDescription?: string;
}

interface CachedPluginManifestEntry {
  readonly canonicalRoot: string;
  readonly metadata: ParsedPluginManifestIconMetadata;
  readonly resolvedIconPath?: string;
}

/**
 * Resolves a local skill icon file and enforces canonical containment inside `containmentDir`.
 * Rejects missing files, symlinks escaping `containmentDir`, unsupported extensions, and oversized files.
 */
export const resolveContainedSkillIconFile = Effect.fn("SkillIconDiscovery.resolveContainedFile")(
  function* (
    containmentDir: string,
    candidatePath: string,
  ): Effect.fn.Return<
    { readonly skillDir: string; readonly filePath: string } | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const trimmed = candidatePath.trim();
    if (!trimmed || trimmed.includes("\0") || !isSkillIconImagePath(trimmed)) {
      return undefined;
    }

    const canonicalRoot = yield* fileSystem
      .realPath(containmentDir)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!canonicalRoot) return undefined;

    const resolvedTarget = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(canonicalRoot, trimmed);

    const canonicalFile = yield* fileSystem
      .realPath(resolvedTarget)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!canonicalFile) return undefined;

    if (!isInsideDirectory(path, canonicalRoot, canonicalFile)) {
      return undefined;
    }

    const info = yield* fileSystem.stat(canonicalFile).pipe(Effect.orElseSucceed(() => undefined));
    if (!info || info.type !== "File" || Number(info.size) > MAX_SKILL_ICON_BYTES) {
      return undefined;
    }

    return { skillDir: canonicalRoot, filePath: canonicalFile };
  },
);

const readOpenAiSkillInterface = Effect.fn("SkillIconDiscovery.readOpenAiYaml")(function* (
  skillDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const yamlPath = path.join(skillDir, "agents", "openai.yaml");
  const info = yield* fileSystem.stat(yamlPath).pipe(Effect.orElseSucceed(() => undefined));
  if (!info || info.type !== "File" || Number(info.size) > MAX_OPENAI_YAML_BYTES) {
    return undefined;
  }
  const contents = yield* fileSystem
    .readFileString(yamlPath)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (contents === undefined) return undefined;
  return parseOpenAiSkillYamlInterface(contents);
});

const findDefaultSkillIconInDirectory = Effect.fn("SkillIconDiscovery.findDefaultIcon")(function* (
  directory: string,
  rootEntries: ReadonlySet<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let assetEntries: ReadonlySet<string> | undefined;

  for (const relativePath of SKILL_ICON_CANDIDATE_RELATIVE_PATHS) {
    const slash = relativePath.indexOf("/");
    if (slash === -1) {
      if (!rootEntries.has(relativePath)) continue;
    } else {
      const folder = relativePath.slice(0, slash);
      const child = relativePath.slice(slash + 1);
      if (!rootEntries.has(folder)) continue;
      if (assetEntries === undefined) {
        const listed = yield* fileSystem
          .readDirectory(path.join(directory, folder))
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        assetEntries = new Set(listed);
      }
      if (!assetEntries.has(child)) continue;
    }
    const contained = yield* resolveContainedSkillIconFile(directory, relativePath);
    if (contained) return contained.filePath;
  }
  return undefined;
});

const readPluginManifestAtDirectory = Effect.fn("SkillIconDiscovery.readPluginManifestAtDirectory")(
  function* (
    candidateDir: string,
    cache?: Map<string, CachedPluginManifestEntry | null>,
  ): Effect.fn.Return<CachedPluginManifestEntry | null, never, FileSystem.FileSystem | Path.Path> {
    if (cache?.has(candidateDir)) {
      return cache.get(candidateDir) ?? null;
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    let parsed: ParsedPluginManifestIconMetadata | undefined;
    for (const relativeManifestPath of PLUGIN_MANIFEST_CANDIDATE_RELATIVE_PATHS) {
      const manifestPath = path.join(candidateDir, relativeManifestPath);
      const info = yield* fileSystem.stat(manifestPath).pipe(Effect.orElseSucceed(() => undefined));
      if (!info || info.type !== "File" || Number(info.size) > MAX_PLUGIN_MANIFEST_BYTES) {
        continue;
      }
      const contents = yield* fileSystem
        .readFileString(manifestPath)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (contents === undefined) continue;
      parsed = parsePluginManifestIconMetadata(contents);
      if (parsed !== undefined) break;
    }

    if (parsed === undefined) {
      cache?.set(candidateDir, null);
      return null;
    }

    const canonicalRoot = yield* fileSystem
      .realPath(candidateDir)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!canonicalRoot) {
      cache?.set(candidateDir, null);
      return null;
    }

    let resolvedIconPath: string | undefined;
    if (parsed.iconPathHint) {
      const contained = yield* resolveContainedSkillIconFile(canonicalRoot, parsed.iconPathHint);
      resolvedIconPath = contained?.filePath;
    }

    if (
      resolvedIconPath === undefined &&
      parsed.iconUrl === undefined &&
      parsed.icon === undefined
    ) {
      const rootList = yield* fileSystem
        .readDirectory(canonicalRoot)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (rootList !== undefined) {
        resolvedIconPath = yield* findDefaultSkillIconInDirectory(canonicalRoot, new Set(rootList));
      }
    }

    const entry: CachedPluginManifestEntry = {
      canonicalRoot,
      metadata: parsed,
      ...(resolvedIconPath !== undefined ? { resolvedIconPath } : {}),
    };
    cache?.set(candidateDir, entry);
    return entry;
  },
);

const doesPluginOwnSkillDirectory = Effect.fn("SkillIconDiscovery.doesPluginOwnSkillDirectory")(
  function* (
    plugin: CachedPluginManifestEntry,
    canonicalSkillDir: string,
  ): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    if (canonicalSkillDir === plugin.canonicalRoot) {
      return true;
    }

    if (!isInsideDirectory(path, plugin.canonicalRoot, canonicalSkillDir)) {
      return false;
    }

    const declaredSkillsRoots = plugin.metadata.skillsRoots;
    if (declaredSkillsRoots && declaredSkillsRoots.length > 0) {
      for (const rawSkillsRoot of declaredSkillsRoots) {
        const resolvedRoot = path.resolve(plugin.canonicalRoot, rawSkillsRoot);
        const canonicalSkillsRoot = yield* fileSystem
          .realPath(resolvedRoot)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!canonicalSkillsRoot) continue;
        if (
          canonicalSkillsRoot !== plugin.canonicalRoot &&
          !isInsideDirectory(path, plugin.canonicalRoot, canonicalSkillsRoot)
        ) {
          continue;
        }
        if (
          canonicalSkillDir === canonicalSkillsRoot ||
          isInsideDirectory(path, canonicalSkillsRoot, canonicalSkillDir)
        ) {
          return true;
        }
      }
      return false;
    }

    const relative = path.relative(plugin.canonicalRoot, canonicalSkillDir).replaceAll("\\", "/");
    return relative === "skills" || relative.startsWith("skills/");
  },
);

const findOwningPluginManifest = Effect.fn("SkillIconDiscovery.findOwningPluginManifest")(
  function* (
    canonicalSkillDir: string,
    cache?: Map<string, CachedPluginManifestEntry | null>,
  ): Effect.fn.Return<
    CachedPluginManifestEntry | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const path = yield* Path.Path;
    let current = canonicalSkillDir;

    for (let depth = 0; depth <= MAX_PLUGIN_ANCESTOR_DEPTH; depth += 1) {
      const candidate = yield* readPluginManifestAtDirectory(current, cache);
      if (
        candidate !== null &&
        (yield* doesPluginOwnSkillDirectory(candidate, canonicalSkillDir))
      ) {
        return candidate;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }

    return undefined;
  },
);

/**
 * Probes a skill's folder for optional `agents/openai.yaml` metadata, local icon files,
 * and (when the skill itself declares no icon) the owning plugin package's manifest logo.
 * Fast-exits with sanitized hint fields when the skill path is virtual or absent on disk.
 */
export const probeSkillDirectoryIconMetadata = Effect.fn(
  "SkillIconDiscovery.probeSkillDirectoryIconMetadata",
)(function* (
  skillPath: string,
  hints?: {
    readonly icon?: string;
    readonly iconPathHint?: string;
    readonly iconUrl?: string;
    readonly brandColor?: string;
  },
  pluginCache?: Map<string, CachedPluginManifestEntry | null>,
): Effect.fn.Return<ProbedSkillIconMetadata, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  let icon = sanitizeSkillIconToken(hints?.icon);
  let brandColor = sanitizeSkillBrandColor(hints?.brandColor);
  let iconUrl = sanitizeSkillIconUrl(hints?.iconUrl);
  let iconPath: string | undefined;
  let iconRootDir: string | undefined;
  let displayName: string | undefined;
  let shortDescription: string | undefined;

  if (!path.isAbsolute(skillPath)) {
    return {
      ...(icon !== undefined ? { icon } : {}),
      ...(brandColor !== undefined ? { brandColor } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
    };
  }

  const skillDir = path.dirname(skillPath);
  const canonicalSkillDir = yield* fileSystem
    .realPath(skillDir)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (canonicalSkillDir === undefined) {
    return {
      ...(icon !== undefined ? { icon } : {}),
      ...(brandColor !== undefined ? { brandColor } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
    };
  }

  const rootList = yield* fileSystem
    .readDirectory(canonicalSkillDir)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (rootList === undefined) {
    return {
      ...(icon !== undefined ? { icon } : {}),
      ...(brandColor !== undefined ? { brandColor } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
    };
  }
  const rootEntries = new Set(rootList);

  const openAiMeta = rootEntries.has("agents")
    ? yield* readOpenAiSkillInterface(canonicalSkillDir)
    : undefined;

  if (openAiMeta) {
    icon ??= openAiMeta.icon;
    brandColor ??= openAiMeta.brandColor;
    iconUrl ??= openAiMeta.iconUrl;
    displayName = openAiMeta.displayName;
    shortDescription = openAiMeta.shortDescription;
  }

  const pathHints = [hints?.iconPathHint, openAiMeta?.iconPathHint].filter(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.trim().length > 0,
  );
  for (const candidate of pathHints) {
    const resolved = yield* resolveContainedSkillIconFile(canonicalSkillDir, candidate);
    if (resolved) {
      iconPath = resolved.filePath;
      iconRootDir = resolved.skillDir;
      break;
    }
  }

  if (iconPath === undefined) {
    const defaultIcon = yield* findDefaultSkillIconInDirectory(canonicalSkillDir, rootEntries);
    if (defaultIcon !== undefined) {
      iconPath = defaultIcon;
      iconRootDir = canonicalSkillDir;
    }
  }

  // Inherit the owning plugin package's manifest logo when the skill itself defines no visual.
  if (iconPath === undefined && iconUrl === undefined && icon === undefined) {
    const owningPlugin = yield* findOwningPluginManifest(canonicalSkillDir, pluginCache);
    if (owningPlugin !== undefined) {
      for (const candidate of pathHints) {
        const resolved = yield* resolveContainedSkillIconFile(
          owningPlugin.canonicalRoot,
          candidate,
        );
        if (resolved) {
          iconPath = resolved.filePath;
          iconRootDir = resolved.skillDir;
          break;
        }
      }
      if (iconPath === undefined && owningPlugin.resolvedIconPath !== undefined) {
        iconPath = owningPlugin.resolvedIconPath;
        iconRootDir = owningPlugin.canonicalRoot;
      }
      iconUrl ??= owningPlugin.metadata.iconUrl;
      icon ??= owningPlugin.metadata.icon;
      brandColor ??= owningPlugin.metadata.brandColor;
    }
  }

  return {
    ...(icon !== undefined ? { icon } : {}),
    ...(brandColor !== undefined ? { brandColor } : {}),
    ...(iconPath !== undefined ? { iconPath } : {}),
    ...(iconRootDir !== undefined ? { iconRootDir } : {}),
    ...(iconUrl !== undefined ? { iconUrl } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(shortDescription !== undefined ? { shortDescription } : {}),
  };
});

/**
 * Enriches provider-discovered skills with local icon files, `agents/openai.yaml` metadata,
 * and owning plugin package manifest logos.
 * Deduplicates probes by skill path and plugin directory, preserving object identity when unchanged.
 */
export const enrichProviderSkillsWithIcons = Effect.fn(
  "SkillIconDiscovery.enrichProviderSkillsWithIcons",
)(function* (
  skills: ReadonlyArray<ServerProviderSkill>,
): Effect.fn.Return<ReadonlyArray<ServerProviderSkill>, never, FileSystem.FileSystem | Path.Path> {
  if (skills.length === 0) return skills;

  const probeCache = new Map<string, ProbedSkillIconMetadata>();
  const pluginCache = new Map<string, CachedPluginManifestEntry | null>();
  let changed = false;
  const enriched: Array<ServerProviderSkill> = [];

  for (const skill of skills) {
    const cacheKey = `${skill.path}\0${skill.iconPath ?? ""}\0${skill.icon ?? ""}\0${skill.brandColor ?? ""}\0${skill.iconUrl ?? ""}`;
    let probed = probeCache.get(cacheKey);
    if (probed === undefined) {
      probed = yield* probeSkillDirectoryIconMetadata(
        skill.path,
        {
          ...(skill.icon !== undefined ? { icon: skill.icon } : {}),
          ...(skill.iconPath !== undefined ? { iconPathHint: skill.iconPath } : {}),
          ...(skill.iconUrl !== undefined ? { iconUrl: skill.iconUrl } : {}),
          ...(skill.brandColor !== undefined ? { brandColor: skill.brandColor } : {}),
        },
        pluginCache,
      );
      probeCache.set(cacheKey, probed);
    }

    const nextIcon = skill.icon ?? probed.icon;
    const nextBrandColor = skill.brandColor ?? probed.brandColor;
    const nextIconPath = probed.iconPath;
    const nextIconUrl = skill.iconUrl ?? probed.iconUrl;
    const nextDisplayName = skill.displayName ?? probed.displayName;
    const nextShortDescription = skill.shortDescription ?? probed.shortDescription;

    if (
      nextIcon === skill.icon &&
      nextBrandColor === skill.brandColor &&
      nextIconPath === skill.iconPath &&
      nextIconUrl === skill.iconUrl &&
      nextDisplayName === skill.displayName &&
      nextShortDescription === skill.shortDescription
    ) {
      enriched.push(skill);
      continue;
    }

    changed = true;
    const {
      icon: _icon,
      brandColor: _brandColor,
      iconPath: _iconPath,
      iconUrl: _iconUrl,
      displayName: _displayName,
      shortDescription: _shortDescription,
      ...rest
    } = skill;
    enriched.push({
      ...rest,
      ...(nextDisplayName !== undefined ? { displayName: nextDisplayName } : {}),
      ...(nextShortDescription !== undefined ? { shortDescription: nextShortDescription } : {}),
      ...(nextIcon !== undefined ? { icon: nextIcon } : {}),
      ...(nextBrandColor !== undefined ? { brandColor: nextBrandColor } : {}),
      ...(nextIconPath !== undefined ? { iconPath: nextIconPath } : {}),
      ...(nextIconUrl !== undefined ? { iconUrl: nextIconUrl } : {}),
    });
  }

  return changed ? enriched : skills;
});

/**
 * Authoritatively resolves a local skill icon file for `assets.createUrl` by confirming
 * that `skillPath` belongs to an active discovered or managed skill on the server and
 * enforcing canonical containment inside the skill directory or its verified owning plugin root.
 */
export const resolveKnownSkillIconFile = Effect.fn("SkillIconDiscovery.resolveKnownSkillIconFile")(
  function* (input: {
    readonly skillPath: string;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly managedSkills: ReadonlyArray<ManagedSkillSummary>;
  }): Effect.fn.Return<
    { readonly skillDir: string; readonly filePath: string } | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const targetPath = input.skillPath.trim();
    if (!path.isAbsolute(targetPath)) return undefined;

    let knownIconPath: string | undefined;
    let found = false;

    for (const provider of input.providers) {
      const candidates = [
        ...(provider.skills ?? []),
        ...(provider.workspaceSnapshots ?? []).flatMap((snapshot) => snapshot.skills ?? []),
      ];
      for (const skill of candidates) {
        if (skill.path === targetPath) {
          found = true;
          if (skill.iconPath) {
            knownIconPath = skill.iconPath;
            break;
          }
        }
      }
      if (knownIconPath) break;
    }

    if (!knownIconPath) {
      for (const skill of input.managedSkills) {
        if (skill.filePath === targetPath) {
          found = true;
          if (skill.iconPath) {
            knownIconPath = skill.iconPath;
            break;
          }
        }
      }
    }

    if (!found) return undefined;

    const skillDir = path.dirname(targetPath);
    if (knownIconPath) {
      const containedInSkill = yield* resolveContainedSkillIconFile(skillDir, knownIconPath);
      if (containedInSkill) return containedInSkill;

      const canonicalSkillDir = yield* fileSystem
        .realPath(skillDir)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (canonicalSkillDir) {
        const owningPlugin = yield* findOwningPluginManifest(canonicalSkillDir);
        if (owningPlugin) {
          const containedInPlugin = yield* resolveContainedSkillIconFile(
            owningPlugin.canonicalRoot,
            knownIconPath,
          );
          if (containedInPlugin) return containedInPlugin;
        }
      }
    }

    const probed = yield* probeSkillDirectoryIconMetadata(targetPath);
    if (!probed.iconPath) return undefined;
    return yield* resolveContainedSkillIconFile(probed.iconRootDir ?? skillDir, probed.iconPath);
  },
);
