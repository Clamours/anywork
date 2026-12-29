#!/usr/bin/env node
/**
 * Verifies all 6 packaged cua-driver archives and their `.sha256` sidecars,
 * generates `manifest.json`, and optionally appends a GitHub Actions step summary
 * with a ready-to-paste `CUA_DRIVER_PINNED_SHA256` map.
 */
// @effect-diagnostics nodeBuiltinImport:off -- SHA-256 streaming digest verification.
import * as NodeCrypto from "node:crypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  COMPUTER_DRIVER_BINARY_NAME_UNIX,
  COMPUTER_DRIVER_BINARY_NAME_WIN,
  CUA_DRIVER_RELEASE_VERSION,
  CUA_DRIVER_REMOTE_BASE_URL,
  ComputerDriverRemoteManifest,
  type ComputerDriverRemoteManifestEntry,
  ComputerDriverRemoteTarget,
  computerDriverRemoteArchiveName,
  computerDriverRemoteArchiveUrl,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as DateTime from "effect/DateTime";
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

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const encodeManifest = Schema.encodeSync(fromJsonStringPretty(ComputerDriverRemoteManifest));

export class CuaDriverManifestError extends Schema.TaggedError<CuaDriverManifestError>()(
  "CuaDriverManifestError",
  {
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

const isCuaDriverManifestError = Schema.is(CuaDriverManifestError);

function parseSidecarSha256(raw: string): string | null {
  const token = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? null;
  return token !== null && SHA256_HEX_PATTERN.test(token) ? token : null;
}

function formatPinnedSha256SummaryMarkdown(input: {
  readonly manifest: ComputerDriverRemoteManifest;
  readonly publicBaseUrl: string;
}): string {
  const lines: Array<string> = [
    `## MIT \`cua-driver\` \`${input.manifest.version}\``,
    "",
    "| Target | File | Size (MiB) | SHA-256 |",
    "| --- | --- | ---: | --- |",
  ];
  const pinnedLines: Array<string> = [
    "export const CUA_DRIVER_PINNED_SHA256: Readonly<",
    "  Partial<Record<ComputerDriverRemoteTarget, string>>",
    "> = {",
  ];
  for (const target of ComputerDriverRemoteTarget.literals) {
    const entry = input.manifest.targets[target];
    if (!entry) continue;
    const sizeMiB = (entry.byteLength / (1024 * 1024)).toFixed(1);
    const url = computerDriverRemoteArchiveUrl({
      baseUrl: input.publicBaseUrl,
      version: input.manifest.version,
      target,
    });
    lines.push(
      `| \`${target}\` | [\`${entry.file}\`](${url}) | ${sizeMiB} | \`${entry.sha256}\` |`,
    );
    pinnedLines.push(`  "${target}": "${entry.sha256}",`);
  }
  pinnedLines.push("};");
  lines.push(
    "",
    "### Optional compile-time pinned hashes (`packages/contracts/src/computer.ts`)",
    "",
    "```ts",
    ...pinnedLines,
    "```",
    "",
  );
  return lines.join("\n");
}

const hashFileSha256 = Effect.fn("cuaDriverManifest.hashFileSha256")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const hash = NodeCrypto.createHash("sha256");
  yield* fs.stream(filePath).pipe(
    Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))),
    Effect.mapError(
      (cause) =>
        new CuaDriverManifestError({
          message: `Failed to hash '${filePath}'.`,
          cause,
        }),
    ),
  );
  return hash.digest("hex");
});

export function validatePackagedArchiveEntries(
  archivePath: string,
  target: ComputerDriverRemoteTarget,
  entries: ReadonlyArray<string>,
): Effect.Effect<void, CuaDriverManifestError> {
  const expectedBinary = target.startsWith("win32-")
    ? COMPUTER_DRIVER_BINARY_NAME_WIN
    : COMPUTER_DRIVER_BINARY_NAME_UNIX;
  if (entries.length === 0) {
    return Effect.fail(
      new CuaDriverManifestError({
        message: `Archive '${archivePath}' contains no entries.`,
      }),
    );
  }
  let foundBinary = false;
  for (const entry of entries) {
    const segments = entry.split(/[/\\]/u);
    if (
      entry.startsWith("/") ||
      entry.startsWith("\\") ||
      /^[A-Za-z]:/u.test(entry) ||
      segments.includes("..")
    ) {
      return Effect.fail(
        new CuaDriverManifestError({
          message: `Archive '${archivePath}' contains unsafe path entry '${entry}'.`,
        }),
      );
    }
    if (segments.some((segment) => segment.startsWith("._"))) {
      return Effect.fail(
        new CuaDriverManifestError({
          message: `Archive '${archivePath}' contains macOS AppleDouble metadata entry '${entry}'.`,
        }),
      );
    }
    if (segments.at(-1) === expectedBinary) {
      foundBinary = true;
    }
  }
  if (!foundBinary) {
    return Effect.fail(
      new CuaDriverManifestError({
        message: `Archive '${archivePath}' does not contain expected binary '${expectedBinary}'.`,
      }),
    );
  }
  return Effect.void;
}

const validatePackagedArchive = Effect.fn("cuaDriverManifest.validatePackagedArchive")(function* (
  archivePath: string,
  target: ComputerDriverRemoteTarget,
) {
  const fs = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let tarCommand = "tar";
  if (hostPlatform === "win32") {
    const winTar = windowsSystemTar();
    if (yield* fs.exists(winTar).pipe(Effect.orElseSucceed(() => false))) {
      tarCommand = winTar;
    }
  } else if (yield* fs.exists("/usr/bin/tar").pipe(Effect.orElseSucceed(() => false))) {
    tarCommand = "/usr/bin/tar";
  }

  const stdout = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(tarCommand, ["-tzf", archivePath], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [out, err, code] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode.pipe(Effect.map(Number)),
        ],
        { concurrency: "unbounded" },
      );
      if (code !== 0) {
        return yield* new CuaDriverManifestError({
          message: `Archive '${archivePath}' failed tar inspection (exit ${code}): ${(err || out).trim()}`,
        });
      }
      return out;
    }),
  ).pipe(
    Effect.mapError((cause) =>
      isCuaDriverManifestError(cause)
        ? cause
        : new CuaDriverManifestError({
            message: `Failed to inspect archive '${archivePath}'.`,
            cause,
          }),
    ),
  );

  const entries = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  yield* validatePackagedArchiveEntries(archivePath, target, entries);
});

export const buildCuaDriverManifest = Effect.fn("cuaDriverManifest.build")(function* (input: {
  readonly inputDir: string;
  readonly version: string;
  readonly outputPath: string;
  readonly publicBaseUrl: string;
  readonly summaryFile?: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolvedInputDir = path.resolve(input.inputDir);
  const targets: Record<string, ComputerDriverRemoteManifestEntry> = {};

  for (const target of ComputerDriverRemoteTarget.literals) {
    const fileName = computerDriverRemoteArchiveName(target);
    const archivePath = path.join(resolvedInputDir, fileName);
    const sidecarPath = `${archivePath}.sha256`;

    const stat = yield* fs.stat(archivePath).pipe(
      Effect.mapError(
        (cause) =>
          new CuaDriverManifestError({
            message: `Missing required cua-driver archive '${fileName}' in '${resolvedInputDir}'.`,
            cause,
          }),
      ),
    );
    if (stat.type !== "File" || Number(stat.size) <= 0) {
      return yield* new CuaDriverManifestError({
        message: `cua-driver archive '${fileName}' must be a non-empty file.`,
      });
    }

    const sidecarRaw = yield* fs.readFileString(sidecarPath).pipe(
      Effect.mapError(
        (cause) =>
          new CuaDriverManifestError({
            message: `Missing required checksum sidecar '${fileName}.sha256' in '${resolvedInputDir}'.`,
            cause,
          }),
      ),
    );
    const expectedSha256 = parseSidecarSha256(sidecarRaw);
    if (expectedSha256 === null) {
      return yield* new CuaDriverManifestError({
        message: `Checksum sidecar '${fileName}.sha256' does not contain a valid SHA-256 hex digest.`,
      });
    }

    const actualSha256 = yield* hashFileSha256(archivePath);
    if (actualSha256 !== expectedSha256) {
      return yield* new CuaDriverManifestError({
        message: `SHA-256 mismatch for '${fileName}': sidecar has ${expectedSha256}, computed ${actualSha256}.`,
      });
    }

    yield* validatePackagedArchive(archivePath, target);

    targets[target] = {
      file: fileName,
      sha256: actualSha256,
      byteLength: Number(stat.size),
    };
  }

  const generatedAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const manifest: ComputerDriverRemoteManifest = {
    version: input.version,
    generatedAt,
    targets,
  };

  const resolvedOutput = path.resolve(input.outputPath);
  yield* fs.makeDirectory(path.dirname(resolvedOutput), { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new CuaDriverManifestError({
          message: `Failed to create manifest directory for '${resolvedOutput}'.`,
          cause,
        }),
    ),
  );
  yield* fs.writeFileString(resolvedOutput, `${encodeManifest(manifest)}\n`).pipe(
    Effect.mapError(
      (cause) =>
        new CuaDriverManifestError({
          message: `Failed to write manifest '${resolvedOutput}'.`,
          cause,
        }),
    ),
  );

  if (input.summaryFile && input.summaryFile.trim().length > 0) {
    const summaryMarkdown = formatPinnedSha256SummaryMarkdown({
      manifest,
      publicBaseUrl: input.publicBaseUrl,
    });
    const existing = yield* fs
      .readFileString(input.summaryFile)
      .pipe(Effect.orElseSucceed(() => ""));
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    yield* fs.writeFileString(input.summaryFile, `${existing}${prefix}${summaryMarkdown}`).pipe(
      Effect.mapError(
        (cause) =>
          new CuaDriverManifestError({
            message: `Failed to write summary file '${input.summaryFile}'.`,
            cause,
          }),
      ),
    );
  }

  yield* Effect.log(
    `[cua-driver] Verified ${String(ComputerDriverRemoteTarget.literals.length)} targets and wrote ${resolvedOutput}.`,
  );
  return manifest;
});

const publishManifestCli = Command.make("publish-cua-driver-manifest", {
  inputDir: Flag.String("input-dir").pipe(
    Flag.withDescription(
      "Directory containing all 6 cua-driver-<target>.tar.gz and .sha256 files.",
    ),
  ),
  version: Flag.String("version").pipe(
    Flag.withDescription(`cua-driver release version (defaults to ${CUA_DRIVER_RELEASE_VERSION}).`),
    Flag.withDefault(CUA_DRIVER_RELEASE_VERSION),
  ),
  output: Flag.String("output").pipe(
    Flag.withDescription("Output path for manifest.json (defaults to <input-dir>/manifest.json)."),
    Flag.optional,
  ),
  publicBaseUrl: Flag.String("public-base-url").pipe(
    Flag.withDescription(
      `Public base URL prefix for summary links (defaults to ${CUA_DRIVER_REMOTE_BASE_URL}).`,
    ),
    Flag.withDefault(CUA_DRIVER_REMOTE_BASE_URL),
  ),
  summaryFile: Flag.String("summary-file").pipe(
    Flag.withDescription("Optional path (e.g. $GITHUB_STEP_SUMMARY) to append a Markdown summary."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Verify 6-platform MIT cua-driver archives and emit manifest.json for R2 publishing.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const outputPath = Option.getOrElse(flags.output, () =>
        path.join(flags.inputDir, "manifest.json"),
      );
      yield* buildCuaDriverManifest({
        inputDir: flags.inputDir,
        version: flags.version,
        outputPath,
        publicBaseUrl: flags.publicBaseUrl,
        summaryFile: Option.getOrUndefined(flags.summaryFile),
      });
    }),
  ),
);

const cliRuntimeLayer = Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer);

if (import.meta.main) {
  Command.run(publishManifestCli, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(cliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
