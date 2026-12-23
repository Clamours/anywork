// @effect-diagnostics nodeBuiltinImport:off - Build script orchestrates hosted Cloudflare static output.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

import { stageCloudflareAssets } from "./stage-cloudflare-assets.ts";

const webDir = NodePath.resolve(NodeURL.fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = NodePath.resolve(webDir, "../..");
const outputDir = NodePath.join(webDir, ".cloudflare-dist");

function runCommand(command: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv): void {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: webDir,
    env,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status ?? "unknown"}): ${command} ${args.join(" ")}`);
  }
}

const localVp = NodePath.join(repoRoot, "node_modules/.bin/vp");
const vpBinary = NodeFS.existsSync(localVp) ? localVp : "vp";

const buildEnv: NodeJS.ProcessEnv = {
  ...process.env,
  // Hosted static builds must never bake local dev server URLs.
  VITE_HTTP_URL: "",
  VITE_WS_URL: "",
  VITE_HOSTED_APP_CHANNEL: process.env.VITE_HOSTED_APP_CHANNEL?.trim() || "latest",
  VITE_HOSTED_APP_URL: process.env.VITE_HOSTED_APP_URL?.trim() || DEFAULT_HOSTED_APP_URL,
  ANYWORK_WEB_SOURCEMAP: process.env.ANYWORK_WEB_SOURCEMAP?.trim() || "false",
};

runCommand(vpBinary, ["build", "--outDir", ".cloudflare-dist"], buildEnv);
runCommand(
  process.execPath,
  [
    NodePath.join(repoRoot, "scripts/apply-web-brand-assets.ts"),
    "production",
    "apps/web/.cloudflare-dist",
  ],
  process.env,
);

const summary = stageCloudflareAssets({ outputDir });
console.log(
  `Cloudflare bundle ready at ${outputDir}: ${summary.totalFiles} files, max ${(summary.maxFileBytes / (1024 * 1024)).toFixed(2)} MiB, chunked=[${summary.chunkedAssets.join(", ")}]`,
);
