import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveInitialThreadTitle,
  formatPromptWithEditorContext,
  matchProjectForWorkspaceRoot,
  parseFileLocationString,
  rankMentionCandidates,
  resolveContainedWorkspacePath,
} from "./workspaceBridge.logic.ts";

describe("workspaceBridge.logic", () => {
  it("enforces strict workspace containment and blocks path traversal", () => {
    const roots = ["/workspace/app"];
    expect(resolveContainedWorkspacePath({ rawPath: "src/index.ts", workspaceRoots: roots })).toBe(
      "/workspace/app/src/index.ts",
    );
    expect(
      resolveContainedWorkspacePath({ rawPath: "./src/nested/../app.ts", workspaceRoots: roots }),
    ).toBe("/workspace/app/src/app.ts");
    expect(
      resolveContainedWorkspacePath({ rawPath: "../../etc/passwd", workspaceRoots: roots }),
    ).toBeNull();
    expect(
      resolveContainedWorkspacePath({ rawPath: "/etc/passwd", workspaceRoots: roots }),
    ).toBeNull();
    expect(
      resolveContainedWorkspacePath({
        rawPath: "/workspace/app-other/a.ts",
        workspaceRoots: roots,
      }),
    ).toBeNull();
    expect(
      resolveContainedWorkspacePath({ rawPath: "src/\0bad.ts", workspaceRoots: roots }),
    ).toBeNull();
  });

  it("parses file:line:col and #Lline citations", () => {
    expect(parseFileLocationString("src/foo.ts:42:8")).toEqual({
      filePath: "src/foo.ts",
      line: 42,
      column: 8,
    });
    expect(parseFileLocationString("src/foo.ts:10-20")).toEqual({
      filePath: "src/foo.ts",
      line: 10,
    });
    expect(parseFileLocationString("src/bar.ts#L15C3")).toEqual({
      filePath: "src/bar.ts",
      line: 15,
      column: 3,
    });
    expect(parseFileLocationString("src/baz.ts")).toEqual({
      filePath: "src/baz.ts",
    });
  });

  it("matches exact workspace project before stored or fallback projects", () => {
    const projects = [
      { id: ProjectId.make("p1"), title: "Other", workspaceRoot: "/work/other" },
      { id: ProjectId.make("p2"), title: "Repo", workspaceRoot: "/work/repo" },
    ];
    expect(matchProjectForWorkspaceRoot("/work/repo", projects, "p1")?.id).toBe("p2");
    expect(matchProjectForWorkspaceRoot("/work/unmatched", projects, "p1")?.id).toBe("p1");
  });

  it("ranks active selection and open editors ahead of workspace files", () => {
    const ranked = rankMentionCandidates({
      query: "app",
      activeEditor: {
        relativePath: "src/App.tsx",
        filePath: "/repo/src/App.tsx",
        fileName: "App.tsx",
        languageId: "typescriptreact",
        selectionText: "export function App() {}",
        startLine: 10,
        endLine: 14,
      },
      openEditorPaths: ["src/App.tsx"],
      workspaceRelativePaths: ["src/App.tsx", "src/utils/apply.ts", "README.md"],
    });
    expect(ranked.map((item) => item.kind)).toEqual([
      "active_selection",
      "open_editor",
      "workspace_file",
    ]);
    expect(ranked[0]?.label).toBe("App.tsx:10-14");
  });

  it("formats prompt with VS Code selection, deduplicates active file mention, and derives clean titles", () => {
    const formatted = formatPromptWithEditorContext({
      text: "Explain this function",
      activeEditor: {
        relativePath: "src/math.ts",
        filePath: "/repo/src/math.ts",
        fileName: "math.ts",
        languageId: "typescript",
        selectionText: "const x = 1;",
        startLine: 3,
        endLine: 3,
      },
      includeActiveSelection: true,
      mentionPaths: ["src/math.ts", "src/types.ts"],
    });
    expect(formatted).toContain('<vscode_selection file="src/math.ts:3-3" language="typescript">');
    expect(formatted).toContain("const x = 1;");
    expect(formatted).toContain("- src/types.ts");
    expect(formatted).not.toContain("- src/math.ts");
    expect(formatted.endsWith("Explain this function")).toBe(true);

    expect(deriveInitialThreadTitle({ composedText: formatted })).toBe("Explain this function");
    expect(
      deriveInitialThreadTitle({
        rawText: "  Review\nsecond line",
        composedText: formatted,
      }),
    ).toBe("Review");
    expect(
      deriveInitialThreadTitle({
        rawText: "   ",
        composedText: '<vscode_active_file path="src/math.ts" />',
        fallback: "math.ts",
      }),
    ).toBe("math.ts");
  });
});
