import { describe, expect, it } from "vite-plus/test";

import { groupExternalFilePaths } from "./externalFileGroups";

describe("groupExternalFilePaths", () => {
  it("groups nested external project files under their shared project folder", () => {
    const groups = groupExternalFilePaths([
      { localPath: "/Users/alice/Coding/claude-desktop-system-prompts/README.zh-CN.md" },
      {
        localPath: "/Users/alice/Coding/claude-desktop-system-prompts/prompts/01-core/a.zh-CN.md",
      },
      {
        localPath: "/Users/alice/Coding/claude-desktop-system-prompts/prompts/02-tools/b.zh-CN.md",
      },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      directoryPath: "/Users/alice/Coding/claude-desktop-system-prompts",
      name: "claude-desktop-system-prompts",
    });
    expect(groups[0]?.items.map((entry) => entry.relativePath)).toEqual([
      "README.zh-CN.md",
      "prompts/01-core/a.zh-CN.md",
      "prompts/02-tools/b.zh-CN.md",
    ]);
  });

  it("tightens the group root to the longest common subfolder when all files live deeper", () => {
    const groups = groupExternalFilePaths([
      {
        localPath: "/Users/alice/Coding/claude-desktop-system-prompts/prompts/01-core/a.zh-CN.md",
      },
      {
        localPath: "/Users/alice/Coding/claude-desktop-system-prompts/prompts/02-tools/b.zh-CN.md",
      },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      directoryPath: "/Users/alice/Coding/claude-desktop-system-prompts/prompts",
      name: "prompts",
    });
    expect(groups[0]?.items.map((entry) => entry.relativePath)).toEqual([
      "01-core/a.zh-CN.md",
      "02-tools/b.zh-CN.md",
    ]);
  });

  it("keeps distinct sibling repos and broad user folders separate", () => {
    const groups = groupExternalFilePaths([
      { localPath: "/Users/alice/Desktop/report.md" },
      { localPath: "/Users/alice/Downloads/notes.md" },
      { localPath: "/Users/alice/Coding/repo-a/a.ts" },
      { localPath: "/Users/alice/Coding/repo-b/b.ts" },
    ]);

    expect(groups.map((group) => ({ name: group.name, path: group.directoryPath }))).toEqual([
      { name: "Desktop", path: "/Users/alice/Desktop" },
      { name: "Downloads", path: "/Users/alice/Downloads" },
      { name: "repo-a", path: "/Users/alice/Coding/repo-a" },
      { name: "repo-b", path: "/Users/alice/Coding/repo-b" },
    ]);
  });

  it("supports Windows drive paths case-insensitively", () => {
    const groups = groupExternalFilePaths([
      { localPath: "C:\\Users\\Alice\\Coding\\Docs\\README.zh.md" },
      { localPath: "c:\\users\\alice\\coding\\docs\\chapters\\01.zh.md" },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.directoryPath).toBe("C:\\Users\\Alice\\Coding\\Docs");
    expect(groups[0]?.name).toBe("Docs");
    expect(groups[0]?.items.map((entry) => entry.relativePath)).toEqual([
      "README.zh.md",
      "chapters/01.zh.md",
    ]);
  });
});
