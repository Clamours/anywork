// @effect-diagnostics nodeBuiltinImport:off - Unit test reads staged temp files from disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { stageCloudflareAssets } from "../scripts/stage-cloudflare-assets";
import {
  APPLE_APP_SITE_ASSOCIATION_ASSET_PATH,
  APPLE_APP_SITE_ASSOCIATION_PATH,
  type AssetsFetcher,
  createWebWorker,
} from "./worker";

function createDiskAssetsFetcher(rootDir: string): AssetsFetcher {
  return {
    async fetch(input) {
      const request = input instanceof Request ? input : new Request(input);
      const pathname = new URL(request.url).pathname;
      const filePath = NodePath.join(rootDir, pathname.replace(/^\/+/u, ""));
      if (!NodeFS.existsSync(filePath) || !NodeFS.statSync(filePath).isFile()) {
        return new Response("Not Found", { status: 404 });
      }
      const bytes = NodeFS.readFileSync(filePath);
      return new Response(request.method === "HEAD" ? null : bytes, {
        status: 200,
        headers: {
          "Content-Length": String(bytes.byteLength),
        },
      });
    },
  };
}

describe("Cloudflare web worker and asset staging", () => {
  it("rewrites apple-app-site-association to JSON and reassembles chunked WASM byte-for-byte", async () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "anywork-cf-web-"));
    try {
      NodeFS.mkdirSync(NodePath.join(tempDir, ".well-known"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(tempDir, "assets"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(tempDir, ".vite"), { recursive: true });

      const aasaBody = JSON.stringify({ applinks: { details: [] } });
      NodeFS.writeFileSync(
        NodePath.join(tempDir, APPLE_APP_SITE_ASSOCIATION_ASSET_PATH.slice(1)),
        aasaBody,
      );
      NodeFS.writeFileSync(NodePath.join(tempDir, ".vite/manifest.json"), "{}");
      NodeFS.writeFileSync(NodePath.join(tempDir, "assets/app.js"), "console.log('ok');");
      NodeFS.writeFileSync(NodePath.join(tempDir, "assets/app.js.map"), "{}");

      // Deterministic multi-chunk payload across 3 parts.
      const wasmBytes = new Uint8Array(2500);
      for (let i = 0; i < wasmBytes.length; i += 1) {
        wasmBytes[i] = (i * 31 + 7) & 0xff;
      }
      NodeFS.writeFileSync(NodePath.join(tempDir, "assets/docx_edit_bg-test.wasm"), wasmBytes);

      const summary = stageCloudflareAssets({
        outputDir: tempDir,
        splitThresholdBytes: 1000,
        chunkSizeBytes: 900,
      });

      expect(summary.strippedSourcemaps).toBe(1);
      expect(summary.chunkedAssets).toEqual(["/assets/docx_edit_bg-test.wasm"]);
      expect(NodeFS.existsSync(NodePath.join(tempDir, ".vite"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(tempDir, "assets/app.js.map"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(tempDir, "assets/docx_edit_bg-test.wasm"))).toBe(
        false,
      );
      expect(NodeFS.readFileSync(NodePath.join(tempDir, "_headers"), "utf8")).toContain(
        "X-Frame-Options: DENY",
      );

      const env = { ASSETS: createDiskAssetsFetcher(tempDir) };
      const worker = createWebWorker();

      // 1. Apple App Site Association rewrite
      const aasaResponse = await worker.fetch(
        new Request(`https://app.anywork.im${APPLE_APP_SITE_ASSOCIATION_PATH}`),
        env,
      );
      expect(aasaResponse.status).toBe(200);
      expect(aasaResponse.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(await aasaResponse.text()).toBe(aasaBody);

      // 2. Chunked WASM full GET streaming reassembly
      const wasmResponse = await worker.fetch(
        new Request("https://app.anywork.im/assets/docx_edit_bg-test.wasm"),
        env,
      );
      expect(wasmResponse.status).toBe(200);
      expect(wasmResponse.headers.get("content-type")).toBe("application/wasm");
      expect(wasmResponse.headers.get("content-length")).toBe(String(wasmBytes.byteLength));
      expect(wasmResponse.headers.get("cache-control")).toContain("immutable");
      const etag = wasmResponse.headers.get("etag");
      expect(etag).toBeTruthy();
      const received = new Uint8Array(await wasmResponse.arrayBuffer());
      expect(received).toEqual(wasmBytes);

      // 3. Conditional 304 and HEAD support
      const notModified = await worker.fetch(
        new Request("https://app.anywork.im/assets/docx_edit_bg-test.wasm", {
          headers: { "If-None-Match": etag ?? "" },
        }),
        env,
      );
      expect(notModified.status).toBe(304);

      const headResponse = await worker.fetch(
        new Request("https://app.anywork.im/assets/docx_edit_bg-test.wasm", { method: "HEAD" }),
        env,
      );
      expect(headResponse.status).toBe(200);
      expect(headResponse.headers.get("content-length")).toBe(String(wasmBytes.byteLength));
      expect(await headResponse.text()).toBe("");

      // 4. Normal assets pass through directly
      const jsResponse = await worker.fetch(
        new Request("https://app.anywork.im/assets/app.js"),
        env,
      );
      expect(jsResponse.status).toBe(200);
      expect(await jsResponse.text()).toBe("console.log('ok');");
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects oversized assets outside the worker-handled WASM pattern", () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "anywork-cf-reject-"));
    try {
      NodeFS.mkdirSync(NodePath.join(tempDir, "assets"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(tempDir, "assets/huge.otf"), new Uint8Array(2000));

      expect(() =>
        stageCloudflareAssets({
          outputDir: tempDir,
          splitThresholdBytes: 1000,
          chunkSizeBytes: 900,
        }),
      ).toThrow(/run_worker_first/u);
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
