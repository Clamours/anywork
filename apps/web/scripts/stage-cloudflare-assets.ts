// @effect-diagnostics nodeBuiltinImport:off - Build staging script runs directly under Node.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { CHUNKED_ASSETS_MANIFEST_PATH, type ChunkedAssetEntry } from "../src/worker.ts";

const CLOUDFLARE_MAX_ASSET_BYTES = 25 * 1024 * 1024;
const CLOUDFLARE_MAX_ASSET_FILES = 20_000;
const DEFAULT_SPLIT_THRESHOLD_BYTES = 24 * 1024 * 1024;
const DEFAULT_CHUNK_SIZE_BYTES = 20 * 1024 * 1024;

const CHUNKS_DIR_NAME = "_cf_chunks";
const WORKER_HANDLED_CHUNK_PATH = /^\/assets\/[^/]+\.wasm$/u;

const CLOUDFLARE_HEADERS_CONTENT = `/approve-agent
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'
  Referrer-Policy: no-referrer
  Cache-Control: no-store

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;

export interface StageCloudflareAssetsOptions {
  readonly outputDir: string;
  readonly splitThresholdBytes?: number;
  readonly chunkSizeBytes?: number;
  readonly stripSourcemaps?: boolean;
}

export interface StageCloudflareAssetsSummary {
  readonly totalFiles: number;
  readonly strippedSourcemaps: number;
  readonly chunkedAssets: ReadonlyArray<string>;
  readonly maxFileBytes: number;
}

function collectFiles(rootDir: string, currentDir = rootDir): Array<string> {
  const results: Array<string> = [];
  for (const entry of NodeFS.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = NodePath.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function toWebPathname(rootDir: string, fullPath: string): string {
  const relative = NodePath.relative(rootDir, fullPath).split(NodePath.sep).join("/");
  return `/${relative}`;
}

function contentTypeForPathname(pathname: string): string {
  if (pathname.endsWith(".wasm")) return "application/wasm";
  return "application/octet-stream";
}

function splitFileIntoChunks(input: {
  readonly rootDir: string;
  readonly fullPath: string;
  readonly pathname: string;
  readonly chunkSizeBytes: number;
}): ChunkedAssetEntry {
  const buffer = NodeFS.readFileSync(input.fullPath);
  const hash = NodeCrypto.createHash("sha256").update(buffer).digest("hex").slice(0, 32);
  const chunksDir = NodePath.join(input.rootDir, CHUNKS_DIR_NAME);
  NodeFS.mkdirSync(chunksDir, { recursive: true });

  const baseName = NodePath.basename(input.fullPath);
  const parts: Array<string> = [];
  for (
    let offset = 0, index = 0;
    offset < buffer.length;
    offset += input.chunkSizeBytes, index += 1
  ) {
    const slice = buffer.subarray(offset, Math.min(offset + input.chunkSizeBytes, buffer.length));
    const partName = `${baseName}.part${index}`;
    NodeFS.writeFileSync(NodePath.join(chunksDir, partName), slice);
    parts.push(`/${CHUNKS_DIR_NAME}/${partName}`);
  }
  NodeFS.rmSync(input.fullPath);

  return {
    contentType: contentTypeForPathname(input.pathname),
    size: buffer.length,
    etag: `"${hash}"`,
    parts,
  };
}

export function stageCloudflareAssets(
  options: StageCloudflareAssetsOptions,
): StageCloudflareAssetsSummary {
  const outputDir = NodePath.resolve(options.outputDir);
  const splitThresholdBytes = options.splitThresholdBytes ?? DEFAULT_SPLIT_THRESHOLD_BYTES;
  const chunkSizeBytes = options.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES;
  const stripSourcemaps = options.stripSourcemaps ?? true;

  if (chunkSizeBytes <= 0 || chunkSizeBytes >= CLOUDFLARE_MAX_ASSET_BYTES) {
    throw new Error(
      `chunkSizeBytes (${chunkSizeBytes}) must be between 1 and ${CLOUDFLARE_MAX_ASSET_BYTES - 1}.`,
    );
  }

  // Remove Vite build metadata and any stale staged chunk directory before processing.
  NodeFS.rmSync(NodePath.join(outputDir, ".vite"), { recursive: true, force: true });
  NodeFS.rmSync(NodePath.join(outputDir, CHUNKS_DIR_NAME), { recursive: true, force: true });

  let strippedSourcemaps = 0;
  const manifest: Record<string, ChunkedAssetEntry> = {};

  for (const fullPath of collectFiles(outputDir)) {
    if (stripSourcemaps && fullPath.endsWith(".map")) {
      NodeFS.rmSync(fullPath);
      strippedSourcemaps += 1;
      continue;
    }

    const stat = NodeFS.statSync(fullPath);
    if (stat.size <= splitThresholdBytes) continue;

    const pathname = toWebPathname(outputDir, fullPath);
    if (!WORKER_HANDLED_CHUNK_PATH.test(pathname)) {
      throw new Error(
        `Asset ${pathname} is ${stat.size} bytes (exceeds ${splitThresholdBytes}), which is not covered by wrangler.jsonc run_worker_first (/assets/*.wasm). Add its pattern to wrangler.jsonc and WORKER_HANDLED_CHUNK_PATH.`,
      );
    }

    manifest[pathname] = splitFileIntoChunks({
      rootDir: outputDir,
      fullPath,
      pathname,
      chunkSizeBytes,
    });
  }

  const manifestFilePath = NodePath.join(outputDir, CHUNKED_ASSETS_MANIFEST_PATH.slice(1));
  NodeFS.mkdirSync(NodePath.dirname(manifestFilePath), { recursive: true });
  NodeFS.writeFileSync(manifestFilePath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  NodeFS.writeFileSync(NodePath.join(outputDir, "_headers"), CLOUDFLARE_HEADERS_CONTENT, "utf8");

  const finalFiles = collectFiles(outputDir);
  if (finalFiles.length > CLOUDFLARE_MAX_ASSET_FILES) {
    throw new Error(
      `Cloudflare static asset count (${finalFiles.length}) exceeds limit (${CLOUDFLARE_MAX_ASSET_FILES}).`,
    );
  }

  let maxFileBytes = 0;
  for (const fullPath of finalFiles) {
    const size = NodeFS.statSync(fullPath).size;
    if (size > maxFileBytes) maxFileBytes = size;
    if (size > CLOUDFLARE_MAX_ASSET_BYTES) {
      throw new Error(
        `Staged asset ${toWebPathname(outputDir, fullPath)} is ${size} bytes, exceeding Cloudflare's ${CLOUDFLARE_MAX_ASSET_BYTES}-byte limit.`,
      );
    }
  }

  const chunkedAssets: ReadonlyArray<string> = Object.keys(manifest).sort();
  return {
    totalFiles: finalFiles.length,
    strippedSourcemaps,
    chunkedAssets,
    maxFileBytes,
  };
}

if (import.meta.main) {
  const targetDir = process.argv[2] ?? ".cloudflare-dist";
  const summary = stageCloudflareAssets({ outputDir: targetDir });
  console.log(
    `Staged Cloudflare assets in ${NodePath.resolve(targetDir)}: ${summary.totalFiles} files, max ${(summary.maxFileBytes / (1024 * 1024)).toFixed(2)} MiB, chunked=[${summary.chunkedAssets.join(", ")}]`,
  );
}
