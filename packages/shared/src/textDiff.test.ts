import { describe, expect, it } from "vite-plus/test";
import { buildUnifiedDiffPatch, diffLineStats } from "./textDiff.ts";

describe("diffLineStats", () => {
  it("counts line additions and deletions accurately for edits, creates, and deletes", () => {
    expect(diffLineStats("same\n", "same\n")).toEqual({ additions: 0, deletions: 0 });
    expect(diffLineStats("", "one\ntwo\n")).toEqual({ additions: 2, deletions: 0 });
    expect(diffLineStats("one\ntwo\n", "")).toEqual({ additions: 0, deletions: 2 });
    expect(diffLineStats("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual({ additions: 2, deletions: 1 });
    expect(diffLineStats("a\r\nb\r\n", "a\r\nb\r\nc\r\n")).toEqual({ additions: 1, deletions: 0 });
  });
});

describe("buildUnifiedDiffPatch", () => {
  it("generates git-style unified diffs with context hunks for modifications", () => {
    const patch = buildUnifiedDiffPatch({
      oldPath: "src/app.ts",
      newPath: "src/app.ts",
      oldText: "line1\nline2\nline3\nline4\n",
      newText: "line1\nline2-edited\nline3\nline4\nline5\n",
    });
    expect(patch).toBeDefined();
    expect(patch).toContain('diff --git "a/src/app.ts" "b/src/app.ts"');
    expect(patch).toContain('--- "a/src/app.ts"');
    expect(patch).toContain('+++ "b/src/app.ts"');
    expect(patch).toContain("@@ -1,4 +1,5 @@");
    expect(patch).toContain("-line2\n+line2-edited");
    expect(patch).toContain("+line5");
  });

  it("handles file creation, deletion, and missing trailing newlines", () => {
    const created = buildUnifiedDiffPatch({
      oldPath: "notes.md",
      newPath: "notes.md",
      newText: "hello\nworld",
      operation: "add",
    });
    expect(created).toContain("--- /dev/null");
    expect(created).toContain('+++ "b/notes.md"');
    expect(created).toContain("@@ -0,0 +1,2 @@\n+hello\n+world\n\\ No newline at end of file\n");

    const deleted = buildUnifiedDiffPatch({
      oldPath: "old.md",
      newPath: "old.md",
      oldText: "gone\n",
      operation: "delete",
    });
    expect(deleted).toContain('--- "a/old.md"');
    expect(deleted).toContain("+++ /dev/null");
    expect(deleted).toContain("@@ -1 +0,0 @@\n-gone\n");

    expect(
      buildUnifiedDiffPatch({
        oldPath: "empty.ts",
        newPath: "empty.ts",
        oldText: "",
        newText: "",
      }),
    ).toBeUndefined();
  });
});
