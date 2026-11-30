import { describe, expect, it } from "vite-plus/test";

import {
  canOpenProjectInFileManager,
  normalizeFilePath,
  toProjectHomeEntries,
} from "./projectHomeModel";

describe("canOpenProjectInFileManager", () => {
  it("allows opening when local, permitted, and file-manager is available", () => {
    expect(
      canOpenProjectInFileManager({
        remoteOpenMode: "local-exec",
        canOpenInEditor: true,
        availableEditors: ["vscode", "file-manager"],
      }),
    ).toBe(true);
  });

  it("blocks opening when file-manager is unavailable, permission is denied, or host is remote", () => {
    expect(
      canOpenProjectInFileManager({
        remoteOpenMode: "local-exec",
        canOpenInEditor: true,
        availableEditors: ["vscode"],
      }),
    ).toBe(false);
    expect(
      canOpenProjectInFileManager({
        remoteOpenMode: "local-exec",
        canOpenInEditor: false,
        availableEditors: ["file-manager"],
      }),
    ).toBe(false);
    expect(
      canOpenProjectInFileManager({
        remoteOpenMode: "remote-links",
        canOpenInEditor: true,
        availableEditors: ["file-manager"],
      }),
    ).toBe(false);
    expect(
      canOpenProjectInFileManager({
        remoteOpenMode: "remote-unavailable",
        canOpenInEditor: true,
        availableEditors: ["file-manager"],
      }),
    ).toBe(false);
  });
});

describe("normalizeFilePath", () => {
  it("normalizes clean workspace-relative paths and rejects traversal", () => {
    expect(normalizeFilePath("docs\\report.docx")).toBe("docs/report.docx");
    expect(normalizeFilePath("/README.md/")).toBe("README.md");
    expect(normalizeFilePath("../secret.txt")).toBeNull();
    expect(normalizeFilePath(".")).toBeNull();
    expect(normalizeFilePath(undefined)).toBeNull();
  });
});

describe("toProjectHomeEntries", () => {
  it("keeps direct root children and hides internal T3/git directories", () => {
    const entries = toProjectHomeEntries(
      [
        { path: ".git", kind: "directory" },
        { path: ".t3", kind: "directory" },
        { path: ".anywork", kind: "directory" },
        { path: "nested/report.docx", kind: "file" },
        { path: "notes.md", kind: "file" },
        { path: "docs", kind: "directory" },
      ],
      "",
    );
    expect(entries.map((entry) => entry.path)).toEqual(["docs", "notes.md"]);
  });
});
