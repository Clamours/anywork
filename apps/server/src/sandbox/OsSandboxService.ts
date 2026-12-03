// @effect-diagnostics-next-line nodeBuiltinImport:off -- Per-invocation ephemeral policy file id.
import * as NodeCrypto from "node:crypto";
import {
  OfficeRuntimeError,
  type OfficeRuntimePlatform,
  type OfficeRuntimeSandboxBackend,
  type OfficeRuntimeSandboxPolicyMode,
  type OfficeRuntimeSandboxStatus,
  type OfficeRuntimeWindowsSandboxMode,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { runBoundedProcess } from "../office/boundedProcess.ts";
import {
  type DeniedReadEntry,
  type SandboxExecutionPolicy,
  buildBubblewrapArgs,
  buildCodexCliWindowsSandboxArgs,
  buildSeatbeltProfile,
  buildSrtSettings,
  buildWindowsReadOnlyAclGrantArgs,
  buildWindowsSandboxHelperPolicy,
  defaultDeniedReadPaths,
  sandboxInstallHintForPlatform,
} from "./sandboxPolicies.ts";

export const ANYWORK_OFFICE_SANDBOX_MODE_ENV = "ANYWORK_OFFICE_SANDBOX_MODE";
export const ANYWORK_SANDBOX_SRT_PATH_ENV = "ANYWORK_SANDBOX_SRT_PATH";
export const ANYWORK_BWRAP_PATH_ENV = "ANYWORK_BWRAP_PATH";
export const ANYWORK_WINDOWS_SANDBOX_HELPER_ENV = "ANYWORK_WINDOWS_SANDBOX_HELPER";
export const ANYWORK_WINDOWS_SANDBOX_MODE_ENV = "ANYWORK_WINDOWS_SANDBOX_MODE";
export const ANYWORK_CODEX_PATH_ENV = "ANYWORK_CODEX_PATH";

const SANDBOX_PROBE_TIMEOUT = Duration.seconds(5);
const SANDBOX_SETUP_TIMEOUT = Duration.seconds(60);

const WINDOWS_SANDBOX_PRINCIPALS = ["CodexSandboxUsers", "CodexSandboxOffline"] as const;
const encodePrettyJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

function normalizePlatform(raw: NodeJS.Platform): OfficeRuntimePlatform {
  if (raw === "darwin" || raw === "win32" || raw === "linux") return raw;
  return "other";
}

function parsePolicyMode(raw: string | undefined): OfficeRuntimeSandboxPolicyMode {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "required" || normalized === "off" || normalized === "auto") {
    return normalized;
  }
  return "auto";
}

function parseWindowsMode(raw: string | undefined): OfficeRuntimeWindowsSandboxMode {
  return raw?.trim().toLowerCase() === "unelevated" ? "unelevated" : "elevated";
}

export function candidateSrtExecutablePaths(input: {
  readonly platform: OfficeRuntimePlatform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const binName = input.platform === "win32" ? "srt.cmd" : "srt";
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  add(input.env[ANYWORK_SANDBOX_SRT_PATH_ENV]);
  const rawPath = input.env.PATH ?? input.env.Path ?? "";
  const sep = input.platform === "win32" ? ";" : ":";
  for (const segment of rawPath.split(sep)) {
    const trimmed = segment.trim().replace(/^"(.*)"$/, "$1");
    if (trimmed) add(input.path.join(trimmed, binName));
  }
  if (input.platform !== "win32") {
    add("/opt/homebrew/bin/srt");
    add("/usr/local/bin/srt");
  }
  return candidates;
}

export function candidateBubblewrapPaths(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  add(input.env[ANYWORK_BWRAP_PATH_ENV]);
  add("/usr/bin/bwrap");
  add("/usr/local/bin/bwrap");
  for (const segment of (input.env.PATH ?? "").split(":")) {
    const trimmed = segment.trim();
    if (trimmed) add(input.path.join(trimmed, "bwrap"));
  }
  return candidates;
}

export function candidateWindowsSandboxHelperPaths(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly sandboxRuntimeDir: string;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  add(input.env[ANYWORK_WINDOWS_SANDBOX_HELPER_ENV]);
  add(input.path.join(input.sandboxRuntimeDir, "anywork-windows-sandbox.exe"));
  return candidates;
}

export function candidateWindowsCodexCliPaths(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly hostHome: string;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  add(input.env[ANYWORK_CODEX_PATH_ENV]);
  const rawPath = input.env.PATH ?? input.env.Path ?? "";
  for (const segment of rawPath.split(";")) {
    const trimmed = segment.trim().replace(/^"(.*)"$/, "$1");
    if (trimmed) {
      add(input.path.join(trimmed, "codex.exe"));
      add(input.path.join(trimmed, "codex.cmd"));
    }
  }
  const appData = input.env.APPDATA?.trim();
  const localAppData = input.env.LOCALAPPDATA?.trim();
  const userProfile = input.env.USERPROFILE?.trim() || input.hostHome;
  if (appData) add(input.path.join(appData, "npm", "codex.cmd"));
  if (localAppData) {
    add(input.path.join(localAppData, "Programs", "OpenAI", "Codex", "codex.exe"));
  }
  add(input.path.join(userProfile, ".local", "bin", "codex.exe"));
  return candidates;
}

interface ProbeOutcome {
  readonly available: boolean;
  readonly backend: OfficeRuntimeSandboxBackend;
  readonly executablePath: string | null;
  readonly windowsMode: OfficeRuntimeWindowsSandboxMode | null;
  readonly unavailableReason: string | null;
}

export interface OsSandboxOptions {
  readonly policyMode?: OfficeRuntimeSandboxPolicyMode;
  readonly windowsMode?: OfficeRuntimeWindowsSandboxMode;
  readonly seatbeltPath?: string;
  readonly srtCandidates?: ReadonlyArray<string>;
  readonly bwrapCandidates?: ReadonlyArray<string>;
  readonly windowsHelperCandidates?: ReadonlyArray<string>;
  readonly windowsCodexCandidates?: ReadonlyArray<string>;
  /** Override functional probe in deterministic unit tests. */
  readonly probeOverride?: ProbeOutcome;
}

export interface RunSandboxedInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeout: Duration.Input;
  readonly writableRoots: ReadonlyArray<string>;
  readonly readOnlyRoots: ReadonlyArray<string>;
  readonly readOnlyInputPaths?: ReadonlyArray<string>;
  readonly deniedReadPaths?: ReadonlyArray<string>;
  readonly allowNetwork?: boolean;
}

export interface RunSandboxedResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly sandboxBackend: OfficeRuntimeSandboxBackend;
}

export class OsSandboxService extends Context.Service<
  OsSandboxService,
  {
    readonly getStatus: (input?: {
      readonly readOnlyRoots?: ReadonlyArray<string>;
      readonly refresh?: boolean;
    }) => Effect.Effect<OfficeRuntimeSandboxStatus>;
    readonly setup: (input?: {
      readonly readOnlyRoots?: ReadonlyArray<string>;
      readonly windowsMode?: OfficeRuntimeWindowsSandboxMode;
    }) => Effect.Effect<OfficeRuntimeSandboxStatus, OfficeRuntimeError>;
    readonly runSandboxed: (
      input: RunSandboxedInput,
    ) => Effect.Effect<RunSandboxedResult, OfficeRuntimeError>;
  }
>()("t3/sandbox/OsSandboxService") {}

const make = Effect.fn("OsSandboxService.make")(function* (options: OsSandboxOptions = {}) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rawPlatform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const platform = normalizePlatform(rawPlatform);
  const policyMode =
    options.policyMode ?? parsePolicyMode(hostEnv[ANYWORK_OFFICE_SANDBOX_MODE_ENV]);
  const configuredWindowsModeRef = yield* Ref.make<OfficeRuntimeWindowsSandboxMode>(
    options.windowsMode ?? parseWindowsMode(hostEnv[ANYWORK_WINDOWS_SANDBOX_MODE_ENV]),
  );
  const sandboxRuntimeDir = path.join(serverConfig.baseDir, "runtimes", "sandbox");
  const policyScratchDir = path.join(sandboxRuntimeDir, "policies");

  const cachedProbeRef = yield* Ref.make<ProbeOutcome | undefined>(options.probeOverride);
  const probeSemaphore = yield* Semaphore.make(1);

  const defaultDeniedReads = defaultDeniedReadPaths({
    hostHome,
    stateDir: serverConfig.stateDir,
    dbPath: serverConfig.dbPath,
    path,
  });

  const writeAtomic = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, rawPlatform),
    );

  const execRaw = (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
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

  const findFirstExistingFile = Effect.fn("OsSandboxService.findFirstExistingFile")(function* (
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

  const runProbe = Effect.fn("OsSandboxService.runProbe")(
    function* (): Effect.fn.Return<ProbeOutcome> {
      if (options.probeOverride !== undefined) {
        return options.probeOverride;
      }

      if (platform === "darwin") {
        // Optional Anthropic srt CLI when explicitly configured via env or PATH.
        const srtPath = yield* findFirstExistingFile(
          options.srtCandidates ?? candidateSrtExecutablePaths({ platform, env: hostEnv, path }),
        );
        if (srtPath && hostEnv[ANYWORK_SANDBOX_SRT_PATH_ENV]?.trim()) {
          const check = yield* execRaw({
            command: srtPath,
            args: ["--version"],
            timeout: SANDBOX_PROBE_TIMEOUT,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (check && check.exitCode === 0) {
            return {
              available: true,
              backend: "srt",
              executablePath: srtPath,
              windowsMode: null,
              unavailableReason: null,
            };
          }
        }

        const seatbeltPath = options.seatbeltPath ?? "/usr/bin/sandbox-exec";
        const seatbeltExists = yield* fileSystem.stat(seatbeltPath).pipe(
          Effect.map((s) => s.type === "File"),
          Effect.orElseSucceed(() => false),
        );
        if (seatbeltExists) {
          const check = yield* execRaw({
            command: seatbeltPath,
            args: ["-p", "(version 1)(allow default)", "/usr/bin/true"],
            timeout: SANDBOX_PROBE_TIMEOUT,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (check && check.exitCode === 0) {
            return {
              available: true,
              backend: "seatbelt",
              executablePath: seatbeltPath,
              windowsMode: null,
              unavailableReason: null,
            };
          }
          const detail = (check?.stderr || check?.stdout || "").trim();
          return {
            available: false,
            backend: "none",
            executablePath: seatbeltPath,
            windowsMode: null,
            unavailableReason: detail.includes("Operation not permitted")
              ? "Nested sandbox environment blocked macOS sandbox-exec (Operation not permitted)."
              : detail || "macOS sandbox-exec failed its self-check.",
          };
        }
        return {
          available: false,
          backend: "none",
          executablePath: null,
          windowsMode: null,
          unavailableReason: "macOS /usr/bin/sandbox-exec was not found.",
        };
      }

      if (platform === "linux") {
        const bwrapPath = yield* findFirstExistingFile(
          options.bwrapCandidates ?? candidateBubblewrapPaths({ env: hostEnv, path }),
        );
        if (bwrapPath) {
          const check = yield* execRaw({
            command: bwrapPath,
            args: ["--ro-bind", "/", "/", "--", "/bin/true"],
            timeout: SANDBOX_PROBE_TIMEOUT,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (check && check.exitCode === 0) {
            return {
              available: true,
              backend: "bubblewrap",
              executablePath: bwrapPath,
              windowsMode: null,
              unavailableReason: null,
            };
          }
          const detail = (check?.stderr || check?.stdout || "").trim();
          return {
            available: false,
            backend: "none",
            executablePath: bwrapPath,
            windowsMode: null,
            unavailableReason:
              detail || "bubblewrap (bwrap) failed user-namespace sandbox self-check.",
          };
        }

        const srtPath = yield* findFirstExistingFile(
          options.srtCandidates ?? candidateSrtExecutablePaths({ platform, env: hostEnv, path }),
        );
        if (srtPath) {
          const check = yield* execRaw({
            command: srtPath,
            args: ["--version"],
            timeout: SANDBOX_PROBE_TIMEOUT,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (check && check.exitCode === 0) {
            return {
              available: true,
              backend: "srt",
              executablePath: srtPath,
              windowsMode: null,
              unavailableReason: null,
            };
          }
        }

        return {
          available: false,
          backend: "none",
          executablePath: null,
          windowsMode: null,
          unavailableReason:
            "Neither bubblewrap (bwrap) nor @anthropic-ai/sandbox-runtime (srt) was found.",
        };
      }

      if (platform === "win32") {
        const windowsMode = yield* Ref.get(configuredWindowsModeRef);
        const helperPath = yield* findFirstExistingFile(
          options.windowsHelperCandidates ??
            candidateWindowsSandboxHelperPaths({ env: hostEnv, sandboxRuntimeDir, path }),
        );
        if (helperPath) {
          const check = yield* execRaw({
            command: helperPath,
            args: ["probe"],
            timeout: SANDBOX_PROBE_TIMEOUT,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (check && check.exitCode === 0) {
            return {
              available: true,
              backend: "codex-windows-sandbox",
              executablePath: helperPath,
              windowsMode,
              unavailableReason: null,
            };
          }
        }

        const codexPath = yield* findFirstExistingFile(
          options.windowsCodexCandidates ??
            candidateWindowsCodexCliPaths({ env: hostEnv, hostHome, path }),
        );
        if (codexPath) {
          const check = yield* execRaw({
            command: codexPath,
            args: ["--version"],
            timeout: SANDBOX_PROBE_TIMEOUT,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (check && check.exitCode === 0) {
            return {
              available: true,
              backend: "codex-cli",
              executablePath: codexPath,
              windowsMode,
              unavailableReason: null,
            };
          }
        }

        return {
          available: false,
          backend: "none",
          executablePath: null,
          windowsMode,
          unavailableReason:
            "Windows sandbox backend not found. Install OpenAI Codex CLI or the codex-windows-sandbox helper.",
        };
      }

      return {
        available: false,
        backend: "none",
        executablePath: null,
        windowsMode: null,
        unavailableReason: `Unsupported platform '${rawPlatform}' for native OS sandboxing.`,
      };
    },
  );

  const getProbe = Effect.fn("OsSandboxService.getProbe")(function* (refresh = false) {
    return yield* probeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        if (!refresh) {
          const cached = yield* Ref.get(cachedProbeRef);
          if (cached !== undefined) return cached;
        }
        const fresh = yield* runProbe();
        yield* Ref.set(cachedProbeRef, fresh);
        return fresh;
      }),
    );
  });

  const formatStatus = (
    probe: ProbeOutcome,
    readOnlyRoots: ReadonlyArray<string>,
  ): OfficeRuntimeSandboxStatus => {
    const enforcing = policyMode !== "off" && probe.available;
    return {
      available: probe.available,
      backend: policyMode === "off" ? "none" : probe.backend,
      policyMode,
      enforcing,
      executablePath: probe.executablePath,
      windowsMode: probe.windowsMode,
      readOnlyRoots: [...readOnlyRoots],
      deniedReadPaths: [...defaultDeniedReads],
      unavailableReason:
        policyMode === "off"
          ? `Disabled via ${ANYWORK_OFFICE_SANDBOX_MODE_ENV}=off.`
          : probe.unavailableReason,
      installHint: probe.available ? null : sandboxInstallHintForPlatform(platform),
    };
  };

  const getStatus: OsSandboxService["Service"]["getStatus"] = Effect.fn(
    "OsSandboxService.getStatus",
  )(function* (input) {
    const probe = yield* getProbe(input?.refresh === true);
    return formatStatus(probe, input?.readOnlyRoots ?? []);
  });

  const setup: OsSandboxService["Service"]["setup"] = Effect.fn("OsSandboxService.setup")(
    function* (input) {
      const readOnlyRoots = input?.readOnlyRoots ?? [];
      if (input?.windowsMode !== undefined) {
        yield* Ref.set(configuredWindowsModeRef, input.windowsMode);
      }

      const probe = yield* getProbe(true);

      if (platform === "win32") {
        const windowsMode = yield* Ref.get(configuredWindowsModeRef);
        if (probe.backend === "codex-windows-sandbox" && probe.executablePath) {
          const setupArgs = [
            "setup",
            "--mode",
            windowsMode,
            ...readOnlyRoots.flatMap((root) => ["--read-only-root", root]),
          ];
          const res = yield* execRaw({
            command: probe.executablePath,
            args: setupArgs,
            timeout: SANDBOX_SETUP_TIMEOUT,
          });
          if (res.exitCode !== 0) {
            const detail = (res.stderr || res.stdout).trim();
            return yield* new OfficeRuntimeError({
              code: "execution_failed",
              message: `Windows sandbox setup failed: ${detail || `exit code ${res.exitCode}`}`,
            });
          }
        } else {
          // Grant read-only+execute (RX) ACLs for Codex Windows sandbox principals on managed runtimes.
          let attemptedRoots = 0;
          let grantedCount = 0;
          const failures: Array<string> = [];

          for (const root of readOnlyRoots) {
            const exists = yield* fileSystem.exists(root).pipe(Effect.orElseSucceed(() => false));
            if (!exists) continue;
            attemptedRoots += 1;
            for (const principal of WINDOWS_SANDBOX_PRINCIPALS) {
              const grantOutcome = yield* execRaw({
                command: "icacls",
                args: buildWindowsReadOnlyAclGrantArgs({ directory: root, principal }),
                timeout: SANDBOX_SETUP_TIMEOUT,
              }).pipe(
                Effect.map((res) =>
                  res.exitCode === 0
                    ? ({ ok: true } as const)
                    : ({
                        ok: false,
                        detail:
                          (res.stderr || res.stdout).trim() ||
                          `icacls exited with code ${res.exitCode}`,
                      } as const),
                ),
                Effect.catch((err) => Effect.succeed({ ok: false, detail: err.message } as const)),
              );
              if (grantOutcome.ok) {
                grantedCount += 1;
              } else {
                failures.push(`${principal} on ${root}: ${grantOutcome.detail}`);
              }
            }
          }

          if (attemptedRoots > 0 && grantedCount === 0) {
            return yield* new OfficeRuntimeError({
              code: "execution_failed",
              message: `Could not apply read-only Windows sandbox ACLs (${failures[0] ?? "icacls failed"}). Run AnyWork as Administrator or initialize the Codex Windows sandbox first.`,
              installHint: sandboxInstallHintForPlatform(platform),
            });
          }
        }
      }

      const updatedProbe = yield* getProbe(true);
      return formatStatus(updatedProbe, readOnlyRoots);
    },
  );

  const collectExistingDeniedReads = Effect.fn("OsSandboxService.collectExistingDeniedReads")(
    function* (paths: ReadonlyArray<string>): Effect.fn.Return<ReadonlyArray<DeniedReadEntry>> {
      const out: Array<DeniedReadEntry> = [];
      for (const candidate of paths) {
        const stat = yield* fileSystem.stat(candidate).pipe(Effect.orElseSucceed(() => undefined));
        if (!stat) continue;
        out.push({
          path: candidate,
          kind: stat.type === "Directory" ? "directory" : "file",
        });
      }
      return out;
    },
  );

  const collectExistingDirectories = Effect.fn("OsSandboxService.collectExistingDirectories")(
    function* (paths: ReadonlyArray<string>): Effect.fn.Return<ReadonlyArray<string>> {
      const out: Array<string> = [];
      for (const candidate of paths) {
        const stat = yield* fileSystem.stat(candidate).pipe(Effect.orElseSucceed(() => undefined));
        if (stat?.type === "Directory") {
          out.push(candidate);
        }
      }
      return out;
    },
  );

  const collectExistingPaths = Effect.fn("OsSandboxService.collectExistingPaths")(function* (
    paths: ReadonlyArray<string>,
  ): Effect.fn.Return<ReadonlyArray<string>> {
    const out: Array<string> = [];
    for (const candidate of paths) {
      const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (exists) {
        out.push(candidate);
      }
    }
    return out;
  });

  const runSandboxed: OsSandboxService["Service"]["runSandboxed"] = Effect.fn(
    "OsSandboxService.runSandboxed",
  )(function* (input) {
    if (policyMode === "off") {
      const res = yield* execRaw({
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        ...(input.env !== undefined ? { env: input.env } : {}),
        timeout: input.timeout,
      });
      return { ...res, sandboxBackend: "none" as const };
    }

    const probe = yield* getProbe(false);
    if (!probe.available || !probe.executablePath || probe.backend === "none") {
      if (policyMode === "required") {
        return yield* new OfficeRuntimeError({
          code: "sandbox_unavailable",
          message:
            probe.unavailableReason ??
            "OS sandbox is required but no supported sandbox backend is available.",
          installHint: sandboxInstallHintForPlatform(platform),
        });
      }
      const res = yield* execRaw({
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        ...(input.env !== undefined ? { env: input.env } : {}),
        timeout: input.timeout,
      });
      return { ...res, sandboxBackend: "none" as const };
    }

    const windowsMode = yield* Ref.get(configuredWindowsModeRef);
    const policy: SandboxExecutionPolicy = {
      cwd: input.cwd,
      writableRoots: input.writableRoots,
      readOnlyRoots: input.readOnlyRoots,
      ...(input.readOnlyInputPaths !== undefined
        ? { readOnlyInputPaths: input.readOnlyInputPaths }
        : {}),
      deniedReadPaths: [...defaultDeniedReads, ...(input.deniedReadPaths ?? [])],
      allowNetwork: input.allowNetwork === true,
      windowsMode,
    };

    const runId = NodeCrypto.randomUUID().slice(0, 12);

    if (probe.backend === "seatbelt") {
      yield* fileSystem.makeDirectory(policyScratchDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not create Seatbelt policy scratch directory.",
              cause,
            }),
        ),
      );
      const expandCanonicalPaths = (paths: ReadonlyArray<string>) =>
        Effect.forEach(paths, (entry) =>
          fileSystem.realPath(entry).pipe(
            Effect.map((real) => (real === entry ? [entry] : [entry, real])),
            Effect.orElseSucceed(() => [entry]),
          ),
        ).pipe(Effect.map((groups) => [...new Set(groups.flat())]));
      const [seatbeltWritableRoots, seatbeltReadOnlyRoots, seatbeltDeniedReadPaths] =
        yield* Effect.all([
          expandCanonicalPaths(policy.writableRoots),
          expandCanonicalPaths(policy.readOnlyRoots),
          expandCanonicalPaths(policy.deniedReadPaths),
        ]);
      const seatbeltPolicy: SandboxExecutionPolicy = {
        ...policy,
        writableRoots: seatbeltWritableRoots,
        readOnlyRoots: seatbeltReadOnlyRoots,
        deniedReadPaths: seatbeltDeniedReadPaths,
      };
      const profilePath = path.join(policyScratchDir, `seatbelt-${runId}.sb`);
      yield* writeAtomic(profilePath, buildSeatbeltProfile(seatbeltPolicy)).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not write ephemeral Seatbelt policy.",
              cause,
            }),
        ),
      );
      const res = yield* Effect.ensuring(
        execRaw({
          command: probe.executablePath,
          args: ["-f", profilePath, "--", input.command, ...input.args],
          cwd: input.cwd,
          ...(input.env !== undefined ? { env: input.env } : {}),
          timeout: input.timeout,
        }),
        fileSystem.remove(profilePath, { force: true }).pipe(Effect.ignore),
      );
      return { ...res, sandboxBackend: "seatbelt" as const };
    }

    if (probe.backend === "bubblewrap") {
      const [
        existingDeniedReads,
        existingReadOnlyInputPaths,
        existingWritableRoots,
        existingReadOnlyRoots,
      ] = yield* Effect.all(
        [
          collectExistingDeniedReads(policy.deniedReadPaths),
          collectExistingPaths(policy.readOnlyInputPaths ?? []),
          collectExistingDirectories(policy.writableRoots),
          collectExistingDirectories(policy.readOnlyRoots),
        ],
        { concurrency: "unbounded" },
      );
      const bwrapArgs = buildBubblewrapArgs({
        policy,
        existingDeniedReads,
        existingReadOnlyInputPaths,
        existingWritableRoots,
        existingReadOnlyRoots,
        command: input.command,
        args: input.args,
      });
      const res = yield* execRaw({
        command: probe.executablePath,
        args: bwrapArgs,
        cwd: input.cwd,
        ...(input.env !== undefined ? { env: input.env } : {}),
        timeout: input.timeout,
      });
      return { ...res, sandboxBackend: "bubblewrap" as const };
    }

    if (probe.backend === "srt") {
      yield* fileSystem.makeDirectory(policyScratchDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not create srt policy scratch directory.",
              cause,
            }),
        ),
      );
      const settingsPath = path.join(policyScratchDir, `srt-${runId}.json`);
      yield* encodePrettyJson(buildSrtSettings(policy)).pipe(
        Effect.flatMap((json) => writeAtomic(settingsPath, json)),
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not write ephemeral srt settings.",
              cause,
            }),
        ),
      );
      const res = yield* Effect.ensuring(
        execRaw({
          command: probe.executablePath,
          args: ["--settings", settingsPath, "--", input.command, ...input.args],
          cwd: input.cwd,
          ...(input.env !== undefined ? { env: input.env } : {}),
          timeout: input.timeout,
        }),
        fileSystem.remove(settingsPath, { force: true }).pipe(Effect.ignore),
      );
      return { ...res, sandboxBackend: "srt" as const };
    }

    if (probe.backend === "codex-windows-sandbox") {
      yield* fileSystem.makeDirectory(policyScratchDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not create Windows sandbox policy directory.",
              cause,
            }),
        ),
      );
      const policyPath = path.join(policyScratchDir, `win-sandbox-${runId}.json`);
      yield* encodePrettyJson(buildWindowsSandboxHelperPolicy(policy)).pipe(
        Effect.flatMap((json) => writeAtomic(policyPath, json)),
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeError({
              code: "internal_error",
              message: "Could not write ephemeral Windows sandbox policy.",
              cause,
            }),
        ),
      );
      const res = yield* Effect.ensuring(
        execRaw({
          command: probe.executablePath,
          args: ["run", "--policy", policyPath, "--", input.command, ...input.args],
          cwd: input.cwd,
          ...(input.env !== undefined ? { env: input.env } : {}),
          timeout: input.timeout,
        }),
        fileSystem.remove(policyPath, { force: true }).pipe(Effect.ignore),
      );
      return { ...res, sandboxBackend: "codex-windows-sandbox" as const };
    }

    // codex-cli (`codex.exe sandbox windows`)
    const codexArgs = buildCodexCliWindowsSandboxArgs({
      policy,
      command: input.command,
      args: input.args,
    });
    const res = yield* execRaw({
      command: probe.executablePath,
      args: codexArgs,
      cwd: input.cwd,
      ...(input.env !== undefined ? { env: input.env } : {}),
      timeout: input.timeout,
    });
    return { ...res, sandboxBackend: "codex-cli" as const };
  });

  return OsSandboxService.of({
    getStatus,
    setup,
    runSandboxed,
  });
});

export const layer = Layer.effect(OsSandboxService, make());
export const layerWithOptions = (options: OsSandboxOptions) =>
  Layer.effect(OsSandboxService, make(options));
