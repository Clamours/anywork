#!/usr/bin/env node
/**
 * Verifies all 6 prebuilt Office Python runtime archives and their `.sha256` sidecars,
 * generates `manifest.json`, and optionally writes a GitHub Actions step summary with
 * a ready-to-paste `OFFICE_RUNTIME_PINNED_SHA256` map.
 */
// @effect-diagnostics nodeBuiltinImport:off -- SHA-256 streaming digest verification.
import * as NodeCrypto from "node:crypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  OFFICE_RUNTIME_PYTHON_PACKAGES,
  OFFICE_RUNTIME_PYTHON_VERSION,
  OFFICE_RUNTIME_RELEASE_VERSION,
  OFFICE_RUNTIME_REMOTE_BASE_URL,
  OfficeRuntimeRemoteManifest,
  type OfficeRuntimeRemoteManifestEntry,
  OfficeRuntimeRemoteTarget,
  officeRuntimeRemoteArchiveName,
  officeRuntimeRemoteArchiveUrl,
} from "@t3tools/contracts";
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

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const encodeManifest = Schema.encodeSync(fromJsonStringPretty(OfficeRuntimeRemoteManifest));

export class OfficeRuntimeManifestError extends Schema.TaggedError<OfficeRuntimeManifestError>()(
  "OfficeRuntimeManifestError",
  {
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export function parseSidecarSha256(raw: string): string | null {
  const token = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? null;
  return token !== null && SHA256_HEX_PATTERN.test(token) ? token : null;
}

export function formatPinnedSha256SummaryMarkdown(input: {
  readonly manifest: OfficeRuntimeRemoteManifest;
  readonly publicBaseUrl: string;
}): string {
  const lines: Array<string> = [
    `## Office Python Runtime \`${input.manifest.version}\``,
    "",
    "| Target | File | Size (MiB) | SHA-256 |",
    "| --- | --- | ---: | --- |",
  ];
  const pinnedLines: Array<string> = [
    "export const OFFICE_RUNTIME_PINNED_SHA256: Readonly<",
    "  Partial<Record<OfficeRuntimeRemoteTarget, string>>",
    "> = {",
  ];
  for (const target of OfficeRuntimeRemoteTarget.literals) {
    const entry = input.manifest.targets[target];
    if (!entry) continue;
    const sizeMiB = (entry.byteLength / (1024 * 1024)).toFixed(1);
    const url = officeRuntimeRemoteArchiveUrl({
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
    "### Optional compile-time pinned hashes (`packages/contracts/src/officeRuntime.ts`)",
    "",
    "```ts",
    ...pinnedLines,
    "```",
    "",
  );
  return lines.join("\n");
}

const hashFileSha256 = Effect.fn("officeRuntimeManifest.hashFileSha256")(function* (
  filePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const hash = NodeCrypto.createHash("sha256");
  yield* fs.stream(filePath).pipe(
    Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))),
    Effect.mapError(
      (cause) =>
        new OfficeRuntimeManifestError({
          message: `Failed to hash '${filePath}'.`,
          cause,
        }),
    ),
  );
  return hash.digest("hex");
});

export const buildOfficeRuntimeManifest = Effect.fn("officeRuntimeManifest.build")(
  function* (input: {
    readonly inputDir: string;
    readonly version: string;
    readonly outputPath: string;
    readonly publicBaseUrl: string;
    readonly summaryFile?: string | undefined;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolvedInputDir = path.resolve(input.inputDir);
    const targets: Record<string, OfficeRuntimeRemoteManifestEntry> = {};

    for (const target of OfficeRuntimeRemoteTarget.literals) {
      const fileName = officeRuntimeRemoteArchiveName(target);
      const archivePath = path.join(resolvedInputDir, fileName);
      const sidecarPath = `${archivePath}.sha256`;

      const stat = yield* fs.stat(archivePath).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeManifestError({
              message: `Missing required runtime archive '${fileName}' in '${resolvedInputDir}'.`,
              cause,
            }),
        ),
      );
      if (stat.type !== "File" || Number(stat.size) <= 0) {
        return yield* new OfficeRuntimeManifestError({
          message: `Runtime archive '${fileName}' must be a non-empty file.`,
        });
      }

      const sidecarRaw = yield* fs.readFileString(sidecarPath).pipe(
        Effect.mapError(
          (cause) =>
            new OfficeRuntimeManifestError({
              message: `Missing required checksum sidecar '${fileName}.sha256' in '${resolvedInputDir}'.`,
              cause,
            }),
        ),
      );
      const expectedSha256 = parseSidecarSha256(sidecarRaw);
      if (expectedSha256 === null) {
        return yield* new OfficeRuntimeManifestError({
          message: `Checksum sidecar '${fileName}.sha256' does not contain a valid SHA-256 hex digest.`,
        });
      }

      const actualSha256 = yield* hashFileSha256(archivePath);
      if (actualSha256 !== expectedSha256) {
        return yield* new OfficeRuntimeManifestError({
          message: `SHA-256 mismatch for '${fileName}': sidecar has ${expectedSha256}, computed ${actualSha256}.`,
        });
      }

      targets[target] = {
        file: fileName,
        sha256: actualSha256,
        byteLength: Number(stat.size),
      };
    }

    const generatedAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
    const manifest: OfficeRuntimeRemoteManifest = {
      version: input.version,
      pythonVersion: OFFICE_RUNTIME_PYTHON_VERSION,
      packages: [...OFFICE_RUNTIME_PYTHON_PACKAGES],
      generatedAt,
      targets,
    };

    const resolvedOutput = path.resolve(input.outputPath);
    yield* fs.makeDirectory(path.dirname(resolvedOutput), { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeManifestError({
            message: `Failed to create manifest directory for '${resolvedOutput}'.`,
            cause,
          }),
      ),
    );
    yield* fs.writeFileString(resolvedOutput, `${encodeManifest(manifest)}\n`).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeRuntimeManifestError({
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
            new OfficeRuntimeManifestError({
              message: `Failed to write summary file '${input.summaryFile}'.`,
              cause,
            }),
        ),
      );
    }

    yield* Effect.log(
      `[office-runtime] Verified ${String(OfficeRuntimeRemoteTarget.literals.length)} targets and wrote ${resolvedOutput}.`,
    );
    return manifest;
  },
);

const publishManifestCli = Command.make("publish-office-runtime-manifest", {
  inputDir: Flag.String("input-dir").pipe(
    Flag.withDescription(
      "Directory containing all 6 office-runtime-<target>.tar.gz and .sha256 files.",
    ),
  ),
  version: Flag.String("version").pipe(
    Flag.withDescription(
      `Office runtime release version (defaults to ${OFFICE_RUNTIME_RELEASE_VERSION}).`,
    ),
    Flag.withDefault(OFFICE_RUNTIME_RELEASE_VERSION),
  ),
  output: Flag.String("output").pipe(
    Flag.withDescription("Output path for manifest.json (defaults to <input-dir>/manifest.json)."),
    Flag.optional,
  ),
  publicBaseUrl: Flag.String("public-base-url").pipe(
    Flag.withDescription(
      `Public base URL prefix for summary links (defaults to ${OFFICE_RUNTIME_REMOTE_BASE_URL}).`,
    ),
    Flag.withDefault(OFFICE_RUNTIME_REMOTE_BASE_URL),
  ),
  summaryFile: Flag.String("summary-file").pipe(
    Flag.withDescription("Optional path (e.g. $GITHUB_STEP_SUMMARY) to append a Markdown summary."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Verify 6-platform Office runtime archives and emit manifest.json for R2 publishing.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const outputPath = Option.getOrElse(flags.output, () =>
        path.join(flags.inputDir, "manifest.json"),
      );
      yield* buildOfficeRuntimeManifest({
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
