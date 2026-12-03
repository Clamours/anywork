import { describe, expect, it } from "vite-plus/test";

import { canOpenProjectInFileManager, normalizeFilePath } from "./projectHomeModel";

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
  it("normalizes clean workspace-relative and local host paths while rejecting traversal and network paths", () => {
    expect(normalizeFilePath("docs\\report.docx")).toBe("docs/report.docx");
    expect(normalizeFilePath("README.md/")).toBe("README.md");
    expect(normalizeFilePath("/Users/alice/Desktop/report.pdf")).toBe(
      "/Users/alice/Desktop/report.pdf",
    );
    expect(normalizeFilePath("C:\\Users\\alice\\report.pdf")).toBe("C:/Users/alice/report.pdf");
    expect(normalizeFilePath("~/Desktop/report.pdf")).toBe("~/Desktop/report.pdf");
    expect(normalizeFilePath("../secret.txt")).toBeNull();
    expect(normalizeFilePath("/Users/alice/../etc/passwd")).toBeNull();
    expect(normalizeFilePath("\\\\server\\share\\file.pdf")).toBeNull();
    expect(normalizeFilePath(".")).toBeNull();
    expect(normalizeFilePath("/")).toBeNull();
    expect(normalizeFilePath(undefined)).toBeNull();
  });
});
