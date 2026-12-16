import {
  ANYWORK_CUA_DRIVER_PATH_ENV,
  COMPUTER_DRIVER_BINARY_NAME_UNIX,
  COMPUTER_DRIVER_BINARY_NAME_WIN,
  type ComputerDeliveryMode,
  type ComputerDriverBinarySource,
  type ComputerLinuxDisplayServer,
  type ComputerMacTccOwnerHint,
  type ComputerRuntimePlatform,
  type ComputerRuntimeStatus,
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { runBoundedProcess } from "../office/boundedProcess.ts";
import * as ServerSettings from "../serverSettings.ts";

const PROBE_TIMEOUT = Duration.seconds(8);
const STATUS_CACHE_TTL_MS = 15_000;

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
  readonly resourcesPath?: string | undefined;
  readonly execPath?: string | undefined;
  readonly probeDriver?: (
    binaryPath: string,
    platform: ComputerRuntimePlatform,
  ) => Effect.Effect<ComputerDriverProbeResult>;
}

export class ComputerRuntimeService extends Context.Service<
  ComputerRuntimeService,
  {
    readonly resolveBinary: Effect.Effect<ResolvedComputerDriverBinary>;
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
  readonly probe: ComputerDriverProbeResult | null;
  readonly checkedAt: IsoDateTime;
}): ComputerRuntimeStatus {
  const { platform, preferredDeliveryMode, env, serverMode, binary, probe, checkedAt } = input;
  const linuxDisplayServer = platform === "linux" ? parseLinuxDisplayServer(env) : undefined;
  const macTccOwnerHint =
    platform === "darwin" ? resolveMacTccOwnerHint(serverMode, env) : undefined;

  if (binary.source === "missing" || binary.path === null) {
    return {
      available: false,
      platform,
      binarySource: "missing",
      binaryPath: null,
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
      degradedReason:
        "Bundled cua-driver binary was not found. Use the AnyWork desktop app or install cua-driver on PATH.",
      diagnostics: [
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
  const hostEnv = yield* HostProcess.Environment;

  const platform = options.platform ?? toRuntimePlatform(hostPlatform);
  const env = options.env ?? hostEnv;
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath;
  const execPath = options.execPath ?? process.execPath;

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

    const pathBinary = yield* resolveFromPathEnv(binaryName);
    if (pathBinary) {
      return { source: "path" as const, path: pathBinary };
    }

    return { source: "missing" as const, path: null };
  }).pipe(Effect.withSpan("ComputerRuntimeService.resolveBinary"));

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
    const nowMs = yield* Clock.currentTimeMillis;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
    );
    const preferredDeliveryMode = settings.computerUse.deliveryMode;

    if (input?.refresh !== true) {
      const cached = yield* Ref.get(cacheRef);
      if (
        cached !== null &&
        cached.expiresAtMs > nowMs &&
        (cached.status.effectiveDeliveryMode === preferredDeliveryMode ||
          cached.status.degradedReason !== null)
      ) {
        return cached.status;
      }
    }

    const binary = yield* resolveBinary;
    const probe = binary.path !== null ? yield* probeDriver(binary.path, platform) : null;
    const checkedAt = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs)));
    const status = evaluatePlatformStatus({
      platform,
      preferredDeliveryMode,
      env,
      serverMode: serverConfig.mode,
      binary,
      probe,
      checkedAt,
    });
    yield* Ref.set(cacheRef, {
      status,
      expiresAtMs: nowMs + STATUS_CACHE_TTL_MS,
    });
    return status;
  });

  return ComputerRuntimeService.of({
    resolveBinary,
    getStatus,
  });
});

export const layer = Layer.effect(ComputerRuntimeService, make());

export const layerWithOptions = (options: ComputerRuntimeServiceOptions) =>
  Layer.effect(ComputerRuntimeService, make(options));
