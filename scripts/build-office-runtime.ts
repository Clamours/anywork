#!/usr/bin/env node
/** Builds a relocatable Office Python runtime archive (`office-runtime.tar.gz` + `.sha256`) for Electron bundling. */
// @effect-diagnostics nodeBuiltinImport:off -- SHA-256 digest & Mach-O header inspection.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  OFFICE_RUNTIME_ARCHIVE_NAME,
  OFFICE_RUNTIME_ARCHIVE_TOP_DIR,
  OFFICE_RUNTIME_PYTHON_INSTALL_SPECS,
  OFFICE_RUNTIME_PYTHON_VERSION,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { windowsSystemTar } from "./lib/windows-tar.ts";

export const OfficeBuildPlatform = Schema.Literals(["mac", "linux", "win"]);
export const OfficeBuildArch = Schema.Literals(["arm64", "x64"]);
export type OfficeBuildPlatform = typeof OfficeBuildPlatform.Type;
export type OfficeBuildArch = typeof OfficeBuildArch.Type;

export const OFFICE_RUNTIME_SMOKE_IMPORTS = [
  "lxml",
  "defusedxml",
  "openpyxl",
  "pandas",
  "docx",
  "pptx",
  "PIL",
  "pypdfium2",
  "fitz",
] as const;

export interface OfficeRuntimeTargetSpec {
  readonly platform: OfficeBuildPlatform;
  readonly arch: OfficeBuildArch;
  readonly pythonVersion: string;
  readonly uvPythonRequest: string;
  readonly uvPipPlatform: string;
  readonly pythonRelPath: string;
  readonly sitePackagesRelPath: string;
  readonly stdlibRelPath: string;
}

export class OfficeRuntimeBuildCommandError extends Schema.TaggedError<OfficeRuntimeBuildCommandError>()(
  "OfficeRuntimeBuildCommandError",
  {
    command: Schema.String,
    exitCode: Schema.Int,
    output: Schema.String,
  },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}${this.output ? `: ${this.output}` : "."}`;
  }
}

export class OfficeRuntimeBuildError extends Schema.TaggedError<OfficeRuntimeBuildError>()(
  "OfficeRuntimeBuildError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export function resolveOfficeRuntimeTarget(input: {
  readonly platform: OfficeBuildPlatform;
  readonly arch: OfficeBuildArch;
  readonly pythonVersion?: string;
}): OfficeRuntimeTargetSpec {
  const pythonVersion = input.pythonVersion ?? OFFICE_RUNTIME_PYTHON_VERSION;
  const { platform, arch } = input;
  if (platform === "mac") {
    const uvArch = arch === "arm64" ? "aarch64" : "x86_64";
    return {
      platform,
      arch,
      pythonVersion,
      uvPythonRequest: `cpython-${pythonVersion}-macos-${uvArch}-none`,
      uvPipPlatform: `${uvArch}-apple-darwin`,
      pythonRelPath: "bin/python3",
      sitePackagesRelPath: `lib/python${pythonVersion}/site-packages`,
      stdlibRelPath: `lib/python${pythonVersion}`,
    };
  }
  if (platform === "linux") {
    const uvArch = arch === "arm64" ? "aarch64" : "x86_64";
    return {
      platform,
      arch,
      pythonVersion,
      uvPythonRequest: `cpython-${pythonVersion}-linux-${uvArch}-gnu`,
      uvPipPlatform: `${uvArch}-unknown-linux-gnu`,
      pythonRelPath: "bin/python3",
      sitePackagesRelPath: `lib/python${pythonVersion}/site-packages`,
      stdlibRelPath: `lib/python${pythonVersion}`,
    };
  }
  const uvArch = arch === "arm64" ? "aarch64" : "x86_64";
  return {
    platform,
    arch,
    pythonVersion,
    uvPythonRequest: `cpython-${pythonVersion}-windows-${uvArch}-none`,
    uvPipPlatform: `${uvArch}-pc-windows-msvc`,
    pythonRelPath: "python.exe",
    sitePackagesRelPath: "Lib/site-packages",
    stdlibRelPath: "Lib",
  };
}

export function officeRuntimeHostMatchesTarget(input: {
  readonly hostPlatform: NodeJS.Platform;
  readonly hostArch: string;
  readonly targetPlatform: OfficeBuildPlatform;
  readonly targetArch: OfficeBuildArch;
}): boolean {
  const normalizedHostPlatform: OfficeBuildPlatform | null =
    input.hostPlatform === "darwin"
      ? "mac"
      : input.hostPlatform === "linux"
        ? "linux"
        : input.hostPlatform === "win32"
          ? "win"
          : null;
  return normalizedHostPlatform === input.targetPlatform && input.hostArch === input.targetArch;
}

// 32-bit, 64-bit, and fat Mach-O magic headers (both endiannesses).
const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

export function isMachOBuffer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 4);
  return MACHO_MAGICS.has(view.getUint32(0, false));
}

const MACOS_PYTHON_ENTITLEMENTS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
</dict>
</plist>
`;

const PRUNABLE_STDLIB_ENTRIES = [
  "test",
  "tests",
  "idlelib",
  "tkinter",
  "turtledemo",
  "turtle.py",
  "lib2to3",
  "ensurepip",
  "pydoc_data",
  "venv",
] as const;

const PRUNABLE_TOP_DIRS: Readonly<Record<OfficeBuildPlatform, ReadonlyArray<string>>> = {
  mac: ["include", "share"],
  linux: ["include", "share"],
  win: ["include", "tcl"],
};

const PRUNABLE_PACKAGE_TEST_ROOTS = ["numpy", "pandas"] as const;

const PRUNABLE_SITE_PACKAGE_HEADER_DIRS = [
  "pymupdf/include",
  "lxml/includes",
  "numpy/_core/include",
  "numpy/include",
] as const;

const POSIX_PRUNABLE_LIB_PATTERN =
  /^(pkgconfig|(tcl|tk|itcl|tdbc|thread)\d.*|lib(tcl|tk).*\.(dylib|so(\..+)?|a)|(tcl|tk)Config\.sh)$/i;
const POSIX_PRUNABLE_BIN_PATTERN =
  /^((pip|idle|pydoc|2to3)(\d+(\.\d+)?)?|python\d+(\.\d+)?-config)$/;
const WIN_PRUNABLE_DLL_PATTERN = /^(_tkinter\.pyd|(tcl|tk)\d+.*\.dll)$/i;
const WIN_PRUNABLE_SCRIPTS_PATTERN = /^pip(\d+(\.\d+)?)?(\.exe)?$/i;
const PRUNABLE_SITE_PACKAGE_PIP_PATTERN = /^(pip|pip-.*\.dist-info)$/i;

export function buildTarCreateArgs(input: {
  readonly tarVersionOutput: string;
  readonly outputPath: string;
  readonly stageParent: string;
  readonly topDir: string;
}): ReadonlyArray<string> {
  if (/bsdtar/i.test(input.tarVersionOutput)) {
    return [
      "--options",
      "gzip:compression-level=9",
      "-czf",
      input.outputPath,
      "-C",
      input.stageParent,
      input.topDir,
    ];
  }
  if (/gnu tar/i.test(input.tarVersionOutput)) {
    return ["-I", "gzip -9", "-cf", input.outputPath, "-C", input.stageParent, input.topDir];
  }
  return ["-czf", input.outputPath, "-C", input.stageParent, input.topDir];
}

function detectDefaultPlatform(hostPlatform: NodeJS.Platform): OfficeBuildPlatform {
  if (hostPlatform === "darwin") return "mac";
  if (hostPlatform === "win32") return "win";
  return "linux";
}

function detectDefaultArch(hostArch: string): OfficeBuildArch {
  return hostArch === "arm64" ? "arm64" : "x64";
}

const runCommand = Effect.fn("officeRuntimeBuild.runCommand")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly verbose?: boolean;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...input.args], {
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
          ...(input.env !== undefined ? { env: input.env, extendEnv: true } : {}),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr] = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
          ),
          handle.stderr.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );
      const exitCode = Number(yield* handle.exitCode);
      if (input.verbose && stdout.trim().length > 0) {
        yield* Effect.log(stdout.trim());
      }
      if (exitCode !== 0) {
        return yield* new OfficeRuntimeBuildCommandError({
          command: `${input.command} ${input.args.join(" ")}`,
          exitCode,
          output: (stderr || stdout).trim().slice(-4000),
        });
      }
      return { stdout, stderr };
    }),
  );
});

const resolveUvExecutable = Effect.fn("officeRuntimeBuild.resolveUvExecutable")(function* (
  overridePath: Option.Option<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;

  if (Option.isSome(overridePath)) {
    return overridePath.value;
  }

  const binName = hostPlatform === "win32" ? "uv.exe" : "uv";
  const candidates: Array<string> = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  add(env.ANYWORK_UV_PATH);
  const rawPath = env.PATH ?? env.Path ?? "";
  const sep = hostPlatform === "win32" ? ";" : ":";
  for (const segment of rawPath.split(sep)) {
    const trimmed = segment.trim().replace(/^"(.*)"$/, "$1");
    if (trimmed) add(path.join(trimmed, binName));
  }
  if (hostPlatform === "win32") {
    add(path.join(hostHome, ".local", "bin", "uv.exe"));
    add(path.join(hostHome, ".cargo", "bin", "uv.exe"));
  } else {
    add(path.join(hostHome, ".local", "bin", "uv"));
    add(path.join(hostHome, ".cargo", "bin", "uv"));
    add("/opt/homebrew/bin/uv");
    add("/usr/local/bin/uv");
    add("/usr/bin/uv");
  }

  for (const candidate of candidates) {
    const stat = yield* fs.stat(candidate).pipe(Effect.orElseSucceed(() => undefined));
    if (stat?.type === "File") {
      return candidate;
    }
  }
  return yield* new OfficeRuntimeBuildError({
    message:
      "Could not find 'uv' on PATH or standard install directories. Pass --uv-path or install uv.",
  });
});

const resolveTarExecutable = Effect.fn("officeRuntimeBuild.resolveTarExecutable")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  if (hostPlatform === "win32") {
    const candidate = windowsSystemTar();
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return candidate;
    }
    return "tar";
  }
  for (const candidate of ["/usr/bin/tar", "/bin/tar"]) {
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return candidate;
    }
  }
  return "tar";
});

/**
 * Selects the real `cpython-*` directory from `uv python install --install-dir`.
 * `uv` also creates minor-version symlinks (e.g. `cpython-3.12-macos-aarch64-none`
 * pointing to `cpython-3.12.15-macos-aarch64-none`); archiving that symlink produces
 * an empty 300-byte tarball instead of the Python tree.
 */
export const findInstalledPythonDirectory = Effect.fn(
  "officeRuntimeBuild.findInstalledPythonDirectory",
)(function* (pythonInstallDir: string) {
  const path = yield* Path.Path;
  return yield* Effect.tryPromise({
    try: async () => {
      const entries = await NodeFSP.readdir(pythonInstallDir, { withFileTypes: true });
      const realDirs: Array<string> = [];
      for (const entry of entries) {
        if (entry.name.startsWith(".") || !entry.name.startsWith("cpython-")) continue;
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          realDirs.push(entry.name);
        }
      }
      return realDirs[0] ? path.join(pythonInstallDir, realDirs[0]) : null;
    },
    catch: (cause) =>
      new OfficeRuntimeBuildError({
        message: `Failed to inspect uv Python install directory ${pythonInstallDir}.`,
        cause,
      }),
  });
});

/**
 * Strips bytecode caches, stdlib GUI/test modules, unused Tcl/Tk libraries, preinstalled pip,
 * build-time headers, typing stubs, and numpy/pandas test suites from the staged standalone
 * Python runtime to minimize desktop installer size.
 */
export const pruneOfficeRuntimeTree = Effect.fn("officeRuntimeBuild.pruneOfficeRuntimeTree")(
  function* (bundleRoot: string, target: OfficeRuntimeTargetSpec) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const removeMatchingEntries = async (dir: string, pattern: RegExp): Promise<void> => {
      let entries;
      try {
        entries = await NodeFSP.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!pattern.test(entry.name)) continue;
        await NodeFSP.rm(path.join(dir, entry.name), { recursive: true, force: true });
      }
    };

    for (const rel of PRUNABLE_TOP_DIRS[target.platform]) {
      yield* fs
        .remove(path.join(bundleRoot, rel), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }

    const stdlibDir = path.join(bundleRoot, target.stdlibRelPath);
    for (const entry of PRUNABLE_STDLIB_ENTRIES) {
      yield* fs
        .remove(path.join(stdlibDir, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }

    yield* Effect.tryPromise({
      try: async () => {
        if (target.platform === "win") {
          await removeMatchingEntries(path.join(bundleRoot, "DLLs"), WIN_PRUNABLE_DLL_PATTERN);
          await removeMatchingEntries(
            path.join(bundleRoot, "Scripts"),
            WIN_PRUNABLE_SCRIPTS_PATTERN,
          );
        } else {
          await removeMatchingEntries(path.join(bundleRoot, "lib"), POSIX_PRUNABLE_LIB_PATTERN);
          await removeMatchingEntries(path.join(stdlibDir, "lib-dynload"), /^_tkinter\./);
          await removeMatchingEntries(path.join(bundleRoot, "bin"), POSIX_PRUNABLE_BIN_PATTERN);
        }
      },
      catch: (cause) =>
        new OfficeRuntimeBuildError({
          message: "Failed to prune unused Tcl/Tk libraries and CLI wrappers from Office runtime.",
          cause,
        }),
    });

    const sitePackagesDir = path.join(bundleRoot, target.sitePackagesRelPath);
    for (const rel of PRUNABLE_SITE_PACKAGE_HEADER_DIRS) {
      yield* fs
        .remove(path.join(sitePackagesDir, rel), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }

    yield* Effect.tryPromise({
      try: () => removeMatchingEntries(sitePackagesDir, PRUNABLE_SITE_PACKAGE_PIP_PATTERN),
      catch: (cause) =>
        new OfficeRuntimeBuildError({
          message: "Failed to prune bundled pip from Office runtime.",
          cause,
        }),
    });

    const pruneTestsUnder = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await NodeFSP.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const full = path.join(dir, entry.name);
        if (entry.name === "tests" || entry.name === "test") {
          await NodeFSP.rm(full, { recursive: true, force: true });
        } else {
          await pruneTestsUnder(full);
        }
      }
    };

    yield* Effect.tryPromise({
      try: async () => {
        for (const pkg of PRUNABLE_PACKAGE_TEST_ROOTS) {
          await pruneTestsUnder(path.join(sitePackagesDir, pkg));
        }
      },
      catch: (cause) =>
        new OfficeRuntimeBuildError({
          message: "Failed to prune package test suites from Office runtime.",
          cause,
        }),
    });

    // Walk the tree to remove __pycache__ directories, .pyc/.pyo bytecode, and .pyi typing stubs.
    const pruneBytecodeAndStubs = async (
      dir: string,
      insideSitePackages: boolean,
    ): Promise<void> => {
      let entries;
      try {
        entries = await NodeFSP.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (entry.name === "__pycache__") {
            await NodeFSP.rm(full, { recursive: true, force: true });
          } else {
            await pruneBytecodeAndStubs(full, insideSitePackages || full === sitePackagesDir);
          }
        } else if (
          entry.isFile() &&
          (entry.name.endsWith(".pyc") ||
            entry.name.endsWith(".pyo") ||
            (insideSitePackages && entry.name.endsWith(".pyi")))
        ) {
          await NodeFSP.rm(full, { force: true });
        }
      }
    };

    yield* Effect.tryPromise({
      try: () => pruneBytecodeAndStubs(bundleRoot, false),
      catch: (cause) =>
        new OfficeRuntimeBuildError({
          message: "Failed to prune Python bytecode caches and stubs from Office runtime.",
          cause,
        }),
    });
  },
);

const collectMachOFiles = Effect.fn("officeRuntimeBuild.collectMachOFiles")(function* (
  bundleRoot: string,
) {
  const path = yield* Path.Path;
  return yield* Effect.tryPromise({
    try: async () => {
      const libraries: Array<string> = [];
      const executables: Array<string> = [];
      const binDir = path.join(bundleRoot, "bin");
      const headerBuf = Buffer.alloc(4);

      const walk = async (dir: string): Promise<void> => {
        const entries = await NodeFSP.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            await walk(full);
            continue;
          }
          if (!entry.isFile()) continue;
          const handle = await NodeFSP.open(full, "r");
          try {
            const { bytesRead } = await handle.read(headerBuf, 0, 4, 0);
            if (bytesRead < 4 || !isMachOBuffer(headerBuf)) continue;
          } finally {
            await handle.close();
          }
          if (full.startsWith(`${binDir}${path.sep}`)) {
            executables.push(full);
          } else {
            libraries.push(full);
          }
        }
      };

      await walk(bundleRoot);
      return { libraries, executables };
    },
    catch: (cause) =>
      new OfficeRuntimeBuildError({
        message: "Failed to scan Mach-O binaries for macOS signing.",
        cause,
      }),
  });
});

/**
 * On macOS, python-build-standalone links CPython statically into `bin/python3.x` and ships
 * a duplicate ~17 MiB `lib/libpython3.x.dylib` solely for C/Rust embedders. Remove that
 * duplicate only when `otool -L` confirms no other bundled Mach-O references `libpython`.
 */
const pruneUnusedMacLibPython = Effect.fn("officeRuntimeBuild.pruneUnusedMacLibPython")(function* (
  bundleRoot: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const libDir = path.join(bundleRoot, "lib");
  const libEntries = yield* fs
    .readDirectory(libDir)
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
  const libPythonNames = libEntries.filter((name) => /^libpython\d+.*\.dylib$/i.test(name));
  if (libPythonNames.length === 0) return;

  const libPythonPaths = new Set(libPythonNames.map((name) => path.join(libDir, name)));
  const { libraries, executables } = yield* collectMachOFiles(bundleRoot);
  const candidates = [...executables, ...libraries].filter((file) => !libPythonPaths.has(file));

  const BATCH_SIZE = 32;
  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const batch = candidates.slice(i, i + BATCH_SIZE);
    const result = yield* runCommand({
      command: "/usr/bin/otool",
      args: ["-L", ...batch],
      verbose: false,
    }).pipe(Effect.orElseSucceed(() => null));
    if (result === null) {
      return;
    }
    const referencesLibPython = result.stdout
      .split(/\r?\n/)
      .some((line) => /^\s+/.test(line) && /libpython\d+.*\.dylib/i.test(line));
    if (referencesLibPython) {
      return;
    }
  }

  for (const filePath of libPythonPaths) {
    yield* fs.remove(filePath, { force: true }).pipe(Effect.ignore);
  }
  yield* Effect.log(
    `[office-runtime] Pruned unused macOS embedder library (${libPythonNames.join(", ")}).`,
  );
});

const signMacOfficeRuntime = Effect.fn("officeRuntimeBuild.signMacOfficeRuntime")(
  function* (input: {
    readonly bundleRoot: string;
    readonly workDir: string;
    readonly signIdentity: string;
    readonly pythonRelPath: string;
    readonly verbose: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { libraries, executables } = yield* collectMachOFiles(input.bundleRoot);
    const entitlementsPath = path.join(input.workDir, "office-python-entitlements.plist");
    yield* fs.writeFileString(entitlementsPath, MACOS_PYTHON_ENTITLEMENTS_PLIST);

    yield* Effect.log(
      `[office-runtime] Signing ${String(libraries.length)} Mach-O libraries and ${String(executables.length)} executables with '${input.signIdentity}'...`,
    );

    const BATCH_SIZE = 32;
    for (let i = 0; i < libraries.length; i += BATCH_SIZE) {
      const batch = libraries.slice(i, i + BATCH_SIZE);
      yield* runCommand({
        command: "/usr/bin/codesign",
        args: [
          "--force",
          "--timestamp",
          "--options",
          "runtime",
          "--sign",
          input.signIdentity,
          ...batch,
        ],
        verbose: input.verbose,
      });
    }
    for (let i = 0; i < executables.length; i += BATCH_SIZE) {
      const batch = executables.slice(i, i + BATCH_SIZE);
      yield* runCommand({
        command: "/usr/bin/codesign",
        args: [
          "--force",
          "--timestamp",
          "--options",
          "runtime",
          "--entitlements",
          entitlementsPath,
          "--sign",
          input.signIdentity,
          ...batch,
        ],
        verbose: input.verbose,
      });
    }

    const pythonPath = path.join(input.bundleRoot, input.pythonRelPath);
    yield* runCommand({
      command: "/usr/bin/codesign",
      args: ["--verify", "--strict", pythonPath],
      verbose: input.verbose,
    });
  },
);

const buildOfficeRuntime = Effect.fn("officeRuntimeBuild.build")(function* (input: {
  readonly platform: OfficeBuildPlatform;
  readonly arch: OfficeBuildArch;
  readonly outputPath: string;
  readonly pythonVersion: string;
  readonly uvPath: Option.Option<string>;
  readonly signIdentity: Option.Option<string>;
  readonly skipSmokeTest: boolean;
  readonly verbose: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;
  const hostArch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;

  const target = resolveOfficeRuntimeTarget({
    platform: input.platform,
    arch: input.arch,
    pythonVersion: input.pythonVersion,
  });
  const uvExecutable = yield* resolveUvExecutable(input.uvPath);
  const tarExecutable = yield* resolveTarExecutable();

  const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "anywork-office-runtime-build-" });
  const pythonInstallDir = path.join(workDir, "uv-python");
  const uvCacheDir = env.UV_CACHE_DIR?.trim() || path.join(workDir, "uv-cache");
  const stageParent = path.join(workDir, "stage");
  const bundleRoot = path.join(stageParent, OFFICE_RUNTIME_ARCHIVE_TOP_DIR);

  yield* fs.makeDirectory(pythonInstallDir, { recursive: true });
  yield* fs.makeDirectory(stageParent, { recursive: true });

  const uvEnv: Record<string, string> = {
    UV_CACHE_DIR: uvCacheDir,
    UV_PYTHON_INSTALL_DIR: pythonInstallDir,
    UV_LINK_MODE: "copy",
    UV_NO_PROGRESS: "1",
  };

  yield* Effect.log(
    `[office-runtime] Downloading standalone ${target.uvPythonRequest} for ${target.platform}/${target.arch}...`,
  );
  yield* runCommand({
    command: uvExecutable,
    args: [
      "python",
      "install",
      "--install-dir",
      pythonInstallDir,
      "--no-bin",
      "--no-registry",
      "--reinstall",
      target.uvPythonRequest,
    ],
    env: uvEnv,
    verbose: input.verbose,
  });

  const matchedInstallPath = yield* findInstalledPythonDirectory(pythonInstallDir);
  if (!matchedInstallPath) {
    const found = yield* fs.readDirectory(pythonInstallDir).pipe(Effect.orElseSucceed(() => []));
    return yield* new OfficeRuntimeBuildError({
      message: `uv python install produced no real cpython-* directory under ${pythonInstallDir} (found: ${found.join(", ") || "none"}).`,
    });
  }
  yield* fs.rename(matchedInstallPath, bundleRoot);

  // Verify the standalone Python executable exists in the expected platform location.
  const targetPythonPath = path.join(bundleRoot, target.pythonRelPath);
  const pythonStat = yield* fs.stat(targetPythonPath).pipe(Effect.orElseSucceed(() => undefined));
  if (pythonStat?.type !== "File") {
    return yield* new OfficeRuntimeBuildError({
      message: `Expected standalone Python executable at ${targetPythonPath}.`,
    });
  }

  // Provide `bin/python` symlink beside `bin/python3` on POSIX for convenience.
  if (target.platform !== "win") {
    const binPython = path.join(bundleRoot, "bin", "python");
    if (!(yield* fs.exists(binPython).pipe(Effect.orElseSucceed(() => false)))) {
      yield* fs.symlink("python3", binPython);
    }
  }

  const sitePackagesDir = path.join(bundleRoot, target.sitePackagesRelPath);
  yield* fs.makeDirectory(sitePackagesDir, { recursive: true });

  yield* Effect.log(
    `[office-runtime] Installing ${String(OFFICE_RUNTIME_PYTHON_INSTALL_SPECS.length)} packages (${OFFICE_RUNTIME_PYTHON_INSTALL_SPECS.join(", ")}) for ${target.uvPipPlatform}...`,
  );
  yield* runCommand({
    command: uvExecutable,
    args: [
      "pip",
      "install",
      "--target",
      sitePackagesDir,
      "--python-version",
      target.pythonVersion,
      "--python-platform",
      target.uvPipPlatform,
      "--only-binary",
      ":all:",
      "--link-mode",
      "copy",
      ...OFFICE_RUNTIME_PYTHON_INSTALL_SPECS,
    ],
    env: uvEnv,
    verbose: input.verbose,
  });

  yield* Effect.log("[office-runtime] Pruning caches, headers, and test suites...");
  yield* pruneOfficeRuntimeTree(bundleRoot, target);
  if (target.platform === "mac" && hostPlatform === "darwin") {
    yield* pruneUnusedMacLibPython(bundleRoot);
  }

  const resolvedSignIdentity = Option.orElse(input.signIdentity, () =>
    Option.fromNullishOr(
      env.ANYWORK_MAC_SIGN_IDENTITY?.trim() || env.ANYWORK_CLI_MAC_SIGN_IDENTITY?.trim() || null,
    ),
  );
  if (
    target.platform === "mac" &&
    hostPlatform === "darwin" &&
    Option.isSome(resolvedSignIdentity)
  ) {
    yield* signMacOfficeRuntime({
      bundleRoot,
      workDir,
      signIdentity: resolvedSignIdentity.value,
      pythonRelPath: target.pythonRelPath,
      verbose: input.verbose,
    });
  }

  const canSmokeTest =
    !input.skipSmokeTest &&
    officeRuntimeHostMatchesTarget({
      hostPlatform,
      hostArch,
      targetPlatform: target.platform,
      targetArch: target.arch,
    });
  if (canSmokeTest) {
    yield* Effect.log("[office-runtime] Running local import smoke test...");
    const importStmt = `import ${OFFICE_RUNTIME_SMOKE_IMPORTS.join(", ")}; print("office-runtime-ok")`;
    const check = yield* runCommand({
      command: targetPythonPath,
      args: ["-I", "-B", "-c", importStmt],
      env: { PYTHONNOUSERSITE: "1", PYTHONPATH: "", PYTHONDONTWRITEBYTECODE: "1" },
      verbose: input.verbose,
    });
    if (!check.stdout.includes("office-runtime-ok")) {
      return yield* new OfficeRuntimeBuildError({
        message: `Office runtime smoke test returned unexpected output: ${check.stdout.trim()}`,
      });
    }
  } else {
    yield* Effect.log(
      `[office-runtime] Skipped smoke test on host ${hostPlatform}/${hostArch} for target ${target.platform}/${target.arch}.`,
    );
  }

  const resolvedOutput = path.resolve(input.outputPath);
  yield* fs.makeDirectory(path.dirname(resolvedOutput), { recursive: true });
  yield* fs.remove(resolvedOutput, { force: true }).pipe(Effect.ignore);

  const tarVersion = yield* runCommand({
    command: tarExecutable,
    args: ["--version"],
    verbose: false,
  }).pipe(
    Effect.map((res) => `${res.stdout}\n${res.stderr}`),
    Effect.orElseSucceed(() => ""),
  );

  yield* Effect.log(`[office-runtime] Creating archive ${resolvedOutput}...`);
  yield* runCommand({
    command: tarExecutable,
    args: buildTarCreateArgs({
      tarVersionOutput: tarVersion,
      outputPath: resolvedOutput,
      stageParent,
      topDir: OFFICE_RUNTIME_ARCHIVE_TOP_DIR,
    }),
    ...(hostPlatform === "darwin" ? { env: { COPYFILE_DISABLE: "1" } } : {}),
    verbose: input.verbose,
  });

  // Guard against packaging a broken symlink, leaked bytecode, or partial tree before publishing.
  const listing = yield* runCommand({
    command: tarExecutable,
    args: ["-tzf", resolvedOutput],
    verbose: false,
  });
  const members = listing.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter((line) => line.length > 0);
  const expectedPythonMember = `${OFFICE_RUNTIME_ARCHIVE_TOP_DIR}/${target.pythonRelPath}`;
  if (!members.includes(expectedPythonMember)) {
    return yield* new OfficeRuntimeBuildError({
      message: `Created archive ${resolvedOutput} is missing expected Python executable '${expectedPythonMember}'.`,
    });
  }
  const leakedBytecode = members.find(
    (member) =>
      member.includes("/__pycache__/") ||
      member.endsWith("/__pycache__") ||
      member.endsWith(".pyc") ||
      member.endsWith(".pyo"),
  );
  if (leakedBytecode !== undefined) {
    return yield* new OfficeRuntimeBuildError({
      message: `Created archive ${resolvedOutput} unexpectedly contains Python bytecode '${leakedBytecode}'.`,
    });
  }

  const hash = NodeCrypto.createHash("sha256");
  yield* fs
    .stream(resolvedOutput)
    .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
  const sha256 = hash.digest("hex");
  const hashPath = `${resolvedOutput}.sha256`;
  yield* fs.writeFileString(hashPath, `${sha256}\n`);

  const stat = yield* fs.stat(resolvedOutput);
  const sizeMiB = (Number(stat.size) / (1024 * 1024)).toFixed(1);
  yield* Effect.log(`[office-runtime] Built ${resolvedOutput} (${sizeMiB} MiB, sha256=${sha256}).`);
  return { archivePath: resolvedOutput, hashPath, sha256 };
});

const buildOfficeRuntimeCli = Command.make("build-office-runtime", {
  platform: Flag.Literals("platform", OfficeBuildPlatform.literals).pipe(
    Flag.withDescription("Target platform (mac, linux, win). Defaults to host platform."),
    Flag.optional,
  ),
  arch: Flag.Literals("arch", OfficeBuildArch.literals).pipe(
    Flag.withDescription("Target architecture (arm64, x64). Defaults to host architecture."),
    Flag.optional,
  ),
  output: Flag.String("output").pipe(
    Flag.withDescription(
      `Output archive path (defaults to release-office-runtime/${OFFICE_RUNTIME_ARCHIVE_NAME}).`,
    ),
    Flag.optional,
  ),
  pythonVersion: Flag.String("python-version").pipe(
    Flag.withDescription(
      `Target Python minor version (defaults to ${OFFICE_RUNTIME_PYTHON_VERSION}).`,
    ),
    Flag.withDefault(OFFICE_RUNTIME_PYTHON_VERSION),
  ),
  uvPath: Flag.String("uv-path").pipe(
    Flag.withDescription("Explicit path to the uv executable."),
    Flag.optional,
  ),
  signIdentity: Flag.String("sign-identity").pipe(
    Flag.withDescription(
      "macOS Developer ID Application signing identity (env: ANYWORK_MAC_SIGN_IDENTITY or ANYWORK_CLI_MAC_SIGN_IDENTITY).",
    ),
    Flag.optional,
  ),
  skipSmokeTest: Flag.Boolean("skip-smoke-test").pipe(
    Flag.withDescription("Skip executing the target Python import check even when host matches."),
    Flag.withDefault(false),
  ),
  verbose: Flag.Boolean("verbose").pipe(
    Flag.withDescription("Log subprocess stdout."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Build a pre-packaged, relocatable Office Python runtime archive for Electron bundling.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const hostPlatform = yield* HostProcess.Platform;
      const hostArch = yield* HostProcess.Architecture;
      const platform = Option.getOrElse(flags.platform, () => detectDefaultPlatform(hostPlatform));
      const arch = Option.getOrElse(flags.arch, () => detectDefaultArch(hostArch));
      const outputPath = Option.getOrElse(
        flags.output,
        () => `release-office-runtime/${OFFICE_RUNTIME_ARCHIVE_NAME}`,
      );
      yield* buildOfficeRuntime({
        platform,
        arch,
        outputPath,
        pythonVersion: flags.pythonVersion,
        uvPath: flags.uvPath,
        signIdentity: flags.signIdentity,
        skipSmokeTest: flags.skipSmokeTest,
        verbose: flags.verbose,
      });
    }),
  ),
);

const cliRuntimeLayer = Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer);

if (import.meta.main) {
  Command.run(buildOfficeRuntimeCli, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(cliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
