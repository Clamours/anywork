import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import {
  buildContentTypesXml,
  buildVsixManifestXml,
  packageVsix,
  sanitizeManifestForVsix,
} from "./package-vsix.ts";

describe("package-vsix", () => {
  it("generates valid VSIX manifest XML and strips monorepo dev fields from extension package.json", () => {
    const manifest = {
      name: "anywork-vscode",
      publisher: "anywork",
      version: "0.1.0",
      displayName: "AnyWork",
      description: "AI agent workspace & coding assistant",
      icon: "media/icon.png",
      categories: ["AI", "Chat"],
      keywords: ["anywork", "claude"],
      extensionKind: ["workspace"],
      engines: { vscode: "^1.90.0" },
      private: true,
      type: "module",
      dependencies: { "@t3tools/contracts": "workspace:*" },
      devDependencies: { esbuild: "0.28.2" },
      scripts: { build: "node scripts/build-extension.ts" },
      main: "./dist/extension.cjs",
    };

    const xml = buildVsixManifestXml(manifest);
    expect(xml).toContain('Id="anywork-vscode"');
    expect(xml).toContain('Publisher="anywork"');
    expect(xml).toContain("AI agent workspace &amp; coding assistant");
    expect(xml).toContain('Path="extension/media/icon.png"');
    expect(xml).toContain(
      '<Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>',
    );
    expect(xml).not.toContain('Value="workspace,ui"');

    const contentTypes = buildContentTypesXml();
    expect(contentTypes).toContain('Extension=".cjs"');
    expect(contentTypes).toContain('Extension=".woff2"');

    const sanitized = sanitizeManifestForVsix(manifest);
    expect(sanitized).not.toHaveProperty("dependencies");
    expect(sanitized).not.toHaveProperty("devDependencies");
    expect(sanitized).not.toHaveProperty("scripts");
    expect(sanitized).not.toHaveProperty("private");
    expect(sanitized).not.toHaveProperty("type");
    expect(sanitized.main).toBe("./dist/extension.cjs");
  });

  it("produces an unzippable OPC .vsix archive with all required extension assets", async () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "anywork-vsix-test-"));
    try {
      NodeFS.mkdirSync(NodePath.join(tempDir, "dist", "webview", "assets"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(tempDir, "media"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(tempDir, "package.json"),
        JSON.stringify({
          name: "anywork-vscode",
          publisher: "anywork",
          version: "0.1.0",
          displayName: "AnyWork",
          description: "Test",
          main: "./dist/extension.cjs",
          icon: "media/icon.png",
          dependencies: { effect: "catalog:" },
        }),
      );
      NodeFS.writeFileSync(NodePath.join(tempDir, "README.md"), "# AnyWork");
      NodeFS.writeFileSync(NodePath.join(tempDir, "dist", "extension.cjs"), "module.exports={};");
      NodeFS.writeFileSync(
        NodePath.join(tempDir, "dist", "webview", "webview.js"),
        "console.log(1);",
      );
      NodeFS.writeFileSync(NodePath.join(tempDir, "dist", "webview", "webview.css"), "body{}");
      NodeFS.writeFileSync(
        NodePath.join(tempDir, "media", "anywork-activitybar.svg"),
        "<svg></svg>",
      );
      NodeFS.writeFileSync(
        NodePath.join(tempDir, "media", "icon.png"),
        Buffer.from([137, 80, 78, 71]),
      );

      const vsixPath = await packageVsix(tempDir);
      expect(NodeFS.existsSync(vsixPath)).toBe(true);

      const loaded = await JSZip.loadAsync(NodeFS.readFileSync(vsixPath));
      const names = Object.keys(loaded.files);
      expect(names).toContain("[Content_Types].xml");
      expect(names).toContain("extension.vsixmanifest");
      expect(names).toContain("extension/package.json");
      expect(names).toContain("extension/dist/extension.cjs");
      expect(names).toContain("extension/dist/webview/webview.js");
      expect(names).toContain("extension/dist/webview/webview.css");
      expect(names).toContain("extension/media/anywork-activitybar.svg");
      expect(names).toContain("extension/media/icon.png");

      const embeddedManifest = JSON.parse(
        await loaded.file("extension/package.json")!.async("string"),
      ) as Record<string, unknown>;
      expect(embeddedManifest.dependencies).toBeUndefined();
      expect(embeddedManifest.main).toBe("./dist/extension.cjs");
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
