import { assert, describe, it } from "@effect/vitest";
import { extractFileChangeDiffStats, extractFileChangeEntries } from "./threadFileChangeExtract.ts";

describe("threadFileChangeExtract", () => {
  it("computes line stats from oldStr/newStr when diffStr and explicit counts are absent", () => {
    assert.deepEqual(
      extractFileChangeDiffStats({
        fileName: "src/app.ts",
        oldStr: "const a = 1;\nconst b = 2;\n",
        newStr: "const a = 1;\nconst b = 3;\nconst c = 4;\n",
      }),
      { additions: 2, deletions: 1 },
    );
    assert.deepEqual(
      extractFileChangeDiffStats({
        fileName: "docs/new.md",
        newStr: "# Title\nBody\n",
      }),
      { additions: 2, deletions: 0 },
    );
  });

  it("counts raw added file content in diffStr when operation is add", () => {
    assert.deepEqual(
      extractFileChangeDiffStats({
        fileName: "src/created.ts",
        diffStr: "export const a = 1;\nexport const b = 2;\n",
        changes: [{ operation: "add", path: "src/created.ts" }],
      }),
      { additions: 2, deletions: 0 },
    );
  });

  it("extracts per-file line stats from multi-file unified diffs", () => {
    const entries = extractFileChangeEntries({
      fileName: "src/a.ts",
      changes: [
        { operation: "update", path: "src/a.ts" },
        { operation: "create", path: "src/b.ts" },
        { operation: "delete", path: "src/removed.ts" },
      ],
      diffStr: [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,2 +1,3 @@",
        " keep",
        "-old",
        "+new1",
        "+new2",
        "diff --git a/src/b.ts b/src/b.ts",
        "--- /dev/null",
        "+++ b/src/b.ts",
        "@@ -0,0 +1,2 @@",
        "+hello",
        "+world",
      ].join("\n"),
    });

    assert.deepEqual(entries, [
      { path: "src/a.ts", additions: 2, deletions: 1 },
      { path: "src/b.ts", additions: 2, deletions: 0 },
    ]);
  });
});
