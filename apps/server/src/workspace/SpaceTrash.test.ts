// @effect-diagnostics nodeBuiltinImport:off -- Tests verify disk-backed folder creation, renaming, and reversible trash.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ProjectManageFileError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  createFolderOnDisk,
  emptyTrashOnDisk,
  listTrashOnDisk,
  moveEntryToTrashOnDisk,
  renameEntryOnDisk,
  restoreTrashEntryOnDisk,
} from "./SpaceTrash.ts";

const expectManageFileError = (promise: Promise<unknown>) =>
  Effect.gen(function* () {
    const error = yield* Effect.promise(() =>
      promise.then(
        () => null,
        (cause: unknown) => cause,
      ),
    );
    expect(error).toBeInstanceOf(ProjectManageFileError);
  });

const withTempDir = (prefix: string) =>
  Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );

describe("SpaceTrash", () => {
  it.live(
    "creates folders, renames entries, moves to trash, restores with conflict suffix, and empties trash",
    () =>
      Effect.gen(function* () {
        const cwd = yield* withTempDir("anywork-trash-test-");

        const created = yield* Effect.promise(() =>
          createFolderOnDisk({ cwd, relativePath: "Reports/Q3" }),
        );
        expect(created.relativePath).toBe("Reports/Q3");

        yield* expectManageFileError(createFolderOnDisk({ cwd, relativePath: "Reports/Q3" }));

        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(cwd, "Reports/Q3/draft.md"), "# Q3 Draft\n", "utf8"),
        );
        const renamed = yield* Effect.promise(() =>
          renameEntryOnDisk({
            cwd,
            relativePath: "Reports/Q3/draft.md",
            newRelativePath: "Reports/Q3/final.md",
          }),
        );
        expect(renamed.relativePath).toBe("Reports/Q3/final.md");

        yield* expectManageFileError(
          renameEntryOnDisk({
            cwd,
            relativePath: "Reports",
            newRelativePath: "Reports/nested/Reports",
          }),
        );

        const trashed = yield* Effect.promise(() =>
          moveEntryToTrashOnDisk({ cwd, relativePath: "Reports/Q3/final.md" }),
        );
        expect(trashed.originalPath).toBe("Reports/Q3/final.md");
        expect(trashed.name).toBe("final.md");
        expect(trashed.kind).toBe("file");

        // Reject trashId="." so single-entry deletion can never wipe the entire trash root.
        yield* expectManageFileError(emptyTrashOnDisk({ cwd, trashId: "." }));
        expect(yield* Effect.promise(() => listTrashOnDisk(cwd))).toHaveLength(1);

        // Restore with conflict suffix.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(cwd, "Reports/Q3/final.md"), "new replacement", "utf8"),
        );
        const restored = yield* Effect.promise(() =>
          restoreTrashEntryOnDisk({ cwd, trashId: trashed.id }),
        );
        expect(restored.relativePath).toBe("Reports/Q3/final (restored 2).md");
        expect(yield* Effect.promise(() => listTrashOnDisk(cwd))).toEqual([]);

        const trashedFolder = yield* Effect.promise(() =>
          moveEntryToTrashOnDisk({ cwd, relativePath: "Reports" }),
        );
        expect(trashedFolder.kind).toBe("directory");
        const emptied = yield* Effect.promise(() => emptyTrashOnDisk({ cwd }));
        expect(emptied.removedCount).toBe(1);
        expect(yield* Effect.promise(() => listTrashOnDisk(cwd))).toEqual([]);
      }),
  );

  it.live("rejects traversal, absolute paths, protected dirs, and symlinked .anywork/trash", () =>
    Effect.gen(function* () {
      const cwd = yield* withTempDir("anywork-trash-sec-");
      const outside = yield* withTempDir("anywork-trash-outside-");

      for (const badPath of [
        "../escape",
        "/etc/passwd",
        "C:\\Windows\\win.ini",
        ".anywork/hack",
        ".git",
      ]) {
        yield* expectManageFileError(createFolderOnDisk({ cwd, relativePath: badPath }));
      }

      // Symlinked .anywork/trash escaping the workspace must be refused for all operations.
      yield* Effect.promise(() =>
        NodeFSP.mkdir(NodePath.join(cwd, ".anywork"), { recursive: true }),
      );
      yield* Effect.promise(() =>
        NodeFSP.symlink(outside, NodePath.join(cwd, ".anywork", "trash")),
      );
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(cwd, "a.txt"), "hello", "utf8"));
      yield* expectManageFileError(listTrashOnDisk(cwd));
      yield* expectManageFileError(moveEntryToTrashOnDisk({ cwd, relativePath: "a.txt" }));
      yield* expectManageFileError(emptyTrashOnDisk({ cwd }));
    }),
  );
});
