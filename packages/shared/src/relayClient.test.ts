// @effect-diagnostics nodeBuiltinImport:off - creates temporary executable fixtures for testing binary resolution.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach } from "vite-plus/test";

import * as HostProcess from "./HostProcess.ts";
import * as RelayClient from "./relayClient.ts";

const tempDirs: Array<string> = [];
function makeTempDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "anywork-tunnel-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(filePath: string): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, "#!/bin/sh\nexit 0\n");
  if (NodePath.sep !== "\\") {
    NodeFS.chmodSync(filePath, 0o755);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    NodeFS.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("RelayClient (anywork-tunnel)", () => {
  const binaryName = NodePath.sep === "\\" ? "anywork-tunnel.exe" : "anywork-tunnel";

  it("prefers ANYWORK_IROH_TUNNEL_PATH override, then managed baseDir/bin, then PATH", () => {
    const dir = makeTempDir();
    const overrideBin = NodePath.join(dir, "override", binaryName);
    const managedBin = NodePath.join(dir, "base", "bin", binaryName);
    const pathBin = NodePath.join(dir, "path", binaryName);
    writeExecutable(overrideBin);
    writeExecutable(managedBin);
    writeExecutable(pathBin);

    expect(
      RelayClient.resolveAnyworkTunnelCandidate(
        { ANYWORK_IROH_TUNNEL_PATH: overrideBin, PATH: NodePath.dirname(pathBin) },
        {
          baseDir: NodePath.join(dir, "base"),
          execPath: NodePath.join(dir, "none", "node"),
          moduleDir: dir,
        },
      ),
    ).toEqual({ executablePath: overrideBin, source: "override" });

    expect(
      RelayClient.resolveAnyworkTunnelCandidate(
        { PATH: NodePath.dirname(pathBin) },
        {
          baseDir: NodePath.join(dir, "base"),
          execPath: NodePath.join(dir, "none", "node"),
          moduleDir: dir,
        },
      ),
    ).toEqual({ executablePath: managedBin, source: "managed" });

    expect(
      RelayClient.resolveAnyworkTunnelCandidate(
        { PATH: NodePath.dirname(pathBin) },
        {
          baseDir: NodePath.join(dir, "empty"),
          execPath: NodePath.join(dir, "none", "node"),
          moduleDir: dir,
        },
      ),
    ).toEqual({ executablePath: pathBin, source: "path" });
  });

  it("finds workspace infra/iroh-tunnel binaries from both bundled dist and nested src dirs", () => {
    const repo = makeTempDir();
    const debugBin = NodePath.join(repo, "infra", "iroh-tunnel", "target", "debug", binaryName);
    writeExecutable(debugBin);

    for (const relDir of [
      "apps/server/dist",
      "apps/server/src/cloud",
      "apps/desktop/dist-electron",
    ]) {
      const moduleDir = NodePath.join(repo, relDir);
      NodeFS.mkdirSync(moduleDir, { recursive: true });
      expect(
        RelayClient.resolveAnyworkTunnelCandidate(
          { PATH: "" },
          { execPath: NodePath.join(repo, "none", "node"), resourcesPath: "", moduleDir },
        ),
      ).toEqual({ executablePath: debugBin, source: "managed" });
    }

    const releaseBin = NodePath.join(repo, "infra", "iroh-tunnel", "target", "release", binaryName);
    writeExecutable(releaseBin);
    expect(
      RelayClient.resolveAnyworkTunnelCandidate(
        { PATH: "" },
        {
          execPath: NodePath.join(repo, "none", "node"),
          resourcesPath: "",
          moduleDir: NodePath.join(repo, "apps/server/dist"),
        },
      ),
    ).toEqual({ executablePath: releaseBin, source: "managed" });
  });

  it.effect(
    "reports override_missing when ANYWORK_IROH_TUNNEL_PATH points to a missing file",
    () => {
      const dir = makeTempDir();
      const missing = NodePath.join(dir, "does-not-exist");
      const layer = RelayClient.layerIrohSidecar({ baseDir: dir }).pipe(
        Layer.provide(
          Layer.succeed(HostProcess.Environment, { ANYWORK_IROH_TUNNEL_PATH: missing, PATH: "" }),
        ),
      );
      return Effect.gen(function* () {
        const client = yield* RelayClient.RelayClient;
        expect(yield* client.resolve).toEqual({
          status: "missing",
          version: RelayClient.ANYWORK_TUNNEL_VERSION,
        });
        const err = yield* Effect.flip(client.install);
        expect(err._tag).toBe("RelayClientInstallError");
        expect(err.reason).toBe("override_missing");
      }).pipe(Effect.provide(layer));
    },
  );
});
