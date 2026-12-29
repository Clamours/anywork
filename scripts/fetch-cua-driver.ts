#!/usr/bin/env node
/**
 * Fetches and verifies the MIT-licensed `cua-driver` binary from `trycua/cua`
 * GitHub Releases (`cua-driver-rs-v*`) for Desktop bundling.
 *
 * Only the single `cua-driver` / `cua-driver.exe` executable is extracted;
 * AGPL-3.0 perception extensions and FSL-1.1-MIT Cua Spaces artifacts are never bundled.
 */
// @effect-diagnostics nodeBuiltinImport:off -- SHA-256 verification and native binary magic inspection.
import * as NodeCrypto from "node:crypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  COMPUTER_DRIVER_BINARY_NAME_UNIX,
  COMPUTER_DRIVER_BINARY_NAME_WIN,
  CUA_DRIVER_RELEASE_VERSION,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { windowsSystemTar } from "./lib/windows-tar.ts";

export const CuaDriverPlatform = Schema.Literals(["mac", "linux", "win"]);
export const CuaDriverArch = Schema.Literals(["arm64", "x64", "universal"]);
export type CuaDriverPlatform = typeof CuaDriverPlatform.Type;
export type CuaDriverArch = typeof CuaDriverArch.Type;

export const DEFAULT_CUA_DRIVER_VERSION = CUA_DRIVER_RELEASE_VERSION;
export const DEFAULT_CUA_DRIVER_RELEASE_BASE_URL =
  "https://github.com/trycua/cua/releases/download";

/** Pinned SHA-256 digests of upstream `SHA256SUMS` manifests for vetted MIT releases. */
export const PINNED_CUA_DRIVER_SHA256SUMS_DIGESTS: Readonly<Record<string, string>> = {
  "0.88.0": "c0c0a8c25a01a301f2180b3ea35d7601e2ba0fe7596cd4cd676c4ac89be5c043",
};

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

export class CuaDriverFetchError extends Schema.TaggedError<CuaDriverFetchError>()(
  "CuaDriverFetchError",
  {
    reason: Schema.String,
    retryable: Schema.optionalKey(Schema.Boolean),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

const isCuaDriverFetchError = Schema.is(CuaDriverFetchError);
const HTTP_FETCH_TIMEOUT = Duration.seconds(60);

function validateReleaseBaseUrl(rawBaseUrl: string): Effect.Effect<string, CuaDriverFetchError> {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/u, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (cause) {
    return Effect.fail(
      new CuaDriverFetchError({
        reason: `Invalid releaseBaseUrl '${rawBaseUrl}'.`,
        cause,
      }),
    );
  }
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    return Effect.fail(
      new CuaDriverFetchError({
        reason: `releaseBaseUrl must use https:// (or localhost http:// for testing), got '${parsed.protocol}'.`,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

function isUnsafeArchiveEntryPath(rawEntry: string): boolean {
  const entry = rawEntry.trim();
  if (entry.length === 0) return false;
  if (entry.includes("\0")) return true;
  if (entry.startsWith("/") || entry.startsWith("\\")) return true;
  if (/^[A-Za-z]:/u.test(entry)) return true;
  return entry.split(/[/\\]/u).some((segment) => segment === "..");
}

function isUnsafeTarVerboseLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return false;
  const firstChar = trimmed[0];
  return (
    firstChar === "l" ||
    firstChar === "h" ||
    firstChar === "b" ||
    firstChar === "c" ||
    firstChar === "p"
  );
}

export function cuaDriverBinaryFileName(platform: CuaDriverPlatform): string {
  return platform === "win" ? COMPUTER_DRIVER_BINARY_NAME_WIN : COMPUTER_DRIVER_BINARY_NAME_UNIX;
}

export function cuaDriverReleaseTag(version: string): string {
  const normalized = version
    .trim()
    .replace(/^cua-driver-rs-v/u, "")
    .replace(/^v/u, "");
  return `cua-driver-rs-v${normalized}`;
}

export function normalizeCuaDriverVersion(version: string): string {
  return version
    .trim()
    .replace(/^cua-driver-rs-v/u, "")
    .replace(/^v/u, "");
}

/**
 * Candidate archive names published by `trycua/cua` `cua-driver-rs-v*` releases.
 * Prefer single-binary archives (`-binary`) when present so only the MIT driver is fetched.
 */
export function resolveCuaDriverAssetCandidates(input: {
  readonly platform: CuaDriverPlatform;
  readonly arch: CuaDriverArch;
  readonly version: string;
}): ReadonlyArray<string> {
  const v = normalizeCuaDriverVersion(input.version);
  if (input.platform === "mac") {
    if (input.arch === "universal") {
      return [
        `cua-driver-rs-${v}-darwin-universal-binary.tar.gz`,
        `cua-driver-rs-${v}-darwin-universal.tar.gz`,
      ];
    }
    const macArch = input.arch === "arm64" ? "arm64" : "x86_64";
    return [
      `cua-driver-rs-${v}-darwin-${macArch}-binary.tar.gz`,
      `cua-driver-rs-${v}-darwin-${macArch}.tar.gz`,
      `cua-driver-rs-${v}-darwin-universal-binary.tar.gz`,
      `cua-driver-rs-${v}-darwin-universal.tar.gz`,
    ];
  }
  if (input.platform === "linux") {
    const linuxArch = input.arch === "arm64" ? "arm64" : "x86_64";
    return [
      `cua-driver-rs-${v}-linux-${linuxArch}-binary.tar.gz`,
      `cua-driver-rs-${v}-linux-${linuxArch}.tar.gz`,
    ];
  }
  const winArch = input.arch === "arm64" ? "arm64" : "x86_64";
  return [
    `cua-driver-rs-${v}-windows-${winArch}-binary.zip`,
    `cua-driver-rs-${v}-windows-${winArch}.zip`,
  ];
}

export function parseSha256Sums(content: string): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/u.exec(line);
    if (!match) continue;
    const digest = match[1]!.toLowerCase();
    const rawName = match[2]!.trim().replace(/^\.\//u, "");
    const baseName = rawName.split("/").at(-1) ?? rawName;
    if (SHA256_HEX_PATTERN.test(digest) && baseName.length > 0) {
      entries.set(rawName, digest);
      entries.set(baseName, digest);
    }
  }
  return entries;
}

export function selectVerifiedCuaDriverAsset(input: {
  readonly platform: CuaDriverPlatform;
  readonly arch: CuaDriverArch;
  readonly version: string;
  readonly checksums: ReadonlyMap<string, string>;
}): { readonly assetName: string; readonly expectedSha256: string } | null {
  const candidates = resolveCuaDriverAssetCandidates(input);
  for (const assetName of candidates) {
    const expectedSha256 = input.checksums.get(assetName);
    if (expectedSha256 !== undefined) {
      return { assetName, expectedSha256 };
    }
  }
  return null;
}

export function isValidNativeBinaryHeader(platform: CuaDriverPlatform, bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  if (platform === "mac") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 4);
    return MACHO_MAGICS.has(view.getUint32(0, false));
  }
  if (platform === "linux") {
    return bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
  }
  // Windows PE executables begin with 'MZ'.
  return bytes[0] === 0x4d && bytes[1] === 0x5a;
}

export function sha256Hex(bytes: Uint8Array): string {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

const fetchBytesWithRetry = Effect.fn("fetchCuaDriver.fetchBytesWithRetry")(function* (
  url: string,
  label: string,
) {
  const client = yield* HttpClient.HttpClient;
  const attempt = Effect.gen(function* () {
    const response = yield* client.get(url).pipe(
      Effect.timeoutOrElse({
        duration: HTTP_FETCH_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new CuaDriverFetchError({
              reason: `Timed out fetching ${label} from ${url}.`,
              retryable: true,
            }),
          ),
      }),
      Effect.mapError((cause) =>
        isCuaDriverFetchError(cause)
          ? cause
          : new CuaDriverFetchError({
              reason: `Failed to fetch ${label} from ${url}.`,
              retryable: true,
              cause,
            }),
      ),
    );
    if (response.status < 200 || response.status >= 300) {
      return yield* new CuaDriverFetchError({
        reason: `Fetching ${label} from ${url} failed with HTTP ${response.status}.`,
        retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      });
    }
    const buffer = yield* response.arrayBuffer.pipe(
      Effect.timeoutOrElse({
        duration: HTTP_FETCH_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new CuaDriverFetchError({
              reason: `Timed out reading response body for ${label} from ${url}.`,
              retryable: true,
            }),
          ),
      }),
      Effect.mapError((cause) =>
        isCuaDriverFetchError(cause)
          ? cause
          : new CuaDriverFetchError({
              reason: `Failed to read response body for ${label} from ${url}.`,
              retryable: true,
              cause,
            }),
      ),
    );
    return new Uint8Array(buffer);
  });

  return yield* attempt.pipe(
    Effect.retry({
      times: 2,
      schedule: Schedule.spaced(Duration.seconds(2)),
      while: (error) => error.retryable === true,
    }),
  );
});

const runCommandCapture = Effect.fn("fetchCuaDriver.runCommandCapture")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly label: string;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...input.args], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode.pipe(Effect.map(Number)),
        ],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        return yield* new CuaDriverFetchError({
          reason: `${input.label} exited with code ${exitCode}: ${(stderr || stdout).trim()}`,
        });
      }
      return stdout;
    }),
  ).pipe(
    Effect.mapError((cause) =>
      isCuaDriverFetchError(cause)
        ? cause
        : new CuaDriverFetchError({ reason: `Failed to run ${input.label}.`, cause }),
    ),
  );
});

const runExtractCommand = (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly label: string;
}) => runCommandCapture(input).pipe(Effect.asVoid);

const resolveTarBinary = Effect.fn("fetchCuaDriver.resolveTarBinary")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  if (hostPlatform === "win32") {
    const winTar = windowsSystemTar();
    if (yield* fs.exists(winTar).pipe(Effect.orElseSucceed(() => false))) {
      return winTar;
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

const validateArchiveEntries = Effect.fn("fetchCuaDriver.validateArchiveEntries")(function* (
  entries: ReadonlyArray<string>,
  assetName: string,
) {
  if (entries.length === 0) {
    return yield* new CuaDriverFetchError({
      reason: `Archive ${assetName} contains no entries.`,
    });
  }
  for (const entry of entries) {
    if (isUnsafeArchiveEntryPath(entry)) {
      return yield* new CuaDriverFetchError({
        reason: `Archive ${assetName} contains unsafe path entry '${entry}'.`,
      });
    }
  }
});

const extractArchive = Effect.fn("fetchCuaDriver.extractArchive")(function* (input: {
  readonly archivePath: string;
  readonly assetName: string;
  readonly destinationDir: string;
}) {
  const hostPlatform = yield* HostProcess.Platform;
  if (input.assetName.endsWith(".tar.gz") || input.assetName.endsWith(".tgz")) {
    const tar = yield* resolveTarBinary();
    const listed = yield* runCommandCapture({
      command: tar,
      args: ["-tzf", input.archivePath],
      label: `tar -tzf ${input.assetName}`,
    });
    yield* validateArchiveEntries(
      listed
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
      input.assetName,
    );
    const verbose = yield* runCommandCapture({
      command: tar,
      args: ["-tvzf", input.archivePath],
      label: `tar -tvzf ${input.assetName}`,
    });
    for (const line of verbose.split(/\r?\n/u)) {
      if (isUnsafeTarVerboseLine(line)) {
        return yield* new CuaDriverFetchError({
          reason: `Archive ${input.assetName} contains disallowed link or special file entries.`,
        });
      }
    }
    yield* runExtractCommand({
      command: tar,
      args: ["-xzf", input.archivePath, "-C", input.destinationDir],
      label: `tar -xzf ${input.assetName}`,
    });
    return;
  }
  if (input.assetName.endsWith(".zip")) {
    if (hostPlatform === "win32") {
      // Windows ships bsdtar in System32, which extracts .zip archives natively.
      const tar = yield* resolveTarBinary();
      const listed = yield* runCommandCapture({
        command: tar,
        args: ["-tf", input.archivePath],
        label: `tar -tf ${input.assetName}`,
      });
      yield* validateArchiveEntries(
        listed
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
        input.assetName,
      );
      yield* runExtractCommand({
        command: tar,
        args: ["-xf", input.archivePath, "-C", input.destinationDir],
        label: `tar -xf ${input.assetName}`,
      });
      return;
    }
    const listed = yield* runCommandCapture({
      command: "unzip",
      args: ["-Z1", input.archivePath],
      label: `unzip -Z1 ${input.assetName}`,
    });
    yield* validateArchiveEntries(
      listed
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
      input.assetName,
    );
    yield* runExtractCommand({
      command: "unzip",
      args: ["-q", "-o", input.archivePath, "-d", input.destinationDir],
      label: `unzip ${input.assetName}`,
    });
    return;
  }
  return yield* new CuaDriverFetchError({
    reason: `Unsupported cua-driver archive format: ${input.assetName}`,
  });
});

const findExtractedBinary = Effect.fn("fetchCuaDriver.findExtractedBinary")(function* (
  rootDir: string,
  expectedFileName: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const normalizedRoot = path.resolve(rootDir);
  const rootPrefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  const queue = [normalizedRoot];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [] as string[]));
    for (const entry of entries) {
      const fullPath = path.resolve(dir, entry);
      if (fullPath !== normalizedRoot && !fullPath.startsWith(rootPrefix)) continue;
      const info = yield* fs.lstat(fullPath).pipe(Effect.orElseSucceed(() => null));
      if (!info) continue;
      if (info.type === "SymbolicLink") continue;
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

export interface FetchCuaDriverOptions {
  readonly platform: CuaDriverPlatform;
  readonly arch: CuaDriverArch;
  readonly outputPath: string;
  readonly version?: string;
  readonly releaseBaseUrl?: string;
  readonly skipManifestDigest?: boolean;
  readonly skipHeaderCheck?: boolean;
  readonly verbose?: boolean;
}

export const fetchCuaDriverBinary = Effect.fn("fetchCuaDriver.fetchBinary")(function* (
  options: FetchCuaDriverOptions,
) {
  if (options.platform !== "mac" && options.arch === "universal") {
    return yield* new CuaDriverFetchError({
      reason: `Universal cua-driver binaries are only supported on macOS (got ${options.platform}).`,
    });
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const version = normalizeCuaDriverVersion(options.version ?? DEFAULT_CUA_DRIVER_VERSION);
  const tag = cuaDriverReleaseTag(version);
  const baseUrl = yield* validateReleaseBaseUrl(
    options.releaseBaseUrl ?? DEFAULT_CUA_DRIVER_RELEASE_BASE_URL,
  );

  // Fail closed for unpinned official releases unless caller explicitly opts out.
  const isOfficialRelease = baseUrl === DEFAULT_CUA_DRIVER_RELEASE_BASE_URL;
  const pinnedManifestDigest =
    options.skipManifestDigest === true || !isOfficialRelease
      ? undefined
      : PINNED_CUA_DRIVER_SHA256SUMS_DIGESTS[version];
  if (
    isOfficialRelease &&
    options.skipManifestDigest !== true &&
    pinnedManifestDigest === undefined
  ) {
    return yield* new CuaDriverFetchError({
      reason: `No pinned SHA256SUMS digest is configured for cua-driver version '${version}'. Add the vetted digest to PINNED_CUA_DRIVER_SHA256SUMS_DIGESTS or pass --skip-manifest-digest explicitly.`,
    });
  }

  const shaSumsUrl = `${baseUrl}/${tag}/SHA256SUMS`;
  const shaSumsBytes = yield* fetchBytesWithRetry(shaSumsUrl, "SHA256SUMS");
  if (pinnedManifestDigest !== undefined) {
    const actualManifestDigest = sha256Hex(shaSumsBytes);
    if (actualManifestDigest !== pinnedManifestDigest) {
      return yield* new CuaDriverFetchError({
        reason: `SHA256SUMS manifest digest mismatch for ${tag}: expected ${pinnedManifestDigest}, got ${actualManifestDigest}.`,
      });
    }
  }

  const checksums = parseSha256Sums(new TextDecoder().decode(shaSumsBytes));
  const selected = selectVerifiedCuaDriverAsset({
    platform: options.platform,
    arch: options.arch,
    version,
    checksums,
  });
  if (selected === null) {
    return yield* new CuaDriverFetchError({
      reason: `No matching cua-driver asset found in ${tag}/SHA256SUMS for ${options.platform}/${options.arch}. Tried: ${resolveCuaDriverAssetCandidates({ platform: options.platform, arch: options.arch, version }).join(", ")}.`,
    });
  }

  const assetUrl = `${baseUrl}/${tag}/${selected.assetName}`;
  if (options.verbose) {
    yield* Effect.log(`[fetch-cua-driver] Downloading ${assetUrl}...`);
  }
  const archiveBytes = yield* fetchBytesWithRetry(assetUrl, selected.assetName);
  const actualArchiveSha = sha256Hex(archiveBytes);
  if (actualArchiveSha !== selected.expectedSha256) {
    return yield* new CuaDriverFetchError({
      reason: `SHA-256 mismatch for ${selected.assetName}: expected ${selected.expectedSha256}, got ${actualArchiveSha}.`,
    });
  }

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "anywork-cua-driver-" });
      const archivePath = path.join(workDir, selected.assetName);
      const extractDir = path.join(workDir, "extract");
      yield* fs.makeDirectory(extractDir, { recursive: true });
      yield* fs.writeFile(archivePath, archiveBytes);

      yield* extractArchive({
        archivePath,
        assetName: selected.assetName,
        destinationDir: extractDir,
      });

      const binaryFileName = cuaDriverBinaryFileName(options.platform);
      const extractedPath = yield* findExtractedBinary(extractDir, binaryFileName);
      if (extractedPath === null) {
        return yield* new CuaDriverFetchError({
          reason: `Archive ${selected.assetName} did not contain ${binaryFileName}.`,
        });
      }

      const binaryBytes = yield* fs.readFile(extractedPath);
      if (binaryBytes.byteLength === 0) {
        return yield* new CuaDriverFetchError({
          reason: `Extracted ${binaryFileName} from ${selected.assetName} is empty.`,
        });
      }
      if (
        options.skipHeaderCheck !== true &&
        !isValidNativeBinaryHeader(options.platform, binaryBytes)
      ) {
        return yield* new CuaDriverFetchError({
          reason: `Extracted ${binaryFileName} from ${selected.assetName} does not have a valid ${options.platform} native executable header.`,
        });
      }

      const resolvedOutput = path.resolve(options.outputPath);
      yield* fs.makeDirectory(path.dirname(resolvedOutput), { recursive: true });
      yield* fs.writeFile(resolvedOutput, binaryBytes);
      if (options.platform !== "win") {
        yield* fs.chmod(resolvedOutput, 0o755);
      }

      const binarySha256 = sha256Hex(binaryBytes);
      yield* Effect.log(
        `[fetch-cua-driver] Verified ${selected.assetName} (${tag}) -> ${resolvedOutput} (${binaryBytes.byteLength} bytes, sha256=${binarySha256}).`,
      );
      return {
        tag,
        assetName: selected.assetName,
        archiveSha256: actualArchiveSha,
        binarySha256,
        outputPath: resolvedOutput,
        byteLength: binaryBytes.byteLength,
      } as const;
    }),
  );
});

function detectDefaultPlatform(hostPlatform: NodeJS.Platform): CuaDriverPlatform {
  if (hostPlatform === "darwin") return "mac";
  if (hostPlatform === "win32") return "win";
  return "linux";
}

function detectDefaultArch(hostArch: string): CuaDriverArch {
  return hostArch === "arm64" ? "arm64" : "x64";
}

const fetchCuaDriverCli = Command.make("fetch-cua-driver", {
  platform: Flag.Literals("platform", ["mac", "linux", "win"] as const).pipe(
    Flag.withDescription("Target desktop platform (mac, linux, win)."),
    Flag.optional,
  ),
  arch: Flag.Literals("arch", ["arm64", "x64", "universal"] as const).pipe(
    Flag.withDescription("Target desktop architecture (arm64, x64, universal on macOS)."),
    Flag.optional,
  ),
  version: Flag.String("version").pipe(
    Flag.withDescription(
      `cua-driver-rs release version to fetch (default: ${DEFAULT_CUA_DRIVER_VERSION}).`,
    ),
    Flag.optional,
  ),
  releaseBaseUrl: Flag.String("release-base-url").pipe(
    Flag.withDescription("Override release download base URL."),
    Flag.optional,
  ),
  output: Flag.String("output").pipe(
    Flag.withDescription("Destination path for the verified cua-driver(.exe) binary."),
  ),
  skipManifestDigest: Flag.Boolean("skip-manifest-digest").pipe(
    Flag.withDescription(
      "Allow fetching an unpinned cua-driver release without verifying SHA256SUMS against PINNED_CUA_DRIVER_SHA256SUMS_DIGESTS.",
    ),
    Flag.withDefault(false),
  ),
  verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription(
    "Download and verify the MIT-licensed cua-driver executable for AnyWork Desktop bundling.",
  ),
  Command.withHandler((input) =>
    Effect.gen(function* () {
      const hostPlatform = yield* HostProcess.Platform;
      const hostArch = yield* HostProcess.Architecture;
      const platform = Option.getOrElse(input.platform, () => detectDefaultPlatform(hostPlatform));
      const arch = Option.getOrElse(input.arch, () => detectDefaultArch(hostArch));
      const version = Option.getOrUndefined(input.version);
      const releaseBaseUrl = Option.getOrUndefined(input.releaseBaseUrl);
      yield* fetchCuaDriverBinary({
        platform,
        arch,
        outputPath: input.output,
        ...(version !== undefined ? { version } : {}),
        ...(releaseBaseUrl !== undefined ? { releaseBaseUrl } : {}),
        skipManifestDigest: input.skipManifestDigest,
        verbose: input.verbose,
      });
    }),
  ),
);

const cliRuntimeLayer = Layer.mergeAll(
  Logger.layer([Logger.consolePretty()]),
  NodeServices.layer,
  FetchHttpClient.layer,
);

if (import.meta.main) {
  Command.run(fetchCuaDriverCli, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(cliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
