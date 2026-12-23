// @effect-diagnostics-next-line nodeBuiltinImport:off -- Short deterministic preview run slug hash.
import * as NodeCrypto from "node:crypto";
import {
  OFFICE_RUNTIME_ARCHIVE_TOP_DIR,
  OFFICE_RUNTIME_PINNED_SHA256,
  OFFICE_RUNTIME_PYTHON_INSTALL_SPECS,
  OFFICE_RUNTIME_RELEASE_VERSION,
  OFFICE_RUNTIME_REMOTE_BASE_URL,
  type OfficeDocumentCheckResult,
  type OfficeDocumentPreviewResult,
  type OfficeRuntimeDownloadProgress,
  OfficeRuntimeError,
  type OfficeRuntimePlatform,
  type OfficeRuntimePrepareInput,
  OfficeRuntimePythonSource,
  type OfficeRuntimeRemoteTarget,
  type OfficeRuntimeSetupSandboxInput,
  type OfficeRuntimeStatusResult,
  officeRuntimeRemoteArchiveHashUrl,
  officeRuntimeRemoteArchiveUrl,
  resolveOfficeRuntimeRemoteTarget,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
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
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as OsSandboxService from "../sandbox/OsSandboxService.ts";
import {
  ACTIVE_SKILL_FILENAME,
  isInsideDirectory,
  isManagedProjectionDirectory,
  removeManagedProjectionDirectory,
  syncManagedProjectionDirectory,
} from "../plugins/SkillDirectoryAssets.ts";
import { readDisabledBundledSkillSlugs } from "../plugins/bundledSkills.ts";
import { runBoundedProcess } from "./boundedProcess.ts";
import { BUNDLED_OFFICE_SKILL_SLUGS, renderBundledOfficeSkills } from "./bundledSkills.ts";
import {
  OFFICE_RUNTIME_PYTHON_PACKAGES,
  OFFICE_RUNTIME_SCRIPTS_VERSION,
  OOXML_TOOL_SCRIPT,
  OOXML_TOOL_SCRIPT_NAME,
  RENDER_PREVIEW_SCRIPT,
  RENDER_PREVIEW_SCRIPT_NAME,
} from "./scripts.ts";

const ANYWORK_OFFICE_PYTHON_ENV = "ANYWORK_OFFICE_PYTHON";
const ANYWORK_OFFICE_SCRIPTS_DIR_ENV = "ANYWORK_OFFICE_SCRIPTS_DIR";
const ANYWORK_OFFICE_SOFFICE_ENV = "ANYWORK_OFFICE_SOFFICE";
export const ANYWORK_UV_PATH_ENV = "ANYWORK_UV_PATH";
export const ANYWORK_LIBREOFFICE_PATH_ENV = "ANYWORK_LIBREOFFICE_PATH";
const ANYWORK_OFFICE_RUNTIME_ARCHIVE_ENV = "ANYWORK_OFFICE_RUNTIME_ARCHIVE";
const ANYWORK_OFFICE_RUNTIME_BASE_URL_ENV = "ANYWORK_OFFICE_RUNTIME_BASE_URL";

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const DISABLED_REMOTE_VALUES = new Set(["", "off", "false", "0", "none", "disabled"]);
const MAX_REMOTE_ARCHIVE_BYTES = 512 * 1024 * 1024;
const PROGRESS_UPDATE_INTERVAL_BYTES = 256 * 1024;

const PROBE_TIMEOUT = Duration.seconds(8);
const REMOTE_HASH_TIMEOUT = Duration.seconds(30);
const PREPARE_TIMEOUT = Duration.minutes(5);
const EXECUTION_TIMEOUT = Duration.seconds(90);

const PREVIEW_SUPPORTED_EXTENSIONS = new Set([
  ".pdf",
  ".pptx",
  ".ppt",
  ".docx",
  ".doc",
  ".xlsx",
  ".xls",
  ".odp",
  ".odt",
  ".ods",
  ".rtf",
]);

const CHECK_SUPPORTED_EXTENSIONS = new Set([".pptx", ".docx", ".xlsx"]);

const PROTECTED_INTERNAL_SEGMENTS = new Set([".git", ".t3"]);

const StoredRuntimeManifest = Schema.Struct({
  version: Schema.Literal(1),
  source: Schema.optional(OfficeRuntimePythonSource),
  bundleSha256: Schema.optional(Schema.NullOr(Schema.String)),
  remoteVersion: Schema.optional(Schema.NullOr(Schema.String)),
  pythonDir: Schema.optional(Schema.String),
  pythonRelPath: Schema.optional(Schema.String),
  scriptsVersion: Schema.String,
  pythonVersion: Schema.NullOr(Schema.String),
  packages: Schema.Array(Schema.String),
  updatedAt: Schema.String,
});
type StoredRuntimeManifest = typeof StoredRuntimeManifest.Type;

const decodeManifest = Schema.decodeUnknownOption(fromJsonStringPretty(StoredRuntimeManifest));
const encodeManifest = Schema.encodeSync(fromJsonStringPretty(StoredRuntimeManifest));
const isOfficeRuntimeError = Schema.is(OfficeRuntimeError);

const RenderScriptOutput = Schema.Struct({
  input: Schema.String,
  pdfPath: Schema.String,
  pageCount: Schema.Int,
  renderedPages: Schema.Array(
    Schema.Struct({
      pageNumber: Schema.Int,
      path: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  ),
  montagePath: Schema.NullOr(Schema.String),
  libreOfficeUsed: Schema.Boolean,
  warnings: Schema.Array(Schema.String),
});

const ValidateScriptOutput = Schema.Struct({
  format: Schema.String,
  valid: Schema.Boolean,
  errors: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
  stats: Schema.Record(Schema.String, Schema.Number),
});

const RecalcScriptOutput = Schema.Struct({
  recalculated: Schema.Boolean,
  libreOfficeUsed: Schema.Boolean,
  totalFormulas: Schema.Int,
  errorsFound: Schema.Int,
  formulaErrors: Schema.Array(
    Schema.Struct({
      sheet: Schema.String,
      cell: Schema.String,
      error: Schema.String,
      formula: Schema.optional(Schema.String),
    }),
  ),
  warnings: Schema.Array(Schema.String),
});

const decodeRenderOutput = Schema.decodeUnknownOption(Schema.fromJsonString(RenderScriptOutput));
const decodeValidateOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(ValidateScriptOutput),
);
const decodeRecalcOutput = Schema.decodeUnknownOption(Schema.fromJsonString(RecalcScriptOutput));

function normalizeRuntimePlatform(raw: NodeJS.Platform): OfficeRuntimePlatform {
  if (raw === "darwin" || raw === "win32" || raw === "linux") return raw;
  return "other";
}

export function parseSha256Digest(raw: string): string | null {
  // Accept either bare `<64-hex>` or standard `sha256sum` `<64-hex>  <filename>` format.
  const token = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? null;
  return token !== null && SHA256_HEX_PATTERN.test(token) ? token : null;
}

export function normalizeRemoteBaseUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (DISABLED_REMOTE_VALUES.has(trimmed.toLowerCase())) return null;
  try {
    const parsed = new URL(trimmed);
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1" ||
        parsed.hostname === "[::1]");
    if (parsed.protocol !== "https:" && !isLocalHttp) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function isRetryableHttpFailure(cause: unknown): boolean {
  if (!HttpClientError.isHttpClientError(cause)) return false;
  if (cause.reason._tag === "TransportError") return true;
  if (cause.reason._tag === "StatusCodeError") {
    const status = cause.response?.status ?? 0;
    return status === 408 || status === 429 || status >= 500;
  }
  return false;
}

function uvInstallHintForPlatform(platform: OfficeRuntimePlatform): string {
  switch (platform) {
    case "win32":
      return 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex" (or winget install --id=astral-sh.uv -e)';
    case "darwin":
      return "brew install uv (or curl -LsSf https://astral.sh/uv/install.sh | sh)";
    default:
      return "curl -LsSf https://astral.sh/uv/install.sh | sh";
  }
}

function libreOfficeInstallHintForPlatform(platform: OfficeRuntimePlatform): string {
  switch (platform) {
    case "win32":
      return "winget install --id TheDocumentFoundation.LibreOffice -e --silent";
    case "darwin":
      return "brew install --cask libreoffice";
    default:
      return "sudo apt-get install -y libreoffice (or install via your Linux package manager)";
  }
}

export function candidateUvExecutablePaths(input: {
  readonly platform: OfficeRuntimePlatform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly hostHome: string;
  readonly runtimeDir: string;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const { platform, env, hostHome, runtimeDir, path } = input;
  const binName = platform === "win32" ? "uv.exe" : "uv";
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  add(env[ANYWORK_UV_PATH_ENV]);
  add(path.join(runtimeDir, "bin", binName));

  const rawPath = env.PATH ?? env.Path ?? "";
  const sep = platform === "win32" ? ";" : ":";
  for (const segment of rawPath.split(sep)) {
    const trimmed = segment.trim().replace(/^"(.*)"$/, "$1");
    if (trimmed) add(path.join(trimmed, binName));
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    const userProfile = env.USERPROFILE?.trim() || hostHome;
    add(path.join(userProfile, ".local", "bin", "uv.exe"));
    add(path.join(userProfile, ".cargo", "bin", "uv.exe"));
    if (localAppData) {
      add(path.join(localAppData, "uv", "uv.exe"));
      add(path.join(localAppData, "Programs", "uv", "uv.exe"));
    }
  } else {
    add(path.join(hostHome, ".local", "bin", "uv"));
    add(path.join(hostHome, ".cargo", "bin", "uv"));
    add("/opt/homebrew/bin/uv");
    add("/usr/local/bin/uv");
    add("/usr/bin/uv");
  }
  return candidates;
}

export function candidateLibreOfficeExecutablePaths(input: {
  readonly platform: OfficeRuntimePlatform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runtimeDir: string;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const { platform, env, runtimeDir, path } = input;
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  add(env[ANYWORK_LIBREOFFICE_PATH_ENV]);

  if (platform === "win32") {
    // Always prefer soffice.com (console wrapper) over soffice.exe (async GUI subsystem).
    add(path.join(runtimeDir, "libreoffice", "program", "soffice.com"));
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA?.trim();
    add(path.join(programFiles, "LibreOffice", "program", "soffice.com"));
    add(path.join(programFilesX86, "LibreOffice", "program", "soffice.com"));
    if (localAppData) {
      add(path.join(localAppData, "Programs", "LibreOffice", "program", "soffice.com"));
    }
    const rawPath = env.PATH ?? env.Path ?? "";
    for (const segment of rawPath.split(";")) {
      const trimmed = segment.trim().replace(/^"(.*)"$/, "$1");
      if (trimmed) add(path.join(trimmed, "soffice.com"));
    }
  } else if (platform === "darwin") {
    add("/Applications/LibreOffice.app/Contents/MacOS/soffice");
    add("/opt/homebrew/bin/soffice");
    add("/usr/local/bin/soffice");
    const rawPath = env.PATH ?? "";
    for (const segment of rawPath.split(":")) {
      const trimmed = segment.trim();
      if (trimmed) {
        add(path.join(trimmed, "soffice"));
        add(path.join(trimmed, "libreoffice"));
      }
    }
  } else {
    add("/usr/bin/soffice");
    add("/usr/local/bin/soffice");
    add("/snap/bin/libreoffice");
    const rawPath = env.PATH ?? "";
    for (const segment of rawPath.split(":")) {
      const trimmed = segment.trim();
      if (trimmed) {
        add(path.join(trimmed, "soffice"));
        add(path.join(trimmed, "libreoffice"));
      }
    }
  }
  return candidates;
}

export function managedVenvPythonPath(
  venvDir: string,
  platform: OfficeRuntimePlatform,
  path: Path.Path,
): string {
  return platform === "win32"
    ? path.join(venvDir, "Scripts", "python.exe")
    : path.join(venvDir, "bin", "python");
}

export function bundledStandalonePythonRelPaths(
  platform: OfficeRuntimePlatform,
): ReadonlyArray<string> {
  return platform === "win32"
    ? ["python.exe", "Scripts/python.exe"]
    : ["bin/python3", "bin/python"];
}

export function candidateTarExecutablePaths(input: {
  readonly platform: OfficeRuntimePlatform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const { platform, env, path } = input;
  if (platform === "win32") {
    // Prefer Windows' built-in bsdtar over MSYS2/Git Bash tar, which treats C:\ drive letters as remote hosts.
    const systemRoot = env.SystemRoot?.trim() || "C:\\Windows";
    return [path.join(systemRoot, "System32", "tar.exe")];
  }
  return ["/usr/bin/tar", "/bin/tar"];
}

export function resolveLibreOfficeRootDir(
  executablePath: string | null,
  platform: OfficeRuntimePlatform,
  path: Path.Path,
): string | null {
  if (!executablePath) return null;
  if (platform === "darwin") {
    const appIndex = executablePath.indexOf(".app/");
    if (appIndex > 0) {
      return executablePath.slice(0, appIndex + 4);
    }
  }
  const parent = path.dirname(executablePath);
  if (platform === "win32" && path.basename(parent).toLowerCase() === "program") {
    return path.dirname(parent);
  }
  return parent;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "document";
}

function hasProtectedInternalSegment(posixRelPath: string): boolean {
  return posixRelPath
    .split("/")
    .some((segment) => PROTECTED_INTERNAL_SEGMENTS.has(segment.toLowerCase()));
}

export interface OfficeRuntimeOptions {
  /** Override user-level cross-provider skill projection roots (for isolated tests). */
  readonly personalProjectionRoots?: ReadonlyArray<string>;
  /** Override candidate uv paths (for deterministic tests). */
  readonly uvCandidates?: ReadonlyArray<string>;
  /** Override candidate LibreOffice paths (for deterministic tests). */
  readonly libreOfficeCandidates?: ReadonlyArray<string>;
  /** Override bundled Office runtime archive path (`null` disables bundled archive discovery). */
  readonly bundledArchivePath?: string | null | undefined;
  /** Override remote R2 base URL (`null` disables remote runtime downloads). */
  readonly remoteBaseUrl?: string | null | undefined;
  /** Override remote Office runtime release version segment. */
  readonly remoteVersion?: string | undefined;
  /** Override compile-time pinned SHA-256 digests keyed by remote target. */
  readonly pinnedSha256ByTarget?: Readonly<Partial<Record<OfficeRuntimeRemoteTarget, string>>>;
  /** Override retry attempts for transient remote download failures (default 2). */
  readonly remoteRetryAttempts?: number | undefined;
  /** Override delay between remote download retries (default 1 second). */
  readonly remoteRetryDelay?: Duration.Input | undefined;
}

export interface RenderOfficeDocumentPreviewInput {
  readonly workspaceRoot: string;
  readonly documentPath: string;
  readonly pages?: string | undefined;
  readonly dpi?: number | undefined;
  readonly maxPages?: number | undefined;
  readonly montage?: boolean | undefined;
}

export interface CheckOfficeDocumentInput {
  readonly workspaceRoot: string;
  readonly documentPath: string;
  readonly recalculateFormulas?: boolean | undefined;
  readonly originalPath?: string | undefined;
}

export class OfficeRuntimeService extends Context.Service<
  OfficeRuntimeService,
  {
    readonly getStatus: () => Effect.Effect<OfficeRuntimeStatusResult, OfficeRuntimeError>;
    readonly prepare: (
      input?: OfficeRuntimePrepareInput,
    ) => Effect.Effect<OfficeRuntimeStatusResult, OfficeRuntimeError>;
    readonly ensureBundledRuntimeOnStartup: () => Effect.Effect<void>;
    readonly installSkills: () => Effect.Effect<OfficeRuntimeStatusResult, OfficeRuntimeError>;
    readonly removeSkills: () => Effect.Effect<OfficeRuntimeStatusResult, OfficeRuntimeError>;
    readonly setupSandbox: (
      input?: OfficeRuntimeSetupSandboxInput,
    ) => Effect.Effect<OfficeRuntimeStatusResult, OfficeRuntimeError>;
    readonly renderDocumentPreview: (
      input: RenderOfficeDocumentPreviewInput,
    ) => Effect.Effect<OfficeDocumentPreviewResult, OfficeRuntimeError>;
    readonly checkDocument: (
      input: CheckOfficeDocumentInput,
    ) => Effect.Effect<OfficeDocumentCheckResult, OfficeRuntimeError>;
    readonly getRuntimeEnvironment: () => Effect.Effect<Record<string, string>>;
  }
>()("t3/office/OfficeRuntimeService") {}

const make = Effect.fn("OfficeRuntimeService.make")(function* (options: OfficeRuntimeOptions = {}) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rawPlatform = yield* HostProcess.Platform;
  const rawArch = yield* HostProcess.Architecture;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const clock = yield* Clock.Clock;
  const osSandbox = yield* OsSandboxService.OsSandboxService;
  const httpClient = yield* HttpClient.HttpClient;

  const platform = normalizeRuntimePlatform(rawPlatform);
  const runtimeDir = path.join(serverConfig.baseDir, "runtimes", "office");
  const scriptsDir = path.join(runtimeDir, "scripts");
  const bundlesDir = path.join(runtimeDir, "bundles");
  const uvCacheDir = path.join(runtimeDir, "uv-cache");
  const uvPythonDir = path.join(runtimeDir, "uv-python");
  const venvDir = path.join(runtimeDir, "venv");
  const venvPython = managedVenvPythonPath(venvDir, platform, path);
  const manifestPath = path.join(runtimeDir, "runtime-manifest.json");
  const bundledSkillsStagingDir = path.join(serverConfig.stateDir, "office-skills");
  const skillsRemovedMarkerPath = path.join(serverConfig.stateDir, "office-skills.removed");

  const personalProjectionRoots: ReadonlyArray<string> = options.personalProjectionRoots ?? [
    path.join(hostHome, ".claude", "skills"),
    path.join(hostHome, ".agents", "skills"),
  ];

  const remoteRetryAttempts = Math.max(0, options.remoteRetryAttempts ?? 2);
  const remoteRetryDelay = Duration.fromInputUnsafe(
    options.remoteRetryDelay ?? Duration.seconds(1),
  );

  const prepareSemaphore = yield* Semaphore.make(1);
  const provisioningRef = yield* Ref.make(false);
  const downloadProgressRef = yield* Ref.make<OfficeRuntimeDownloadProgress | null>(null);
  const setDownloadProgress = (progress: OfficeRuntimeDownloadProgress | null) =>
    Ref.set(downloadProgressRef, progress);

  const provideFsEnv = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, rawPlatform),
    );

  const writeAtomic = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, rawPlatform),
    );

  const runProcess = (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly timeout: Duration.Input;
  }) =>
    runBoundedProcess({
      command: input.command,
      args: input.args,
      platform,
      comspec: hostEnv.ComSpec,
      cwd: input.cwd,
      env: input.env,
      timeout: input.timeout,
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Path.Path, path),
    );

  const findFirstExistingFile = Effect.fn("OfficeRuntimeService.findFirstExistingFile")(function* (
    candidates: ReadonlyArray<string>,
  ) {
    for (const candidate of candidates) {
      const stat = yield* fileSystem.stat(candidate).pipe(Effect.orElseSucceed(() => undefined));
      if (stat?.type === "File") {
        return candidate;
      }
    }
    return null;
  });

  const probeExecutableVersion = Effect.fn("OfficeRuntimeService.probeExecutableVersion")(
    function* (executablePath: string, args: ReadonlyArray<string>) {
      const result = yield* runProcess({
        command: executablePath,
        args,
        timeout: PROBE_TIMEOUT,
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (!result || result.exitCode !== 0) return null;
      const line = (result.stdout || result.stderr)
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .find((entry) => entry.length > 0);
      return line ?? null;
    },
  );

  const probeUv = Effect.fn("OfficeRuntimeService.probeUv")(function* () {
    const candidates =
      options.uvCandidates ??
      candidateUvExecutablePaths({
        platform,
        env: hostEnv,
        hostHome,
        runtimeDir,
        path,
      });
    const executablePath = yield* findFirstExistingFile(candidates);
    const version = executablePath
      ? yield* probeExecutableVersion(executablePath, ["--version"])
      : null;
    return {
      available: executablePath !== null,
      executablePath,
      version,
      installHint: uvInstallHintForPlatform(platform),
    };
  });

  const probeLibreOffice = Effect.fn("OfficeRuntimeService.probeLibreOffice")(function* () {
    const candidates =
      options.libreOfficeCandidates ??
      candidateLibreOfficeExecutablePaths({
        platform,
        env: hostEnv,
        runtimeDir,
        path,
      });
    const executablePath = yield* findFirstExistingFile(candidates);
    const version = executablePath
      ? yield* probeExecutableVersion(executablePath, ["--version"])
      : null;
    return {
      available: executablePath !== null,
      executablePath,
      version,
      installHint: libreOfficeInstallHintForPlatform(platform),
    };
  });

  const readManifest = Effect.fn("OfficeRuntimeService.readManifest")(function* () {
    const raw = yield* fileSystem
      .readFileString(manifestPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (raw === undefined) return undefined;
    return Option.getOrUndefined(decodeManifest(raw));
  });

  const ensureScripts = Effect.fn("OfficeRuntimeService.ensureScripts")(function* () {
    const ooxmlPath = path.join(scriptsDir, OOXML_TOOL_SCRIPT_NAME);
    const renderPath = path.join(scriptsDir, RENDER_PREVIEW_SCRIPT_NAME);
    const versionMarkerPath = path.join(scriptsDir, ".scripts-version");
    const [currentVersion, ooxmlExists, renderExists] = yield* Effect.all(
      [
        fileSystem.readFileString(versionMarkerPath).pipe(Effect.orElseSucceed(() => undefined)),
        fileSystem.exists(ooxmlPath).pipe(Effect.orElseSucceed(() => false)),
        fileSystem.exists(renderPath).pipe(Effect.orElseSucceed(() => false)),
      ],
      { concurrency: "unbounded" },
    );
    if (currentVersion?.trim() === OFFICE_RUNTIME_SCRIPTS_VERSION && ooxmlExists && renderExists) {
      return { ooxmlPath, renderPath, updated: false };
    }

    yield* fileSystem.makeDirectory(scriptsDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: "Could not create managed Office scripts directory.",
            cause,
          }),
      ),
    );
    yield* writeAtomic(ooxmlPath, OOXML_TOOL_SCRIPT).pipe(
      Effect.andThen(writeAtomic(renderPath, RENDER_PREVIEW_SCRIPT)),
      Effect.andThen(writeAtomic(versionMarkerPath, `${OFFICE_RUNTIME_SCRIPTS_VERSION}\n`)),
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: "Could not write managed Office helper scripts.",
            cause,
          }),
      ),
    );
    if (platform !== "win32") {
      yield* fileSystem.chmod(ooxmlPath, 0o755).pipe(Effect.ignore);
      yield* fileSystem.chmod(renderPath, 0o755).pipe(Effect.ignore);
    }
    return { ooxmlPath, renderPath, updated: true };
  });

  const inspectSkillsStatus = Effect.fn("OfficeRuntimeService.inspectSkillsStatus")(function* () {
    const disabledBundled = yield* provideFsEnv(
      readDisabledBundledSkillSlugs(serverConfig.stateDir),
    );
    const projectedPaths: Array<string> = [];
    const skippedUserOwned: Array<string> = [];
    let managedCount = 0;

    for (const slug of BUNDLED_OFFICE_SKILL_SLUGS) {
      let slugProjected = false;
      for (const root of personalProjectionRoots) {
        const slotDir = path.join(root, slug);
        const slotExists = yield* fileSystem
          .exists(slotDir)
          .pipe(Effect.orElseSucceed(() => false));
        if (!slotExists) continue;
        const managed = yield* provideFsEnv(isManagedProjectionDirectory(slotDir));
        const activeSkillPath = path.join(slotDir, ACTIVE_SKILL_FILENAME);
        if (managed) {
          if (yield* fileSystem.exists(activeSkillPath).pipe(Effect.orElseSucceed(() => false))) {
            projectedPaths.push(activeSkillPath);
            slugProjected = true;
          }
        } else {
          skippedUserOwned.push(slotDir);
        }
      }
      const stagedWhenDisabled =
        !slugProjected &&
        disabledBundled.has(slug) &&
        (yield* fileSystem
          .exists(path.join(bundledSkillsStagingDir, slug, ACTIVE_SKILL_FILENAME))
          .pipe(Effect.orElseSucceed(() => false)));
      if (slugProjected || stagedWhenDisabled) managedCount += 1;
    }

    return {
      installed: managedCount === BUNDLED_OFFICE_SKILL_SLUGS.length,
      slugs: [...BUNDLED_OFFICE_SKILL_SLUGS],
      projectedPaths,
      skippedUserOwned,
    };
  });

  const resolveBundledArchive = Effect.fn("OfficeRuntimeService.resolveBundledArchive")(
    function* () {
      const rawCandidate =
        options.bundledArchivePath !== undefined
          ? options.bundledArchivePath
          : (serverConfig.officeRuntimeArchivePath ??
            hostEnv[ANYWORK_OFFICE_RUNTIME_ARCHIVE_ENV]?.trim() ??
            null);
      const candidate = rawCandidate?.trim() || null;
      if (!candidate) return null;
      const stat = yield* fileSystem.stat(candidate).pipe(Effect.orElseSucceed(() => undefined));
      if (stat?.type !== "File") return null;

      const sidecarHashPath = `${candidate}.sha256`;
      const sidecarStat = yield* fileSystem
        .stat(sidecarHashPath)
        .pipe(Effect.orElseSucceed(() => undefined));
      const hasSidecar = sidecarStat?.type === "File";
      const sidecarRaw = hasSidecar
        ? yield* fileSystem
            .readFileString(sidecarHashPath)
            .pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      const sidecarSha256 = sidecarRaw !== undefined ? parseSha256Digest(sidecarRaw) : null;

      return {
        archivePath: candidate,
        sidecarHashPath,
        hasSidecar,
        sidecarSha256,
      };
    },
  );

  const resolveRemoteArchive = () => {
    const rawBaseUrl =
      options.remoteBaseUrl !== undefined
        ? options.remoteBaseUrl
        : hostEnv[ANYWORK_OFFICE_RUNTIME_BASE_URL_ENV] !== undefined
          ? hostEnv[ANYWORK_OFFICE_RUNTIME_BASE_URL_ENV]
          : OFFICE_RUNTIME_REMOTE_BASE_URL;
    const baseUrl = normalizeRemoteBaseUrl(rawBaseUrl);
    if (baseUrl === null) return null;

    const target = resolveOfficeRuntimeRemoteTarget(rawPlatform, rawArch);
    if (target === null) return null;

    const version = (options.remoteVersion ?? OFFICE_RUNTIME_RELEASE_VERSION).trim();
    if (version.length === 0) return null;

    const pinnedMap = options.pinnedSha256ByTarget ?? OFFICE_RUNTIME_PINNED_SHA256;
    const rawPinned = pinnedMap[target];
    const pinnedSha256 = rawPinned !== undefined ? parseSha256Digest(rawPinned) : null;

    return {
      target,
      version,
      archiveUrl: officeRuntimeRemoteArchiveUrl({ baseUrl, version, target }),
      hashUrl: officeRuntimeRemoteArchiveHashUrl({ baseUrl, version, target }),
      pinnedSha256,
    };
  };

  const hasRemovedSkillsMarker = () =>
    fileSystem.exists(skillsRemovedMarkerPath).pipe(Effect.orElseSucceed(() => false));

  const hashFileSha256 = Effect.fn("OfficeRuntimeService.hashFileSha256")(function* (
    filePath: string,
  ) {
    const hash = NodeCrypto.createHash("sha256");
    yield* fileSystem.stream(filePath).pipe(
      Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))),
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: `Could not compute SHA-256 digest for '${filePath}'.`,
            cause,
          }),
      ),
    );
    return hash.digest("hex");
  });

  const resolveActivePythonLocation = (manifest: StoredRuntimeManifest | undefined) => {
    if (manifest?.pythonDir && manifest?.pythonRelPath) {
      const candidateDir = path.resolve(runtimeDir, manifest.pythonDir);
      const candidatePython = path.resolve(candidateDir, manifest.pythonRelPath);
      if (
        isInsideDirectory(path, runtimeDir, candidateDir) &&
        isInsideDirectory(path, candidateDir, candidatePython)
      ) {
        return {
          pythonDir: candidateDir,
          pythonPath: candidatePython,
          source: manifest.source ?? ("bundled" as const),
        };
      }
    }
    return {
      pythonDir: venvDir,
      pythonPath: venvPython,
      source: manifest?.source ?? ("uv" as const),
    };
  };

  const probePythonVenv = Effect.fn("OfficeRuntimeService.probePythonVenv")(function* () {
    const [manifest, bundledArchive, provisioning, downloadProgress] = yield* Effect.all(
      [
        readManifest(),
        resolveBundledArchive(),
        Ref.get(provisioningRef),
        Ref.get(downloadProgressRef),
      ],
      { concurrency: "unbounded" },
    );
    const active = resolveActivePythonLocation(manifest);
    const pythonExists = yield* fileSystem.stat(active.pythonPath).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    const bundledAvailable = bundledArchive !== null;
    const remoteAvailable = resolveRemoteArchive() !== null;
    if (!pythonExists) {
      return {
        ready: false,
        source: null,
        bundledAvailable,
        remoteAvailable,
        provisioning,
        downloadProgress,
        venvDir: active.pythonDir,
        pythonPath: null,
        version: null,
        installedPackages: [] as ReadonlyArray<string>,
        missingPackages: [...OFFICE_RUNTIME_PYTHON_PACKAGES],
        error: null,
      };
    }

    const installedSet = new Set((manifest?.packages ?? []).map((pkg) => pkg.trim().toLowerCase()));
    const missingPackages = OFFICE_RUNTIME_PYTHON_PACKAGES.filter(
      (pkg) => !installedSet.has(pkg.toLowerCase()),
    );
    // Helper scripts are refreshed independently by `ensureScripts()`, so script version
    // updates must never force an unnecessary 100 MB Python venv rebuild.
    const ready = missingPackages.length === 0;

    return {
      ready,
      source: active.source,
      bundledAvailable,
      remoteAvailable,
      provisioning,
      downloadProgress,
      venvDir: active.pythonDir,
      pythonPath: active.pythonPath,
      version: manifest?.pythonVersion ?? null,
      installedPackages: manifest?.packages ?? [],
      missingPackages,
      error: null,
    };
  });

  const readOnlySandboxRootsFor = (sofficeExecutablePath: string | null): ReadonlyArray<string> => {
    const loRoot = resolveLibreOfficeRootDir(sofficeExecutablePath, platform, path);
    return loRoot ? [runtimeDir, loRoot] : [runtimeDir];
  };

  const buildStatus = Effect.fn("OfficeRuntimeService.buildStatus")(function* (options?: {
    readonly refreshSandbox?: boolean;
  }) {
    const [uv, python, libreOffice, skills, now] = yield* Effect.all(
      [
        probeUv(),
        probePythonVenv(),
        probeLibreOffice(),
        inspectSkillsStatus(),
        Effect.map(DateTime.now, DateTime.formatIso),
      ],
      { concurrency: "unbounded" },
    );

    const sandbox = yield* osSandbox.getStatus({
      readOnlyRoots: readOnlySandboxRootsFor(libreOffice.executablePath),
      ...(options?.refreshSandbox !== undefined ? { refresh: options.refreshSandbox } : {}),
    });

    const overallState: OfficeRuntimeStatusResult["overallState"] = python.error
      ? "error"
      : python.ready && libreOffice.available
        ? "ready"
        : python.ready
          ? "partial"
          : "needs_setup";

    return {
      overallState,
      platform,
      runtimeDir,
      scriptsDir,
      uv,
      python,
      libreOffice,
      skills,
      sandbox,
      updatedAt: now,
    } satisfies OfficeRuntimeStatusResult;
  });

  const syncBundledSkills = Effect.fn("OfficeRuntimeService.syncBundledSkills")(function* (hints: {
    readonly pythonPath: string | null;
    readonly sofficePath: string | null;
  }) {
    yield* ensureScripts();
    const disabledBundled = yield* provideFsEnv(
      readDisabledBundledSkillSlugs(serverConfig.stateDir),
    );
    const assets = renderBundledOfficeSkills({
      runtimeDir,
      scriptsDir,
      pythonPath: hints.pythonPath,
      sofficePath: hints.sofficePath,
    });
    for (const asset of assets) {
      const sourceDir = path.join(bundledSkillsStagingDir, asset.slug);
      yield* fileSystem.makeDirectory(sourceDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: `Could not create bundled Office skill staging directory for '${asset.slug}'.`,
              cause,
            }),
        ),
      );
      yield* writeAtomic(path.join(sourceDir, ACTIVE_SKILL_FILENAME), asset.markdown).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: `Could not write bundled Office skill '${asset.slug}'.`,
              cause,
            }),
        ),
      );
      const enabled = !disabledBundled.has(asset.slug);
      for (const root of personalProjectionRoots) {
        yield* provideFsEnv(
          syncManagedProjectionDirectory({
            projectionRoot: root,
            slug: asset.slug,
            enabled,
            sourceDir,
          }),
        );
      }
    }
  });

  const getStatus: OfficeRuntimeService["Service"]["getStatus"] = Effect.fn(
    "OfficeRuntimeService.getStatus",
  )(function* () {
    return yield* buildStatus();
  });

  const installSkills: OfficeRuntimeService["Service"]["installSkills"] = Effect.fn(
    "OfficeRuntimeService.installSkills",
  )(function* () {
    yield* fileSystem.remove(skillsRemovedMarkerPath, { force: true }).pipe(Effect.ignore);
    const [python, libreOffice] = yield* Effect.all([probePythonVenv(), probeLibreOffice()], {
      concurrency: "unbounded",
    });
    yield* syncBundledSkills({
      pythonPath: python.pythonPath,
      sofficePath: libreOffice.executablePath,
    });
    return yield* buildStatus();
  });

  const removeSkills: OfficeRuntimeService["Service"]["removeSkills"] = Effect.fn(
    "OfficeRuntimeService.removeSkills",
  )(function* () {
    for (const slug of BUNDLED_OFFICE_SKILL_SLUGS) {
      for (const root of personalProjectionRoots) {
        yield* provideFsEnv(removeManagedProjectionDirectory(root, slug));
      }
    }
    yield* fileSystem
      .remove(bundledSkillsStagingDir, { recursive: true, force: true })
      .pipe(Effect.ignore);
    yield* fileSystem
      .makeDirectory(path.dirname(skillsRemovedMarkerPath), { recursive: true })
      .pipe(Effect.ignore);
    yield* writeAtomic(skillsRemovedMarkerPath, "removed\n").pipe(Effect.ignore);
    return yield* buildStatus();
  });

  const setupSandbox: OfficeRuntimeService["Service"]["setupSandbox"] = Effect.fn(
    "OfficeRuntimeService.setupSandbox",
  )(function* (input) {
    const libreOffice = yield* probeLibreOffice();
    yield* osSandbox.setup({
      readOnlyRoots: readOnlySandboxRootsFor(libreOffice.executablePath),
      ...(input?.windowsMode !== undefined ? { windowsMode: input.windowsMode } : {}),
    });
    return yield* buildStatus({ refreshSandbox: true });
  });

  const resolveTarCommand = Effect.fn("OfficeRuntimeService.resolveTarCommand")(function* () {
    const candidates = candidateTarExecutablePaths({ platform, env: hostEnv, path });
    const existing = yield* findFirstExistingFile(candidates);
    return existing ?? "tar";
  });

  const pruneStaleBundleDirs = Effect.fn("OfficeRuntimeService.pruneStaleBundleDirs")(function* (
    keepEntryName: string,
  ) {
    const entries = yield* fileSystem
      .readDirectory(bundlesDir)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    for (const entry of entries) {
      if (entry === keepEntryName) continue;
      yield* fileSystem
        .remove(path.join(bundlesDir, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
  });

  const provisionFromArchive = Effect.fn("OfficeRuntimeService.provisionFromArchive")(
    function* (input: {
      readonly source: "bundled" | "remote";
      readonly archivePath: string;
      readonly hasSidecar: boolean;
      readonly sidecarSha256: string | null;
      readonly precomputedSha256?: string | undefined;
      readonly remoteVersion?: string | null | undefined;
      readonly force: boolean;
    }) {
      const sourceLabel = input.source === "remote" ? "Downloaded" : "Bundled";
      if (input.hasSidecar && input.sidecarSha256 === null) {
        return yield* new OfficeRuntimeError({
          code: "execution_failed",
          message: `${sourceLabel} Office runtime SHA-256 sidecar is invalid.`,
        });
      }

      const currentManifest = yield* readManifest();
      const currentPython = yield* probePythonVenv();
      if (
        !input.force &&
        input.sidecarSha256 !== null &&
        currentPython.ready &&
        currentPython.pythonPath !== null &&
        currentManifest?.source === input.source &&
        currentManifest.bundleSha256 === input.sidecarSha256
      ) {
        return currentPython.pythonPath;
      }

      const actualSha256 = input.precomputedSha256 ?? (yield* hashFileSha256(input.archivePath));
      if (input.sidecarSha256 !== null && actualSha256 !== input.sidecarSha256) {
        return yield* new OfficeRuntimeError({
          code: "execution_failed",
          message: `${sourceLabel} Office runtime SHA-256 mismatch: expected ${input.sidecarSha256}, got ${actualSha256}.`,
        });
      }

      const bundleKey = actualSha256.slice(0, 16);
      const targetDir = path.join(bundlesDir, bundleKey);
      if (
        !input.force &&
        currentPython.ready &&
        currentPython.pythonPath !== null &&
        currentManifest?.source === input.source &&
        currentManifest.bundleSha256 === actualSha256
      ) {
        return currentPython.pythonPath;
      }

      yield* fileSystem.makeDirectory(bundlesDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not initialize managed Office runtime bundles directory.",
              cause,
            }),
        ),
      );

      const nowMs = yield* clock.currentTimeMillis;
      const stagingDir = path.join(bundlesDir, `.staging-${bundleKey.slice(0, 8)}-${nowMs}`);
      yield* fileSystem.makeDirectory(stagingDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not create staging directory for Office runtime.",
              cause,
            }),
        ),
      );

      const extractResult = yield* Effect.ensuring(
        Effect.gen(function* () {
          const tarCommand = yield* resolveTarCommand();
          const proc = yield* runProcess({
            command: tarCommand,
            args: ["-xzf", input.archivePath, "-C", stagingDir],
            timeout: PREPARE_TIMEOUT,
          });
          if (proc.exitCode !== 0) {
            const detail = (proc.stderr || proc.stdout).trim();
            return yield* new OfficeRuntimeError({
              code: "execution_failed",
              message: `Failed to extract ${sourceLabel.toLowerCase()} Office runtime: ${detail || `exit code ${proc.exitCode}`}`,
            });
          }

          const wrappedRoot = path.join(stagingDir, OFFICE_RUNTIME_ARCHIVE_TOP_DIR);
          const wrappedStat = yield* fileSystem
            .stat(wrappedRoot)
            .pipe(Effect.orElseSucceed(() => undefined));
          const extractedRoot = wrappedStat?.type === "Directory" ? wrappedRoot : stagingDir;

          const relCandidates = bundledStandalonePythonRelPaths(platform);
          let matchedRelPath: string | null = null;
          for (const rel of relCandidates) {
            const candidate = path.resolve(extractedRoot, rel);
            if (!isInsideDirectory(path, extractedRoot, candidate)) continue;
            const stat = yield* fileSystem
              .stat(candidate)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (stat?.type === "File") {
              matchedRelPath = rel;
              break;
            }
          }
          if (matchedRelPath === null) {
            return yield* new OfficeRuntimeError({
              code: "execution_failed",
              message: `${sourceLabel} Office runtime archive did not contain a Python executable (${relCandidates.join(" or ")}).`,
            });
          }

          // Move any pre-existing directory at targetDir aside before renaming so repairs stay atomic.
          const targetExists = yield* fileSystem
            .exists(targetDir)
            .pipe(Effect.orElseSucceed(() => false));
          const trashDir = path.join(bundlesDir, `.trash-${bundleKey.slice(0, 8)}-${nowMs}`);
          if (targetExists) {
            yield* fileSystem.rename(targetDir, trashDir).pipe(
              Effect.catch(() => fileSystem.remove(targetDir, { recursive: true, force: true })),
              Effect.ignore,
            );
          }

          yield* fileSystem.rename(extractedRoot, targetDir).pipe(
            Effect.mapError(
              (cause) =>
                new OfficeRuntimeError({
                  code: "internal_error",
                  message: "Could not finalize extracted Office runtime directory.",
                  cause,
                }),
            ),
          );

          const finalPythonPath = path.resolve(targetDir, matchedRelPath);
          if (platform !== "win32") {
            yield* fileSystem.chmod(finalPythonPath, 0o755).pipe(Effect.ignore);
          }
          return {
            finalPythonPath,
            pythonRelPath: matchedRelPath.replace(/\\/g, "/"),
          };
        }),
        fileSystem.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore),
      );

      const pythonVersion = yield* probeExecutableVersion(extractResult.finalPythonPath, [
        "--version",
      ]);
      const nowIso = yield* Effect.map(DateTime.now, DateTime.formatIso);
      const manifest: StoredRuntimeManifest = {
        version: 1,
        source: input.source,
        bundleSha256: actualSha256,
        ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
        pythonDir: `bundles/${bundleKey}`,
        pythonRelPath: extractResult.pythonRelPath,
        scriptsVersion: OFFICE_RUNTIME_SCRIPTS_VERSION,
        pythonVersion,
        packages: [...OFFICE_RUNTIME_PYTHON_PACKAGES],
        updatedAt: nowIso,
      };
      yield* writeAtomic(manifestPath, encodeManifest(manifest)).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not persist Office runtime manifest.",
              cause,
            }),
        ),
      );

      yield* pruneStaleBundleDirs(bundleKey);
      return extractResult.finalPythonPath;
    },
  );

  const fetchRemoteExpectedSha256 = Effect.fn("OfficeRuntimeService.fetchRemoteExpectedSha256")(
    function* (hashUrl: string) {
      let lastError: OfficeRuntimeError | null = null;
      for (let attempt = 0; attempt <= remoteRetryAttempts; attempt += 1) {
        const result = yield* httpClient.execute(HttpClientRequest.get(hashUrl)).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) => response.text),
          Effect.timeout(REMOTE_HASH_TIMEOUT),
          Effect.result,
        );
        if (result._tag === "Success") {
          const digest = parseSha256Digest(result.success);
          if (digest === null) {
            return yield* new OfficeRuntimeError({
              code: "download_failed",
              message: `Remote Office runtime SHA-256 sidecar at '${hashUrl}' is invalid.`,
            });
          }
          return digest;
        }

        const cause = result.failure;
        lastError = new OfficeRuntimeError({
          code: "download_failed",
          message: `Failed to fetch Office runtime checksum from '${hashUrl}'.`,
          cause,
        });
        if (!isRetryableHttpFailure(cause) || attempt >= remoteRetryAttempts) {
          return yield* lastError;
        }
        if (Duration.isGreaterThan(remoteRetryDelay, Duration.zero)) {
          yield* Effect.sleep(remoteRetryDelay);
        }
      }
      return yield* (
        lastError ??
          new OfficeRuntimeError({
            code: "download_failed",
            message: `Failed to fetch Office runtime checksum from '${hashUrl}'.`,
          })
      );
    },
  );

  const downloadAndProvisionFromRemote = Effect.fn(
    "OfficeRuntimeService.downloadAndProvisionFromRemote",
  )(function* (input: {
    readonly remote: NonNullable<ReturnType<typeof resolveRemoteArchive>>;
    readonly force: boolean;
  }) {
    const [currentManifest, currentPython] = yield* Effect.all(
      [readManifest(), probePythonVenv()],
      {
        concurrency: "unbounded",
      },
    );

    if (
      !input.force &&
      input.remote.pinnedSha256 !== null &&
      currentPython.ready &&
      currentPython.pythonPath !== null &&
      currentManifest?.source === "remote" &&
      currentManifest.bundleSha256 === input.remote.pinnedSha256
    ) {
      return currentPython.pythonPath;
    }

    if (
      !input.force &&
      input.remote.pinnedSha256 === null &&
      currentPython.ready &&
      currentPython.pythonPath !== null &&
      currentManifest?.source === "remote" &&
      currentManifest.remoteVersion === input.remote.version
    ) {
      return currentPython.pythonPath;
    }

    const expectedSha256 =
      input.remote.pinnedSha256 ?? (yield* fetchRemoteExpectedSha256(input.remote.hashUrl));

    if (
      !input.force &&
      currentPython.ready &&
      currentPython.pythonPath !== null &&
      currentManifest?.source === "remote" &&
      currentManifest.bundleSha256 === expectedSha256
    ) {
      return currentPython.pythonPath;
    }

    yield* fileSystem.makeDirectory(bundlesDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: "Could not initialize managed Office runtime bundles directory.",
            cause,
          }),
      ),
    );

    const nowMs = yield* clock.currentTimeMillis;
    let downloadedArchivePath: string | null = null;
    let computedSha256: string | null = null;
    let downloadedBytesTotal = 0;
    let totalBytesExpected: number | null = null;
    let lastDownloadError: OfficeRuntimeError | null = null;

    for (let attempt = 0; attempt <= remoteRetryAttempts; attempt += 1) {
      const tempArchivePath = path.join(
        bundlesDir,
        `.download-${input.remote.target}-${nowMs}-${attempt}.tar.gz`,
      );
      const attemptOutcome = yield* Effect.gen(function* () {
        const response = yield* httpClient
          .execute(HttpClientRequest.get(input.remote.archiveUrl))
          .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

        const contentEncoding = response.headers["content-encoding"]?.trim().toLowerCase();
        const rawLength = response.headers["content-length"];
        const parsedLength =
          (contentEncoding === undefined || contentEncoding === "identity") &&
          rawLength !== undefined
            ? Number(rawLength)
            : Number.NaN;
        const totalBytes =
          Number.isFinite(parsedLength) && Number.isInteger(parsedLength) && parsedLength >= 0
            ? parsedLength
            : null;
        if (totalBytes !== null && totalBytes > MAX_REMOTE_ARCHIVE_BYTES) {
          return yield* new OfficeRuntimeError({
            code: "execution_failed",
            message: `Remote Office runtime archive (${totalBytes} bytes) exceeds maximum allowed size.`,
          });
        }

        yield* setDownloadProgress({
          stage: "downloading",
          downloadedBytes: 0,
          totalBytes,
        });

        const hash = NodeCrypto.createHash("sha256");
        let downloadedBytes = 0;
        let lastReportedBytes = 0;

        yield* response.stream.pipe(
          Stream.tap((chunk) =>
            Effect.suspend(() => {
              downloadedBytes += chunk.byteLength;
              if (downloadedBytes > MAX_REMOTE_ARCHIVE_BYTES) {
                return Effect.fail(
                  new OfficeRuntimeError({
                    code: "execution_failed",
                    message: "Remote Office runtime archive exceeded maximum allowed size.",
                  }),
                );
              }
              hash.update(chunk);
              if (downloadedBytes - lastReportedBytes >= PROGRESS_UPDATE_INTERVAL_BYTES) {
                lastReportedBytes = downloadedBytes;
                return setDownloadProgress({
                  stage: "downloading",
                  downloadedBytes,
                  totalBytes,
                });
              }
              return Effect.void;
            }),
          ),
          Stream.run(fileSystem.sink(tempArchivePath, { flag: "wx", mode: 0o600 })),
        );

        yield* setDownloadProgress({
          stage: "verifying",
          downloadedBytes,
          totalBytes,
        });
        return {
          tempArchivePath,
          actualSha256: hash.digest("hex"),
          downloadedBytes,
          totalBytes,
        };
      }).pipe(
        Effect.timeout(PREPARE_TIMEOUT),
        Effect.onError(() =>
          fileSystem.remove(tempArchivePath, { force: true }).pipe(Effect.ignore),
        ),
        Effect.result,
      );

      if (attemptOutcome._tag === "Success") {
        downloadedArchivePath = attemptOutcome.success.tempArchivePath;
        computedSha256 = attemptOutcome.success.actualSha256;
        downloadedBytesTotal = attemptOutcome.success.downloadedBytes;
        totalBytesExpected = attemptOutcome.success.totalBytes;
        break;
      }

      const cause = attemptOutcome.failure;
      if (isOfficeRuntimeError(cause)) {
        return yield* cause;
      }
      lastDownloadError = new OfficeRuntimeError({
        code: "download_failed",
        message: `Failed to download Office runtime archive from '${input.remote.archiveUrl}'.`,
        cause,
      });
      if (!isRetryableHttpFailure(cause) || attempt >= remoteRetryAttempts) {
        return yield* lastDownloadError;
      }
      if (Duration.isGreaterThan(remoteRetryDelay, Duration.zero)) {
        yield* Effect.sleep(remoteRetryDelay);
      }
    }

    if (downloadedArchivePath === null || computedSha256 === null) {
      return yield* (
        lastDownloadError ??
          new OfficeRuntimeError({
            code: "download_failed",
            message: `Failed to download Office runtime archive from '${input.remote.archiveUrl}'.`,
          })
      );
    }

    const archiveToExtract = downloadedArchivePath;
    const verifiedSha256 = computedSha256;
    return yield* Effect.ensuring(
      Effect.gen(function* () {
        if (verifiedSha256 !== expectedSha256) {
          return yield* new OfficeRuntimeError({
            code: "execution_failed",
            message: `Downloaded Office runtime SHA-256 mismatch: expected ${expectedSha256}, got ${verifiedSha256}.`,
          });
        }
        yield* setDownloadProgress({
          stage: "extracting",
          downloadedBytes: downloadedBytesTotal,
          totalBytes: totalBytesExpected,
        });
        return yield* provisionFromArchive({
          source: "remote",
          archivePath: archiveToExtract,
          hasSidecar: true,
          sidecarSha256: expectedSha256,
          precomputedSha256: verifiedSha256,
          remoteVersion: input.remote.version,
          force: input.force,
        });
      }),
      fileSystem.remove(archiveToExtract, { force: true }).pipe(Effect.ignore),
    );
  });

  const provisionFromUv = Effect.fn("OfficeRuntimeService.provisionFromUv")(function* (input: {
    readonly uvExecutablePath: string;
    readonly force: boolean;
  }) {
    const currentPython = yield* probePythonVenv();
    const needsProvision = input.force || !currentPython.ready || currentPython.source !== "uv";
    if (!needsProvision) {
      return venvPython;
    }

    yield* Effect.all(
      [
        fileSystem.makeDirectory(runtimeDir, { recursive: true }),
        fileSystem.makeDirectory(uvCacheDir, { recursive: true }),
        fileSystem.makeDirectory(uvPythonDir, { recursive: true }),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: "Could not initialize managed Office runtime directories.",
            cause,
          }),
      ),
    );

    // Keep uv completely isolated inside AnyWork's runtime directory with copy link mode
    // for Windows cross-volume and future read-only sandbox ACL compatibility.
    const uvEnv: Record<string, string> = {
      UV_CACHE_DIR: uvCacheDir,
      UV_PYTHON_INSTALL_DIR: uvPythonDir,
      UV_LINK_MODE: "copy",
      UV_PYTHON_PREFERENCE: "managed",
    };

    const venvResult = yield* runProcess({
      command: input.uvExecutablePath,
      args: ["venv", "--python", ">=3.11", "--clear", venvDir],
      env: uvEnv,
      timeout: PREPARE_TIMEOUT,
    });
    if (venvResult.exitCode !== 0) {
      const detail = (venvResult.stderr || venvResult.stdout).trim();
      return yield* new OfficeRuntimeError({
        code: "execution_failed",
        message: `uv failed to create isolated Python environment: ${detail || `exit code ${venvResult.exitCode}`}`,
      });
    }

    const installResult = yield* runProcess({
      command: input.uvExecutablePath,
      args: [
        "pip",
        "install",
        "--python",
        venvPython,
        "--link-mode",
        "copy",
        ...OFFICE_RUNTIME_PYTHON_INSTALL_SPECS,
      ],
      env: uvEnv,
      timeout: PREPARE_TIMEOUT,
    });
    if (installResult.exitCode !== 0) {
      const detail = (installResult.stderr || installResult.stdout).trim();
      return yield* new OfficeRuntimeError({
        code: "execution_failed",
        message: `uv failed to install Office Python packages: ${detail || `exit code ${installResult.exitCode}`}`,
      });
    }

    const pythonVersion = yield* probeExecutableVersion(venvPython, ["--version"]);
    const nowIso = yield* Effect.map(DateTime.now, DateTime.formatIso);
    const manifest: StoredRuntimeManifest = {
      version: 1,
      source: "uv",
      bundleSha256: null,
      remoteVersion: null,
      pythonDir: "venv",
      pythonRelPath: platform === "win32" ? "Scripts/python.exe" : "bin/python",
      scriptsVersion: OFFICE_RUNTIME_SCRIPTS_VERSION,
      pythonVersion,
      packages: [...OFFICE_RUNTIME_PYTHON_PACKAGES],
      updatedAt: nowIso,
    };
    yield* writeAtomic(manifestPath, encodeManifest(manifest)).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: "Could not persist Office runtime manifest.",
            cause,
          }),
      ),
    );
    return venvPython;
  });

  const prepare: OfficeRuntimeService["Service"]["prepare"] = Effect.fn(
    "OfficeRuntimeService.prepare",
  )(function* (input) {
    return yield* prepareSemaphore.withPermits(1)(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Ref.set(provisioningRef, true);
          yield* setDownloadProgress(null);
          yield* ensureScripts();

          const bundledArchive = yield* resolveBundledArchive();
          const remoteArchive = bundledArchive === null ? resolveRemoteArchive() : null;
          let activePythonPath: string;

          if (bundledArchive !== null) {
            activePythonPath = yield* provisionFromArchive({
              source: "bundled",
              archivePath: bundledArchive.archivePath,
              hasSidecar: bundledArchive.hasSidecar,
              sidecarSha256: bundledArchive.sidecarSha256,
              force: input?.force === true,
            });
          } else if (remoteArchive !== null) {
            const remoteResult = yield* downloadAndProvisionFromRemote({
              remote: remoteArchive,
              force: input?.force === true,
            }).pipe(Effect.result);
            if (remoteResult._tag === "Success") {
              activePythonPath = remoteResult.success;
            } else if (remoteResult.failure.code === "download_failed") {
              const uv = yield* probeUv();
              if (uv.available && uv.executablePath !== null) {
                yield* Effect.logWarning(
                  "Remote Office runtime download failed; falling back to local uv",
                  {
                    archiveUrl: remoteArchive.archiveUrl,
                    error: remoteResult.failure.message,
                  },
                );
                activePythonPath = yield* provisionFromUv({
                  uvExecutablePath: uv.executablePath,
                  force: input?.force === true,
                });
              } else {
                return yield* new OfficeRuntimeError({
                  code: "download_failed",
                  message: remoteResult.failure.message,
                  installHint: remoteResult.failure.installHint ?? uv.installHint,
                  cause: remoteResult.failure.cause,
                });
              }
            } else {
              return yield* remoteResult.failure;
            }
          } else {
            const uv = yield* probeUv();
            if (!uv.available || uv.executablePath === null) {
              return yield* new OfficeRuntimeError({
                code: "uv_not_found",
                message:
                  "Could not find 'uv' on this machine. Install 'uv' to provision the isolated AnyWork Office Python runtime.",
                installHint: uv.installHint,
              });
            }
            activePythonPath = yield* provisionFromUv({
              uvExecutablePath: uv.executablePath,
              force: input?.force === true,
            });
          }

          const libreOffice = yield* probeLibreOffice();
          if (input?.installSkills === true) {
            yield* fileSystem.remove(skillsRemovedMarkerPath, { force: true }).pipe(Effect.ignore);
            yield* syncBundledSkills({
              pythonPath: activePythonPath,
              sofficePath: libreOffice.executablePath,
            });
          } else if (input?.installSkills === undefined) {
            const skillsRemoved = yield* hasRemovedSkillsMarker();
            if (!skillsRemoved) {
              yield* syncBundledSkills({
                pythonPath: activePythonPath,
                sofficePath: libreOffice.executablePath,
              });
            }
          } else {
            // `installSkills: false`: refresh already-installed skills so their fallback Python
            // path updates without overriding a user's explicit Remove skills action.
            const skills = yield* inspectSkillsStatus().pipe(Effect.orElseSucceed(() => null));
            if (skills?.installed) {
              yield* syncBundledSkills({
                pythonPath: activePythonPath,
                sofficePath: libreOffice.executablePath,
              });
            }
          }
          if (platform === "win32") {
            yield* osSandbox
              .setup({ readOnlyRoots: readOnlySandboxRootsFor(libreOffice.executablePath) })
              .pipe(Effect.ignore);
          }

          // Clear provisioning state before building the final status snapshot returned to callers.
          yield* setDownloadProgress(null);
          yield* Ref.set(provisioningRef, false);
          return yield* buildStatus({ refreshSandbox: true });
        }),
        Effect.all([setDownloadProgress(null), Ref.set(provisioningRef, false)], {
          concurrency: "unbounded",
        }),
      ),
    );
  });

  const ensureBundledRuntimeOnStartup: OfficeRuntimeService["Service"]["ensureBundledRuntimeOnStartup"] =
    Effect.fn("OfficeRuntimeService.ensureBundledRuntimeOnStartup")(function* () {
      const bundledArchive = yield* resolveBundledArchive();
      if (bundledArchive === null) {
        // Remote/on-demand mode: never download the 65 MB Python runtime on startup, but keep
        // lightweight helper scripts and bundled Office skills ready for local agents unless
        // the user explicitly removed them.
        const refreshed = yield* ensureScripts().pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to refresh managed Office helper scripts on startup", {
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
        const [skillsRemoved, skills] = yield* Effect.all(
          [hasRemovedSkillsMarker(), inspectSkillsStatus().pipe(Effect.orElseSucceed(() => null))],
          { concurrency: "unbounded" },
        );
        if (!skillsRemoved && (skills === null || !skills.installed || refreshed?.updated)) {
          const [python, libreOffice] = yield* Effect.all(
            [
              probePythonVenv().pipe(Effect.orElseSucceed(() => null)),
              probeLibreOffice().pipe(Effect.orElseSucceed(() => null)),
            ],
            { concurrency: "unbounded" },
          );
          yield* syncBundledSkills({
            pythonPath: python?.pythonPath ?? null,
            sofficePath: libreOffice?.executablePath ?? null,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to sync bundled Office skills on startup", {
                cause,
              }),
            ),
          );
        }
        return;
      }

      const [manifest, python] = yield* Effect.all([readManifest(), probePythonVenv()], {
        concurrency: "unbounded",
      });
      // Fast path on repeat startups: if the sidecar hash matches the active bundled manifest
      // and the extracted Python executable is intact, skip re-hashing the archive.
      if (
        bundledArchive.sidecarSha256 !== null &&
        python.ready &&
        python.pythonPath !== null &&
        manifest?.source === "bundled" &&
        manifest.bundleSha256 === bundledArchive.sidecarSha256
      ) {
        const refreshed = yield* ensureScripts().pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to refresh managed Office helper scripts on startup", {
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
        if (refreshed?.updated) {
          const skills = yield* inspectSkillsStatus().pipe(Effect.orElseSucceed(() => null));
          if (skills?.installed) {
            const libreOffice = yield* probeLibreOffice().pipe(Effect.orElseSucceed(() => null));
            yield* syncBundledSkills({
              pythonPath: python.pythonPath,
              sofficePath: libreOffice?.executablePath ?? null,
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Failed to refresh bundled Office skills on startup", {
                  cause,
                }),
              ),
            );
          }
        }
        return;
      }

      const skillsRemoved = yield* hasRemovedSkillsMarker();
      yield* Effect.logInfo("Provisioning bundled Office Python runtime in the background");
      yield* prepare({ installSkills: !skillsRemoved }).pipe(
        Effect.tap((status) =>
          Effect.logInfo("Bundled Office Python runtime is ready", {
            pythonVersion: status.python.version,
            pythonPath: status.python.pythonPath,
          }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Failed to provision bundled Office Python runtime on startup", {
            cause,
          }),
        ),
        Effect.asVoid,
      );
    });

  const resolveContainedWorkspaceDocument = Effect.fn(
    "OfficeRuntimeService.resolveContainedWorkspaceDocument",
  )(function* (input: {
    readonly workspaceRoot: string;
    readonly documentPath: string;
    readonly allowedExtensions: ReadonlySet<string>;
  }) {
    const trimmedRoot = input.workspaceRoot.trim();
    const trimmedDoc = input.documentPath.trim();
    if (!trimmedRoot || !trimmedDoc || trimmedDoc.includes("\0")) {
      return yield* new OfficeRuntimeError({
        code: "invalid_input",
        message: "Document path and workspace root must be non-empty paths.",
      });
    }

    const realRoot = yield* fileSystem.realPath(path.resolve(trimmedRoot)).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "invalid_input",
            message: "Workspace directory does not exist on disk.",
            cause,
          }),
      ),
    );
    const candidate = path.isAbsolute(trimmedDoc)
      ? path.resolve(trimmedDoc)
      : path.resolve(realRoot, trimmedDoc);
    const realTarget = yield* fileSystem.realPath(candidate).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "invalid_input",
            message: `Document not found in workspace: '${trimmedDoc}'.`,
            cause,
          }),
      ),
    );

    if (!isInsideDirectory(path, realRoot, realTarget) || realTarget === realRoot) {
      return yield* new OfficeRuntimeError({
        code: "path_out_of_bounds",
        message: `Document path '${trimmedDoc}' escapes this workspace.`,
      });
    }

    const relPosix = path.relative(realRoot, realTarget).replace(/\\/g, "/");
    if (hasProtectedInternalSegment(relPosix)) {
      return yield* new OfficeRuntimeError({
        code: "path_out_of_bounds",
        message: `Internal repository path '${relPosix}' cannot be processed.`,
      });
    }

    const stat = yield* fileSystem.stat(realTarget).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "invalid_input",
            message: `Could not inspect file '${relPosix}'.`,
            cause,
          }),
      ),
    );
    if (stat.type !== "File") {
      return yield* new OfficeRuntimeError({
        code: "invalid_input",
        message: `Path '${relPosix}' is not a regular file.`,
      });
    }

    const ext = path.extname(realTarget).toLowerCase();
    if (!input.allowedExtensions.has(ext)) {
      return yield* new OfficeRuntimeError({
        code: "invalid_input",
        message: `Unsupported document extension '${ext || "(none)"}'. Supported: ${[...input.allowedExtensions].join(", ")}.`,
      });
    }

    return { realRoot, realTarget, relPosix, ext };
  });

  const ensureReadyPython = Effect.fn("OfficeRuntimeService.ensureReadyPython")(function* () {
    const scripts = yield* ensureScripts();
    const python = yield* probePythonVenv();
    if (python.ready && python.pythonPath) {
      return { pythonPath: python.pythonPath, scripts };
    }
    const bundledArchive = yield* resolveBundledArchive();
    const remoteArchive = bundledArchive === null ? resolveRemoteArchive() : null;
    if (bundledArchive === null && remoteArchive === null) {
      const uv = yield* probeUv();
      if (!uv.available) {
        return yield* new OfficeRuntimeError({
          code: "python_not_ready",
          message:
            "AnyWork's managed Office Python runtime is not set up and 'uv' was not found. Install 'uv' and run Office Runtime setup in Settings -> Office.",
          installHint: uv.installHint,
        });
      }
    }
    const prepared = yield* prepare({ installSkills: false });
    if (!prepared.python.ready || !prepared.python.pythonPath) {
      return yield* new OfficeRuntimeError({
        code: "python_not_ready",
        message: "Managed Office Python runtime failed to initialize.",
      });
    }
    return { pythonPath: prepared.python.pythonPath, scripts };
  });

  const renderDocumentPreview: OfficeRuntimeService["Service"]["renderDocumentPreview"] = Effect.fn(
    "OfficeRuntimeService.renderDocumentPreview",
  )(function* (input) {
    const { realRoot, realTarget, relPosix, ext } = yield* resolveContainedWorkspaceDocument({
      workspaceRoot: input.workspaceRoot,
      documentPath: input.documentPath,
      allowedExtensions: PREVIEW_SUPPORTED_EXTENSIONS,
    });

    const { pythonPath, scripts } = yield* ensureReadyPython();
    const libreOffice = ext === ".pdf" ? null : yield* probeLibreOffice();
    if (ext !== ".pdf" && (!libreOffice?.available || !libreOffice.executablePath)) {
      return yield* new OfficeRuntimeError({
        code: "libreoffice_not_found",
        message: `LibreOffice is required to render '${ext}' files to PNG for visual inspection.`,
        installHint: libreOffice?.installHint ?? libreOfficeInstallHintForPlatform(platform),
      });
    }

    const nowMs = yield* clock.currentTimeMillis;
    const hash = NodeCrypto.createHash("sha256")
      .update(`${relPosix}:${nowMs}`)
      .digest("hex")
      .slice(0, 8);
    const slug = sanitizeSlug(path.basename(relPosix, ext));
    const scratchTmpRoot = path.join(realRoot, ".anywork", "tmp");
    const outputDir = path.join(scratchTmpRoot, "office-preview", `${slug}-${hash}`);
    const profileDir = path.join(scratchTmpRoot, `lo-profile-${hash}`);

    yield* Effect.all(
      [
        fileSystem.makeDirectory(outputDir, { recursive: true }),
        fileSystem.makeDirectory(profileDir, { recursive: true }),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeError({
            code: "internal_error",
            message: "Could not create preview output directory under .anywork/tmp.",
            cause,
          }),
      ),
    );

    const scriptArgs: Array<string> = [
      scripts.renderPath,
      realTarget,
      "--output-dir",
      outputDir,
      "--dpi",
      String(Math.max(72, Math.min(300, Math.trunc(input.dpi ?? 150)))),
      "--max-pages",
      String(Math.max(1, Math.min(40, Math.trunc(input.maxPages ?? 12)))),
    ];
    if (input.pages?.trim()) {
      scriptArgs.push("--pages", input.pages.trim());
    }
    if (input.montage === true) {
      scriptArgs.push("--montage");
    }
    if (libreOffice?.executablePath) {
      scriptArgs.push("--soffice", libreOffice.executablePath, "--profile-dir", profileDir);
    }

    const readOnlyRoots = readOnlySandboxRootsFor(libreOffice?.executablePath ?? null);
    // macOS LibreOffice derives OSL_PIPE_* IPC sockets from TMPDIR; keep TMPDIR short (/private/tmp)
    // while isolating HOME and XDG caches inside the ephemeral profileDir.
    const loTmpDir = platform === "darwin" ? "/private/tmp" : profileDir;

    const proc = yield* Effect.ensuring(
      osSandbox.runSandboxed({
        command: pythonPath,
        args: scriptArgs,
        cwd: realRoot,
        env: {
          HOME: profileDir,
          XDG_CONFIG_HOME: path.join(profileDir, "xdg_config"),
          XDG_CACHE_HOME: path.join(profileDir, "xdg_cache"),
          TMPDIR: loTmpDir,
          TEMP: loTmpDir,
          TMP: loTmpDir,
        },
        writableRoots: [outputDir, profileDir],
        readOnlyRoots,
        readOnlyInputPaths: [realRoot],
        allowNetwork: false,
        timeout: EXECUTION_TIMEOUT,
      }),
      fileSystem.remove(profileDir, { recursive: true, force: true }).pipe(Effect.ignore),
    );

    if (proc.exitCode !== 0) {
      const detail = (proc.stderr || proc.stdout).trim();
      return yield* new OfficeRuntimeError({
        code: "execution_failed",
        message: `Failed to render document preview: ${detail || `exit code ${proc.exitCode}`}`,
      });
    }

    const parsed = decodeRenderOutput(proc.stdout.trim());
    if (Option.isNone(parsed)) {
      return yield* new OfficeRuntimeError({
        code: "execution_failed",
        message: "Preview renderer returned malformed JSON output.",
      });
    }

    const data = parsed.value;
    const toRelPosix = (absPath: string) => path.relative(realRoot, absPath).replace(/\\/g, "/");
    const containedPdfPath =
      data.pdfPath.trim().length > 0 && isInsideDirectory(path, realRoot, data.pdfPath)
        ? data.pdfPath
        : undefined;
    return {
      documentPath: realTarget,
      documentRelativePath: relPosix,
      ...(containedPdfPath
        ? {
            pdfPath: containedPdfPath,
            pdfRelativePath: toRelPosix(containedPdfPath),
          }
        : {}),
      pageCount: data.pageCount,
      renderedPages: data.renderedPages.map((page) => ({
        pageNumber: page.pageNumber,
        path: page.path,
        relativePath: toRelPosix(page.path),
        width: page.width,
        height: page.height,
      })),
      ...(data.montagePath
        ? {
            montagePath: data.montagePath,
            montageRelativePath: toRelPosix(data.montagePath),
          }
        : {}),
      libreOfficeUsed: data.libreOfficeUsed,
      sandboxBackend: proc.sandboxBackend,
      warnings: [...data.warnings],
    } satisfies OfficeDocumentPreviewResult;
  });

  const checkDocument: OfficeRuntimeService["Service"]["checkDocument"] = Effect.fn(
    "OfficeRuntimeService.checkDocument",
  )(function* (input) {
    const { realRoot, realTarget, relPosix, ext } = yield* resolveContainedWorkspaceDocument({
      workspaceRoot: input.workspaceRoot,
      documentPath: input.documentPath,
      allowedExtensions: CHECK_SUPPORTED_EXTENSIONS,
    });
    const resolvedOriginal = input.originalPath?.trim()
      ? yield* resolveContainedWorkspaceDocument({
          workspaceRoot: input.workspaceRoot,
          documentPath: input.originalPath,
          allowedExtensions: CHECK_SUPPORTED_EXTENSIONS,
        })
      : null;

    const { pythonPath, scripts } = yield* ensureReadyPython();

    const validateArgs = [scripts.ooxmlPath, "validate", realTarget];
    if (resolvedOriginal !== null) {
      validateArgs.push("--original", resolvedOriginal.realTarget);
    }

    const validateProc = yield* osSandbox.runSandboxed({
      command: pythonPath,
      args: validateArgs,
      cwd: realRoot,
      writableRoots: [],
      readOnlyRoots: [runtimeDir],
      readOnlyInputPaths: [realRoot],
      allowNetwork: false,
      timeout: EXECUTION_TIMEOUT,
    });
    if (validateProc.exitCode !== 0) {
      const detail = (validateProc.stderr || validateProc.stdout).trim();
      return yield* new OfficeRuntimeError({
        code: "execution_failed",
        message: `OOXML validation failed to run: ${detail || `exit code ${validateProc.exitCode}`}`,
      });
    }
    const parsedValidation = decodeValidateOutput(validateProc.stdout.trim());
    if (Option.isNone(parsedValidation)) {
      return yield* new OfficeRuntimeError({
        code: "execution_failed",
        message: "OOXML validator returned malformed JSON output.",
      });
    }

    const format = (ext === ".pptx" ? "pptx" : ext === ".docx" ? "docx" : "xlsx") as
      | "pptx"
      | "docx"
      | "xlsx";
    let recalculation: OfficeDocumentCheckResult["recalculation"] | undefined;
    let sandboxBackend = validateProc.sandboxBackend;

    if (format === "xlsx" && input.recalculateFormulas !== false) {
      const libreOffice = yield* probeLibreOffice();
      const nowMs = yield* clock.currentTimeMillis;
      const hash = NodeCrypto.createHash("sha256")
        .update(`${relPosix}:${nowMs}`)
        .digest("hex")
        .slice(0, 8);
      const recalcWorkDir = path.join(realRoot, ".anywork", "tmp", `lo-recalc-${hash}`);
      const profileDir = path.join(recalcWorkDir, "profile");
      yield* fileSystem.makeDirectory(profileDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not create temporary recalculation directory under .anywork/tmp.",
              cause,
            }),
        ),
      );
      const recalcArgs: Array<string> = [scripts.ooxmlPath, "recalc", realTarget];
      if (libreOffice.executablePath) {
        recalcArgs.push("--soffice", libreOffice.executablePath, "--profile-dir", profileDir);
      }

      const recalcTmpDir = platform === "darwin" ? "/private/tmp" : recalcWorkDir;
      const recalcProc = yield* Effect.ensuring(
        osSandbox.runSandboxed({
          command: pythonPath,
          args: recalcArgs,
          cwd: realRoot,
          env: {
            HOME: recalcWorkDir,
            XDG_CONFIG_HOME: path.join(profileDir, "xdg_config"),
            XDG_CACHE_HOME: path.join(profileDir, "xdg_cache"),
            TMPDIR: recalcTmpDir,
            TEMP: recalcTmpDir,
            TMP: recalcTmpDir,
          },
          writableRoots: [recalcWorkDir],
          readOnlyRoots: readOnlySandboxRootsFor(libreOffice.executablePath),
          readOnlyInputPaths: [realRoot],
          allowNetwork: false,
          timeout: EXECUTION_TIMEOUT,
        }),
        fileSystem.remove(recalcWorkDir, { recursive: true, force: true }).pipe(Effect.ignore),
      );
      sandboxBackend = recalcProc.sandboxBackend;
      if (recalcProc.exitCode === 0) {
        const parsedRecalc = decodeRecalcOutput(recalcProc.stdout.trim());
        if (Option.isSome(parsedRecalc)) {
          recalculation = {
            recalculated: parsedRecalc.value.recalculated,
            libreOfficeUsed: parsedRecalc.value.libreOfficeUsed,
            totalFormulas: parsedRecalc.value.totalFormulas,
            errorsFound: parsedRecalc.value.errorsFound,
            formulaErrors: [...parsedRecalc.value.formulaErrors],
            warnings: [...parsedRecalc.value.warnings],
          };
        }
      }
    }

    const valid =
      parsedValidation.value.valid &&
      (recalculation === undefined || recalculation.errorsFound === 0);

    return {
      documentPath: realTarget,
      documentRelativePath: relPosix,
      format,
      valid,
      errors: [...parsedValidation.value.errors],
      warnings: [...parsedValidation.value.warnings],
      stats: { ...parsedValidation.value.stats },
      sandboxBackend,
      ...(recalculation !== undefined ? { recalculation } : {}),
    } satisfies OfficeDocumentCheckResult;
  });

  const getRuntimeEnvironment: OfficeRuntimeService["Service"]["getRuntimeEnvironment"] = Effect.fn(
    "OfficeRuntimeService.getRuntimeEnvironment",
  )(function* () {
    const env: Record<string, string> = {};
    const manifest = yield* readManifest();
    const active = resolveActivePythonLocation(manifest);
    const pythonReady = yield* fileSystem.stat(active.pythonPath).pipe(
      Effect.map((s) => s.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    if (pythonReady) {
      env[ANYWORK_OFFICE_PYTHON_ENV] = active.pythonPath;
    }
    const scriptsReady = yield* fileSystem
      .exists(path.join(scriptsDir, OOXML_TOOL_SCRIPT_NAME))
      .pipe(Effect.orElseSucceed(() => false));
    if (scriptsReady) {
      env[ANYWORK_OFFICE_SCRIPTS_DIR_ENV] = scriptsDir;
    }
    const sofficeCandidates =
      options.libreOfficeCandidates ??
      candidateLibreOfficeExecutablePaths({
        platform,
        env: hostEnv,
        runtimeDir,
        path,
      });
    const sofficePath = yield* findFirstExistingFile(sofficeCandidates);
    if (sofficePath) {
      env[ANYWORK_OFFICE_SOFFICE_ENV] = sofficePath;
    }
    return env;
  });

  return OfficeRuntimeService.of({
    getStatus,
    prepare,
    ensureBundledRuntimeOnStartup,
    installSkills,
    removeSkills,
    setupSandbox,
    renderDocumentPreview,
    checkDocument,
    getRuntimeEnvironment,
  });
});

export const layer = Layer.effect(OfficeRuntimeService, make());
export const layerWithOptions = (options: OfficeRuntimeOptions) =>
  Layer.effect(OfficeRuntimeService, make(options));
