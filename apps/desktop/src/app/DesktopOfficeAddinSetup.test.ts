import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopOfficeAddinHost from "./DesktopOfficeAddinHost.ts";
import * as DesktopOfficeAddinSetup from "./DesktopOfficeAddinSetup.ts";

it.layer(NodeServices.layer)("DesktopOfficeAddinSetup", (it) => {
  it.effect("installs, inspects, and uninstalls macOS Office wef manifests safely", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const homeDirectory = path.join(root, "home");
      const stateDir = path.join(root, "state");
      const applicationsDir = path.join(root, "Applications");
      const devCertDir = path.join(homeDirectory, ".office-addin-dev-certs");

      yield* fs.makeDirectory(path.join(applicationsDir, "Microsoft Excel.app"), {
        recursive: true,
      });
      yield* fs.makeDirectory(devCertDir, { recursive: true });
      yield* fs.writeFileString(path.join(devCertDir, "localhost.crt"), "cert");
      yield* fs.writeFileString(path.join(devCertDir, "localhost.key"), "key");

      const envLayer = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        path,
        platform: "darwin",
        homeDirectory,
        stateDir,
      } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

      const service = yield* DesktopOfficeAddinSetup.make({
        applicationsDir,
        devCertDir,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            envLayer,
            Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {}),
            Layer.succeed(DesktopOfficeAddinHost.DesktopOfficeAddinHost, {
              ensureStarted: Effect.succeed(true),
              isRunning: Effect.succeed(true),
            }),
          ),
        ),
      );

      const initial = yield* service.state;
      assert.isTrue(initial.supported);
      assert.isTrue(initial.httpsReady);
      assert.strictEqual(initial.installedCount, 0);
      assert.isTrue(initial.apps.find((a) => a.hostApp === "excel")?.appInstalled);
      assert.isFalse(initial.apps.find((a) => a.hostApp === "word")?.appInstalled);

      // Reject non-HTTPS origin
      const badOriginErr = yield* Effect.flip(
        service.install({ manifestBaseUrl: "http://localhost:3775" }),
      );
      assert.instanceOf(badOriginErr, DesktopOfficeAddinSetup.DesktopOfficeAddinSetupError);

      // Install manifest for detected Excel app
      const installed = yield* service.install({ manifestBaseUrl: "https://localhost:3775" });
      assert.strictEqual(installed.installedCount, 1);
      const excelApp = installed.apps.find((a) => a.hostApp === "excel");
      assert.isTrue(excelApp?.manifestInstalled);
      assert.isNotNull(excelApp?.manifestPath);
      const xml = yield* fs.readFileString(excelApp!.manifestPath!);
      assert.include(xml, "https://localhost:3775/?host=excel");

      // Uninstall removes only our manifest cleanly
      const removed = yield* service.uninstall;
      assert.strictEqual(removed.installedCount, 0);
      assert.isFalse(yield* fs.exists(excelApp!.manifestPath!));
    }),
  );
});
