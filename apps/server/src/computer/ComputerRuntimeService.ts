// @effect-diagnostics-next-line nodeBuiltinImport:off -- Streaming SHA-256 verification for downloaded cua-driver archives.
import * as NodeCrypto from "node:crypto";
import {
  ANYWORK_CUA_DRIVER_PATH_ENV,
  COMPUTER_DRIVER_BINARY_NAME_UNIX,
  COMPUTER_DRIVER_BINARY_NAME_WIN,
  CUA_DRIVER_PINNED_SHA256,
  CUA_DRIVER_RELEASE_VERSION,
  CUA_DRIVER_REMOTE_BASE_URL,
  ComputerAutomationDriverError,
  type ComputerDeliveryMode,
  type ComputerDriverBinarySource,
  type ComputerDriverDownloadProgress,
  type ComputerDriverRemoteTarget,
  type ComputerLinuxDisplayServer,
  type ComputerMacTccOwnerHint,
  type ComputerRuntimePlatform,
  type ComputerRuntimePrepareInput,
  type ComputerRuntimeStatus,
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  computerDriverRemoteArchiveHashUrl,
  computerDriverRemoteArchiveUrl,
  resolveComputerDriverRemoteTarget,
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
import { isInsideDirectory } from "../plugins/SkillDirectoryAssets.ts";
import { runBoundedProcess } from "../office/boundedProcess.ts";
import {
  candidateTarExecutablePaths,
  normalizeRemoteBaseUrl,
  parseSha256Digest,
} from "../office/OfficeRuntimeService.ts";
import * as ServerSettings from "../serverSettings.ts";

const ANYWORK_CUA_DRIVER_BASE_URL_ENV = "ANYWORK_CUA_DRIVER_BASE_URL";
const MAX_REMOTE_ARCHIVE_BYTES = 128 * 1024 * 1024;
const PROGRESS_UPDATE_INTERVAL_BYTES = 128 * 1024;
const PROBE_TIMEOUT = Duration.seconds(8);
const REMOTE_HASH_TIMEOUT = Duration.seconds(30);
const PREPARE_TIMEOUT = Duration.minutes(3);
const STATUS_CACHE_TTL_MS = 15_000;
const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

const StoredCuaDriverManifest = Schema.Struct({
  version: Schema.Literal(1),
  releaseVersion: Schema.String,
  archiveSha256: Schema.String,
  binaryRelPath: Schema.String,
  updatedAt: Schema.String,
});
type StoredCuaDriverManifest = typeof StoredCuaDriverManifest.Type;

const decodeStoredManifest = Schema.decodeUnknownOption(
  fromJsonStringPretty(StoredCuaDriverManifest),
);
const encodeStoredManifest = Schema.encodeSync(fromJsonStringPretty(StoredCuaDriverManifest));
const isDriverError = Schema.is(ComputerAutomationDriverError);

function isRetryableHttpFailure(cause: unknown): boolean {
  if (!HttpClientError.isHttpClientError(cause)) return false;
  if (cause.reason._tag === "TransportError") return true;
  if (cause.reason._tag === "StatusCodeError") {
    const status = cause.response?.status ?? 0;
    return status === 408 || status === 429 || status >= 500;
  }
  return false;
}

function isValidNativeExecutableHeader(
  platform: ComputerRuntimePlatform,
  bytes: Uint8Array,
): boolean {
  if (bytes.byteLength < 4) return false;
  if (platform === "darwin") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 4);
    return MACHO_MAGICS.has(view.getUint32(0, false));
  }
  if (platform === "linux") {
    return bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
  }
  if (platform === "win32") {
    return bytes[0] === 0x4d && bytes[1] === 0x5a;
  }
  return true;
}

export interface ResolvedComputerDriverBinary {
  readonly source: ComputerDriverBinarySource;
  readonly path: string | null;
}

export interface ComputerDriverProbeResult {
  readonly version: string | null;
  readonly doctorExitCode: number | null;
  readonly doctorStdout: string;
  readonly doctorStderr: string;
  readonly doctorJson?: Readonly<Record<string, unknown>> | undefined;
}

export interface ComputerRuntimeServiceOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: ComputerRuntimePlatform | undefined;
  readonly arch?: string | undefined;
  readonly resourcesPath?: string | undefined;
  readonly execPath?: string | undefined;
  readonly remoteBaseUrl?: string | null | undefined;
  readonly remoteVersion?: string | undefined;
  readonly pinnedSha256ByTarget?: Readonly<Partial<Record<ComputerDriverRemoteTarget, string>>>;
  readonly remoteRetryAttempts?: number | undefined;
  readonly remoteRetryDelay?: Duration.Input | undefined;
  readonly skipHeaderCheck?: boolean | undefined;
  readonly probeDriver?: (
    binaryPath: string,
    platform: ComputerRuntimePlatform,
  ) => Effect.Effect<ComputerDriverProbeResult>;
}

export class ComputerRuntimeService extends Context.Service<
  ComputerRuntimeService,
  {
    readonly resolveBinary: Effect.Effect<ResolvedComputerDriverBinary>;
    readonly ensureBinary: Effect.Effect<
      { readonly source: Exclude<ComputerDriverBinarySource, "missing">; readonly path: string },
      ComputerAutomationDriverError
    >;
    readonly prepare: (
      input?: ComputerRuntimePrepareInput,
    ) => Effect.Effect<ComputerRuntimeStatus, ComputerAutomationDriverError>;
    readonly getStatus: (options?: {
      readonly refresh?: boolean | undefined;
    }) => Effect.Effect<ComputerRuntimeStatus>;
  }
>()("t3/computer/ComputerRuntimeService") {}

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function toRuntimePlatform(raw: string): ComputerRuntimePlatform {
  if (raw === "darwin" || raw === "win32" || raw === "linux") return raw;
  return "other";
}

function computerDriverBinaryName(platform: ComputerRuntimePlatform): string {
  return platform === "win32" ? COMPUTER_DRIVER_BINARY_NAME_WIN : COMPUTER_DRIVER_BINARY_NAME_UNIX;
}

function parseLinuxDisplayServer(
  env: Readonly<Record<string, string | undefined>>,
): ComputerLinuxDisplayServer {
  const sessionType = env.XDG_SESSION_TYPE?.trim().toLowerCase();
  const hasWayland = Boolean(env.WAYLAND_DISPLAY?.trim());
  const hasX11 = Boolean(env.DISPLAY?.trim());
  if (sessionType === "wayland" || hasWayland) {
    return hasX11 ? "xwayland" : "wayland";
  }
  if (sessionType === "x11" || hasX11) {
    return "x11";
  }
  return "unknown";
}

function resolveMacTccOwnerHint(
  mode: "web" | "desktop",
  env: Readonly<Record<string, string | undefined>>,
): ComputerMacTccOwnerHint {
  if (mode === "desktop") return "desktop-app";
  if (env.TERM_PROGRAM?.trim() || env.TERM?.trim()) return "terminal";
  return "unknown";
}

function readBooleanField(
  record: Readonly<Record<string, unknown>> | undefined,
  keys: ReadonlyArray<string>,
): boolean | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") return value;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const nested = value as Readonly<Record<string, unknown>>;
      if (typeof nested.granted === "boolean") return nested.granted;
      if (typeof nested.ok === "boolean") return nested.ok;
      if (typeof nested.ready === "boolean") return nested.ready;
      if (typeof nested.supported === "boolean") return nested.supported;
    }
  }
  return null;
}

function parsePermissionTextFlag(
  combinedOutput: string,
  pattern: RegExp,
  missingPattern: RegExp,
): boolean | null {
  if (missingPattern.test(combinedOutput)) return false;
  if (pattern.test(combinedOutput)) return true;
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDoctorJson(stdout: string): Readonly<Record<string, unknown>> | undefined {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return undefined;
  const decoded = decodeUnknownJsonOption(trimmed);
  if (decoded._tag === "Some" && isRecord(decoded.value)) {
    return decoded.value;
  }
  return undefined;
}

function extractDiagnostics(
  probe: ComputerDriverProbeResult,
  extraDiagnostics: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const lines: Array<string> = [...extraDiagnostics];
  const combined = [probe.doctorStdout, probe.doctorStderr]
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .join("\n");
  if (probe.doctorExitCode !== 0 && combined.length > 0 && !combined.startsWith("{")) {
    for (const line of combined.split(/\r?\n/u).slice(0, 6)) {
      const trimmed = line.trim();
      if (trimmed.length > 0 && !lines.includes(trimmed)) {
        lines.push(trimmed);
      }
    }
  }
  return lines;
}

function evaluatePlatformStatus(input: {
  readonly platform: ComputerRuntimePlatform;
  readonly preferredDeliveryMode: ComputerDeliveryMode;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly serverMode: "web" | "desktop";
  readonly binary: ResolvedComputerDriverBinary;
  readonly remoteAvailable: boolean;
  readonly provisioning: boolean;
  readonly downloadProgress: ComputerDriverDownloadProgress | null;
  readonly probe: ComputerDriverProbeResult | null;
  readonly checkedAt: IsoDateTime;
}): ComputerRuntimeStatus {
  const {
    platform,
    preferredDeliveryMode,
    env,
    serverMode,
    binary,
    remoteAvailable,
    provisioning,
    downloadProgress,
    probe,
    checkedAt,
  } = input;
  const linuxDisplayServer = platform === "linux" ? parseLinuxDisplayServer(env) : undefined;
  const macTccOwnerHint =
    platform === "darwin" ? resolveMacTccOwnerHint(serverMode, env) : undefined;

  if (binary.source === "missing" || binary.path === null) {
    return {
      available: false,
      platform,
      binarySource: "missing",
      binaryPath: null,
      remoteAvailable,
      provisioning,
      downloadProgress,
      version: null,
      permissions: {
        accessibility: platform === "darwin" ? null : null,
        screenRecording: platform === "darwin" ? null : null,
        ...(macTccOwnerHint ? { macTccOwnerHint } : {}),
        uiaReady: null,
        ...(linuxDisplayServer ? { linuxDisplayServer } : {}),
        atSpiReady: null,
      },
      capabilities: {
        backgroundDelivery: false,
        accessibilityTree: false,
        screenshot: false,
      },
      effectiveDeliveryMode: "foreground",
      degradedReason: remoteAvailable
        ? "cua-driver is not downloaded yet. Download it on demand (~12 MB) from Settings or enable Computer Use to fetch it automatically."
        : "Bundled cua-driver binary was not found. Use the AnyWork desktop app or install cua-driver on PATH.",
      diagnostics: remoteAvailable
        ? [
            `Download ${computerDriverBinaryName(platform)} on demand, or set ${ANYWORK_CUA_DRIVER_PATH_ENV} / install it on PATH.`,
          ]
        : [
            `Set ${ANYWORK_CUA_DRIVER_PATH_ENV} or install ${computerDriverBinaryName(platform)} on PATH to enable Computer Use.`,
          ],
      checkedAt,
    };
  }

  const doctorJson = probe?.doctorJson;
  const permissionsNode = isRecord(doctorJson?.permissions) ? doctorJson.permissions : doctorJson;
  const capabilitiesNode = isRecord(doctorJson?.capabilities)
    ? doctorJson.capabilities
    : doctorJson;
  const combinedText = `${probe?.doctorStdout ?? ""}\n${probe?.doctorStderr ?? ""}`;
  const doctorPassed = probe?.doctorExitCode === 0;
  const extraDiagnostics: Array<string> = [];

  if (platform === "darwin") {
    const accessibility =
      readBooleanField(permissionsNode, ["accessibility", "ax"]) ??
      parsePermissionTextFlag(
        combinedText,
        /accessibility[^\n]*(?:ok|granted|enabled|pass)/iu,
        /accessibility[^\n]*(?:denied|missing|not granted|disabled|fail)/iu,
      ) ??
      (doctorPassed ? true : null);
    const screenRecording =
      readBooleanField(permissionsNode, ["screen_recording", "screenRecording", "screenCapture"]) ??
      parsePermissionTextFlag(
        combinedText,
        /screen\s*(?:recording|capture)[^\n]*(?:ok|granted|enabled|pass)/iu,
        /screen\s*(?:recording|capture)[^\n]*(?:denied|missing|not granted|disabled|fail)/iu,
      ) ??
      (doctorPassed ? true : null);

    if (accessibility === false) {
      extraDiagnostics.push(
        macTccOwnerHint === "desktop-app"
          ? "Grant Accessibility permission to AnyWork in macOS System Settings."
          : "Grant Accessibility permission to your terminal app in macOS System Settings.",
      );
    }
    if (screenRecording === false) {
      extraDiagnostics.push(
        macTccOwnerHint === "desktop-app"
          ? "Grant Screen Recording permission to AnyWork in macOS System Settings."
          : "Grant Screen Recording permission to your terminal app in macOS System Settings.",
      );
    }

    const backgroundSupported =
      readBooleanField(capabilitiesNode, ["background_delivery", "backgroundDelivery"]) ?? true;
    const effectiveDeliveryMode: ComputerDeliveryMode =
      preferredDeliveryMode === "background" && backgroundSupported ? "background" : "foreground";
    const degradedReason =
      preferredDeliveryMode === "background" && !backgroundSupported
        ? "Background delivery is unavailable in this macOS environment; falling back to foreground mode."
        : null;

    return {
      available: accessibility !== false && screenRecording !== false,
      platform,
      binarySource: binary.source,
      binaryPath: binary.path,
      remoteAvailable,
      provisioning,
      downloadProgress,
      version: probe?.version ?? null,
      permissions: {
        accessibility,
        screenRecording,
        ...(macTccOwnerHint ? { macTccOwnerHint } : {}),
        uiaReady: null,
        atSpiReady: null,
      },
      capabilities: {
        backgroundDelivery: backgroundSupported,
        accessibilityTree: accessibility !== false,
        screenshot: screenRecording !== false,
      },
      effectiveDeliveryMode,
      degradedReason,
      diagnostics: probe ? extractDiagnostics(probe, extraDiagnostics) : extraDiagnostics,
      checkedAt,
    };
  }

  if (platform === "win32") {
    const uiaReady =
      readBooleanField(permissionsNode, ["uia", "uiaReady", "ui_automation"]) ??
      (doctorPassed ? true : null);
    const backgroundSupported =
      readBooleanField(capabilitiesNode, ["background_delivery", "backgroundDelivery"]) ?? false;
    const effectiveDeliveryMode: ComputerDeliveryMode =
      preferredDeliveryMode === "background" && backgroundSupported ? "background" : "foreground";
    const degradedReason =
      preferredDeliveryMode === "background" && !backgroundSupported
        ? "Windows background delivery is not verified for all targets; using foreground delivery."
        : null;
    if (uiaReady === false) {
      extraDiagnostics.push("Windows UI Automation is unavailable in this session.");
    }
    return {
      available: uiaReady !== false,
      platform,
      binarySource: binary.source,
      binaryPath: binary.path,
      remoteAvailable,
      provisioning,
      downloadProgress,
      version: probe?.version ?? null,
      permissions: {
        accessibility: null,
        screenRecording: null,
        uiaReady,
        atSpiReady: null,
      },
      capabilities: {
        backgroundDelivery: backgroundSupported,
        accessibilityTree: uiaReady !== false,
        screenshot: true,
      },
      effectiveDeliveryMode,
      degradedReason,
      diagnostics: probe ? extractDiagnostics(probe, extraDiagnostics) : extraDiagnostics,
      checkedAt,
    };
  }

  if (platform === "linux") {
    const atSpiReady =
      readBooleanField(permissionsNode, ["at_spi", "atSpi", "atSpiReady", "accessibility"]) ??
      (doctorPassed ? true : null);
    const isPureWayland = linuxDisplayServer === "wayland";
    const backgroundSupported =
      !isPureWayland &&
      (readBooleanField(capabilitiesNode, ["background_delivery", "backgroundDelivery"]) ?? false);
    const effectiveDeliveryMode: ComputerDeliveryMode =
      preferredDeliveryMode === "background" && backgroundSupported ? "background" : "foreground";
    const degradedReason = isPureWayland
      ? "Native Wayland session detected without X11/XWayland fallback; using foreground delivery with limited input support."
      : preferredDeliveryMode === "background" && !backgroundSupported
        ? "Linux background delivery is unavailable in this display session; using foreground delivery."
        : null;
    if (atSpiReady === false) {
      extraDiagnostics.push("AT-SPI2 accessibility bus is unavailable in this Linux session.");
    }
    if (linuxDisplayServer === "unknown") {
      extraDiagnostics.push("No graphical display session (DISPLAY or WAYLAND_DISPLAY) detected.");
    }
    return {
      available: linuxDisplayServer !== "unknown" && atSpiReady !== false,
      platform,
      binarySource: binary.source,
      binaryPath: binary.path,
      remoteAvailable,
      provisioning,
      downloadProgress,
      version: probe?.version ?? null,
      permissions: {
        accessibility: null,
        screenRecording: null,
        uiaReady: null,
        ...(linuxDisplayServer ? { linuxDisplayServer } : {}),
        atSpiReady,
      },
      capabilities: {
        backgroundDelivery: backgroundSupported,
        accessibilityTree: atSpiReady !== false,
        screenshot: linuxDisplayServer !== "unknown",
      },
      effectiveDeliveryMode,
      degradedReason,
      diagnostics: probe ? extractDiagnostics(probe, extraDiagnostics) : extraDiagnostics,
      checkedAt,
    };
  }

  return {
    available: false,
    platform,
    binarySource: binary.source,
    binaryPath: binary.path,
    remoteAvailable,
    provisioning,
    downloadProgress,
    version: probe?.version ?? null,
    permissions: {
      accessibility: null,
      screenRecording: null,
      uiaReady: null,
      atSpiReady: null,
    },
    capabilities: {
      backgroundDelivery: false,
      accessibilityTree: false,
      screenshot: false,
    },
    effectiveDeliveryMode: "foreground",
    degradedReason: `Platform '${platform}' is not supported by Computer Use.`,
    diagnostics: [`Unsupported platform '${platform}'.`],
    checkedAt,
  };
}

const make = Effect.fn("ComputerRuntimeService.make")(function* (
  options: ComputerRuntimeServiceOptions = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const hostPlatform = yield* HostProcess.Platform;
  const hostArch = yield* HostProcess.Architecture;
  const hostEnv = yield* HostProcess.Environment;
  const clock = yield* Clock.Clock;
  const httpClient = yield* HttpClient.HttpClient;

  const platform = options.platform ?? toRuntimePlatform(hostPlatform);
  const arch = options.arch ?? hostArch;
  const env = options.env ?? hostEnv;
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath;
  const execPath = options.execPath ?? process.execPath;

  const runtimeDir = path.join(serverConfig.baseDir, "runtimes", "cua-driver");
  const bundlesDir = path.join(runtimeDir, "bundles");
  const manifestPath = path.join(runtimeDir, "runtime-manifest.json");
  const remoteRetryAttempts = Math.max(0, options.remoteRetryAttempts ?? 2);
  const remoteRetryDelay = Duration.fromInputUnsafe(
    options.remoteRetryDelay ?? Duration.seconds(1),
  );

  const prepareSemaphore = yield* Semaphore.make(1);
  const provisioningRef = yield* Ref.make(false);
  const downloadProgressRef = yield* Ref.make<ComputerDriverDownloadProgress | null>(null);
  const setDownloadProgress = (progress: ComputerDriverDownloadProgress | null) =>
    Ref.set(downloadProgressRef, progress);

  const cacheRef = yield* Ref.make<{
    readonly status: ComputerRuntimeStatus;
    readonly expiresAtMs: number;
  } | null>(null);

  const isExistingFile = Effect.fn("ComputerRuntimeService.isExistingFile")(function* (
    candidate: string,
  ) {
    return yield* fileSystem.stat(candidate).pipe(
      Effect.map((stat) => stat.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  });

  const writeAtomic = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, hostPlatform),
    );

  const readStoredManifest = Effect.fn("ComputerRuntimeService.readStoredManifest")(function* () {
    const raw = yield* fileSystem
      .readFileString(manifestPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (raw === undefined) return undefined;
    return Option.getOrUndefined(decodeStoredManifest(raw));
  });

  const resolveRemoteArchive = () => {
    const rawBaseUrl =
      options.remoteBaseUrl !== undefined
        ? options.remoteBaseUrl
        : env[ANYWORK_CUA_DRIVER_BASE_URL_ENV] !== undefined
          ? env[ANYWORK_CUA_DRIVER_BASE_URL_ENV]
          : CUA_DRIVER_REMOTE_BASE_URL;
    const baseUrl = normalizeRemoteBaseUrl(rawBaseUrl);
    if (baseUrl === null) return null;

    const target = resolveComputerDriverRemoteTarget(platform, arch);
    if (target === null) return null;

    const version = (options.remoteVersion ?? CUA_DRIVER_RELEASE_VERSION).trim();
    if (version.length === 0) return null;

    const pinnedMap = options.pinnedSha256ByTarget ?? CUA_DRIVER_PINNED_SHA256;
    const rawPinned = pinnedMap[target];
    const pinnedSha256 = rawPinned !== undefined ? parseSha256Digest(rawPinned) : null;

    return {
      target,
      version,
      archiveUrl: computerDriverRemoteArchiveUrl({ baseUrl, version, target }),
      hashUrl: computerDriverRemoteArchiveHashUrl({ baseUrl, version, target }),
      pinnedSha256,
    };
  };

  const resolveManagedRemoteBinary = Effect.fn("ComputerRuntimeService.resolveManagedRemoteBinary")(
    function* () {
      const manifest = yield* readStoredManifest();
      if (!manifest) return null;
      const candidate = path.resolve(runtimeDir, manifest.binaryRelPath);
      if (!isInsideDirectory(path, bundlesDir, candidate)) return null;
      if (yield* isExistingFile(candidate)) {
        return { path: candidate, manifest };
      }
      return null;
    },
  );

  const resolveFromPathEnv = Effect.fn("ComputerRuntimeService.resolveFromPathEnv")(function* (
    binaryName: string,
  ) {
    const rawPath = env.PATH ?? env.Path ?? "";
    const delimiter = platform === "win32" ? ";" : ":";
    for (const rawDir of rawPath.split(delimiter)) {
      const dir = rawDir.trim();
      if (!dir) continue;
      const candidate = path.join(dir, binaryName);
      if (yield* isExistingFile(candidate)) {
        return candidate;
      }
    }
    return null;
  });

  const resolveBinary: Effect.Effect<ResolvedComputerDriverBinary> = Effect.gen(function* () {
    const binaryName = computerDriverBinaryName(platform);
    const overridePath = env[ANYWORK_CUA_DRIVER_PATH_ENV]?.trim();
    if (overridePath) {
      if (yield* isExistingFile(overridePath)) {
        return { source: "override" as const, path: overridePath };
      }
      return { source: "missing" as const, path: null };
    }

    const bundledCandidates = [
      ...(serverConfig.cuaDriverPath?.trim() ? [serverConfig.cuaDriverPath.trim()] : []),
      ...(resourcesPath ? [path.join(resourcesPath, "bin", binaryName)] : []),
      path.join(path.dirname(execPath), "bin", binaryName),
    ];
    for (const candidate of bundledCandidates) {
      if (yield* isExistingFile(candidate)) {
        return { source: "bundled" as const, path: candidate };
      }
    }

    const managedRemote = yield* resolveManagedRemoteBinary();
    if (managedRemote !== null) {
      return { source: "remote" as const, path: managedRemote.path };
    }

    const pathBinary = yield* resolveFromPathEnv(binaryName);
    if (pathBinary) {
      return { source: "path" as const, path: pathBinary };
    }

    return { source: "missing" as const, path: null };
  }).pipe(Effect.withSpan("ComputerRuntimeService.resolveBinary"));

  const resolveTarCommand = Effect.fn("ComputerRuntimeService.resolveTarCommand")(function* () {
    const candidates = candidateTarExecutablePaths({ platform, env, path });
    for (const candidate of candidates) {
      if (yield* isExistingFile(candidate)) return candidate;
    }
    return "tar";
  });

  const findExtractedBinary = Effect.fn("ComputerRuntimeService.findExtractedBinary")(function* (
    rootDir: string,
    expectedFileName: string,
  ) {
    const normalizedRoot = path.resolve(rootDir);
    const queue = [normalizedRoot];
    while (queue.length > 0) {
      const dir = queue.shift()!;
      const entries = yield* fileSystem
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      for (const entry of entries) {
        const fullPath = path.resolve(dir, entry);
        if (!isInsideDirectory(path, normalizedRoot, fullPath)) continue;
        const info = yield* fileSystem.lstat(fullPath).pipe(Effect.orElseSucceed(() => null));
        if (!info || info.type === "SymbolicLink") continue;
        if (info.type === "Directory") {
          queue.push(fullPath);
          continue;
        }
        if (info.type === "File" && entry === expectedFileName) {
          return fullPath;
        }
      }
    }
    return null;
  });

  const pruneStaleBundleDirs = Effect.fn("ComputerRuntimeService.pruneStaleBundleDirs")(function* (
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

  const fetchRemoteExpectedSha256 = Effect.fn("ComputerRuntimeService.fetchRemoteExpectedSha256")(
    function* (hashUrl: string) {
      let lastError: ComputerAutomationDriverError | null = null;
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
            return yield* new ComputerAutomationDriverError({
              code: "download_failed",
              detail: `Remote cua-driver SHA-256 sidecar at '${hashUrl}' is invalid.`,
            });
          }
          return digest;
        }
        const cause = result.failure;
        lastError = new ComputerAutomationDriverError({
          code: "download_failed",
          detail: `Failed to fetch cua-driver checksum from '${hashUrl}'.`,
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
          new ComputerAutomationDriverError({
            code: "download_failed",
            detail: `Failed to fetch cua-driver checksum from '${hashUrl}'.`,
          })
      );
    },
  );

  const downloadAndProvisionFromRemote = Effect.fn(
    "ComputerRuntimeService.downloadAndProvisionFromRemote",
  )(function* (input: {
    readonly remote: NonNullable<ReturnType<typeof resolveRemoteArchive>>;
    readonly force: boolean;
  }) {
    const current = yield* resolveManagedRemoteBinary();
    if (
      !input.force &&
      current !== null &&
      input.remote.pinnedSha256 !== null &&
      current.manifest.archiveSha256 === input.remote.pinnedSha256
    ) {
      return current.path;
    }
    if (
      !input.force &&
      current !== null &&
      input.remote.pinnedSha256 === null &&
      current.manifest.releaseVersion === input.remote.version
    ) {
      return current.path;
    }

    const expectedSha256 =
      input.remote.pinnedSha256 ?? (yield* fetchRemoteExpectedSha256(input.remote.hashUrl));

    if (!input.force && current !== null && current.manifest.archiveSha256 === expectedSha256) {
      return current.path;
    }

    yield* fileSystem.makeDirectory(bundlesDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ComputerAutomationDriverError({
            code: "execution_failed",
            detail: "Could not initialize managed cua-driver directory.",
            cause,
          }),
      ),
    );

    const nowMs = yield* clock.currentTimeMillis;
    let downloadedArchivePath: string | null = null;
    let computedSha256: string | null = null;
    let downloadedBytesTotal = 0;
    let totalBytesExpected: number | null = null;
    let lastDownloadError: ComputerAutomationDriverError | null = null;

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
          return yield* new ComputerAutomationDriverError({
            code: "execution_failed",
            detail: `Remote cua-driver archive (${totalBytes} bytes) exceeds maximum allowed size.`,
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
                  new ComputerAutomationDriverError({
                    code: "execution_failed",
                    detail: "Remote cua-driver archive exceeded maximum allowed size.",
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
      if (isDriverError(cause)) {
        return yield* cause;
      }
      lastDownloadError = new ComputerAutomationDriverError({
        code: "download_failed",
        detail: `Failed to download cua-driver archive from '${input.remote.archiveUrl}'.`,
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
          new ComputerAutomationDriverError({
            code: "download_failed",
            detail: `Failed to download cua-driver archive from '${input.remote.archiveUrl}'.`,
          })
      );
    }

    const archiveToExtract = downloadedArchivePath;
    const verifiedSha256 = computedSha256;
    return yield* Effect.ensuring(
      Effect.gen(function* () {
        if (verifiedSha256 !== expectedSha256) {
          return yield* new ComputerAutomationDriverError({
            code: "execution_failed",
            detail: `Downloaded cua-driver SHA-256 mismatch: expected ${expectedSha256}, got ${verifiedSha256}.`,
          });
        }

        yield* setDownloadProgress({
          stage: "extracting",
          downloadedBytes: downloadedBytesTotal,
          totalBytes: totalBytesExpected,
        });

        const bundleKey = verifiedSha256.slice(0, 16);
        const stagingDir = path.join(bundlesDir, `.staging-${bundleKey.slice(0, 8)}-${nowMs}`);
        const targetDir = path.join(bundlesDir, bundleKey);
        const binaryName = computerDriverBinaryName(platform);

        yield* fileSystem.makeDirectory(stagingDir, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new ComputerAutomationDriverError({
                code: "execution_failed",
                detail: "Could not create staging directory for cua-driver.",
                cause,
              }),
          ),
        );

        const finalBinaryPath = yield* Effect.ensuring(
          Effect.gen(function* () {
            const tarCommand = yield* resolveTarCommand();
            const proc = yield* runBoundedProcess({
              command: tarCommand,
              args: ["-xzf", archiveToExtract, "-C", stagingDir],
              platform,
              comspec: env.ComSpec ?? env.COMSPEC,
              timeout: PREPARE_TIMEOUT,
              label: "tar -xzf cua-driver",
            }).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(Path.Path, path),
              Effect.mapError(
                (cause) =>
                  new ComputerAutomationDriverError({
                    code: "execution_failed",
                    detail: "Failed to run tar while extracting cua-driver.",
                    cause,
                  }),
              ),
            );
            if (proc.exitCode !== 0) {
              const detail = (proc.stderr || proc.stdout).trim();
              return yield* new ComputerAutomationDriverError({
                code: "execution_failed",
                detail: `Failed to extract cua-driver archive: ${detail || `exit code ${proc.exitCode}`}`,
              });
            }

            const extractedBinary = yield* findExtractedBinary(stagingDir, binaryName);
            if (extractedBinary === null) {
              return yield* new ComputerAutomationDriverError({
                code: "execution_failed",
                detail: `Downloaded cua-driver archive did not contain '${binaryName}'.`,
              });
            }

            const binaryBytes = yield* fileSystem.readFile(extractedBinary).pipe(
              Effect.mapError(
                (cause) =>
                  new ComputerAutomationDriverError({
                    code: "execution_failed",
                    detail: `Could not read extracted '${binaryName}'.`,
                    cause,
                  }),
              ),
            );
            if (
              options.skipHeaderCheck !== true &&
              !isValidNativeExecutableHeader(platform, binaryBytes)
            ) {
              return yield* new ComputerAutomationDriverError({
                code: "execution_failed",
                detail: `Extracted '${binaryName}' does not have a valid ${platform} native executable header.`,
              });
            }

            const cleanStageDir = path.join(bundlesDir, `.ready-${bundleKey.slice(0, 8)}-${nowMs}`);
            yield* fileSystem.makeDirectory(cleanStageDir, { recursive: true }).pipe(
              Effect.mapError(
                (cause) =>
                  new ComputerAutomationDriverError({
                    code: "execution_failed",
                    detail: "Could not prepare final cua-driver directory.",
                    cause,
                  }),
              ),
            );
            const stagedBinaryPath = path.join(cleanStageDir, binaryName);
            yield* fileSystem.writeFile(stagedBinaryPath, binaryBytes).pipe(
              Effect.mapError(
                (cause) =>
                  new ComputerAutomationDriverError({
                    code: "execution_failed",
                    detail: `Could not stage '${binaryName}'.`,
                    cause,
                  }),
              ),
            );
            if (platform !== "win32") {
              yield* fileSystem.chmod(stagedBinaryPath, 0o755).pipe(Effect.ignore);
            }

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

            yield* fileSystem.rename(cleanStageDir, targetDir).pipe(
              Effect.tapError(() =>
                fileSystem
                  .remove(cleanStageDir, { recursive: true, force: true })
                  .pipe(Effect.ignore),
              ),
              Effect.mapError(
                (cause) =>
                  new ComputerAutomationDriverError({
                    code: "execution_failed",
                    detail: "Could not finalize extracted cua-driver directory.",
                    cause,
                  }),
              ),
            );

            return path.join(targetDir, binaryName);
          }),
          fileSystem.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore),
        );

        const nowIso = yield* Effect.map(DateTime.now, DateTime.formatIso);
        const manifest: StoredCuaDriverManifest = {
          version: 1,
          releaseVersion: input.remote.version,
          archiveSha256: verifiedSha256,
          binaryRelPath: `bundles/${bundleKey}/${binaryName}`,
          updatedAt: nowIso,
        };
        yield* writeAtomic(manifestPath, encodeStoredManifest(manifest)).pipe(
          Effect.mapError(
            (cause) =>
              new ComputerAutomationDriverError({
                code: "execution_failed",
                detail: "Could not persist cua-driver manifest.",
                cause,
              }),
          ),
        );
        yield* pruneStaleBundleDirs(bundleKey);
        return finalBinaryPath;
      }),
      fileSystem.remove(archiveToExtract, { force: true }).pipe(Effect.ignore),
    );
  });

  const defaultProbeDriver = Effect.fn("ComputerRuntimeService.probeDriver")(function* (
    binaryPath: string,
    targetPlatform: ComputerRuntimePlatform,
  ): Effect.fn.Return<ComputerDriverProbeResult> {
    const runProbe = (args: ReadonlyArray<string>, label: string) =>
      runBoundedProcess({
        command: binaryPath,
        args,
        platform: targetPlatform,
        comspec: env.ComSpec ?? env.COMSPEC,
        timeout: PROBE_TIMEOUT,
        maxOutputBytes: 256 * 1024,
        label,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Path.Path, path),
      );

    const versionResult = yield* runProbe(["--version"], "cua-driver --version").pipe(
      Effect.option,
    );
    const version =
      versionResult._tag === "Some" && versionResult.value.exitCode === 0
        ? versionResult.value.stdout.trim().split(/\r?\n/u)[0]?.trim() || null
        : null;

    const jsonDoctor = yield* runProbe(["doctor", "--json"], "cua-driver doctor --json").pipe(
      Effect.option,
    );
    if (jsonDoctor._tag === "Some") {
      const parsedJson = parseDoctorJson(jsonDoctor.value.stdout);
      if (parsedJson !== undefined || jsonDoctor.value.exitCode === 0) {
        return {
          version,
          doctorExitCode: jsonDoctor.value.exitCode,
          doctorStdout: jsonDoctor.value.stdout,
          doctorStderr: jsonDoctor.value.stderr,
          ...(parsedJson ? { doctorJson: parsedJson } : {}),
        };
      }
    }

    const plainDoctor = yield* runProbe(["doctor"], "cua-driver doctor").pipe(Effect.option);
    if (plainDoctor._tag === "Some") {
      const parsedJson = parseDoctorJson(plainDoctor.value.stdout);
      return {
        version,
        doctorExitCode: plainDoctor.value.exitCode,
        doctorStdout: plainDoctor.value.stdout,
        doctorStderr: plainDoctor.value.stderr,
        ...(parsedJson ? { doctorJson: parsedJson } : {}),
      };
    }

    return {
      version,
      doctorExitCode: null,
      doctorStdout: "",
      doctorStderr: "Failed to execute cua-driver doctor.",
    };
  });

  const probeDriver = options.probeDriver ?? defaultProbeDriver;

  const getStatus = Effect.fn("ComputerRuntimeService.getStatus")(function* (input?: {
    readonly refresh?: boolean | undefined;
  }) {
    const [nowMs, provisioning, downloadProgress] = yield* Effect.all(
      [Clock.currentTimeMillis, Ref.get(provisioningRef), Ref.get(downloadProgressRef)],
      { concurrency: "unbounded" },
    );
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
    );
    const preferredDeliveryMode = settings.computerUse.deliveryMode;

    if (input?.refresh !== true && !provisioning) {
      const cached = yield* Ref.get(cacheRef);
      if (
        cached !== null &&
        cached.expiresAtMs > nowMs &&
        !cached.status.provisioning &&
        (cached.status.effectiveDeliveryMode === preferredDeliveryMode ||
          cached.status.degradedReason !== null)
      ) {
        return cached.status;
      }
    }

    const binary = yield* resolveBinary;
    const remoteAvailable = resolveRemoteArchive() !== null;
    const probe = binary.path !== null ? yield* probeDriver(binary.path, platform) : null;
    const checkedAt = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs)));
    const status = evaluatePlatformStatus({
      platform,
      preferredDeliveryMode,
      env,
      serverMode: serverConfig.mode,
      binary,
      remoteAvailable,
      provisioning,
      downloadProgress,
      probe,
      checkedAt,
    });
    if (!provisioning) {
      yield* Ref.set(cacheRef, {
        status,
        expiresAtMs: nowMs + STATUS_CACHE_TTL_MS,
      });
    }
    return status;
  });

  const prepare: ComputerRuntimeService["Service"]["prepare"] = Effect.fn(
    "ComputerRuntimeService.prepare",
  )(function* (input) {
    return yield* prepareSemaphore.withPermits(1)(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Ref.set(provisioningRef, true);
          yield* setDownloadProgress(null);

          const force = input?.force === true;
          if (!force) {
            const existing = yield* resolveBinary;
            if (
              existing.path !== null &&
              (existing.source === "override" ||
                existing.source === "bundled" ||
                existing.source === "path")
            ) {
              yield* setDownloadProgress(null);
              yield* Ref.set(provisioningRef, false);
              return yield* getStatus({ refresh: true });
            }
          }

          const remoteArchive = resolveRemoteArchive();
          if (remoteArchive === null) {
            return yield* new ComputerAutomationDriverError({
              code: "binary_missing",
              detail:
                "No prebuilt cua-driver download is configured for this platform. Set ANYWORK_CUA_DRIVER_PATH or install cua-driver on PATH.",
            });
          }

          yield* downloadAndProvisionFromRemote({
            remote: remoteArchive,
            force,
          });
          yield* Ref.set(cacheRef, null);
          yield* setDownloadProgress(null);
          yield* Ref.set(provisioningRef, false);
          return yield* getStatus({ refresh: true });
        }),
        Effect.all([setDownloadProgress(null), Ref.set(provisioningRef, false)], {
          concurrency: "unbounded",
        }),
      ),
    );
  });

  const ensureBinary: ComputerRuntimeService["Service"]["ensureBinary"] = Effect.gen(function* () {
    const existing = yield* resolveBinary;
    if (existing.source !== "missing" && existing.path !== null) {
      return { source: existing.source, path: existing.path };
    }
    if (resolveRemoteArchive() !== null) {
      yield* prepare({ force: false });
      const resolved = yield* resolveBinary;
      if (resolved.source !== "missing" && resolved.path !== null) {
        return { source: resolved.source, path: resolved.path };
      }
    }
    return yield* new ComputerAutomationDriverError({
      code: "binary_missing",
      detail:
        "Bundled cua-driver binary was not found. Download it from Settings -> Computer Use or install cua-driver on PATH.",
    });
  }).pipe(Effect.withSpan("ComputerRuntimeService.ensureBinary"));

  return ComputerRuntimeService.of({
    resolveBinary,
    ensureBinary,
    prepare,
    getStatus,
  });
});

export const layer = Layer.effect(ComputerRuntimeService, make());

export const layerWithOptions = (options: ComputerRuntimeServiceOptions) =>
  Layer.effect(ComputerRuntimeService, make(options));
