import { ANYWORK_CUA_DRIVER_PATH_ENV } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ComputerRuntimeService,
  type ComputerRuntimeServiceOptions,
  layerWithOptions,
} from "./ComputerRuntimeService.ts";

const makeRuntimeLayer = (
  baseDir: string,
  options: ComputerRuntimeServiceOptions,
  mode: "desktop" | "web" = "desktop",
  cuaDriverPath?: string,
) => {
  const hostPlatform: NodeJS.Platform =
    options.platform === "win32" ? "win32" : options.platform === "linux" ? "linux" : "darwin";
  return layerWithOptions(options).pipe(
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
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
