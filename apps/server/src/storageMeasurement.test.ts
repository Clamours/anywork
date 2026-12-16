import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { measureDirectory, resolveContainedChild } from "./storageMeasurement.ts";

describe("storageMeasurement", () => {
  it.effect("ignores symlinks, respects exclusions, and marks partial when entry cap hits", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-storage-measure-" });
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-storage-outside-" });

      const keepFile = path.join(root, "keep.bin");
      const excludedDir = path.join(root, "excluded");
      const outsideFile = path.join(outside, "huge.bin");
      yield* fs.makeDirectory(excludedDir, { recursive: true });
      yield* fs.writeFile(keepFile, new Uint8Array(4096));
      yield* fs.writeFile(path.join(excludedDir, "ignored.bin"), new Uint8Array(8192));
      yield* fs.writeFile(outsideFile, new Uint8Array(65536));
      yield* fs.symlink(outside, path.join(root, "escape-link"));

      const excludedReal = yield* fs.realPath(excludedDir);
      const measured = yield* measureDirectory(root, {
        excludeRealPaths: new Set([excludedReal]),
      });
      expect(measured.fileCount).toBe(1);
      expect(measured.bytes).toBeGreaterThan(0);
      expect(measured.partial).toBe(false);

      const capped = yield* measureDirectory(root, { maxEntries: 1 });
      expect(capped.partial).toBe(true);

      const rootReal = yield* fs.realPath(root);
      expect(
        Option.isNone(yield* resolveContainedChild(rootReal, path.join(rootReal, "escape-link"))),
      ).toBe(true);
      expect(
        Option.isSome(yield* resolveContainedChild(rootReal, path.join(rootReal, "excluded"))),
      ).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
