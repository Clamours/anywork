// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous slug hash fallback and temp clone id.
import * as NodeCrypto from "node:crypto";
import {
  type ManagedSkillDeleteInput,
  type ManagedSkillDetail,
  type ManagedSkillGetInput,
  type ManagedSkillListInput,
  type ManagedSkillListResult,
  ManagedSkillScope,
  type ManagedSkillSetEnabledInput,
  ManagedSkillSlug,
  type ManagedSkillSummary,
  type ManagedSkillUpsertInput,
  MCP_CONNECTOR_ID_PATTERN,
  McpConnectorId,
  PLUGIN_ID_PATTERN,
  PluginError,
  PluginId,
  type PluginPackageDeleteInput,
  type PluginPackageImportInput,
  type PluginPackageListInput,
  type PluginPackageListResult,
  type PluginPackageRefreshInput,
  type PluginPackageSetEnabledInput,
  PluginPackageSource,
  type PluginPackageView,
  SKILL_SLUG_PATTERN,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { isRecordObject } from "@t3tools/shared/mcpHub";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { extractSkillIconFrontmatter } from "@t3tools/shared/skillIconMetadata";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { parse as parseYamlDocument } from "yaml";

import * as ServerConfig from "../config.ts";
import * as McpHubService from "./McpHubService.ts";
import {
  ACTIVE_SKILL_FILENAME,
  copySkillDirectoryToDestination,
  DISABLED_SKILL_FILENAME,
  inspectSkillDirectoryAssets,
  isInsideDirectory,
  isManagedProjectionDirectory,
  MAX_SKILL_BYTES,
  removeManagedProjectionDirectory,
  SKIPPED_ROOT_SKILL_ENTRY_NAMES,
  swapDirectoryAtomically,
  syncManagedProjectionDirectory,
} from "./SkillDirectoryAssets.ts";
import { probeSkillDirectoryIconMetadata } from "./SkillIconDiscovery.ts";

const GIT_CLONE_TIMEOUT = Duration.seconds(45);
const GIT_REF_PATTERN = /^[a-zA-Z0-9._/-]{1,128}$/;
const LIST_CACHE_TTL_MS = 15_000;
const LIST_CACHE_MAX_ENTRIES = 16;

type InstallableSkillSource =
  | {
      readonly kind: "directory";
      readonly slug: ManagedSkillSlug;
      readonly content: string;
      readonly sourceDir: string;
      readonly boundaryRoot: string;
      readonly excludeTopLevelNames?: ReadonlySet<string>;
    }
  | {
      readonly kind: "inline";
      readonly slug: ManagedSkillSlug;
      readonly content: string;
    };

const StoredPluginSkillMeta = Schema.Struct({
  slug: ManagedSkillSlug,
  displayName: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  requiredConnectorIds: Schema.Array(McpConnectorId),
});

const StoredPluginPackageRecord = Schema.Struct({
  id: PluginId,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  author: Schema.optional(Schema.String),
  homepage: Schema.optional(Schema.String),
  scope: ManagedSkillScope,
  spaceRoot: Schema.optional(Schema.String),
  source: PluginPackageSource,
  enabled: Schema.Boolean,
  skills: Schema.Array(StoredPluginSkillMeta),
  connectorIds: Schema.Array(McpConnectorId),
  installedAt: Schema.String,
  updatedAt: Schema.String,
});
type StoredPluginPackageRecord = typeof StoredPluginPackageRecord.Type;

const StoredPluginRegistry = Schema.Struct({
  version: Schema.Literal(1),
  packages: Schema.Array(StoredPluginPackageRecord),
  disabledPersonalSkills: Schema.Array(Schema.String),
});
type StoredPluginRegistry = typeof StoredPluginRegistry.Type;

const decodeStoredRegistry = Schema.decodeUnknownOption(fromJsonStringPretty(StoredPluginRegistry));
const encodeStoredRegistry = Schema.encodeSync(fromJsonStringPretty(StoredPluginRegistry));
const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodePrettyUnknownJson = Schema.encodeSync(fromJsonStringPretty(Schema.Unknown));
const isPluginError = Schema.is(PluginError);

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

interface ParsedSkillMarkdown {
  readonly slug?: string;
  readonly displayName?: string;
  readonly description: string;
  readonly icon?: string;
  readonly iconPathHint?: string;
  readonly iconUrl?: string;
  readonly brandColor?: string;
  readonly instructions: string;
  readonly requiredConnectorIds: ReadonlyArray<McpConnectorId>;
}

function parseManagedSkillMarkdown(raw: string, fallbackSlug: string): ParsedSkillMarkdown {
  const match = FRONTMATTER_PATTERN.exec(raw);
  let description = "";
  let frontmatterName: string | undefined;
  let iconMeta: ReturnType<typeof extractSkillIconFrontmatter> = {};
  let requiredConnectorIds: Array<McpConnectorId> = [];
  let body = raw;

  if (match) {
    body = raw.slice(match[0].length);
    try {
      const parsed = parseYamlDocument(match[1] ?? "");
      if (isRecordObject(parsed)) {
        if (typeof parsed.name === "string" && parsed.name.trim()) {
          frontmatterName = parsed.name.trim();
        }
        if (typeof parsed.description === "string") {
          description = parsed.description.trim();
        }
        iconMeta = extractSkillIconFrontmatter(parsed);
        const rawConnectors =
          parsed["required-connectors"] ?? parsed.connectors ?? parsed.mcpServers;
        if (Array.isArray(rawConnectors)) {
          requiredConnectorIds = rawConnectors
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim().toLowerCase())
            .filter((item): item is McpConnectorId => MCP_CONNECTOR_ID_PATTERN.test(item));
        }
      }
    } catch {
      // Keep raw body when frontmatter YAML is malformed.
    }
  }

  const trimmedBody = body.trim();
  const headingMatch = /^#\s+(.+?)(?:\r?\n+([\s\S]*))?$/.exec(trimmedBody);
  const displayName = headingMatch?.[1]?.trim() || frontmatterName || fallbackSlug;
  const instructions = headingMatch ? (headingMatch[2] ?? "").trim() : trimmedBody;

  return {
    ...(frontmatterName ? { slug: frontmatterName } : {}),
    displayName,
    description,
    ...iconMeta,
    instructions,
    requiredConnectorIds,
  };
}

function renderManagedSkillMarkdown(input: {
  readonly slug: string;
  readonly displayName: string;
  readonly description: string;
  readonly instructions: string;
  readonly requiredConnectorIds?: ReadonlyArray<string>;
}): string {
  const safeSlug = input.slug.trim();
  const safeDesc = input.description.replace(/\r?\n/g, " ").replace(/"/g, '\\"').trim();
  const safeTitle = input.displayName.trim() || safeSlug;
  const connectors = (input.requiredConnectorIds ?? []).filter((id) =>
    MCP_CONNECTOR_ID_PATTERN.test(id),
  );
  const frontmatter = [
    "---",
    `name: ${safeSlug}`,
    ...(safeDesc.length > 0 ? [`description: "${safeDesc}"`] : []),
    ...(connectors.length > 0
      ? ["required-connectors:", ...connectors.map((id) => `  - ${id}`)]
      : []),
    "---",
  ];
  const body = input.instructions.trim();
  return `${frontmatter.join("\n")}\n\n# ${safeTitle}\n\n${body}\n`;
}

function sanitizeIdentifier(raw: string, pattern: RegExp, maxLen: number): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, maxLen);
  if (pattern.test(normalized)) return normalized;
  return `item-${NodeCrypto.createHash("sha256").update(raw).digest("hex").slice(0, 8)}`;
}

function validateGitUrl(url: string): Effect.Effect<string, PluginError> {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0`$|;&<>]/.test(trimmed)) {
    return Effect.fail(
      new PluginError({
        code: "invalid_input",
        message: "Git repository URL contains disallowed characters.",
      }),
    );
  }
  if (/^git@[a-zA-Z0-9._-]+:[a-zA-Z0-9._/-]+(?:\.git)?$/.test(trimmed)) {
    return Effect.succeed(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1");
    if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:" && !isLocalHttp) {
      return Effect.fail(
        new PluginError({
          code: "invalid_input",
          message: "Git plugin URL must use https://, ssh://, or git@host:org/repo format.",
        }),
      );
    }
    return Effect.succeed(trimmed);
  } catch {
    return Effect.fail(
      new PluginError({
        code: "invalid_input",
        message: `Invalid Git repository URL: '${trimmed}'.`,
      }),
    );
  }
}

function validateGitRef(ref: string | undefined): Effect.Effect<string | undefined, PluginError> {
  if (ref === undefined || ref.trim() === "") return Effect.undefined;
  const trimmed = ref.trim();
  if (trimmed.startsWith("-") || trimmed.includes("..") || !GIT_REF_PATTERN.test(trimmed)) {
    return Effect.fail(
      new PluginError({
        code: "invalid_input",
        message: `Invalid Git branch or tag reference: '${trimmed}'.`,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

function extractMcpSpecsFromObject(
  pluginId: PluginId,
  rawMcpServers: unknown,
  enableConnectors: boolean,
): ReadonlyArray<McpHubService.PluginConnectorSpec> {
  if (!isRecordObject(rawMcpServers)) return [];
  const specs: Array<McpHubService.PluginConnectorSpec> = [];
  for (const [rawKey, rawDef] of Object.entries(rawMcpServers)) {
    if (!isRecordObject(rawDef)) continue;
    const connectorId = sanitizeIdentifier(
      `${pluginId}-${rawKey}`,
      MCP_CONNECTOR_ID_PATTERN,
      48,
    ) as McpConnectorId;
    const displayName =
      typeof rawDef.name === "string" && rawDef.name.trim() ? rawDef.name.trim() : rawKey;
    const description =
      typeof rawDef.description === "string" && rawDef.description.trim()
        ? rawDef.description.trim()
        : undefined;

    if (typeof rawDef.url === "string" && rawDef.url.trim()) {
      const url = rawDef.url.trim();
      const rawAuth = typeof rawDef.authMode === "string" ? rawDef.authMode : undefined;
      const authMode =
        rawAuth === "none" || rawAuth === "bearer" || rawAuth === "headers" || rawAuth === "oauth"
          ? rawAuth
          : "oauth";
      const headers: Record<string, string> = {};
      if (isRecordObject(rawDef.headers)) {
        for (const [hk, hv] of Object.entries(rawDef.headers)) {
          if (typeof hv === "string") headers[hk] = hv;
        }
      }
      specs.push({
        id: connectorId,
        name: displayName,
        ...(description !== undefined ? { description } : {}),
        enabled: enableConnectors && authMode === "none",
        transport: {
          kind: "http",
          url,
          authMode,
          headers,
        },
      });
    } else if (typeof rawDef.command === "string" && rawDef.command.trim()) {
      const command = rawDef.command.trim();
      const args = Array.isArray(rawDef.args)
        ? rawDef.args.filter((a): a is string => typeof a === "string")
        : [];
      const env: Record<string, string> = {};
      if (isRecordObject(rawDef.env)) {
        for (const [ek, ev] of Object.entries(rawDef.env)) {
          if (typeof ev === "string") env[ek] = ev;
        }
      }
      specs.push({
        id: connectorId,
        name: displayName,
        ...(description !== undefined ? { description } : {}),
        enabled: enableConnectors,
        transport: {
          kind: "stdio",
          command,
          args,
          env,
        },
      });
    }
  }
  return specs;
}

export interface PluginManagerOptions {
  /** Override user-level cross-provider projection directories (useful in tests). */
  readonly personalProjectionRoots?: ReadonlyArray<string>;
}

export class PluginManagerService extends Context.Service<
  PluginManagerService,
  {
    readonly listSkills: (
      input: ManagedSkillListInput,
    ) => Effect.Effect<ManagedSkillListResult, PluginError>;
    readonly getSkill: (
      input: ManagedSkillGetInput,
    ) => Effect.Effect<ManagedSkillDetail, PluginError>;
    readonly upsertSkill: (
      input: ManagedSkillUpsertInput,
    ) => Effect.Effect<ManagedSkillDetail, PluginError>;
    readonly deleteSkill: (input: ManagedSkillDeleteInput) => Effect.Effect<void, PluginError>;
    readonly setSkillEnabled: (
      input: ManagedSkillSetEnabledInput,
    ) => Effect.Effect<ManagedSkillSummary, PluginError>;

    readonly listPackages: (
      input: PluginPackageListInput,
    ) => Effect.Effect<PluginPackageListResult, PluginError>;
    readonly importPackage: (
      input: PluginPackageImportInput,
    ) => Effect.Effect<PluginPackageView, PluginError>;
    readonly setPackageEnabled: (
      input: PluginPackageSetEnabledInput,
    ) => Effect.Effect<PluginPackageView, PluginError>;
    readonly deletePackage: (input: PluginPackageDeleteInput) => Effect.Effect<void, PluginError>;
    readonly refreshPackage: (
      input: PluginPackageRefreshInput,
    ) => Effect.Effect<PluginPackageView, PluginError>;
  }
>()("t3/plugins/PluginManagerService") {}

const make = Effect.fn("PluginManagerService.make")(function* (options: PluginManagerOptions = {}) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mcpHub = yield* McpHubService.McpHubService;

  const pluginsRoot = path.join(serverConfig.stateDir, "plugins");
  const personalSkillsRoot = path.join(pluginsRoot, "skills");
  const packagesRoot = path.join(pluginsRoot, "packages");
  const registryPath = path.join(pluginsRoot, "registry.json");

  const personalProjectionRoots: ReadonlyArray<string> = options.personalProjectionRoots ?? [
    path.join(hostHome, ".claude", "skills"),
    path.join(hostHome, ".agents", "skills"),
    path.join(hostHome, ".codex", "skills"),
  ];

  const registryRef = yield* Ref.make<StoredPluginRegistry>({
    version: 1,
    packages: [],
    disabledPersonalSkills: [],
  });
  const writeSemaphore = yield* Semaphore.make(1);

  let listCacheGeneration = 0;
  const skillsListCache = new Map<
    string,
    { readonly expiresAtMs: number; readonly result: ManagedSkillListResult }
  >();
  const packagesListCache = new Map<
    string,
    { readonly expiresAtMs: number; readonly result: PluginPackageListResult }
  >();

  const invalidateListCaches = (): void => {
    listCacheGeneration += 1;
    skillsListCache.clear();
    packagesListCache.clear();
  };

  const makeSpaceRootsCacheKey = (spaceRoots: ReadonlyArray<string> | undefined): string => {
    if (!spaceRoots || spaceRoots.length === 0) return "";
    return [...new Set(spaceRoots.map((root) => path.resolve(root)))].sort().join("\0");
  };

  const setBoundedCacheEntry = <T>(
    cache: Map<string, { readonly expiresAtMs: number; readonly result: T }>,
    key: string,
    expiresAtMs: number,
    result: T,
  ): void => {
    cache.delete(key);
    if (cache.size >= LIST_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, { expiresAtMs, result });
  };

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const writeAtomic = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  const persistRegistry = Effect.fn("PluginManagerService.persistRegistry")(function* () {
    yield* writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(pluginsRoot, { recursive: true });
        const current = yield* Ref.get(registryRef);
        yield* writeAtomic(registryPath, encodeStoredRegistry(current));
        invalidateListCaches();
      }).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: "Failed to persist plugin registry.",
              cause,
            }),
        ),
      ),
    );
  });

  const loadRegistry = Effect.gen(function* () {
    const content = yield* fileSystem
      .readFileString(registryPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (content === undefined) return;
    const decoded = decodeStoredRegistry(content);
    if (Option.isSome(decoded)) {
      yield* Ref.set(registryRef, decoded.value);
    }
  });
  yield* loadRegistry;

  const ensureContainedSpaceRoot = Effect.fn("PluginManagerService.ensureContainedSpaceRoot")(
    function* (spaceRoot: string | undefined): Effect.fn.Return<string, PluginError> {
      if (!spaceRoot || !path.isAbsolute(spaceRoot)) {
        return yield* new PluginError({
          code: "invalid_input",
          message: "Project-scoped skills and plugins require an explicit absolute project path.",
        });
      }
      const canonical = yield* fileSystem.realPath(spaceRoot).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "not_found",
              message: `Project directory '${spaceRoot}' does not exist.`,
              cause,
            }),
        ),
      );
      return canonical;
    },
  );

  const resolveSafeChildDir = Effect.fn("PluginManagerService.resolveSafeChildDir")(function* (
    rootDir: string,
    ...segments: ReadonlyArray<string>
  ): Effect.fn.Return<string, PluginError> {
    const target = path.resolve(rootDir, ...segments);
    if (!isInsideDirectory(path, rootDir, target)) {
      return yield* new PluginError({
        code: "path_out_of_bounds",
        message: "Resolved skill path escapes its allowed root directory.",
      });
    }
    const existingReal = yield* fileSystem
      .realPath(target)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (existingReal !== undefined) {
      const rootReal = yield* fileSystem
        .realPath(rootDir)
        .pipe(Effect.orElseSucceed(() => path.resolve(rootDir)));
      if (!isInsideDirectory(path, rootReal, existingReal)) {
        return yield* new PluginError({
          code: "path_out_of_bounds",
          message: "Target skill symlink escapes its allowed root directory.",
        });
      }
    }
    return target;
  });

  const provideFsEnv = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  const projectionRootsForSkill = (input: {
    readonly scope: ManagedSkillScope;
    readonly spaceRoot?: string;
    readonly isPluginSkill: boolean;
  }): ReadonlyArray<string> => {
    if (input.scope === "space" && input.spaceRoot) {
      return input.isPluginSkill
        ? [
            path.join(input.spaceRoot, ".agents", "skills"),
            path.join(input.spaceRoot, ".claude", "skills"),
          ]
        : [path.join(input.spaceRoot, ".claude", "skills")];
    }
    return personalProjectionRoots;
  };

  const syncProjectionSlot = Effect.fn("PluginManagerService.syncProjectionSlot")(
    function* (input: {
      readonly projectionRoot: string;
      readonly slug: string;
      readonly enabled: boolean;
      readonly sourceDir: string;
    }): Effect.fn.Return<string | undefined> {
      return yield* provideFsEnv(syncManagedProjectionDirectory(input));
    },
  );

  const removeProjectionSlot = Effect.fn("PluginManagerService.removeProjectionSlot")(function* (
    projectionRoot: string,
    slug: string,
  ) {
    yield* provideFsEnv(removeManagedProjectionDirectory(projectionRoot, slug));
  });

  const projectSkillToProviders = Effect.fn("PluginManagerService.projectSkillToProviders")(
    function* (input: {
      readonly scope: ManagedSkillScope;
      readonly spaceRoot?: string;
      readonly isPluginSkill: boolean;
      readonly slug: string;
      readonly enabled: boolean;
      readonly sourceDir: string;
    }): Effect.fn.Return<ReadonlyArray<string>> {
      const roots = projectionRootsForSkill({
        scope: input.scope,
        ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
        isPluginSkill: input.isPluginSkill,
      });
      const projected: Array<string> = [];
      for (const root of roots) {
        const out = yield* syncProjectionSlot({
          projectionRoot: root,
          slug: input.slug,
          enabled: input.enabled,
          sourceDir: input.sourceDir,
        });
        if (out) projected.push(out);
      }
      return projected;
    },
  );

  const readSkillDirEntry = Effect.fn("PluginManagerService.readSkillDirEntry")(function* (input: {
    readonly scope: ManagedSkillScope;
    readonly slug: ManagedSkillSlug;
    readonly dirPath: string;
    readonly spaceRoot?: string;
    readonly pluginId?: PluginId;
    readonly forcedEnabled?: boolean;
  }): Effect.fn.Return<ManagedSkillDetail | undefined> {
    const activeFile = path.join(input.dirPath, ACTIVE_SKILL_FILENAME);
    const disabledFile = path.join(input.dirPath, DISABLED_SKILL_FILENAME);
    const activeExists = yield* fileSystem
      .exists(activeFile)
      .pipe(Effect.orElseSucceed(() => false));
    const disabledExists =
      !activeExists &&
      (yield* fileSystem.exists(disabledFile).pipe(Effect.orElseSucceed(() => false)));
    const targetFile = activeExists ? activeFile : disabledExists ? disabledFile : undefined;
    if (!targetFile) return undefined;

    const info = yield* fileSystem.stat(targetFile).pipe(Effect.orElseSucceed(() => undefined));
    if (!info || Number(info.size) > MAX_SKILL_BYTES) return undefined;
    const rawMarkdown = yield* fileSystem
      .readFileString(targetFile)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (rawMarkdown === undefined) return undefined;

    const parsed = parseManagedSkillMarkdown(rawMarkdown, input.slug);
    const enabled = input.forcedEnabled !== undefined ? input.forcedEnabled : activeExists;
    const projectedPaths: Array<string> = [];
    const checkRoots = projectionRootsForSkill({
      scope: input.scope,
      ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
      isPluginSkill: input.pluginId !== undefined,
    });
    for (const root of checkRoots) {
      const candidate = path.join(root, input.slug, ACTIVE_SKILL_FILENAME);
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        projectedPaths.push(candidate);
      }
    }

    const assets = yield* provideFsEnv(inspectSkillDirectoryAssets(input.dirPath));
    const iconMeta = yield* provideFsEnv(
      probeSkillDirectoryIconMetadata(targetFile, {
        ...(parsed.icon !== undefined ? { icon: parsed.icon } : {}),
        ...(parsed.iconPathHint !== undefined ? { iconPathHint: parsed.iconPathHint } : {}),
        ...(parsed.iconUrl !== undefined ? { iconUrl: parsed.iconUrl } : {}),
        ...(parsed.brandColor !== undefined ? { brandColor: parsed.brandColor } : {}),
      }),
    );

    const id = input.pluginId
      ? `plugin:${input.pluginId}:${input.slug}`
      : input.scope === "space"
        ? `space:${input.spaceRoot ?? ""}:${input.slug}`
        : `personal:${input.slug}`;
    const mtime = Option.getOrUndefined(info.mtime);
    const updatedAt = mtime ? mtime.toISOString() : yield* nowIso;
    return {
      id,
      slug: input.slug,
      displayName: parsed.displayName ?? input.slug,
      description: parsed.description,
      ...(iconMeta.icon !== undefined ? { icon: iconMeta.icon } : {}),
      ...(iconMeta.brandColor !== undefined ? { brandColor: iconMeta.brandColor } : {}),
      ...(iconMeta.iconPath !== undefined ? { iconPath: iconMeta.iconPath } : {}),
      ...(iconMeta.iconUrl !== undefined ? { iconUrl: iconMeta.iconUrl } : {}),
      scope: input.scope,
      ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
      ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
      enabled,
      filePath: targetFile,
      projectedPaths,
      requiredConnectorIds: [...parsed.requiredConnectorIds],
      assetCount: assets.assetCount,
      assetBytes: assets.assetBytes,
      hasScripts: assets.hasScripts,
      updatedAt,
      instructions: parsed.instructions,
      rawMarkdown,
      assetPaths: [...assets.assetPaths],
    };
  });

  const scanSkillDirectory = Effect.fn("PluginManagerService.scanSkillDirectory")(
    function* (input: {
      readonly rootDir: string;
      readonly scope: ManagedSkillScope;
      readonly spaceRoot?: string;
      readonly pluginId?: PluginId;
      readonly disabledSet?: ReadonlySet<string>;
      readonly skipManagedProjections?: boolean;
    }): Effect.fn.Return<ReadonlyArray<ManagedSkillSummary>> {
      const entries = yield* fileSystem
        .readDirectory(input.rootDir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const results: Array<ManagedSkillSummary> = [];
      for (const entry of [...entries].sort()) {
        if (!SKILL_SLUG_PATTERN.test(entry)) continue;
        const dirPath = path.join(input.rootDir, entry);
        if (
          input.skipManagedProjections === true &&
          (yield* provideFsEnv(isManagedProjectionDirectory(dirPath)))
        ) {
          continue;
        }
        const detail = yield* readSkillDirEntry({
          scope: input.scope,
          slug: entry as ManagedSkillSlug,
          dirPath,
          ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
          ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
          ...(input.disabledSet !== undefined
            ? { forcedEnabled: !input.disabledSet.has(entry) }
            : {}),
        });
        if (!detail) continue;
        const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = detail;
        results.push(summary);
      }
      return results;
    },
  );

  const listSkills: PluginManagerService["Service"]["listSkills"] = Effect.fn(
    "PluginManagerService.listSkills",
  )(function* (input) {
    const cacheKey = makeSpaceRootsCacheKey(input.spaceRoots);
    const nowMs = yield* Clock.currentTimeMillis;
    const cached = skillsListCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.result;
    }

    const generation = listCacheGeneration;
    const registry = yield* Ref.get(registryRef);
    const disabledPersonal = new Set(registry.disabledPersonalSkills);
    const collected: Array<ManagedSkillSummary> = [];

    collected.push(
      ...(yield* scanSkillDirectory({
        rootDir: personalSkillsRoot,
        scope: "personal",
        disabledSet: disabledPersonal,
      })),
    );

    for (const pkg of registry.packages) {
      const pkgSkillsDir = path.join(packagesRoot, pkg.id, "skills");
      const disabledPkgSkills = new Set(
        pkg.skills.filter((s) => !pkg.enabled || !s.enabled).map((s) => s.slug),
      );
      collected.push(
        ...(yield* scanSkillDirectory({
          rootDir: pkgSkillsDir,
          scope: pkg.scope,
          ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
          pluginId: pkg.id,
          disabledSet: disabledPkgSkills,
        })),
      );
    }

    const seenSpaceRoots = new Set<string>();
    for (const rawSpaceRoot of input.spaceRoots ?? []) {
      if (!path.isAbsolute(rawSpaceRoot)) continue;
      const canonical = yield* fileSystem
        .realPath(rawSpaceRoot)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!canonical || seenSpaceRoots.has(canonical)) continue;
      seenSpaceRoots.add(canonical);
      collected.push(
        ...(yield* scanSkillDirectory({
          rootDir: path.join(canonical, ".agents", "skills"),
          scope: "space",
          spaceRoot: canonical,
          skipManagedProjections: true,
        })),
      );
    }

    collected.sort((a, b) => a.slug.localeCompare(b.slug));
    const result: ManagedSkillListResult = { skills: collected };
    if (listCacheGeneration === generation) {
      const storedAtMs = yield* Clock.currentTimeMillis;
      setBoundedCacheEntry(skillsListCache, cacheKey, storedAtMs + LIST_CACHE_TTL_MS, result);
    }
    return result;
  });

  const getSkill: PluginManagerService["Service"]["getSkill"] = Effect.fn(
    "PluginManagerService.getSkill",
  )(function* (input) {
    const registry = yield* Ref.get(registryRef);
    let dirPath: string;
    let spaceRoot: string | undefined;
    let forcedEnabled: boolean | undefined;

    if (input.pluginId) {
      const pkg = registry.packages.find((candidate) => candidate.id === input.pluginId);
      if (!pkg) {
        return yield* new PluginError({
          code: "not_found",
          message: `Plugin '${input.pluginId}' was not found.`,
        });
      }
      dirPath = yield* resolveSafeChildDir(packagesRoot, pkg.id, "skills", input.slug);
      spaceRoot = pkg.spaceRoot;
      const skillMeta = pkg.skills.find((s) => s.slug === input.slug);
      forcedEnabled = pkg.enabled && (skillMeta?.enabled ?? true);
    } else if (input.scope === "space") {
      spaceRoot = yield* ensureContainedSpaceRoot(input.spaceRoot);
      dirPath = yield* resolveSafeChildDir(spaceRoot, ".agents", "skills", input.slug);
    } else {
      dirPath = yield* resolveSafeChildDir(personalSkillsRoot, input.slug);
      forcedEnabled = !registry.disabledPersonalSkills.includes(input.slug);
    }

    const detail = yield* readSkillDirEntry({
      scope: input.scope,
      slug: input.slug,
      dirPath,
      ...(spaceRoot !== undefined ? { spaceRoot } : {}),
      ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
      ...(forcedEnabled !== undefined ? { forcedEnabled } : {}),
    });
    if (!detail) {
      return yield* new PluginError({
        code: "not_found",
        message: `Skill '/${input.slug}' was not found.`,
      });
    }
    return detail;
  });

  const upsertSkill: PluginManagerService["Service"]["upsertSkill"] = Effect.fn(
    "PluginManagerService.upsertSkill",
  )(function* (input) {
    const enabled = input.enabled ?? true;
    const markdown = renderManagedSkillMarkdown({
      slug: input.slug,
      displayName: input.displayName,
      description: input.description,
      instructions: input.instructions,
      ...(input.requiredConnectorIds !== undefined
        ? { requiredConnectorIds: input.requiredConnectorIds }
        : {}),
    });

    let targetDir: string;
    let resolvedSpaceRoot: string | undefined;
    if (input.scope === "space") {
      resolvedSpaceRoot = yield* ensureContainedSpaceRoot(input.spaceRoot);
      targetDir = yield* resolveSafeChildDir(resolvedSpaceRoot, ".agents", "skills", input.slug);
    } else {
      targetDir = yield* resolveSafeChildDir(personalSkillsRoot, input.slug);
    }

    const activeFile = path.join(targetDir, ACTIVE_SKILL_FILENAME);
    const disabledFile = path.join(targetDir, DISABLED_SKILL_FILENAME);
    const existsAlready =
      (yield* fileSystem.exists(activeFile).pipe(Effect.orElseSucceed(() => false))) ||
      (yield* fileSystem.exists(disabledFile).pipe(Effect.orElseSucceed(() => false)));
    if (existsAlready && input.overwrite !== true) {
      return yield* new PluginError({
        code: "already_exists",
        message: `Skill '/${input.slug}' already exists. Confirm overwrite to replace it.`,
      });
    }

    yield* fileSystem.makeDirectory(targetDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "internal_error",
            message: `Could not create directory for skill '/${input.slug}'.`,
            cause,
          }),
      ),
    );

    if (input.scope === "space") {
      const writePath = enabled ? activeFile : disabledFile;
      const stalePath = enabled ? disabledFile : activeFile;
      yield* writeAtomic(writePath, markdown).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: `Failed to write skill '/${input.slug}'.`,
              cause,
            }),
        ),
      );
      yield* fileSystem.remove(stalePath, { force: true }).pipe(Effect.ignore);
    } else {
      yield* writeAtomic(activeFile, markdown).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: `Failed to write personal skill '/${input.slug}'.`,
              cause,
            }),
        ),
      );
      yield* Ref.update(registryRef, (current) => {
        const nextDisabled = new Set(current.disabledPersonalSkills);
        if (enabled) nextDisabled.delete(input.slug);
        else nextDisabled.add(input.slug);
        return { ...current, disabledPersonalSkills: [...nextDisabled].sort() };
      });
      yield* persistRegistry();
    }

    yield* projectSkillToProviders({
      scope: input.scope,
      ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
      isPluginSkill: false,
      slug: input.slug,
      enabled,
      sourceDir: targetDir,
    });
    invalidateListCaches();

    return yield* getSkill({
      scope: input.scope,
      slug: input.slug,
      ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
    });
  });

  const deleteSkill: PluginManagerService["Service"]["deleteSkill"] = Effect.fn(
    "PluginManagerService.deleteSkill",
  )(function* (input) {
    let targetDir: string;
    let resolvedSpaceRoot: string | undefined;
    if (input.scope === "space") {
      resolvedSpaceRoot = yield* ensureContainedSpaceRoot(input.spaceRoot);
      targetDir = yield* resolveSafeChildDir(resolvedSpaceRoot, ".agents", "skills", input.slug);
    } else {
      targetDir = yield* resolveSafeChildDir(personalSkillsRoot, input.slug);
    }

    const exists = yield* fileSystem.exists(targetDir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return yield* new PluginError({
        code: "not_found",
        message: `Skill '/${input.slug}' was not found.`,
      });
    }

    yield* fileSystem.remove(targetDir, { recursive: true, force: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "internal_error",
            message: `Failed to remove skill '/${input.slug}'.`,
            cause,
          }),
      ),
    );

    const roots = projectionRootsForSkill({
      scope: input.scope,
      ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
      isPluginSkill: false,
    });
    for (const root of roots) {
      yield* removeProjectionSlot(root, input.slug);
    }

    if (input.scope === "personal") {
      yield* Ref.update(registryRef, (current) => ({
        ...current,
        disabledPersonalSkills: current.disabledPersonalSkills.filter((s) => s !== input.slug),
      }));
      yield* persistRegistry();
    }
    invalidateListCaches();
  });

  const setSkillEnabled: PluginManagerService["Service"]["setSkillEnabled"] = Effect.fn(
    "PluginManagerService.setSkillEnabled",
  )(function* (input) {
    if (input.pluginId) {
      const registry = yield* Ref.get(registryRef);
      const pkg = registry.packages.find((candidate) => candidate.id === input.pluginId);
      if (!pkg) {
        return yield* new PluginError({
          code: "not_found",
          message: `Plugin '${input.pluginId}' was not found.`,
        });
      }
      const timestamp = yield* nowIso;
      const updatedSkills = pkg.skills.map((s) =>
        s.slug === input.slug ? { ...s, enabled: input.enabled } : s,
      );
      const updatedPkg: StoredPluginPackageRecord = {
        ...pkg,
        skills: updatedSkills,
        updatedAt: timestamp,
      };
      yield* Ref.update(registryRef, (current) => ({
        ...current,
        packages: current.packages.map((p) => (p.id === updatedPkg.id ? updatedPkg : p)),
      }));
      yield* persistRegistry();

      const skillDir = yield* resolveSafeChildDir(packagesRoot, pkg.id, "skills", input.slug);
      yield* projectSkillToProviders({
        scope: pkg.scope,
        ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
        isPluginSkill: true,
        slug: input.slug,
        enabled: pkg.enabled && input.enabled,
        sourceDir: skillDir,
      });
      invalidateListCaches();
      const detail = yield* getSkill({
        scope: pkg.scope,
        slug: input.slug,
        ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
        pluginId: pkg.id,
      });
      const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = detail;
      return summary;
    }

    const existing = yield* getSkill({
      scope: input.scope,
      slug: input.slug,
      ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
    });

    if (existing.scope === "space") {
      const resolvedSpaceRoot = yield* ensureContainedSpaceRoot(existing.spaceRoot);
      const targetDir = yield* resolveSafeChildDir(
        resolvedSpaceRoot,
        ".agents",
        "skills",
        existing.slug,
      );
      const activeFile = path.join(targetDir, ACTIVE_SKILL_FILENAME);
      const disabledFile = path.join(targetDir, DISABLED_SKILL_FILENAME);
      const sourceFile = input.enabled ? disabledFile : activeFile;
      const targetFile = input.enabled ? activeFile : disabledFile;

      if (
        !(yield* fileSystem.exists(targetFile).pipe(Effect.orElseSucceed(() => false))) &&
        (yield* fileSystem.exists(sourceFile).pipe(Effect.orElseSucceed(() => false)))
      ) {
        yield* fileSystem.rename(sourceFile, targetFile).pipe(
          Effect.mapError(
            (cause) =>
              new PluginError({
                code: "internal_error",
                message: `Failed to toggle skill '/${existing.slug}'.`,
                cause,
              }),
          ),
        );
      }

      yield* projectSkillToProviders({
        scope: "space",
        spaceRoot: resolvedSpaceRoot,
        isPluginSkill: false,
        slug: existing.slug,
        enabled: input.enabled,
        sourceDir: targetDir,
      });
      invalidateListCaches();

      const updated = yield* getSkill({
        scope: "space",
        slug: existing.slug,
        spaceRoot: resolvedSpaceRoot,
      });
      const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = updated;
      return summary;
    }

    const targetDir = yield* resolveSafeChildDir(personalSkillsRoot, existing.slug);
    yield* Ref.update(registryRef, (current) => {
      const nextDisabled = new Set(current.disabledPersonalSkills);
      if (input.enabled) nextDisabled.delete(existing.slug);
      else nextDisabled.add(existing.slug);
      return { ...current, disabledPersonalSkills: [...nextDisabled].sort() };
    });
    yield* persistRegistry();

    yield* projectSkillToProviders({
      scope: "personal",
      isPluginSkill: false,
      slug: existing.slug,
      enabled: input.enabled,
      sourceDir: targetDir,
    });
    invalidateListCaches();

    const updated = yield* getSkill({
      scope: "personal",
      slug: existing.slug,
    });
    const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = updated;
    return summary;
  });

  const buildPackageView = Effect.fn("PluginManagerService.buildPackageView")(function* (
    pkg: StoredPluginPackageRecord,
  ): Effect.fn.Return<PluginPackageView> {
    const disabledPkgSkills = new Set(
      pkg.skills.filter((s) => !pkg.enabled || !s.enabled).map((s) => s.slug),
    );
    const skills = yield* scanSkillDirectory({
      rootDir: path.join(packagesRoot, pkg.id, "skills"),
      scope: pkg.scope,
      ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
      pluginId: pkg.id,
      disabledSet: disabledPkgSkills,
    });
    return {
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      ...(pkg.author !== undefined ? { author: pkg.author } : {}),
      ...(pkg.homepage !== undefined ? { homepage: pkg.homepage } : {}),
      scope: pkg.scope,
      ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
      source: pkg.source,
      enabled: pkg.enabled,
      skills,
      connectorIds: [...pkg.connectorIds],
      installedAt: pkg.installedAt,
      updatedAt: pkg.updatedAt,
    };
  });

  const listPackages: PluginManagerService["Service"]["listPackages"] = Effect.fn(
    "PluginManagerService.listPackages",
  )(function* (input) {
    const cacheKey = makeSpaceRootsCacheKey(input.spaceRoots);
    const nowMs = yield* Clock.currentTimeMillis;
    const cached = packagesListCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.result;
    }

    const generation = listCacheGeneration;
    const registry = yield* Ref.get(registryRef);
    const filterSpaces =
      input.spaceRoots && input.spaceRoots.length > 0
        ? new Set(input.spaceRoots.map((root) => path.resolve(root)))
        : null;
    const visible = registry.packages.filter(
      (pkg) =>
        pkg.scope === "personal" ||
        filterSpaces === null ||
        (pkg.spaceRoot !== undefined && filterSpaces.has(path.resolve(pkg.spaceRoot))),
    );
    const packages = yield* Effect.forEach(visible, buildPackageView);
    packages.sort((a, b) => a.name.localeCompare(b.name));
    const result: PluginPackageListResult = { packages };
    if (listCacheGeneration === generation) {
      const storedAtMs = yield* Clock.currentTimeMillis;
      setBoundedCacheEntry(packagesListCache, cacheKey, storedAtMs + LIST_CACHE_TTL_MS, result);
    }
    return result;
  });

  const installParsedBundle = Effect.fn("PluginManagerService.installParsedBundle")(
    function* (input: {
      readonly rawManifest: Record<string, unknown>;
      readonly rawMcpFile?: unknown;
      readonly skillSources: ReadonlyArray<InstallableSkillSource>;
      readonly scope: ManagedSkillScope;
      readonly spaceRoot?: string;
      readonly source: PluginPackageSource;
      readonly enableConnectors: boolean;
      readonly overwrite: boolean;
    }): Effect.fn.Return<PluginPackageView, PluginError> {
      const resolvedSpaceRoot =
        input.scope === "space" ? yield* ensureContainedSpaceRoot(input.spaceRoot) : undefined;
      const rawName =
        typeof input.rawManifest.name === "string" && input.rawManifest.name.trim()
          ? input.rawManifest.name.trim()
          : typeof input.rawManifest.id === "string" && input.rawManifest.id.trim()
            ? input.rawManifest.id.trim()
            : "custom-plugin";
      const rawId =
        typeof input.rawManifest.id === "string" && input.rawManifest.id.trim()
          ? input.rawManifest.id.trim()
          : rawName;
      const pluginId = sanitizeIdentifier(rawId, PLUGIN_ID_PATTERN, 64) as PluginId;

      const registry = yield* Ref.get(registryRef);
      const existingPkg = registry.packages.find((candidate) => candidate.id === pluginId);
      if (existingPkg && !input.overwrite) {
        return yield* new PluginError({
          code: "already_exists",
          message: `Plugin '${pluginId}' is already installed. Confirm overwrite or refresh it instead.`,
        });
      }

      const version =
        typeof input.rawManifest.version === "string" && input.rawManifest.version.trim()
          ? input.rawManifest.version.trim()
          : "1.0.0";
      const description =
        typeof input.rawManifest.description === "string"
          ? input.rawManifest.description.trim()
          : "";
      const author =
        typeof input.rawManifest.author === "string"
          ? input.rawManifest.author.trim()
          : isRecordObject(input.rawManifest.author) &&
              typeof input.rawManifest.author.name === "string"
            ? input.rawManifest.author.name.trim()
            : undefined;
      const homepage =
        typeof input.rawManifest.homepage === "string" && input.rawManifest.homepage.trim()
          ? input.rawManifest.homepage.trim()
          : undefined;

      const pkgDir = yield* resolveSafeChildDir(packagesRoot, pluginId);
      const pkgSkillsDir = path.join(pkgDir, "skills");

      yield* fileSystem.makeDirectory(pkgDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "import_error",
              message: `Could not prepare directory for plugin '${pluginId}'.`,
              cause,
            }),
        ),
      );

      // Stage all skills into a temporary folder first so a validation or copy failure
      // never destroys an existing installed version of this plugin.
      const stagedSkillsDir = yield* fileSystem
        .makeTempDirectory({ directory: pkgDir, prefix: ".skills-stage-" })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PluginError({
                code: "import_error",
                message: `Could not create staging directory for plugin '${pluginId}'.`,
                cause,
              }),
          ),
        );

      let swapped = false;
      const installedSkills: Array<typeof StoredPluginSkillMeta.Type> = [];

      yield* Effect.ensuring(
        Effect.gen(function* () {
          for (const skillSource of input.skillSources) {
            const stagedSkillDir = yield* resolveSafeChildDir(stagedSkillsDir, skillSource.slug);
            if (skillSource.kind === "directory") {
              yield* provideFsEnv(
                copySkillDirectoryToDestination({
                  sourceDir: skillSource.sourceDir,
                  boundaryRoot: skillSource.boundaryRoot,
                  destinationDir: stagedSkillDir,
                  ...(skillSource.excludeTopLevelNames !== undefined
                    ? { excludeTopLevelNames: skillSource.excludeTopLevelNames }
                    : {}),
                }),
              );
            } else {
              yield* fileSystem.makeDirectory(stagedSkillDir, { recursive: true }).pipe(
                Effect.mapError(
                  (cause) =>
                    new PluginError({
                      code: "import_error",
                      message: `Could not create skill folder '${skillSource.slug}'.`,
                      cause,
                    }),
                ),
              );
              yield* writeAtomic(
                path.join(stagedSkillDir, ACTIVE_SKILL_FILENAME),
                skillSource.content,
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new PluginError({
                      code: "import_error",
                      message: `Could not write skill '${skillSource.slug}'.`,
                      cause,
                    }),
                ),
              );
            }
            const parsed = parseManagedSkillMarkdown(skillSource.content, skillSource.slug);
            installedSkills.push({
              slug: skillSource.slug,
              displayName: parsed.displayName ?? skillSource.slug,
              description: parsed.description,
              enabled: true,
              requiredConnectorIds: [...parsed.requiredConnectorIds],
            });
          }

          yield* provideFsEnv(
            swapDirectoryAtomically({
              stagingDir: stagedSkillsDir,
              destinationDir: pkgSkillsDir,
            }),
          );
          swapped = true;
        }),
        Effect.suspend(() =>
          swapped
            ? Effect.void
            : fileSystem
                .remove(stagedSkillsDir, { recursive: true, force: true })
                .pipe(Effect.ignore),
        ),
      );

      const newRoots = new Set(
        projectionRootsForSkill({
          scope: input.scope,
          ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
          isPluginSkill: true,
        }),
      );
      const newSlugSet = new Set(installedSkills.map((s) => s.slug));
      if (existingPkg) {
        const oldRoots = projectionRootsForSkill({
          scope: existingPkg.scope,
          ...(existingPkg.spaceRoot !== undefined ? { spaceRoot: existingPkg.spaceRoot } : {}),
          isPluginSkill: true,
        });
        for (const oldSkill of existingPkg.skills) {
          for (const oldRoot of oldRoots) {
            if (!newSlugSet.has(oldSkill.slug) || !newRoots.has(oldRoot)) {
              yield* removeProjectionSlot(oldRoot, oldSkill.slug);
            }
          }
        }
      }

      for (const skill of installedSkills) {
        const skillDir = yield* resolveSafeChildDir(pkgSkillsDir, skill.slug);
        yield* projectSkillToProviders({
          scope: input.scope,
          ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
          isPluginSkill: true,
          slug: skill.slug,
          enabled: true,
          sourceDir: skillDir,
        });
      }

      const inlineMcp = input.rawManifest.mcpServers;
      const fileMcp = isRecordObject(input.rawMcpFile)
        ? (input.rawMcpFile.mcpServers ?? input.rawMcpFile)
        : undefined;
      const mergedMcp = {
        ...(isRecordObject(fileMcp) ? fileMcp : {}),
        ...(isRecordObject(inlineMcp) ? inlineMcp : {}),
      };
      const connectorSpecs = extractMcpSpecsFromObject(pluginId, mergedMcp, input.enableConnectors);
      const connectorIds =
        connectorSpecs.length > 0
          ? [...(yield* mcpHub.upsertPluginConnectors(pluginId, connectorSpecs))]
          : [];

      const timestamp = yield* nowIso;
      const record: StoredPluginPackageRecord = {
        id: pluginId,
        name: rawName,
        version,
        description,
        ...(author !== undefined ? { author } : {}),
        ...(homepage !== undefined ? { homepage } : {}),
        scope: input.scope,
        ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
        source: input.source,
        enabled: true,
        skills: installedSkills,
        connectorIds,
        installedAt: existingPkg?.installedAt ?? timestamp,
        updatedAt: timestamp,
      };
      yield* writeAtomic(
        path.join(pkgDir, "manifest.json"),
        `${encodePrettyUnknownJson(input.rawManifest)}\n`,
      ).pipe(Effect.ignore);

      yield* Ref.update(registryRef, (current) => ({
        ...current,
        packages: [...current.packages.filter((candidate) => candidate.id !== record.id), record],
      }));
      yield* persistRegistry();
      return yield* buildPackageView(record);
    },
  );

  const scanBundleFromDirectory = Effect.fn("PluginManagerService.scanBundleFromDirectory")(
    function* (
      cloneDir: string,
      fallbackRepoName?: string,
    ): Effect.fn.Return<
      {
        readonly manifest: Record<string, unknown>;
        readonly mcpFile?: unknown;
        readonly skillSources: ReadonlyArray<InstallableSkillSource>;
      },
      PluginError
    > {
      const canonicalClone = yield* fileSystem.realPath(cloneDir).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "import_error",
              message: "Could not resolve imported plugin directory.",
              cause,
            }),
        ),
      );

      const manifestCandidates = [
        path.join(canonicalClone, ".claude-plugin", "plugin.json"),
        path.join(canonicalClone, "plugin.json"),
        path.join(canonicalClone, "codex-plugin.json"),
      ];
      let manifest: Record<string, unknown> | undefined;
      for (const candidate of manifestCandidates) {
        const text = yield* fileSystem
          .readFileString(candidate)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (text === undefined) continue;
        const decoded = decodeUnknownJsonOption(text);
        if (Option.isNone(decoded) || !isRecordObject(decoded.value)) {
          return yield* new PluginError({
            code: "import_error",
            message: `Plugin manifest '${path.relative(canonicalClone, candidate)}' is not valid JSON.`,
          });
        }
        manifest = decoded.value;
        break;
      }

      const mcpFileText = yield* fileSystem
        .readFileString(path.join(canonicalClone, ".mcp.json"))
        .pipe(Effect.orElseSucceed(() => undefined));
      const mcpFile =
        mcpFileText !== undefined
          ? Option.getOrUndefined(decodeUnknownJsonOption(mcpFileText))
          : undefined;

      const skillSources: Array<InstallableSkillSource> = [];
      const seenSlugs = new Set<string>();

      const registerSkillDirectory = Effect.fnUntraced(function* (
        dirCandidate: string,
        rawSlugFallback: string,
        options?: {
          readonly excludeTopLevelNames?: ReadonlySet<string>;
          readonly preferFrontmatterName?: boolean;
        },
      ) {
        const realDir = yield* fileSystem
          .realPath(dirCandidate)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!realDir || !isInsideDirectory(path, canonicalClone, realDir)) return false;

        const skillPath = path.join(realDir, ACTIVE_SKILL_FILENAME);
        const realSkillPath = yield* fileSystem
          .realPath(skillPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!realSkillPath || !isInsideDirectory(path, canonicalClone, realSkillPath)) return false;

        const info = yield* fileSystem
          .stat(realSkillPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!info || info.type !== "File" || Number(info.size) > MAX_SKILL_BYTES) return false;

        const content = yield* fileSystem
          .readFileString(realSkillPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (content === undefined) return false;

        const parsed = options?.preferFrontmatterName
          ? parseManagedSkillMarkdown(content, rawSlugFallback)
          : undefined;
        const slugInput = parsed?.slug?.trim() || rawSlugFallback;
        const slug = sanitizeIdentifier(slugInput, SKILL_SLUG_PATTERN, 64) as ManagedSkillSlug;
        if (seenSlugs.has(slug)) return true;
        seenSlugs.add(slug);
        skillSources.push({
          kind: "directory",
          slug,
          content,
          sourceDir: realDir,
          boundaryRoot: canonicalClone,
          ...(options?.excludeTopLevelNames !== undefined
            ? { excludeTopLevelNames: options.excludeTopLevelNames }
            : {}),
        });
        return true;
      });

      const scanSkillRoot = Effect.fnUntraced(function* (skillRoot: string) {
        const realRoot = yield* fileSystem
          .realPath(skillRoot)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!realRoot || !isInsideDirectory(path, canonicalClone, realRoot)) return;
        const entries = yield* fileSystem
          .readDirectory(realRoot)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const entry of [...entries].sort()) {
          yield* registerSkillDirectory(path.join(realRoot, entry), entry);
        }
      });

      const standardSkillRoots = [
        path.join(canonicalClone, "skills"),
        path.join(canonicalClone, ".agents", "skills"),
        path.join(canonicalClone, ".claude", "skills"),
      ];
      for (const skillRoot of standardSkillRoots) {
        yield* scanSkillRoot(skillRoot);
      }

      // Honor relative `skills` path declarations in plugin.json / .claude-plugin/plugin.json.
      const declaredSkills = manifest?.skills;
      const declaredPaths =
        typeof declaredSkills === "string"
          ? [declaredSkills]
          : Array.isArray(declaredSkills)
            ? declaredSkills.filter((item): item is string => typeof item === "string")
            : [];
      for (const rawDeclaredPath of declaredPaths) {
        const trimmed = rawDeclaredPath.trim();
        if (!trimmed) continue;
        const candidateDir = path.resolve(canonicalClone, trimmed);
        if (!isInsideDirectory(path, canonicalClone, candidateDir)) continue;
        const registeredDirect = yield* registerSkillDirectory(
          candidateDir,
          path.basename(candidateDir),
        );
        if (!registeredDirect) {
          yield* scanSkillRoot(candidateDir);
        }
      }

      if (skillSources.length === 0) {
        const rootFallbackName =
          (typeof manifest?.name === "string" && manifest.name.trim()) ||
          fallbackRepoName?.trim() ||
          "skill";
        yield* registerSkillDirectory(canonicalClone, rootFallbackName, {
          excludeTopLevelNames: SKIPPED_ROOT_SKILL_ENTRY_NAMES,
          preferFrontmatterName: true,
        });
      }

      if (!manifest && skillSources.length === 0 && !mcpFile) {
        return yield* new PluginError({
          code: "import_error",
          message: "Repository does not contain a plugin.json, .mcp.json, or skills/*/SKILL.md.",
        });
      }

      const fallbackManifestName =
        fallbackRepoName?.trim() || skillSources[0]?.slug || "git-plugin";
      return {
        manifest: manifest ?? { name: fallbackManifestName, version: "1.0.0" },
        ...(mcpFile !== undefined ? { mcpFile } : {}),
        skillSources,
      };
    },
  );

  const importFromGit = Effect.fn("PluginManagerService.importFromGit")(function* (input: {
    readonly url: string;
    readonly ref?: string;
    readonly scope: ManagedSkillScope;
    readonly spaceRoot?: string;
    readonly enableConnectors: boolean;
    readonly overwrite: boolean;
  }): Effect.fn.Return<PluginPackageView, PluginError> {
    const safeUrl = yield* validateGitUrl(input.url);
    const safeRef = yield* validateGitRef(input.ref);
    const tmpRoot = path.join(pluginsRoot, ".tmp");
    const cloneDir = path.join(tmpRoot, `clone-${NodeCrypto.randomUUID()}`);
    yield* fileSystem.makeDirectory(tmpRoot, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "import_error",
            message: "Could not prepare temporary clone folder.",
            cause,
          }),
      ),
    );

    return yield* Effect.ensuring(
      Effect.gen(function* () {
        const gitArgs = [
          "clone",
          "--depth",
          "1",
          "--single-branch",
          ...(safeRef ? ["--branch", safeRef] : []),
          "--",
          safeUrl,
          cloneDir,
        ];
        const cmd = ChildProcess.make("git", gitArgs, {
          env: { GIT_TERMINAL_PROMPT: "0" },
          extendEnv: true,
          stdout: "pipe",
          stderr: "pipe",
        });
        const exitResult = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(cmd);
            const stderr = yield* handle.stderr.pipe(
              Stream.decodeText(),
              Stream.runFold(
                () => "",
                (acc, chunk) => acc + chunk,
              ),
            );
            const code = yield* handle.exitCode;
            return { code, stderr };
          }),
        ).pipe(
          Effect.timeoutOrElse({
            duration: GIT_CLONE_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new PluginError({
                  code: "import_error",
                  message: "Cloning plugin repository timed out.",
                }),
              ),
          }),
          Effect.mapError((cause) =>
            isPluginError(cause)
              ? cause
              : new PluginError({
                  code: "import_error",
                  message: "Failed to execute git clone for plugin import.",
                  cause,
                }),
          ),
        );
        if (exitResult.code !== 0) {
          return yield* new PluginError({
            code: "import_error",
            message: `git clone failed: ${exitResult.stderr.trim().slice(0, 240) || `exit code ${exitResult.code}`}`,
          });
        }

        const repoFallbackName = safeUrl
          .split(/[/:]/)
          .filter(Boolean)
          .at(-1)
          ?.replace(/\.git$/i, "");
        const scanned = yield* scanBundleFromDirectory(cloneDir, repoFallbackName);
        const manifestWithName =
          typeof scanned.manifest.name === "string" && scanned.manifest.name.trim()
            ? scanned.manifest
            : { ...scanned.manifest, name: repoFallbackName ?? "git-plugin" };

        return yield* installParsedBundle({
          rawManifest: manifestWithName,
          ...(scanned.mcpFile !== undefined ? { rawMcpFile: scanned.mcpFile } : {}),
          skillSources: scanned.skillSources,
          scope: input.scope,
          ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
          source: {
            kind: "git",
            url: safeUrl,
            ...(safeRef !== undefined ? { ref: safeRef } : {}),
          },
          enableConnectors: input.enableConnectors,
          overwrite: input.overwrite,
        });
      }),
      fileSystem.remove(cloneDir, { recursive: true, force: true }).pipe(Effect.ignore),
    );
  });

  const importPackage: PluginManagerService["Service"]["importPackage"] = Effect.fn(
    "PluginManagerService.importPackage",
  )(function* (input) {
    if (input.kind === "git") {
      return yield* importFromGit({
        url: input.url,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        scope: input.scope,
        ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
        enableConnectors: input.enableConnectors === true,
        overwrite: input.overwrite === true,
      });
    }

    const decodedManifest = decodeUnknownJsonOption(input.manifestJson);
    if (Option.isNone(decodedManifest) || !isRecordObject(decodedManifest.value)) {
      return yield* new PluginError({
        code: "invalid_input",
        message: "Plugin manifest must be a valid JSON object.",
      });
    }
    const parsedManifest = decodedManifest.value;

    const inlineSkills: Array<InstallableSkillSource> = (input.skills ?? []).map((skill) => ({
      kind: "inline",
      slug: skill.slug,
      content: skill.content,
    }));
    if (Array.isArray(parsedManifest.skills)) {
      for (const item of parsedManifest.skills) {
        if (!isRecordObject(item)) continue;
        const rawSlug =
          typeof item.slug === "string"
            ? item.slug
            : typeof item.name === "string"
              ? item.name
              : undefined;
        const instructions =
          typeof item.instructions === "string"
            ? item.instructions
            : typeof item.content === "string"
              ? item.content
              : undefined;
        if (!rawSlug || !instructions) continue;
        const slug = sanitizeIdentifier(rawSlug, SKILL_SLUG_PATTERN, 64) as ManagedSkillSlug;
        if (inlineSkills.some((s) => s.slug === slug)) continue;
        const content =
          typeof item.content === "string" && item.content.startsWith("---")
            ? item.content
            : renderManagedSkillMarkdown({
                slug,
                displayName: typeof item.name === "string" ? item.name : slug,
                description: typeof item.description === "string" ? item.description : "",
                instructions,
              });
        inlineSkills.push({ kind: "inline", slug, content });
      }
    }

    return yield* installParsedBundle({
      rawManifest: parsedManifest,
      skillSources: inlineSkills,
      scope: input.scope,
      ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
      source: { kind: "manifest" },
      enableConnectors: input.enableConnectors === true,
      overwrite: input.overwrite === true,
    });
  });

  const setPackageEnabled: PluginManagerService["Service"]["setPackageEnabled"] = Effect.fn(
    "PluginManagerService.setPackageEnabled",
  )(function* (input) {
    const registry = yield* Ref.get(registryRef);
    const pkg = registry.packages.find((candidate) => candidate.id === input.id);
    if (!pkg) {
      return yield* new PluginError({
        code: "not_found",
        message: `Plugin '${input.id}' was not found.`,
      });
    }
    const timestamp = yield* nowIso;
    const updated: StoredPluginPackageRecord = {
      ...pkg,
      enabled: input.enabled,
      updatedAt: timestamp,
    };
    yield* Ref.update(registryRef, (current) => ({
      ...current,
      packages: current.packages.map((p) => (p.id === updated.id ? updated : p)),
    }));
    yield* persistRegistry();

    for (const skill of updated.skills) {
      const skillDir = yield* resolveSafeChildDir(packagesRoot, updated.id, "skills", skill.slug);
      const active = updated.enabled && skill.enabled;
      yield* projectSkillToProviders({
        scope: updated.scope,
        ...(updated.spaceRoot !== undefined ? { spaceRoot: updated.spaceRoot } : {}),
        isPluginSkill: true,
        slug: skill.slug,
        enabled: active,
        sourceDir: skillDir,
      });
    }

    yield* mcpHub.setPluginConnectorsEnabled(updated.id, input.enabled);
    invalidateListCaches();
    return yield* buildPackageView(updated);
  });

  const deletePackage: PluginManagerService["Service"]["deletePackage"] = Effect.fn(
    "PluginManagerService.deletePackage",
  )(function* (input) {
    const registry = yield* Ref.get(registryRef);
    const pkg = registry.packages.find((candidate) => candidate.id === input.id);
    if (!pkg) {
      return yield* new PluginError({
        code: "not_found",
        message: `Plugin '${input.id}' was not found.`,
      });
    }

    const roots = projectionRootsForSkill({
      scope: pkg.scope,
      ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
      isPluginSkill: true,
    });
    for (const skill of pkg.skills) {
      for (const root of roots) {
        yield* removeProjectionSlot(root, skill.slug);
      }
    }

    yield* mcpHub.removePluginConnectors(pkg.id);
    yield* fileSystem
      .remove(path.join(packagesRoot, pkg.id), { recursive: true, force: true })
      .pipe(Effect.ignore);
    yield* Ref.update(registryRef, (current) => ({
      ...current,
      packages: current.packages.filter((candidate) => candidate.id !== pkg.id),
    }));
    yield* persistRegistry();
  });

  const refreshPackage: PluginManagerService["Service"]["refreshPackage"] = Effect.fn(
    "PluginManagerService.refreshPackage",
  )(function* (input) {
    const registry = yield* Ref.get(registryRef);
    const pkg = registry.packages.find((candidate) => candidate.id === input.id);
    if (!pkg) {
      return yield* new PluginError({
        code: "not_found",
        message: `Plugin '${input.id}' was not found.`,
      });
    }
    if (pkg.source.kind !== "git") {
      return yield* buildPackageView(pkg);
    }
    return yield* importFromGit({
      url: pkg.source.url,
      ...(pkg.source.ref !== undefined ? { ref: pkg.source.ref } : {}),
      scope: pkg.scope,
      ...(pkg.spaceRoot !== undefined ? { spaceRoot: pkg.spaceRoot } : {}),
      enableConnectors: pkg.enabled,
      overwrite: true,
    });
  });

  return PluginManagerService.of({
    listSkills,
    getSkill,
    upsertSkill,
    deleteSkill,
    setSkillEnabled,
    listPackages,
    importPackage,
    setPackageEnabled,
    deletePackage,
    refreshPackage,
  });
});

export const layer = Layer.effect(PluginManagerService, make());
export const layerWithOptions = (options: PluginManagerOptions) =>
  Layer.effect(PluginManagerService, make(options));
