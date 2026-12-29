// @effect-diagnostics-next-line nodeBuiltinImport:off -- SHA-256 fixture digests for R2 cua-driver download tests.
import * as NodeCrypto from "node:crypto";
import {
  ANYWORK_CUA_DRIVER_PATH_ENV,
  computerDriverRemoteArchiveName,
  resolveComputerDriverRemoteTarget,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { candidateTarExecutablePaths } from "../office/OfficeRuntimeService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ComputerRuntimeService,
  type ComputerRuntimeServiceOptions,
  layerWithOptions,
} from "./ComputerRuntimeService.ts";

const unreachableHttpClientLayer = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request,
          cause: new Error("Unexpected network request in offline ComputerRuntimeService test"),
        }),
      }),
    ),
  ),
);

const makeRuntimeLayer = (
  baseDir: string,
  options: ComputerRuntimeServiceOptions,
  mode: "desktop" | "web" = "desktop",
  cuaDriverPath?: string,
  httpClientLayer: Layer.Layer<HttpClient.HttpClient> = unreachableHttpClientLayer,
) => {
  const hostPlatform: NodeJS.Platform =
    options.platform === "win32" ? "win32" : options.platform === "linux" ? "linux" : "darwin";
  return layerWithOptions({
    remoteBaseUrl: null,
    ...options,
  }).pipe(
    Layer.provide(httpClientLayer),
    Layer.provide(
      Layer.effect(
        ServerConfig.ServerConfig,
        Effect.gen(function* () {
          const base = yield* ServerConfig.ServerConfig;
          return {
            ...base,
            mode,
            ...(cuaDriverPath === undefined ? {} : { cuaDriverPath }),
          };
        }),
      ).pipe(Layer.provide(ServerConfig.layerTest(baseDir, { prefix: "computer-runtime-test-" }))),
    ),
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        computerUse: { enabled: true, deliveryMode: "background" },
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, hostPlatform),
        Layer.succeed(HostProcess.Architecture, (options.arch ?? "arm64") as NodeJS.Architecture),
        Layer.succeed(HostProcess.Environment, options.env ?? {}),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );
};

describe("ComputerRuntimeService", () => {
  it.effect("prefers override env over bundled desktop resources and PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "computer-runtime-priority-" });
      const overrideBin = path.join(tempDir, "override-cua-driver");
      const bundledDir = path.join(tempDir, "resources", "bin");
      const bundledBin = path.join(bundledDir, "cua-driver");
      const pathDir = path.join(tempDir, "path-bin");
      const pathBin = path.join(pathDir, "cua-driver");

      yield* fs.makeDirectory(bundledDir, { recursive: true });
      yield* fs.makeDirectory(pathDir, { recursive: true });
      yield* fs.writeFileString(overrideBin, "#!/bin/sh\n");
      yield* fs.writeFileString(bundledBin, "#!/bin/sh\n");
      yield* fs.writeFileString(pathBin, "#!/bin/sh\n");

      const probeDriver = () =>
        Effect.succeed({
          version: "0.4.2",
          doctorExitCode: 0,
          doctorStdout: JSON.stringify({
            permissions: { accessibility: true, screen_recording: true },
            capabilities: { background_delivery: true },
          }),
          doctorStderr: "",
          doctorJson: {
            permissions: { accessibility: true, screen_recording: true },
            capabilities: { background_delivery: true },
          },
        });

      const overrideResolved = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.resolveBinary),
        Effect.provide(
          makeRuntimeLayer(tempDir, {
            platform: "darwin",
            resourcesPath: path.join(tempDir, "resources"),
            env: { [ANYWORK_CUA_DRIVER_PATH_ENV]: overrideBin, PATH: pathDir },
            probeDriver,
          }),
        ),
      );
      expect(overrideResolved).toEqual({ source: "override", path: overrideBin });

      const bundledResolved = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.resolveBinary),
        Effect.provide(
          makeRuntimeLayer(tempDir, {
            platform: "darwin",
            resourcesPath: path.join(tempDir, "resources"),
            env: { PATH: pathDir },
            probeDriver,
          }),
        ),
      );
      expect(bundledResolved).toEqual({ source: "bundled", path: bundledBin });

      const bootstrapBin = path.join(tempDir, "desktop-bootstrap", "cua-driver");
      yield* fs.makeDirectory(path.dirname(bootstrapBin), { recursive: true });
      yield* fs.writeFileString(bootstrapBin, "#!/bin/sh\n");

      const bootstrapResolved = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.resolveBinary),
        Effect.provide(
          makeRuntimeLayer(
            tempDir,
            {
              platform: "darwin",
              resourcesPath: path.join(tempDir, "missing-resources"),
              env: { PATH: pathDir },
              probeDriver,
            },
            "desktop",
            bootstrapBin,
          ),
        ),
      );
      expect(bootstrapResolved).toEqual({ source: "bundled", path: bootstrapBin });

      const overrideOverBootstrap = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.resolveBinary),
        Effect.provide(
          makeRuntimeLayer(
            tempDir,
            {
              platform: "darwin",
              resourcesPath: path.join(tempDir, "missing-resources"),
              env: { [ANYWORK_CUA_DRIVER_PATH_ENV]: overrideBin, PATH: pathDir },
              probeDriver,
            },
            "desktop",
            bootstrapBin,
          ),
        ),
      );
      expect(overrideOverBootstrap).toEqual({ source: "override", path: overrideBin });

      const pathResolved = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.resolveBinary),
        Effect.provide(
          makeRuntimeLayer(tempDir, {
            platform: "darwin",
            resourcesPath: path.join(tempDir, "missing-resources"),
            env: { PATH: pathDir },
            probeDriver,
          }),
        ),
      );
      expect(pathResolved).toEqual({ source: "path", path: pathBin });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports macOS TCC permission gaps with desktop vs terminal guidance", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "computer-runtime-mac-" });
      const bundledDir = path.join(tempDir, "resources", "bin");
      yield* fs.makeDirectory(bundledDir, { recursive: true });
      yield* fs.writeFileString(path.join(bundledDir, "cua-driver"), "#!/bin/sh\n");

      const status = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.getStatus({ refresh: true })),
        Effect.provide(
          makeRuntimeLayer(
            tempDir,
            {
              platform: "darwin",
              resourcesPath: path.join(tempDir, "resources"),
              env: { TERM_PROGRAM: "Apple_Terminal" },
              probeDriver: () =>
                Effect.succeed({
                  version: "0.4.2",
                  doctorExitCode: 1,
                  doctorStdout: "",
                  doctorStderr: "Accessibility: denied\nScreen Recording: ok",
                  doctorJson: {
                    permissions: { accessibility: false, screen_recording: true },
                    capabilities: { background_delivery: true },
                  },
                }),
            },
            "web",
          ),
        ),
      );

      expect(status.available).toBe(false);
      expect(status.binarySource).toBe("bundled");
      expect(status.permissions.accessibility).toBe(false);
      expect(status.permissions.screenRecording).toBe(true);
      expect(status.permissions.macTccOwnerHint).toBe("terminal");
      expect(status.diagnostics.some((line) => line.includes("terminal app"))).toBe(true);

      // cua-driver 0.76.3 `doctor --json` emits probes with "permission rows: not checked" and no
      // permissions booleans; it must not falsely assume accessibility/screenRecording are granted.
      const uncheckedStatus = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.getStatus({ refresh: true })),
        Effect.provide(
          makeRuntimeLayer(
            tempDir,
            {
              platform: "darwin",
              resourcesPath: path.join(tempDir, "resources"),
              probeDriver: () =>
                Effect.succeed({
                  version: "cua-driver 0.76.3",
                  doctorExitCode: 0,
                  doctorStdout: JSON.stringify({
                    ok: true,
                    probes: [
                      {
                        label: "permission rows",
                        message: "not checked: requires Full Disk Access",
                        status: "ok",
                      },
                    ],
                  }),
                  doctorStderr: "",
                  doctorJson: {
                    ok: true,
                    probes: [
                      {
                        label: "permission rows",
                        message: "not checked: requires Full Disk Access",
                        status: "ok",
                      },
                    ],
                  },
                }),
            },
            "desktop",
          ),
        ),
      );
      expect(uncheckedStatus.permissions.accessibility).toBeNull();
      expect(uncheckedStatus.permissions.screenRecording).toBeNull();

      // Single-line text fallback must not cross-match "NOT granted" onto Screen Recording.
      const singleLineStatus = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.getStatus({ refresh: true })),
        Effect.provide(
          makeRuntimeLayer(
            tempDir,
            {
              platform: "darwin",
              resourcesPath: path.join(tempDir, "resources"),
              probeDriver: () =>
                Effect.succeed({
                  version: "cua-driver 0.76.3",
                  doctorExitCode: 1,
                  doctorStdout: "Accessibility: NOT granted. Screen Recording: granted.",
                  doctorStderr: "",
                }),
            },
            "desktop",
          ),
        ),
      );
      expect(singleLineStatus.permissions.accessibility).toBe(false);
      expect(singleLineStatus.permissions.screenRecording).toBe(true);

      // Binary that fails all probes (version=null, doctorExitCode=null) must report available=false.
      const brokenBinaryStatus = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.getStatus({ refresh: true })),
        Effect.provide(
          makeRuntimeLayer(
            tempDir,
            {
              platform: "darwin",
              resourcesPath: path.join(tempDir, "resources"),
              probeDriver: () =>
                Effect.succeed({
                  version: null,
                  doctorExitCode: null,
                  doctorStdout: "",
                  doctorStderr: "Failed to execute cua-driver doctor.",
                }),
            },
            "desktop",
          ),
        ),
      );
      expect(brokenBinaryStatus.available).toBe(false);
      expect(brokenBinaryStatus.degradedReason).toContain("could not be executed");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("probes real macOS host TCC permissions via embedded MCP check_permissions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "computer-runtime-mac-mcp-" });
      const fakeBin = path.join(tempDir, "cua-driver");
      const scriptPath = path.join(tempDir, "probe-stub.cjs");
      yield* fs.writeFileString(fakeBin, "stub");
      yield* fs.writeFileString(
        scriptPath,
        `
const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("cua-driver 0.76.3\\n");
  process.exit(0);
}
if (args[0] === "mcp" && args.includes("--direct") && args.includes("--embedded")) {
  const readline = require("node:readline");
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
  rl.on("line", (line) => {
    const req = JSON.parse(line);
    if (req.method === "initialize") {
      send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } });
    } else if (req.method === "tools/call" && req.params.name === "check_permissions") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [
            {
              type: "text",
              text: [
                "❌ Accessibility: NOT granted.",
                "✅ Screen Recording: granted.",
                "ℹ️ Direct ScreenCaptureKit readiness was not probed because this is a staged or read-only check. Run \`cua-driver permissions grant\` to request and verify direct capture explicitly.",
                "ℹ️ Embedded mode: status reflects the HOST app's TCC grant. If a permission is missing, the host must request it — the driver will not prompt.",
              ].join("\\n"),
            },
          ],
          structuredContent: { accessibility: false, screen_recording: true },
        },
      });
    }
  });
  return;
}
process.exit(1);
`,
      );

      const redirectSpawnerLayer = Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.gen(function* () {
          const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          return ChildProcessSpawner.make((command) => {
            if (ChildProcess.isStandardCommand(command) && command.command === fakeBin) {
              return realSpawner.spawn(
                ChildProcess.make(process.execPath, [scriptPath, ...command.args], command.options),
              );
            }
            return realSpawner.spawn(command);
          });
        }),
      ).pipe(Layer.provide(NodeServices.layer));

      const status = yield* ComputerRuntimeService.pipe(
        Effect.flatMap((service) => service.getStatus({ refresh: true })),
        Effect.provide(
          layerWithOptions({
            platform: "darwin",
            remoteBaseUrl: null,
            env: { [ANYWORK_CUA_DRIVER_PATH_ENV]: fakeBin },
          }).pipe(
            Layer.provide(unreachableHttpClientLayer),
            Layer.provide(ServerConfig.layerTest(tempDir, { prefix: "computer-mac-probe-" })),
            Layer.provide(
              ServerSettings.ServerSettingsService.layerTest({
                computerUse: { enabled: true, deliveryMode: "background" },
              }),
            ),
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "darwin"),
                Layer.succeed(HostProcess.Architecture, "arm64"),
                Layer.succeed(HostProcess.Environment, { [ANYWORK_CUA_DRIVER_PATH_ENV]: fakeBin }),
              ),
            ),
            Layer.provide(redirectSpawnerLayer),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );

      expect(status.version).toBe("cua-driver 0.76.3");
      expect(status.available).toBe(false);
      expect(status.permissions.accessibility).toBe(false);
      expect(status.permissions.screenRecording).toBe(true);
      expect(status.diagnostics.some((line) => line.includes("permissions grant"))).toBe(false);
      expect(status.diagnostics.some((line) => line.includes("Embedded mode:"))).toBe(false);
      expect(status.diagnostics.some((line) => line.includes("❌"))).toBe(false);
      expect(status.diagnostics.some((line) => line.includes("Grant Accessibility"))).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "degrades Windows and native Wayland Linux sessions cleanly to foreground delivery",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "computer-runtime-degrade-" });
        const winBin = path.join(tempDir, "resources", "bin", "cua-driver.exe");
        const linuxBin = path.join(tempDir, "resources", "bin", "cua-driver");
        yield* fs.makeDirectory(path.dirname(winBin), { recursive: true });
        yield* fs.writeFileString(winBin, "exe");
        yield* fs.writeFileString(linuxBin, "elf");

        const winStatus = yield* ComputerRuntimeService.pipe(
          Effect.flatMap((service) => service.getStatus({ refresh: true })),
          Effect.provide(
            makeRuntimeLayer(tempDir, {
              platform: "win32",
              resourcesPath: path.join(tempDir, "resources"),
              probeDriver: () =>
                Effect.succeed({
                  version: "0.4.2",
                  doctorExitCode: 0,
                  doctorStdout: "",
                  doctorStderr: "",
                  doctorJson: {
                    permissions: { uia: true },
                    capabilities: { background_delivery: false },
                  },
                }),
            }),
          ),
        );
        expect(winStatus.available).toBe(true);
        expect(winStatus.permissions.uiaReady).toBe(true);
        expect(winStatus.effectiveDeliveryMode).toBe("foreground");
        expect(winStatus.degradedReason).toContain("Windows background delivery");

        const linuxStatus = yield* ComputerRuntimeService.pipe(
          Effect.flatMap((service) => service.getStatus({ refresh: true })),
          Effect.provide(
            makeRuntimeLayer(tempDir, {
              platform: "linux",
              resourcesPath: path.join(tempDir, "resources"),
              env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
              probeDriver: () =>
                Effect.succeed({
                  version: "0.4.2",
                  doctorExitCode: 0,
                  doctorStdout: "",
                  doctorStderr: "",
                  doctorJson: {
                    permissions: { at_spi: true },
                    capabilities: { background_delivery: true },
                  },
                }),
            }),
          ),
        );
        expect(linuxStatus.available).toBe(true);
        expect(linuxStatus.permissions.linuxDisplayServer).toBe("wayland");
        expect(linuxStatus.effectiveDeliveryMode).toBe("foreground");
        expect(linuxStatus.degradedReason).toContain("Wayland");

        // Changing preferred deliveryMode from background -> foreground must invalidate cached degradedReason.
        let probeCalls = 0;
        const winLayer = layerWithOptions({
          remoteBaseUrl: null,
          platform: "win32",
          resourcesPath: path.join(tempDir, "resources"),
          probeDriver: () =>
            Effect.sync(() => {
              probeCalls += 1;
              return {
                version: "0.76.3",
                doctorExitCode: 0,
                doctorStdout: "",
                doctorStderr: "",
                doctorJson: {
                  permissions: { uia: true },
                  capabilities: { background_delivery: false },
                },
              };
            }),
        }).pipe(
          Layer.provide(unreachableHttpClientLayer),
          Layer.provide(ServerConfig.layerTest(tempDir, { prefix: "computer-cache-mode-" })),
          Layer.provideMerge(
            ServerSettings.ServerSettingsService.layerTest({
              computerUse: { enabled: true, deliveryMode: "background" },
            }),
          ),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Platform, "win32"),
              Layer.succeed(HostProcess.Architecture, "x64"),
              Layer.succeed(HostProcess.Environment, {}),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const runtime = yield* ComputerRuntimeService;
          const settings = yield* ServerSettings.ServerSettingsService;
          const bg = yield* runtime.getStatus();
          expect(bg.degradedReason).toContain("Windows background delivery");
          expect(probeCalls).toBe(1);

          // Same preference hits cache without re-probing.
          yield* runtime.getStatus();
          expect(probeCalls).toBe(1);

          // Switching preference to foreground invalidates cache and clears degradedReason.
          yield* settings.updateSettings({ computerUse: { deliveryMode: "foreground" } });
          const fg = yield* runtime.getStatus();
          expect(fg.degradedReason).toBeNull();
          expect(probeCalls).toBe(2);
        }).pipe(Effect.provide(winLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "downloads, verifies SHA-256 and native binary header, caches cua-driver from R2 on demand, and rejects tampered digests",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const hostPlatform = yield* HostProcess.Platform;
        const hostArch = yield* HostProcess.Architecture;
        const remoteTarget = resolveComputerDriverRemoteTarget(hostPlatform, hostArch);
        if (remoteTarget === null) return;

        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cua-r2-" });
        const baseDir = path.join(tmp, "base");
        const stageDir = path.join(tmp, "stage");
        yield* fs.makeDirectory(stageDir, { recursive: true });

        const binaryName = hostPlatform === "win32" ? "cua-driver.exe" : "cua-driver";
        const nativeHeader =
          hostPlatform === "darwin"
            ? new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01])
            : hostPlatform === "win32"
              ? new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00])
              : new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
        yield* fs.writeFile(path.join(stageDir, binaryName), nativeHeader);
        yield* fs.writeFileString(path.join(stageDir, "README.txt"), "ignored");

        const archivePath = path.join(tmp, "cua-driver.tar.gz");
        const tarCandidates = candidateTarExecutablePaths({
          platform: hostPlatform === "win32" ? "win32" : "darwin",
          env: process.env,
          path,
        });
        let tarCommand = "tar";
        for (const candidate of tarCandidates) {
          if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
            tarCommand = candidate;
            break;
          }
        }
        yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(
                tarCommand,
                ["-czf", archivePath, "-C", stageDir, binaryName, "README.txt"],
                { stdout: "pipe", stderr: "pipe" },
              ),
            );
            assert.strictEqual(Number(yield* handle.exitCode), 0);
          }),
        );
        const archiveBytes = yield* fs.readFile(archivePath);
        const archiveSha256 = NodeCrypto.createHash("sha256").update(archiveBytes).digest("hex");
        const archiveFileName = computerDriverRemoteArchiveName(remoteTarget);
        const remoteBaseUrl = "https://assets.anywork.im/cua-driver";
        const expectedArchiveUrl = `${remoteBaseUrl}/0.76.3/${archiveFileName}`;
        const expectedHashUrl = `${expectedArchiveUrl}.sha256`;

        const requestedUrls: Array<string> = [];
        let mode: "ok" | "corrupt" | "not_found" = "ok";
        const mockHttpLayer = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requestedUrls.push(request.url);
            if (mode === "not_found") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
              );
            }
            if (request.url === expectedHashUrl) {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(`${archiveSha256}  ${archiveFileName}\n`, { status: 200 }),
                ),
              );
            }
            if (request.url === expectedArchiveUrl) {
              const body =
                mode === "corrupt"
                  ? new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xba, 0xad])
                  : archiveBytes;
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(body, {
                    status: 200,
                    headers: { "content-length": String(body.byteLength) },
                  }),
                ),
              );
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
            );
          }),
        );

        const probeDriver = () =>
          Effect.succeed({
            version: "0.76.3",
            doctorExitCode: 0,
            doctorStdout: "",
            doctorStderr: "",
            doctorJson: {
              permissions: { accessibility: true, screen_recording: true, uia: true, at_spi: true },
              capabilities: { background_delivery: true },
            },
          });

        const makeRemoteLayer = (overrides?: {
          readonly pinnedSha256ByTarget?: Partial<Record<typeof remoteTarget, string>>;
        }) =>
          layerWithOptions({
            platform:
              hostPlatform === "win32" ? "win32" : hostPlatform === "linux" ? "linux" : "darwin",
            arch: hostArch,
            resourcesPath: path.join(tmp, "empty-resources"),
            execPath: path.join(tmp, "empty-exec", "node"),
            env: { DISPLAY: ":0" },
            remoteBaseUrl,
            remoteVersion: "0.76.3",
            remoteRetryAttempts: 0,
            remoteRetryDelay: Duration.zero,
            probeDriver,
            ...(overrides?.pinnedSha256ByTarget
              ? { pinnedSha256ByTarget: overrides.pinnedSha256ByTarget }
              : {}),
          }).pipe(
            Layer.provide(mockHttpLayer),
            Layer.provide(ServerConfig.layerTest(tmp, baseDir)),
            Layer.provide(
              ServerSettings.ServerSettingsService.layerTest({
                computerUse: { enabled: true, deliveryMode: "background" },
              }),
            ),
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, hostPlatform),
                Layer.succeed(HostProcess.Architecture, hostArch),
                Layer.succeed(HostProcess.Environment, { DISPLAY: ":0" }),
              ),
            ),
          );

        yield* Effect.gen(function* () {
          const runtime = yield* ComputerRuntimeService;
          const before = yield* runtime.getStatus({ refresh: true });
          expect(before.binarySource).toBe("missing");
          expect(before.remoteAvailable).toBe(true);
          expect(before.provisioning).toBe(false);
          expect(before.downloadProgress).toBeNull();
          expect(requestedUrls).toEqual([]);

          // On-demand ensureBinary downloads, verifies SHA-256 + header, and caches only the binary.
          const ensured = yield* runtime.ensureBinary;
          expect(ensured.source).toBe("remote");
          expect(ensured.path).toContain(archiveSha256.slice(0, 16));
          expect(requestedUrls).toEqual([expectedHashUrl, expectedArchiveUrl]);
          expect(yield* fs.exists(path.join(path.dirname(ensured.path), "README.txt"))).toBe(false);

          // Repeat ensureBinary hits the in-memory ensuredBinaryCache without hitting R2 again.
          requestedUrls.length = 0;
          const ensuredAgain = yield* runtime.ensureBinary;
          expect(ensuredAgain).toEqual(ensured);
          expect(requestedUrls).toEqual([]);

          const readyStatus = yield* runtime.getStatus({ refresh: true });
          expect(readyStatus.binarySource).toBe("remote");
          expect(readyStatus.available).toBe(true);
          expect(readyStatus.downloadProgress).toBeNull();

          // Repeat prepare() hits the local manifest fast path without hitting R2 again.
          requestedUrls.length = 0;
          const cached = yield* runtime.prepare();
          expect(cached.binarySource).toBe("remote");
          expect(requestedUrls).toEqual([]);
        }).pipe(Effect.provide(makeRemoteLayer()));

        // Pinned SHA-256 skips the sidecar request and rejects tampered archives.
        requestedUrls.length = 0;
        mode = "corrupt";
        const tamperErr = yield* Effect.gen(function* () {
          const runtime = yield* ComputerRuntimeService;
          return yield* Effect.flip(runtime.prepare({ force: true }));
        }).pipe(
          Effect.provide(
            makeRemoteLayer({ pinnedSha256ByTarget: { [remoteTarget]: archiveSha256 } }),
          ),
        );
        expect(tamperErr.code).toBe("execution_failed");
        expect(tamperErr.detail).toContain("SHA-256 mismatch");
        expect(requestedUrls).toEqual([expectedArchiveUrl]);

        // Missing remote object returns download_failed cleanly.
        mode = "not_found";
        const notFoundErr = yield* Effect.gen(function* () {
          const runtime = yield* ComputerRuntimeService;
          return yield* Effect.flip(runtime.prepare({ force: true }));
        }).pipe(Effect.provide(makeRemoteLayer()));
        expect(notFoundErr.code).toBe("download_failed");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
