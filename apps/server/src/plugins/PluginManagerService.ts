// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous slug hash fallback and temp clone id.
import * as NodeCrypto from "node:crypto";
import {
  type ManagedSkillDeleteInput,
  type ManagedSkillDetail,
  type ManagedSkillGetInput,
  type ManagedSkillListInput,
  type ManagedSkillListResult,
  type ManagedSkillOrigin,
  ManagedSkillScope,
  type ManagedSkillSetEnabledInput,
  ManagedSkillSlug,
  type ManagedSkillSourceKind,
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
  type ServerProvider,
  SKILL_SLUG_PATTERN,
  SkillGroupCatalog,
  TextGenerationError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { isRecordObject } from "@t3tools/shared/mcpHub";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { extractSkillIconFrontmatter } from "@t3tools/shared/skillIconMetadata";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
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
import { BUNDLED_OFFICE_SKILL_SLUGS } from "../office/bundledSkills.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { BUNDLED_CORE_SKILL_SLUGS, renderBundledCoreSkills } from "./bundledSkills.ts";
import * as McpHubService from "./McpHubService.ts";
import {
  buildSkillGroupingPrompt,
  collectSkillGroupingCandidates,
  computeSkillGroupingFingerprint,
  MIN_SKILLS_PER_GROUP,
  normalizeSkillGroupingLocale,
  sanitizeSkillGroupingOutput,
} from "./SkillGrouping.ts";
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
const BUNDLED_CORE_SKILL_SLUG_SET = new Set<string>(BUNDLED_CORE_SKILL_SLUGS);
const BUNDLED_OFFICE_SKILL_SLUG_SET = new Set<string>(BUNDLED_OFFICE_SKILL_SLUGS);
const BUNDLED_OFFICE_SKILL_MARKER = "ANYWORK_OFFICE_PYTHON";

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
  disabledBundledSkills: Schema.optional(Schema.Array(Schema.String)),
  skillGroups: Schema.optional(SkillGroupCatalog),
});
type StoredPluginRegistry = typeof StoredPluginRegistry.Type;

const SKILL_GROUPING_TIMEOUT = Duration.seconds(60);
const SKILL_GROUPING_DEFAULT_DEBOUNCE_MS = 2_000;
const SKILL_GROUPING_FAILURE_BACKOFF_MS = 10 * 60_000;
const SKILL_GROUPING_MAX_TRACKED_SPACE_ROOTS = 64;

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
  /** Override shared `~/.agents/skills` root scanned for directly installed personal skills. */
  readonly personalAgentsSkillsRoot?: string | null;
  /** Whether to stage and project bundled core skills (`install-skill`) during startup. */
  readonly syncBundledSkills?: boolean;
  /** Disable background AI skill grouping (defaults to true when TextGeneration is provided). */
  readonly autoOrganizeSkills?: boolean;
  /** Debounce window before running automatic background AI skill grouping. */
  readonly skillGroupingDebounceMs?: number;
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
    /** Resolves once any queued or in-flight automatic background skill grouping pass finishes. */
    readonly waitForSkillGroupingIdle: Effect.Effect<void>;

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
    readonly resyncFromDisk?: () => Effect.Effect<void>;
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
  const serviceScope = yield* Effect.scope;
  const textGenerationOpt = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);

  const pluginsRoot = path.join(serverConfig.stateDir, "plugins");
  const personalSkillsRoot = path.join(pluginsRoot, "skills");
  const packagesRoot = path.join(pluginsRoot, "packages");
  const bundledCoreSkillsRoot = path.join(serverConfig.stateDir, "bundled-skills");
  const officeSkillsRoot = path.join(serverConfig.stateDir, "office-skills");
  const registryPath = path.join(pluginsRoot, "registry.json");

  const personalProjectionRoots: ReadonlyArray<string> = options.personalProjectionRoots ?? [
    path.join(hostHome, ".claude", "skills"),
    path.join(hostHome, ".agents", "skills"),
  ];
  const legacyPersonalCleanupRoots: ReadonlyArray<string> =
    options.personalProjectionRoots !== undefined ? [] : [path.join(hostHome, ".codex", "skills")];
  const personalAgentsSkillsRoot: string | null =
    options.personalAgentsSkillsRoot !== undefined
      ? options.personalAgentsSkillsRoot
      : options.personalProjectionRoots !== undefined
        ? null
        : path.join(hostHome, ".agents", "skills");
  const shouldSyncBundledSkills =
    options.syncBundledSkills ?? options.personalProjectionRoots === undefined;

  const registryRef = yield* Ref.make<StoredPluginRegistry>({
    version: 1,
    packages: [],
    disabledPersonalSkills: [],
    disabledBundledSkills: [],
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

  const scheduleProviderSkillsRefresh = (): Effect.Effect<void> =>
    Option.match(providerRegistryOpt, {
      onNone: () => Effect.void,
      onSome: (registry) =>
        registry.refresh().pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logDebug("Provider refresh after skill mutation failed", { cause }),
          ),
          Effect.forkIn(serviceScope),
          Effect.asVoid,
        ),
    });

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

  const canAutoOrganize =
    options.autoOrganizeSkills !== false &&
    Option.isSome(textGenerationOpt) &&
    Option.isSome(serverSettingsOpt);
  const skillGroupingDebounceMs = Math.max(
    0,
    options.skillGroupingDebounceMs ?? SKILL_GROUPING_DEFAULT_DEBOUNCE_MS,
  );
  const trackedSpaceRoots = new Set<string>();
  let preferredGroupingLocale = normalizeSkillGroupingLocale(
    Intl.DateTimeFormat().resolvedOptions().locale,
  );
  let wakeGroupingDeferred = yield* Deferred.make<void>();
  let idleGroupingDeferred: Deferred.Deferred<void> | null = null;
  let groupingNeedsRerun = false;
  let groupingUiPending = false;
  let lastGroupingFailure: {
    readonly fingerprint: string;
    readonly modelKey: string;
    readonly providerReadyKey: string;
    readonly retryAfterMs: number;
  } | null = null;

  const scheduleAutoOrganize = Effect.fn("PluginManagerService.scheduleAutoOrganize")(function* (
    markPendingForUi = false,
  ) {
    if (!canAutoOrganize) return;
    groupingNeedsRerun = true;
    if (markPendingForUi) {
      groupingUiPending = true;
    }
    if (idleGroupingDeferred === null) {
      idleGroupingDeferred = yield* Deferred.make<void>();
    }
    yield* Deferred.succeed(wakeGroupingDeferred, undefined);
  });

  const waitForSkillGroupingIdle: Effect.Effect<void> = Effect.suspend(() =>
    idleGroupingDeferred ? Deferred.await(idleGroupingDeferred) : Effect.void,
  );

  const persistRegistry = Effect.fn("PluginManagerService.persistRegistry")(
    function* (persistOptions?: { readonly skipAutoOrganize?: boolean }) {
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
      if (!persistOptions?.skipAutoOrganize) {
        yield* scheduleAutoOrganize();
      }
    },
  );

  const loadRegistry = Effect.gen(function* () {
    const content = yield* fileSystem
      .readFileString(registryPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (content === undefined) return;
    const decoded = decodeStoredRegistry(content);
    if (Option.isSome(decoded)) {
      yield* Ref.set(registryRef, decoded.value);
      if (decoded.value.skillGroups?.locale) {
        preferredGroupingLocale = normalizeSkillGroupingLocale(decoded.value.skillGroups.locale);
      }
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

  const removeLegacyPersonalProjections = Effect.fn(
    "PluginManagerService.removeLegacyPersonalProjections",
  )(function* (slug: string) {
    for (const root of legacyPersonalCleanupRoots) {
      yield* removeProjectionSlot(root, slug);
    }
  });

  const stageBundledCoreSkill = Effect.fn("PluginManagerService.stageBundledCoreSkill")(
    function* (asset: { readonly slug: string; readonly markdown: string }) {
      const sourceDir = path.join(bundledCoreSkillsRoot, asset.slug);
      yield* fileSystem.makeDirectory(sourceDir, { recursive: true });
      yield* writeAtomic(path.join(sourceDir, ACTIVE_SKILL_FILENAME), asset.markdown);
      return sourceDir;
    },
  );

  if (shouldSyncBundledSkills) {
    const initialRegistry = yield* Ref.get(registryRef);
    const disabledBundled = new Set(initialRegistry.disabledBundledSkills ?? []);
    for (const asset of renderBundledCoreSkills()) {
      yield* Effect.gen(function* () {
        const sourceDir = yield* stageBundledCoreSkill(asset);
        const enabled = !disabledBundled.has(asset.slug);
        for (const root of personalProjectionRoots) {
          yield* syncProjectionSlot({
            projectionRoot: root,
            slug: asset.slug,
            enabled,
            sourceDir,
          });
        }
        if (!enabled) {
          yield* removeLegacyPersonalProjections(asset.slug);
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Failed to sync bundled core skill during startup.", {
            slug: asset.slug,
            error,
          }),
        ),
      );
    }
  }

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
      if (input.scope === "personal" && !input.enabled) {
        yield* removeLegacyPersonalProjections(input.slug);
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
    readonly origin?: ManagedSkillOrigin;
    readonly sourceKind?: ManagedSkillSourceKind;
    readonly forcedEnabled?: boolean;
    readonly requireManagedProjection?: boolean;
    readonly includeAssets?: boolean;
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
    const resolvedDirPath = path.resolve(input.dirPath);
    const checkRoots = projectionRootsForSkill({
      scope: input.scope,
      ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
      isPluginSkill: input.pluginId !== undefined,
    });
    for (const root of checkRoots) {
      const slotDir = path.join(root, input.slug);
      if (path.resolve(slotDir) === resolvedDirPath) {
        continue;
      }
      if (
        input.requireManagedProjection === true &&
        !(yield* provideFsEnv(isManagedProjectionDirectory(slotDir)))
      ) {
        continue;
      }
      const candidate = path.join(slotDir, ACTIVE_SKILL_FILENAME);
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        projectedPaths.push(candidate);
      }
    }

    const assets =
      input.includeAssets === false
        ? undefined
        : yield* provideFsEnv(inspectSkillDirectoryAssets(input.dirPath));
    const iconMeta = yield* provideFsEnv(
      probeSkillDirectoryIconMetadata(targetFile, {
        ...(parsed.icon !== undefined ? { icon: parsed.icon } : {}),
        ...(parsed.iconPathHint !== undefined ? { iconPathHint: parsed.iconPathHint } : {}),
        ...(parsed.iconUrl !== undefined ? { iconUrl: parsed.iconUrl } : {}),
        ...(parsed.brandColor !== undefined ? { brandColor: parsed.brandColor } : {}),
      }),
    );

    const id =
      input.origin === "anywork"
        ? `anywork:${input.slug}`
        : input.pluginId
          ? `plugin:${input.pluginId}:${input.slug}`
          : input.scope === "space"
            ? `space:${input.spaceRoot ?? ""}:${input.slug}`
            : `personal:${input.slug}`;
    const resolvedSourceKind: ManagedSkillSourceKind =
      input.sourceKind ??
      (input.pluginId !== undefined
        ? "plugin"
        : input.origin === "anywork"
          ? BUNDLED_OFFICE_SKILL_SLUG_SET.has(input.slug)
            ? "office"
            : "bundled"
          : "managed");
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
      ...(input.origin !== undefined ? { origin: input.origin } : {}),
      sourceKind: resolvedSourceKind,
      ...(input.spaceRoot !== undefined ? { spaceRoot: input.spaceRoot } : {}),
      ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
      enabled,
      filePath: targetFile,
      projectedPaths,
      requiredConnectorIds: [...parsed.requiredConnectorIds],
      ...(assets !== undefined
        ? {
            assetCount: assets.assetCount,
            assetBytes: assets.assetBytes,
            hasScripts: assets.hasScripts,
          }
        : {}),
      updatedAt,
      instructions: parsed.instructions,
      rawMarkdown,
      ...(assets !== undefined ? { assetPaths: [...assets.assetPaths] } : {}),
    };
  });

  const readBundledCoreSkillDetail = Effect.fn("PluginManagerService.readBundledCoreSkillDetail")(
    function* (
      slug: ManagedSkillSlug,
      disabledBundledSet: ReadonlySet<string>,
    ): Effect.fn.Return<ManagedSkillDetail | undefined> {
      if (!BUNDLED_CORE_SKILL_SLUG_SET.has(slug)) return undefined;
      const isDisabled = disabledBundledSet.has(slug);
      const stagedDir = path.join(bundledCoreSkillsRoot, slug);
      const stagedDetail = yield* readSkillDirEntry({
        scope: "personal",
        slug,
        dirPath: stagedDir,
        origin: "anywork",
        sourceKind: "bundled",
        forcedEnabled: !isDisabled,
        requireManagedProjection: true,
      });
      if (stagedDetail && (stagedDetail.projectedPaths.length > 0 || isDisabled)) {
        return stagedDetail;
      }
      return undefined;
    },
  );

  const readBundledOfficeSkillDetail = Effect.fn(
    "PluginManagerService.readBundledOfficeSkillDetail",
  )(function* (
    slug: ManagedSkillSlug,
    disabledBundledSet: ReadonlySet<string>,
  ): Effect.fn.Return<ManagedSkillDetail | undefined> {
    if (!BUNDLED_OFFICE_SKILL_SLUG_SET.has(slug)) return undefined;
    const isDisabled = disabledBundledSet.has(slug);
    const stagedDir = path.join(officeSkillsRoot, slug);
    const stagedDetail = yield* readSkillDirEntry({
      scope: "personal",
      slug,
      dirPath: stagedDir,
      origin: "anywork",
      sourceKind: "office",
      forcedEnabled: !isDisabled,
      requireManagedProjection: true,
    });
    if (stagedDetail && (stagedDetail.projectedPaths.length > 0 || isDisabled)) {
      return stagedDetail;
    }

    // Another AnyWork state directory (e.g. desktop vs dev worktree) may have projected the
    // bundled Office skill into the user's global skill roots with the managed marker.
    for (const root of personalProjectionRoots) {
      const slotDir = path.join(root, slug);
      if (!(yield* provideFsEnv(isManagedProjectionDirectory(slotDir)))) continue;
      const slotDetail = yield* readSkillDirEntry({
        scope: "personal",
        slug,
        dirPath: slotDir,
        origin: "anywork",
        sourceKind: "office",
        forcedEnabled: !isDisabled,
        requireManagedProjection: true,
      });
      if (slotDetail && slotDetail.rawMarkdown.includes(BUNDLED_OFFICE_SKILL_MARKER)) {
        const selfActivePath = path.join(slotDir, ACTIVE_SKILL_FILENAME);
        return {
          ...slotDetail,
          projectedPaths: [
            selfActivePath,
            ...slotDetail.projectedPaths.filter((candidate) => candidate !== selfActivePath),
          ],
        };
      }
    }
    return undefined;
  });

  const scanSkillDirectory = Effect.fn("PluginManagerService.scanSkillDirectory")(
    function* (input: {
      readonly rootDir: string;
      readonly scope: ManagedSkillScope;
      readonly spaceRoot?: string;
      readonly pluginId?: PluginId;
      readonly sourceKind?: ManagedSkillSourceKind;
      readonly disabledSet?: ReadonlySet<string>;
      readonly skipSlugs?: ReadonlySet<string>;
      readonly skipManagedProjections?: boolean;
      readonly includeAssets?: boolean;
    }): Effect.fn.Return<ReadonlyArray<ManagedSkillSummary>> {
      const entries = yield* fileSystem
        .readDirectory(input.rootDir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const results: Array<ManagedSkillSummary> = [];
      for (const entry of [...entries].sort()) {
        if (!SKILL_SLUG_PATTERN.test(entry)) continue;
        if (input.skipSlugs?.has(entry)) continue;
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
          ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
          ...(input.disabledSet !== undefined
            ? { forcedEnabled: !input.disabledSet.has(entry) }
            : {}),
          ...(input.includeAssets !== undefined ? { includeAssets: input.includeAssets } : {}),
        });
        if (!detail) continue;
        const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = detail;
        results.push(summary);
      }
      return results;
    },
  );

  const computeProviderReadyKey = (providers: ReadonlyArray<ServerProvider>): string =>
    providers
      .filter((provider) => provider.enabled && provider.status === "ready")
      .map((provider) => provider.instanceId)
      .sort()
      .join(",");

  const isGroupingFailureBackedOff = (input: {
    readonly fingerprint: string;
    readonly modelKey: string;
    readonly providerReadyKey: string;
    readonly nowMs: number;
  }): boolean =>
    lastGroupingFailure !== null &&
    lastGroupingFailure.fingerprint === input.fingerprint &&
    lastGroupingFailure.modelKey === input.modelKey &&
    lastGroupingFailure.providerReadyKey === input.providerReadyKey &&
    input.nowMs < lastGroupingFailure.retryAfterMs;

  const rememberGroupingSpaceRoots = (spaceRoots: ReadonlyArray<string> | undefined): void => {
    if (!spaceRoots || spaceRoots.length === 0) return;
    for (const rawRoot of spaceRoots) {
      if (!path.isAbsolute(rawRoot)) continue;
      const normalized = path.resolve(rawRoot);
      if (trackedSpaceRoots.has(normalized)) continue;
      if (trackedSpaceRoots.size >= SKILL_GROUPING_MAX_TRACKED_SPACE_ROOTS) {
        const oldest = trackedSpaceRoots.values().next().value;
        if (oldest !== undefined) trackedSpaceRoots.delete(oldest);
      }
      trackedSpaceRoots.add(normalized);
    }
  };

  const readSkillListSnapshot = Effect.fn("PluginManagerService.readSkillListSnapshot")(function* (
    spaceRoots: ReadonlyArray<string> | undefined,
  ) {
    const readDirStamp = (dir: string | null) =>
      dir === null
        ? Effect.succeed("disabled")
        : fileSystem.stat(dir).pipe(
            Effect.map((stat) => String(Option.getOrUndefined(stat.mtime)?.getTime() ?? 0)),
            Effect.orElseSucceed(() => "absent"),
          );
    const [officeSkillsStamp, bundledCoreStamp, personalAgentsStamp] = yield* Effect.all(
      [
        readDirStamp(officeSkillsRoot),
        readDirStamp(bundledCoreSkillsRoot),
        readDirStamp(personalAgentsSkillsRoot),
      ],
      { concurrency: "unbounded" },
    );
    const cacheKey = `${makeSpaceRootsCacheKey(spaceRoots)}\u0001${officeSkillsStamp}\u0001${bundledCoreStamp}\u0001${personalAgentsStamp}`;
    const nowMs = yield* Clock.currentTimeMillis;
    const cached = skillsListCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.result;
    }

    const generation = listCacheGeneration;
    const registry = yield* Ref.get(registryRef);
    const disabledPersonal = new Set(registry.disabledPersonalSkills);
    const disabledBundled = new Set(registry.disabledBundledSkills ?? []);
    const collected: Array<ManagedSkillSummary> = [];

    collected.push(
      ...(yield* scanSkillDirectory({
        rootDir: personalSkillsRoot,
        scope: "personal",
        sourceKind: "managed",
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
          sourceKind: "plugin",
          disabledSet: disabledPkgSkills,
        })),
      );
    }

    const claimedPersonalSlugs = new Set<string>(
      collected.filter((item) => item.scope === "personal").map((item) => item.slug),
    );
    if (personalAgentsSkillsRoot !== null) {
      collected.push(
        ...(yield* scanSkillDirectory({
          rootDir: personalAgentsSkillsRoot,
          scope: "personal",
          sourceKind: "shared",
          skipSlugs: claimedPersonalSlugs,
          skipManagedProjections: true,
          includeAssets: false,
        })),
      );
    }
    for (const slug of BUNDLED_CORE_SKILL_SLUGS) {
      if (claimedPersonalSlugs.has(slug)) continue;
      const detail = yield* readBundledCoreSkillDetail(slug as ManagedSkillSlug, disabledBundled);
      if (!detail) continue;
      const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = detail;
      collected.push(summary);
    }
    for (const slug of BUNDLED_OFFICE_SKILL_SLUGS) {
      if (claimedPersonalSlugs.has(slug)) continue;
      const detail = yield* readBundledOfficeSkillDetail(slug as ManagedSkillSlug, disabledBundled);
      if (!detail) continue;
      const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = detail;
      collected.push(summary);
    }

    const seenSpaceRoots = new Set<string>();
    for (const rawSpaceRoot of spaceRoots ?? []) {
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
    const result: ManagedSkillListResult = {
      skills: collected,
      ...(registry.skillGroups !== undefined ? { skillGroups: registry.skillGroups } : {}),
    };
    if (listCacheGeneration === generation) {
      const storedAtMs = yield* Clock.currentTimeMillis;
      setBoundedCacheEntry(skillsListCache, cacheKey, storedAtMs + LIST_CACHE_TTL_MS, result);
    }
    return result;
  });

  const listSkills: PluginManagerService["Service"]["listSkills"] = Effect.fn(
    "PluginManagerService.listSkills",
  )(function* (input) {
    rememberGroupingSpaceRoots(input.spaceRoots);
    if (input.locale !== undefined && input.locale.trim().length > 0) {
      preferredGroupingLocale = normalizeSkillGroupingLocale(input.locale);
    }
    const snapshot = yield* readSkillListSnapshot(input.spaceRoots);
    if (canAutoOrganize && Option.isSome(serverSettingsOpt)) {
      const providers = Option.isSome(providerRegistryOpt)
        ? yield* providerRegistryOpt.value.getProviders
        : [];
      const candidates = collectSkillGroupingCandidates({
        managedSkills: snapshot.skills,
        providers,
      });
      const fingerprint = computeSkillGroupingFingerprint({
        candidates,
        locale: preferredGroupingLocale,
      });
      const current = (yield* Ref.get(registryRef)).skillGroups;
      if (candidates.length >= MIN_SKILLS_PER_GROUP && current?.fingerprint !== fingerprint) {
        const settings = yield* serverSettingsOpt.value.getSettings.pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (settings !== undefined) {
          const modelKey = `${settings.textGenerationModelSelection.instanceId}:${settings.textGenerationModelSelection.model}`;
          const providerReadyKey = computeProviderReadyKey(providers);
          const nowMs = yield* Clock.currentTimeMillis;
          if (!isGroupingFailureBackedOff({ fingerprint, modelKey, providerReadyKey, nowMs })) {
            yield* scheduleAutoOrganize(true);
          }
        }
      } else if (
        candidates.length < MIN_SKILLS_PER_GROUP &&
        current !== undefined &&
        current.groups.length > 0
      ) {
        yield* scheduleAutoOrganize(false);
      }
    }
    return groupingUiPending ? { ...snapshot, skillGroupsPending: true } : snapshot;
  });

  const hasSkillMarkdownFile = Effect.fn("PluginManagerService.hasSkillMarkdownFile")(function* (
    dirPath: string,
  ) {
    const activeExists = yield* fileSystem
      .exists(path.join(dirPath, ACTIVE_SKILL_FILENAME))
      .pipe(Effect.orElseSucceed(() => false));
    if (activeExists) return true;
    return yield* fileSystem
      .exists(path.join(dirPath, DISABLED_SKILL_FILENAME))
      .pipe(Effect.orElseSucceed(() => false));
  });

  const isUnmanagedSharedPersonalSkill = Effect.fn(
    "PluginManagerService.isUnmanagedSharedPersonalSkill",
  )(function* (slug: ManagedSkillSlug): Effect.fn.Return<string | undefined, PluginError> {
    if (personalAgentsSkillsRoot === null) return undefined;
    const candidate = path.resolve(personalAgentsSkillsRoot, slug);
    if (!isInsideDirectory(path, personalAgentsSkillsRoot, candidate)) {
      return yield* new PluginError({
        code: "path_out_of_bounds",
        message: "Resolved skill path escapes its allowed root directory.",
      });
    }
    const stat = yield* fileSystem.lstat(candidate).pipe(Effect.orElseSucceed(() => undefined));
    if (!stat) return undefined;
    if (yield* provideFsEnv(isManagedProjectionDirectory(candidate))) return undefined;
    return candidate;
  });

  const getSkill: PluginManagerService["Service"]["getSkill"] = Effect.fn(
    "PluginManagerService.getSkill",
  )(function* (input) {
    const registry = yield* Ref.get(registryRef);
    const disabledBundled = new Set(registry.disabledBundledSkills ?? []);
    if (input.origin === "anywork") {
      const detail =
        (yield* readBundledCoreSkillDetail(input.slug, disabledBundled)) ??
        (yield* readBundledOfficeSkillDetail(input.slug, disabledBundled));
      if (!detail) {
        return yield* new PluginError({
          code: "not_found",
          message: `Skill '$${input.slug}' was not found.`,
        });
      }
      return detail;
    }

    let dirPath: string;
    let spaceRoot: string | undefined;
    let forcedEnabled: boolean | undefined;
    let sourceKind: ManagedSkillSourceKind = "managed";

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
      sourceKind = "plugin";
      const skillMeta = pkg.skills.find((s) => s.slug === input.slug);
      forcedEnabled = pkg.enabled && (skillMeta?.enabled ?? true);
    } else if (input.scope === "space") {
      spaceRoot = yield* ensureContainedSpaceRoot(input.spaceRoot);
      dirPath = yield* resolveSafeChildDir(spaceRoot, ".agents", "skills", input.slug);
    } else {
      const managedDir = yield* resolveSafeChildDir(personalSkillsRoot, input.slug);
      if (yield* hasSkillMarkdownFile(managedDir)) {
        dirPath = managedDir;
        forcedEnabled = !registry.disabledPersonalSkills.includes(input.slug);
      } else {
        const agentsRoot = personalAgentsSkillsRoot;
        const sharedCandidate = yield* isUnmanagedSharedPersonalSkill(input.slug);
        if (agentsRoot === null || sharedCandidate === undefined) {
          return yield* new PluginError({
            code: "not_found",
            message: `Skill '/${input.slug}' was not found.`,
          });
        }
        dirPath = yield* resolveSafeChildDir(agentsRoot, input.slug);
        sourceKind = "shared";
      }
    }

    const detail = yield* readSkillDirEntry({
      scope: input.scope,
      slug: input.slug,
      dirPath,
      sourceKind,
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
    if (input.scope === "personal" && !existsAlready) {
      const sharedConflict = yield* isUnmanagedSharedPersonalSkill(input.slug);
      if (sharedConflict !== undefined && input.overwrite !== true) {
        return yield* new PluginError({
          code: "already_exists",
          message: `Skill '/${input.slug}' already exists in ~/.agents/skills. Remove it or choose a different name.`,
        });
      }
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
    yield* scheduleProviderSkillsRefresh();
    if (resolvedSpaceRoot !== undefined) {
      rememberGroupingSpaceRoots([resolvedSpaceRoot]);
    }
    yield* scheduleAutoOrganize();

    return yield* getSkill({
      scope: input.scope,
      slug: input.slug,
      ...(resolvedSpaceRoot !== undefined ? { spaceRoot: resolvedSpaceRoot } : {}),
    });
  });

  const deleteSkill: PluginManagerService["Service"]["deleteSkill"] = Effect.fn(
    "PluginManagerService.deleteSkill",
  )(function* (input) {
    if (input.scope === "space") {
      const resolvedSpaceRoot = yield* ensureContainedSpaceRoot(input.spaceRoot);
      const targetDir = yield* resolveSafeChildDir(
        resolvedSpaceRoot,
        ".agents",
        "skills",
        input.slug,
      );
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
        scope: "space",
        spaceRoot: resolvedSpaceRoot,
        isPluginSkill: false,
      });
      for (const root of roots) {
        yield* removeProjectionSlot(root, input.slug);
      }
      invalidateListCaches();
      yield* scheduleProviderSkillsRefresh();
      yield* scheduleAutoOrganize();
      return;
    }

    const managedDir = yield* resolveSafeChildDir(personalSkillsRoot, input.slug);
    const managedExists = yield* fileSystem
      .exists(managedDir)
      .pipe(Effect.orElseSucceed(() => false));
    if (managedExists) {
      yield* fileSystem.remove(managedDir, { recursive: true, force: true }).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: `Failed to remove skill '/${input.slug}'.`,
              cause,
            }),
        ),
      );
      for (const root of personalProjectionRoots) {
        yield* removeProjectionSlot(root, input.slug);
      }
      yield* removeLegacyPersonalProjections(input.slug);
      yield* Ref.update(registryRef, (current) => ({
        ...current,
        disabledPersonalSkills: current.disabledPersonalSkills.filter((s) => s !== input.slug),
      }));
      yield* persistRegistry();
      yield* scheduleProviderSkillsRefresh();
      return;
    }

    const agentsRoot = personalAgentsSkillsRoot;
    const sharedCandidate = yield* isUnmanagedSharedPersonalSkill(input.slug);
    if (agentsRoot === null || sharedCandidate === undefined) {
      return yield* new PluginError({
        code: "not_found",
        message: `Skill '/${input.slug}' was not found.`,
      });
    }
    const candidateLstat = yield* fileSystem
      .lstat(sharedCandidate)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!candidateLstat) {
      return yield* new PluginError({
        code: "not_found",
        message: `Skill '/${input.slug}' was not found.`,
      });
    }
    const resolvedSharedTarget = path.resolve(sharedCandidate);
    const canonicalSharedTarget = yield* fileSystem
      .realPath(sharedCandidate)
      .pipe(Effect.orElseSucceed(() => undefined));

    if (candidateLstat.type === "SymbolicLink") {
      yield* fileSystem.remove(sharedCandidate).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: `Failed to unlink skill '/${input.slug}'.`,
              cause,
            }),
        ),
      );
    } else {
      const containedDir = yield* resolveSafeChildDir(agentsRoot, input.slug);
      yield* fileSystem.remove(containedDir, { recursive: true, force: true }).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: `Failed to remove skill '/${input.slug}'.`,
              cause,
            }),
        ),
      );
    }

    // Remove managed projections and any direct symlink pointing strictly at the deleted shared skill.
    for (const root of personalProjectionRoots) {
      const slotDir = path.resolve(root, input.slug);
      if (slotDir === resolvedSharedTarget) continue;
      if (!isInsideDirectory(path, root, slotDir)) continue;
      if (yield* provideFsEnv(isManagedProjectionDirectory(slotDir))) {
        yield* removeProjectionSlot(root, input.slug);
        continue;
      }
      const linkValue = yield* fileSystem
        .readLink(slotDir)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (linkValue !== undefined) {
        const resolvedLink = path.resolve(path.dirname(slotDir), linkValue);
        if (
          resolvedLink === resolvedSharedTarget ||
          (canonicalSharedTarget !== undefined && resolvedLink === canonicalSharedTarget)
        ) {
          yield* fileSystem.remove(slotDir).pipe(Effect.ignore);
        }
      }
    }
    yield* removeLegacyPersonalProjections(input.slug);
    invalidateListCaches();
    yield* scheduleProviderSkillsRefresh();
    yield* scheduleAutoOrganize();
  });

  const renameSkillToggleFile = Effect.fn("PluginManagerService.renameSkillToggleFile")(function* (
    targetDir: string,
    slug: ManagedSkillSlug,
    enabled: boolean,
  ) {
    const activeFile = path.join(targetDir, ACTIVE_SKILL_FILENAME);
    const disabledFile = path.join(targetDir, DISABLED_SKILL_FILENAME);
    const sourceFile = enabled ? disabledFile : activeFile;
    const targetFile = enabled ? activeFile : disabledFile;
    if (
      !(yield* fileSystem.exists(targetFile).pipe(Effect.orElseSucceed(() => false))) &&
      (yield* fileSystem.exists(sourceFile).pipe(Effect.orElseSucceed(() => false)))
    ) {
      yield* fileSystem.rename(sourceFile, targetFile).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: `Failed to toggle skill '/${slug}'.`,
              cause,
            }),
        ),
      );
    }
  });

  const setSkillEnabled: PluginManagerService["Service"]["setSkillEnabled"] = Effect.fn(
    "PluginManagerService.setSkillEnabled",
  )(function* (input) {
    if (input.origin === "anywork") {
      const isCore = BUNDLED_CORE_SKILL_SLUG_SET.has(input.slug);
      const isOffice = BUNDLED_OFFICE_SKILL_SLUG_SET.has(input.slug);
      if (!isCore && !isOffice) {
        return yield* new PluginError({
          code: "not_found",
          message: `Skill '$${input.slug}' was not found.`,
        });
      }

      let sourceDir: string;
      if (isCore) {
        sourceDir = path.join(bundledCoreSkillsRoot, input.slug);
        if (
          !(yield* fileSystem
            .exists(path.join(sourceDir, ACTIVE_SKILL_FILENAME))
            .pipe(Effect.orElseSucceed(() => false)))
        ) {
          const asset = renderBundledCoreSkills().find(
            (candidate) => candidate.slug === input.slug,
          );
          if (!asset) {
            return yield* new PluginError({
              code: "not_found",
              message: `Skill '$${input.slug}' was not found.`,
            });
          }
          yield* stageBundledCoreSkill(asset).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "internal_error",
                  message: `Failed to stage built-in skill '$${input.slug}'.`,
                  cause,
                }),
            ),
          );
        }
      } else {
        sourceDir = path.join(officeSkillsRoot, input.slug);
        const stagedActive = path.join(sourceDir, ACTIVE_SKILL_FILENAME);
        if (!(yield* fileSystem.exists(stagedActive).pipe(Effect.orElseSucceed(() => false)))) {
          // Materialize a cross-state-directory managed Office projection before removing it so
          // the user can toggle the skill right back on later.
          let foundMarkdown: string | undefined;
          for (const root of personalProjectionRoots) {
            const slotDir = path.join(root, input.slug);
            if (!(yield* provideFsEnv(isManagedProjectionDirectory(slotDir)))) continue;
            const raw = yield* fileSystem
              .readFileString(path.join(slotDir, ACTIVE_SKILL_FILENAME))
              .pipe(Effect.orElseSucceed(() => undefined));
            if (raw !== undefined && raw.includes(BUNDLED_OFFICE_SKILL_MARKER)) {
              foundMarkdown = raw;
              break;
            }
          }
          if (foundMarkdown === undefined) {
            return yield* new PluginError({
              code: "not_found",
              message: `Skill '$${input.slug}' was not found.`,
            });
          }
          yield* fileSystem.makeDirectory(sourceDir, { recursive: true }).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "internal_error",
                  message: `Failed to stage Office skill '$${input.slug}'.`,
                  cause,
                }),
            ),
          );
          yield* writeAtomic(stagedActive, foundMarkdown).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  code: "internal_error",
                  message: `Failed to stage Office skill '$${input.slug}'.`,
                  cause,
                }),
            ),
          );
        }
      }

      yield* Ref.update(registryRef, (current) => {
        const nextDisabled = new Set(current.disabledBundledSkills ?? []);
        if (input.enabled) nextDisabled.delete(input.slug);
        else nextDisabled.add(input.slug);
        return { ...current, disabledBundledSkills: [...nextDisabled].sort() };
      });
      yield* persistRegistry({ skipAutoOrganize: true });

      yield* projectSkillToProviders({
        scope: "personal",
        isPluginSkill: false,
        slug: input.slug,
        enabled: input.enabled,
        sourceDir,
      });
      invalidateListCaches();
      yield* scheduleProviderSkillsRefresh();

      const updated = yield* getSkill({
        scope: "personal",
        slug: input.slug,
        origin: "anywork",
      });
      const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = updated;
      return summary;
    }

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
      yield* scheduleProviderSkillsRefresh();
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
      yield* renameSkillToggleFile(targetDir, existing.slug, input.enabled);

      yield* projectSkillToProviders({
        scope: "space",
        spaceRoot: resolvedSpaceRoot,
        isPluginSkill: false,
        slug: existing.slug,
        enabled: input.enabled,
        sourceDir: targetDir,
      });
      invalidateListCaches();
      yield* scheduleProviderSkillsRefresh();
      rememberGroupingSpaceRoots([resolvedSpaceRoot]);
      yield* scheduleAutoOrganize();

      const updated = yield* getSkill({
        scope: "space",
        slug: existing.slug,
        spaceRoot: resolvedSpaceRoot,
      });
      const { instructions: _i, rawMarkdown: _r, assetPaths: _a, ...summary } = updated;
      return summary;
    }

    if (existing.sourceKind === "shared" && personalAgentsSkillsRoot !== null) {
      const targetDir = yield* resolveSafeChildDir(personalAgentsSkillsRoot, existing.slug);
      yield* renameSkillToggleFile(targetDir, existing.slug, input.enabled);
      if (!input.enabled) {
        const resolvedTarget = path.resolve(targetDir);
        for (const root of personalProjectionRoots) {
          if (path.resolve(root, existing.slug) === resolvedTarget) continue;
          yield* removeProjectionSlot(root, existing.slug);
        }
        yield* removeLegacyPersonalProjections(existing.slug);
      }
      invalidateListCaches();
      yield* scheduleProviderSkillsRefresh();
      const updated = yield* getSkill({
        scope: "personal",
        slug: existing.slug,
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
    yield* scheduleProviderSkillsRefresh();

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
      if (pkg.scope === "personal") {
        yield* removeLegacyPersonalProjections(skill.slug);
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

  const isTextGenerationError = Schema.is(TextGenerationError);

  const runAutoOrganizePass = Effect.fn("PluginManagerService.runAutoOrganizePass")(function* () {
    const textGeneration = Option.getOrUndefined(textGenerationOpt);
    const serverSettings = Option.getOrUndefined(serverSettingsOpt);
    if (!textGeneration || !serverSettings) return;

    const settings = yield* serverSettings.getSettings.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Skipping automatic skill grouping: failed to read settings.", {
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (settings === undefined) return;

    const spaceRoots = [...trackedSpaceRoots];
    const snapshot = yield* readSkillListSnapshot(spaceRoots);

    const providers = Option.isSome(providerRegistryOpt)
      ? yield* providerRegistryOpt.value.getProviders
      : [];
    const candidates = collectSkillGroupingCandidates({
      managedSkills: snapshot.skills,
      providers,
    });
    const targetLocale = preferredGroupingLocale;
    const fingerprint = computeSkillGroupingFingerprint({ candidates, locale: targetLocale });
    const current = (yield* Ref.get(registryRef)).skillGroups;
    if (current?.fingerprint === fingerprint) {
      return;
    }

    const modelSelection = settings.textGenerationModelSelection;
    const modelLabel = modelSelection.model.trim();
    if (candidates.length < MIN_SKILLS_PER_GROUP) {
      if (current === undefined && candidates.length === 0) {
        return;
      }
      const updatedAt = yield* nowIso;
      const skillGroups: SkillGroupCatalog = {
        groups: [],
        updatedAt,
        fingerprint,
        locale: targetLocale,
        ...(modelLabel.length > 0 ? { model: modelLabel } : {}),
      };
      yield* Ref.update(registryRef, (registry) => ({ ...registry, skillGroups }));
      yield* persistRegistry({ skipAutoOrganize: true }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to persist empty automatic skill groups.", { cause }),
        ),
      );
      return;
    }

    const modelKey = `${modelSelection.instanceId}:${modelSelection.model}`;
    const providerReadyKey = computeProviderReadyKey(providers);
    const nowMs = yield* Clock.currentTimeMillis;
    if (isGroupingFailureBackedOff({ fingerprint, modelKey, providerReadyKey, nowMs })) {
      return;
    }

    groupingUiPending = true;
    const existingGroups =
      current !== undefined &&
      current.groups.length > 0 &&
      normalizeSkillGroupingLocale(current.locale) === targetLocale
        ? current.groups
        : undefined;
    const prompt = buildSkillGroupingPrompt({
      candidates,
      locale: targetLocale,
      ...(existingGroups !== undefined ? { existingGroups } : {}),
    });

    const output = yield* Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-skill-grouping-" });
        return yield* textGeneration.generateSkillGrouping({
          cwd,
          prompt,
          modelSelection,
        });
      }),
    ).pipe(
      Effect.timeout(SKILL_GROUPING_TIMEOUT),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          const failedAtMs = yield* Clock.currentTimeMillis;
          lastGroupingFailure = {
            fingerprint,
            modelKey,
            providerReadyKey,
            retryAfterMs: failedAtMs + SKILL_GROUPING_FAILURE_BACKOFF_MS,
          };
          const detail =
            cause._tag === "TimeoutError"
              ? "Timed out waiting for text generation model."
              : isTextGenerationError(cause)
                ? cause.detail.trim() || cause.message
                : cause instanceof Error
                  ? cause.message
                  : String(cause);
          yield* Effect.logWarning("Automatic background skill grouping failed.", {
            detail,
            model: modelKey,
          });
          return undefined;
        }),
      ),
    );
    if (output === undefined) return;

    lastGroupingFailure = null;
    const updatedAt = yield* nowIso;
    const sanitized = sanitizeSkillGroupingOutput({ output, candidates });
    const skillGroups: SkillGroupCatalog = {
      groups: sanitized.groups,
      updatedAt,
      fingerprint,
      locale: targetLocale,
      ...(modelLabel.length > 0 ? { model: modelLabel } : {}),
    };
    yield* Ref.update(registryRef, (registry) => ({ ...registry, skillGroups }));
    yield* persistRegistry({ skipAutoOrganize: true }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to persist automatic skill groups.", { cause }),
      ),
    );
  });

  if (canAutoOrganize && Option.isSome(serverSettingsOpt)) {
    yield* Effect.forever(
      Effect.gen(function* () {
        if (!groupingNeedsRerun) {
          const nextWake = yield* Deferred.make<void>();
          wakeGroupingDeferred = nextWake;
          if (!groupingNeedsRerun) {
            yield* Deferred.await(nextWake);
          }
        }
        while (groupingNeedsRerun) {
          groupingNeedsRerun = false;
          if (skillGroupingDebounceMs > 0) {
            yield* Effect.sleep(Duration.millis(skillGroupingDebounceMs));
          }
          if (groupingNeedsRerun) {
            continue;
          }
          yield* runAutoOrganizePass();
        }
        groupingUiPending = false;
        const done = idleGroupingDeferred;
        idleGroupingDeferred = null;
        if (done !== null) {
          yield* Deferred.succeed(done, undefined);
        }
      }),
    ).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          groupingNeedsRerun = false;
          groupingUiPending = false;
          const done = idleGroupingDeferred;
          idleGroupingDeferred = null;
          return done !== null ? Deferred.succeed(done, undefined) : Effect.void;
        }),
      ),
      Effect.forkScoped,
    );

    if (Option.isSome(providerRegistryOpt)) {
      yield* providerRegistryOpt.value.streamChanges.pipe(
        Stream.runForEach(() => scheduleAutoOrganize()),
        Effect.forkScoped,
      );
    }

    yield* serverSettingsOpt.value.streamChanges.pipe(
      Stream.runForEach((nextSettings) => {
        if (lastGroupingFailure === null) return Effect.void;
        const nextModelKey = `${nextSettings.textGenerationModelSelection.instanceId}:${nextSettings.textGenerationModelSelection.model}`;
        if (nextModelKey === lastGroupingFailure.modelKey) return Effect.void;
        lastGroupingFailure = null;
        return scheduleAutoOrganize();
      }),
      Effect.forkScoped,
    );

    yield* scheduleAutoOrganize();
  }

  const resyncFromDisk: NonNullable<PluginManagerService["Service"]["resyncFromDisk"]> = Effect.fn(
    "PluginManagerService.resyncFromDisk",
  )(function* () {
    yield* loadRegistry;
    invalidateListCaches();
    const currentRegistry = yield* Ref.get(registryRef);
    const disabledPersonal = new Set(currentRegistry.disabledPersonalSkills);
    const personalEntries = yield* fileSystem
      .readDirectory(personalSkillsRoot)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    for (const slug of personalEntries) {
      if (!SKILL_SLUG_PATTERN.test(slug)) continue;
      const skillDir = path.join(personalSkillsRoot, slug);
      const info = yield* fileSystem.lstat(skillDir).pipe(Effect.orElseSucceed(() => undefined));
      if (info?.type !== "Directory") continue;
      const activeFile = path.join(skillDir, ACTIVE_SKILL_FILENAME);
      const hasActive = yield* fileSystem
        .exists(activeFile)
        .pipe(Effect.orElseSucceed(() => false));
      const enabled = hasActive && !disabledPersonal.has(slug);
      yield* projectSkillToProviders({
        scope: "personal",
        isPluginSkill: false,
        slug,
        enabled,
        sourceDir: skillDir,
      });
    }
    for (const pkg of currentRegistry.packages) {
      if (pkg.scope !== "personal") continue;
      for (const skill of pkg.skills) {
        const skillDir = path.join(packagesRoot, pkg.id, "skills", skill.slug);
        const exists = yield* fileSystem
          .exists(path.join(skillDir, ACTIVE_SKILL_FILENAME))
          .pipe(Effect.orElseSucceed(() => false));
        if (!exists) continue;
        yield* projectSkillToProviders({
          scope: "personal",
          isPluginSkill: true,
          slug: skill.slug,
          enabled: pkg.enabled && skill.enabled,
          sourceDir: skillDir,
        });
      }
    }
    yield* scheduleProviderSkillsRefresh();
  });

  return PluginManagerService.of({
    listSkills,
    getSkill,
    upsertSkill,
    deleteSkill,
    setSkillEnabled,
    waitForSkillGroupingIdle,
    listPackages,
    importPackage,
    setPackageEnabled,
    deletePackage,
    refreshPackage,
    resyncFromDisk,
  });
});

export const layer = Layer.effect(PluginManagerService, make());
export const layerWithOptions = (options: PluginManagerOptions) =>
  Layer.effect(PluginManagerService, make(options));
