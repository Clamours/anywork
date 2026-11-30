import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopOfficeAddinHost from "./DesktopOfficeAddinHost.ts";

it.layer(NodeServices.layer)("DesktopOfficeAddinHost", (it) => {
  it.effect("enforces strict HTTP proxy allowlist, origin checks, and canonical containment", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;

      assert.isTrue(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/ws"));
      assert.isTrue(
        DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/office-addin/manifest.xml"),
      );
      assert.isTrue(
        DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/auth/websocket-ticket/rpc"),
      );
      assert.isTrue(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/auth/browser-session"));
      assert.isTrue(
        DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/attachments/upload/payload_1.sig-2"),
      );
      assert.isFalse(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/attachments/upload/"));
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/attachments/upload/no-dot"),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/attachments/upload/a.b/extra"),
      );
      // Arbitrary API/OAuth routes must never be exposed through the Office add-in host proxy.
      assert.isFalse(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/auth/session"));
      assert.isFalse(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/api/projects"));
      assert.isFalse(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/oauth/callback"));
      assert.isFalse(DesktopOfficeAddinHost.isOfficeAddinProxyPath("/assets/index.js"));

      // Manifest download allows GET without Origin; auth & signed attachment upload POST require an explicit loopback Origin.
      assert.isTrue(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/office-addin/manifest.xml",
          method: "GET",
          originHeader: undefined,
          port: 3775,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/office-addin/manifest.xml",
          method: "POST",
          originHeader: "https://localhost:3775",
          port: 3775,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/auth/websocket-ticket/rpc",
          method: "POST",
          originHeader: undefined,
          port: 3775,
        }),
      );
      assert.isTrue(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/auth/websocket-ticket/rpc",
          method: "POST",
          originHeader: "https://localhost:3775",
          port: 3775,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/auth/websocket-ticket/rpc",
          method: "POST",
          originHeader: "https://evil.example",
          port: 3775,
        }),
      );
      assert.isTrue(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/attachments/upload/payload_1.sig-2",
          method: "POST",
          originHeader: "https://localhost:3775",
          port: 3775,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/attachments/upload/payload_1.sig-2",
          method: "GET",
          originHeader: "https://localhost:3775",
          port: 3775,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/attachments/upload/payload_1.sig-2",
          method: "POST",
          originHeader: undefined,
          port: 3775,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isOfficeAddinHttpProxyAllowed({
          pathname: "/api/attachments/upload/payload_1.sig-2",
          method: "POST",
          originHeader: "https://evil.example",
          port: 3775,
        }),
      );

      assert.isTrue(
        DesktopOfficeAddinHost.isAllowedOfficeAddinOrigin("https://localhost:3775", 3775, {
          requirePresent: true,
        }),
      );
      assert.isTrue(
        DesktopOfficeAddinHost.isAllowedOfficeAddinOrigin("https://127.0.0.1:3775", 3775, {
          requirePresent: true,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isAllowedOfficeAddinOrigin("https://evil.example", 3775, {
          requirePresent: true,
        }),
      );
      assert.isFalse(
        DesktopOfficeAddinHost.isAllowedOfficeAddinOrigin(undefined, 3775, {
          requirePresent: true,
        }),
      );

      const distDir = path.resolve("/tmp/office-addin-dist");
      assert.strictEqual(
        DesktopOfficeAddinHost.resolveContainedStaticAssetPath(path, distDir, "/?host=excel"),
        path.join(distDir, "index.html"),
      );
      assert.strictEqual(
        DesktopOfficeAddinHost.resolveContainedStaticAssetPath(path, distDir, "/icons/icon-32.png"),
        path.join(distDir, "icons", "icon-32.png"),
      );
      assert.isNull(
        DesktopOfficeAddinHost.resolveContainedStaticAssetPath(path, distDir, "/../../etc/passwd"),
      );
    }),
  );

  it.effect(
    "blocks symlink escapes via realpath containment while serving real static assets",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const distDir = path.join(root, "dist");
        const outsideSecret = path.join(root, "secret.txt");
        yield* fs.makeDirectory(distDir, { recursive: true });
        yield* fs.writeFileString(path.join(distDir, "index.html"), "<html>ok</html>");
        yield* fs.writeFileString(outsideSecret, "TOP-SECRET");
        yield* fs.symlink(outsideSecret, path.join(distDir, "leak.txt"));

        const okIndex = yield* Effect.promise(() =>
          DesktopOfficeAddinHost.resolveRealStaticAssetFile(path, distDir, "/?host=word"),
        );
        assert.strictEqual(okIndex.status, "ok");

        const blockedSymlink = yield* Effect.promise(() =>
          DesktopOfficeAddinHost.resolveRealStaticAssetFile(path, distDir, "/leak.txt"),
        );
        assert.strictEqual(blockedSymlink.status, "forbidden");

        const missingAsset = yield* Effect.promise(() =>
          DesktopOfficeAddinHost.resolveRealStaticAssetFile(path, distDir, "/missing.js"),
        );
        assert.strictEqual(missingAsset.status, "not_found");
      }),
  );

  it.effect("gracefully reports not running when dev HTTPS certs are absent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const envLayer = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        path,
        platform: "darwin",
        homeDirectory: root,
        rootDir: root,
        resourcesPath: root,
      } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

      const host = yield* DesktopOfficeAddinHost.make({
        port: 0,
        devCertDir: path.join(root, "missing-certs"),
        distDir: path.join(root, "missing-dist"),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            envLayer,
            Layer.mock(DesktopBackendPool.DesktopBackendPool, {}),
            Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {}),
          ),
        ),
      );

      assert.isFalse(yield* host.ensureStarted);
      assert.isFalse(yield* host.isRunning);
    }),
  );
});
