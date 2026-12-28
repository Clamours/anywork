import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ComputerDriverRemoteTarget, computerDriverRemoteArchiveName } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  CuaDriverFetchError,
  fetchCuaDriverBinary,
  isValidNativeBinaryHeader,
  parseSha256Sums,
  selectVerifiedCuaDriverAsset,
  sha256Hex,
} from "./fetch-cua-driver.ts";
import { buildCuaDriverManifest } from "./publish-cua-driver-manifest.ts";

describe("fetch-cua-driver", () => {
  it("parses SHA256SUMS and selects platform-matching assets", () => {
    const manifest = [
      "f43bf5d289c9c3242eb8366bde6eef3712a7bc075158962afab4ee536fe9c368  cua-driver-rs-0.76.3-darwin-arm64.tar.gz",
      "3d9ee2ddd331b073cc38f99c9667cf86c35a322d41a940b8592ca4a92d5fbb87  *cua-driver-rs-0.76.3-windows-x86_64.zip",
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  ./cua-driver-rs-0.76.3-linux-x86_64-binary.tar.gz",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  cua-driver-rs-0.76.3-linux-x86_64.tar.gz",
    ].join("\n");

    const checksums = parseSha256Sums(manifest);
    assert.deepEqual(
      selectVerifiedCuaDriverAsset({
        platform: "mac",
        arch: "arm64",
        version: "0.76.3",
        checksums,
      }),
      {
        assetName: "cua-driver-rs-0.76.3-darwin-arm64.tar.gz",
        expectedSha256: "f43bf5d289c9c3242eb8366bde6eef3712a7bc075158962afab4ee536fe9c368",
      },
    );
    assert.deepEqual(
      selectVerifiedCuaDriverAsset({
        platform: "win",
        arch: "x64",
        version: "0.76.3",
        checksums,
      }),
      {
        assetName: "cua-driver-rs-0.76.3-windows-x86_64.zip",
        expectedSha256: "3d9ee2ddd331b073cc38f99c9667cf86c35a322d41a940b8592ca4a92d5fbb87",
      },
    );
    // Prefers -binary archive when both variants appear in SHA256SUMS.
    assert.deepEqual(
      selectVerifiedCuaDriverAsset({
        platform: "linux",
        arch: "x64",
        version: "0.76.3",
        checksums,
      }),
      {
        assetName: "cua-driver-rs-0.76.3-linux-x86_64-binary.tar.gz",
        expectedSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
    );
  });

  it("validates Mach-O, ELF, and PE native binary headers", () => {
    assert.isTrue(isValidNativeBinaryHeader("mac", new Uint8Array([0xcf, 0xfa, 0xed, 0xfe])));
    assert.isTrue(isValidNativeBinaryHeader("mac", new Uint8Array([0xca, 0xfe, 0xba, 0xbe])));
    assert.isFalse(isValidNativeBinaryHeader("mac", new Uint8Array([0x7f, 0x45, 0x4c, 0x46])));

    assert.isTrue(isValidNativeBinaryHeader("linux", new Uint8Array([0x7f, 0x45, 0x4c, 0x46])));
    assert.isFalse(isValidNativeBinaryHeader("linux", new Uint8Array([0x4d, 0x5a, 0x90, 0x00])));

    assert.isTrue(isValidNativeBinaryHeader("win", new Uint8Array([0x4d, 0x5a, 0x90, 0x00])));
    assert.isFalse(isValidNativeBinaryHeader("win", new Uint8Array([0x7f, 0x45, 0x4c, 0x46])));
  });

  it.effect(
    "downloads, verifies SHA-256, extracts only the MIT binary, and rejects tampered digests",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "fetch-cua-driver-test-" });
        const stageDir = path.join(root, "tar-stage");
        const archivePath = path.join(root, "cua-driver-rs-0.76.3-darwin-arm64.tar.gz");
        yield* fs.makeDirectory(stageDir, { recursive: true });

        // Mach-O 64-bit little-endian header bytes followed by test payload.
        const fakeMachO = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]);
        yield* fs.writeFile(path.join(stageDir, "cua-driver"), fakeMachO);
        // Unrelated file in archive must NOT be copied to output.
        yield* fs.writeFileString(path.join(stageDir, "README.txt"), "extra");

        const tarCmd =
          (yield* HostProcess.Platform) === "win32"
            ? "tar"
            : (yield* fs.exists("/usr/bin/tar").pipe(Effect.orElseSucceed(() => false)))
              ? "/usr/bin/tar"
              : "tar";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(
                tarCmd,
                ["-czf", archivePath, "-C", stageDir, "cua-driver", "README.txt"],
                { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
              ),
            );
            assert.equal(Number(yield* handle.exitCode), 0);
          }),
        );

        const archiveBytes = yield* fs.readFile(archivePath);
        const archiveDigest = sha256Hex(archiveBytes);
        const manifestBytes = new TextEncoder().encode(
          `${archiveDigest}  cua-driver-rs-0.76.3-darwin-arm64.tar.gz\n`,
        );

        const httpLayer = (overrideArchiveBytes?: Uint8Array) =>
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              if (request.url.endsWith("/SHA256SUMS")) {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(request, new Response(manifestBytes, { status: 200 })),
                );
              }
              if (request.url.endsWith("/cua-driver-rs-0.76.3-darwin-arm64.tar.gz")) {
                const payload = overrideArchiveBytes ?? archiveBytes;
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(Buffer.from(payload), { status: 200 }),
                  ),
                );
              }
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
              );
            }),
          );

        const outputBinary = path.join(root, "out", "cua-driver");
        const result = yield* fetchCuaDriverBinary({
          platform: "mac",
          arch: "arm64",
          version: "0.76.3",
          releaseBaseUrl: "https://mirror.example.test/releases",
          outputPath: outputBinary,
        }).pipe(Effect.provide(httpLayer()));

        assert.equal(result.assetName, "cua-driver-rs-0.76.3-darwin-arm64.tar.gz");
        assert.equal(result.archiveSha256, archiveDigest);
        assert.deepEqual(yield* fs.readFile(outputBinary), fakeMachO);
        assert.isFalse(yield* fs.exists(path.join(root, "out", "README.txt")));

        // Tampered archive bytes must fail SHA-256 verification.
        const tampered = new Uint8Array(archiveBytes);
        tampered[0] = (tampered[0] ?? 0) ^ 0xff;
        const mismatch = yield* Effect.flip(
          fetchCuaDriverBinary({
            platform: "mac",
            arch: "arm64",
            version: "0.76.3",
            releaseBaseUrl: "https://mirror.example.test/releases",
            outputPath: path.join(root, "out-bad", "cua-driver"),
          }).pipe(Effect.provide(httpLayer(tampered))),
        );
        assert.instanceOf(mismatch, CuaDriverFetchError);
        assert.include(mismatch.reason, "SHA-256 mismatch");
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "verifies all 6 packaged cua-driver archives, writes manifest.json and summary, and rejects corrupted sidecars",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "cua-driver-manifest-test-" });
        const inputDir = path.join(root, "dist");
        yield* fs.makeDirectory(inputDir, { recursive: true });

        const digests = new Map<string, string>();
        for (const target of ComputerDriverRemoteTarget.literals) {
          const fileName = computerDriverRemoteArchiveName(target);
          const payload = new TextEncoder().encode(`cua-archive-${target}`);
          const sha256 = sha256Hex(payload);
          digests.set(target, sha256);
          yield* fs.writeFile(path.join(inputDir, fileName), payload);
          yield* fs.writeFileString(path.join(inputDir, `${fileName}.sha256`), `${sha256}\n`);
        }

        const manifestPath = path.join(inputDir, "manifest.json");
        const summaryPath = path.join(root, "summary.md");
        const manifest = yield* buildCuaDriverManifest({
          inputDir,
          version: "0.76.3",
          outputPath: manifestPath,
          publicBaseUrl: "https://assets.anywork.im/cua-driver",
          summaryFile: summaryPath,
        });

        assert.equal(manifest.version, "0.76.3");
        assert.equal(manifest.targets["darwin-arm64"]?.sha256, digests.get("darwin-arm64"));
        const summary = yield* fs.readFileString(summaryPath);
        assert.include(summary, "CUA_DRIVER_PINNED_SHA256");
        assert.include(summary, digests.get("win32-x64")!);

        yield* fs.writeFileString(
          path.join(inputDir, `${computerDriverRemoteArchiveName("linux-x64")}.sha256`),
          `${"0".repeat(64)}\n`,
        );
        const mismatch = yield* Effect.flip(
          buildCuaDriverManifest({
            inputDir,
            version: "0.76.3",
            outputPath: manifestPath,
            publicBaseUrl: "https://assets.anywork.im/cua-driver",
          }),
        );
        assert.include(mismatch.message, "SHA-256 mismatch");
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
