// @effect-diagnostics nodeBuiltinImport:off -- Tests verify AGENTS.md + CLAUDE.md/GEMINI.md mirror persistence and symlink safety.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { PROJECT_INSTRUCTIONS_FILE_MAX_BYTES, ProjectInstructionsError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  readProjectInstructionsOnDisk,
  writeProjectInstructionsOnDisk,
} from "./ProjectInstructionsFile.ts";

const withTempDir = (prefix: string) =>
  Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );

const expectInstructionsError = (promise: Promise<unknown>) =>
  Effect.gen(function* () {
    const error = yield* Effect.promise(() =>
      promise.then(
        () => null,
        (cause: unknown) => cause,
      ),
    );
    expect(error).toBeInstanceOf(ProjectInstructionsError);
  });

const isWindowsHost = HostProcess.Platform.defaultValue() === "win32";
const expectedDefaultMirrorStatus = isWindowsHost ? "synced" : "linked";

describe("ProjectInstructionsFile", () => {
  it.live(
    "writes AGENTS.md, creates CLAUDE.md and GEMINI.md symlinks, and cleans them on clear",
    () =>
      Effect.gen(function* () {
        const cwd = yield* withTempDir("anywork-instructions-");

        const initial = yield* Effect.promise(() => readProjectInstructionsOnDisk(cwd));
        expect(initial.exists).toBe(false);
        expect(initial.contents).toBe("");
        expect(initial.tooLarge).toBe(false);
        expect(initial.mirrors).toEqual([
          { fileName: "CLAUDE.md", status: "missing" },
          { fileName: "GEMINI.md", status: "missing" },
        ]);

        const saved = yield* Effect.promise(() =>
          writeProjectInstructionsOnDisk({
            cwd,
            contents: "# Project Rules\n\nKeep answers concise.\n",
            preferCopyMirrors: isWindowsHost,
          }),
        );
        expect(saved.exists).toBe(true);
        expect(saved.contents).toBe("# Project Rules\n\nKeep answers concise.\n");
        expect(saved.tooLarge).toBe(false);
        expect(saved.mirrors).toEqual([
          { fileName: "CLAUDE.md", status: expectedDefaultMirrorStatus },
          { fileName: "GEMINI.md", status: expectedDefaultMirrorStatus },
        ]);

        // Updating AGENTS.md keeps both mirrors readable with the latest text.
        const updated = yield* Effect.promise(() =>
          writeProjectInstructionsOnDisk({
            cwd,
            contents: "# Project Rules\n\nUse tables for numeric comparisons.\n",
            preferCopyMirrors: isWindowsHost,
          }),
        );
        expect(updated.contents).toBe("# Project Rules\n\nUse tables for numeric comparisons.\n");
        expect(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(cwd, "CLAUDE.md"), "utf8")),
        ).toBe("# Project Rules\n\nUse tables for numeric comparisons.\n");
        expect(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(cwd, "GEMINI.md"), "utf8")),
        ).toBe("# Project Rules\n\nUse tables for numeric comparisons.\n");

        // Clearing instructions removes AGENTS.md and its managed mirrors cleanly.
        const cleared = yield* Effect.promise(() =>
          writeProjectInstructionsOnDisk({
            cwd,
            contents: "   \n",
            preferCopyMirrors: isWindowsHost,
          }),
        );
        expect(cleared.exists).toBe(false);
        expect(cleared.contents).toBe("");
        expect(cleared.mirrors).toEqual([
          { fileName: "CLAUDE.md", status: "missing" },
          { fileName: "GEMINI.md", status: "missing" },
        ]);
      }),
  );

  it.live(
    "preserves independent user-authored CLAUDE.md and GEMINI.md files on write and clear",
    () =>
      Effect.gen(function* () {
        const cwd = yield* withTempDir("anywork-instructions-independent-");
        const customGemini = "# Custom Gemini Rules\n\nNever overwrite me.\n";
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(cwd, "GEMINI.md"), customGemini, "utf8"),
        );

        const saved = yield* Effect.promise(() =>
          writeProjectInstructionsOnDisk({
            cwd,
            contents: "# Shared AGENTS rules\n",
            preferCopyMirrors: isWindowsHost,
          }),
        );
        expect(saved.mirrors).toEqual([
          { fileName: "CLAUDE.md", status: expectedDefaultMirrorStatus },
          { fileName: "GEMINI.md", status: "independent" },
        ]);
        expect(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(cwd, "GEMINI.md"), "utf8")),
        ).toBe(customGemini);

        const cleared = yield* Effect.promise(() =>
          writeProjectInstructionsOnDisk({ cwd, contents: "" }),
        );
        expect(cleared.exists).toBe(false);
        expect(cleared.mirrors).toEqual([
          { fileName: "CLAUDE.md", status: "missing" },
          { fileName: "GEMINI.md", status: "independent" },
        ]);
        expect(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(cwd, "GEMINI.md"), "utf8")),
        ).toBe(customGemini);
      }),
  );

  it.live("keeps copy-mode mirrors (Windows fallback) in sync across edits and clears", () =>
    Effect.gen(function* () {
      const cwd = yield* withTempDir("anywork-instructions-copy-");

      const first = yield* Effect.promise(() =>
        writeProjectInstructionsOnDisk({
          cwd,
          contents: "v1 instructions",
          preferCopyMirrors: true,
        }),
      );
      expect(first.mirrors).toEqual([
        { fileName: "CLAUDE.md", status: "synced" },
        { fileName: "GEMINI.md", status: "synced" },
      ]);

      const second = yield* Effect.promise(() =>
        writeProjectInstructionsOnDisk({
          cwd,
          contents: "v2 instructions",
          preferCopyMirrors: true,
        }),
      );
      expect(second.mirrors).toEqual([
        { fileName: "CLAUDE.md", status: "synced" },
        { fileName: "GEMINI.md", status: "synced" },
      ]);
      expect(
        yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(cwd, "CLAUDE.md"), "utf8")),
      ).toBe("v2 instructions");

      const cleared = yield* Effect.promise(() =>
        writeProjectInstructionsOnDisk({ cwd, contents: "", preferCopyMirrors: true }),
      );
      expect(cleared.exists).toBe(false);
      expect(cleared.mirrors).toEqual([
        { fileName: "CLAUDE.md", status: "missing" },
        { fileName: "GEMINI.md", status: "missing" },
      ]);
    }),
  );

  it.live("blocks symlink escape on AGENTS.md and marks oversized files as tooLarge", () =>
    Effect.gen(function* () {
      const cwd = yield* withTempDir("anywork-instructions-safety-");
      const outside = yield* withTempDir("anywork-instructions-outside-");
      const externalFile = NodePath.join(outside, "secret.md");
      yield* Effect.promise(() => NodeFSP.writeFile(externalFile, "secret", "utf8"));
      yield* Effect.promise(() => NodeFSP.symlink(externalFile, NodePath.join(cwd, "AGENTS.md")));

      yield* expectInstructionsError(readProjectInstructionsOnDisk(cwd));
      yield* expectInstructionsError(
        writeProjectInstructionsOnDisk({ cwd, contents: "overwrite" }),
      );

      // Oversized regular AGENTS.md reports tooLarge without truncating contents.
      yield* Effect.promise(() => NodeFSP.unlink(NodePath.join(cwd, "AGENTS.md")));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(cwd, "AGENTS.md"),
          "x".repeat(PROJECT_INSTRUCTIONS_FILE_MAX_BYTES + 16),
          "utf8",
        ),
      );
      const large = yield* Effect.promise(() => readProjectInstructionsOnDisk(cwd));
      expect(large.exists).toBe(true);
      expect(large.tooLarge).toBe(true);
      expect(large.contents).toBe("");
      expect(large.sizeBytes).toBe(PROJECT_INSTRUCTIONS_FILE_MAX_BYTES + 16);
    }),
  );
});
