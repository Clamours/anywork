import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import JSZip from "jszip";

export interface ExtensionManifestLike {
  readonly name: string;
  readonly publisher: string;
  readonly version: string;
  readonly displayName: string;
  readonly description: string;
  readonly icon?: string;
  readonly license?: string;
  readonly categories?: ReadonlyArray<string>;
  readonly keywords?: ReadonlyArray<string>;
  readonly extensionKind?: ReadonlyArray<string>;
  readonly repository?: { readonly type?: string; readonly url?: string };
  readonly engines?: Record<string, string>;
  readonly [key: string]: unknown;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildContentTypesXml(): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension=".json" ContentType="application/json"/>',
    '  <Default Extension=".vsixmanifest" ContentType="text/xml"/>',
    '  <Default Extension=".md" ContentType="text/markdown"/>',
    '  <Default Extension=".txt" ContentType="text/plain"/>',
    '  <Default Extension=".cjs" ContentType="application/javascript"/>',
    '  <Default Extension=".js" ContentType="application/javascript"/>',
    '  <Default Extension=".css" ContentType="text/css"/>',
    '  <Default Extension=".html" ContentType="text/html"/>',
    '  <Default Extension=".svg" ContentType="image/svg+xml"/>',
    '  <Default Extension=".png" ContentType="image/png"/>',
    '  <Default Extension=".woff" ContentType="font/woff"/>',
    '  <Default Extension=".woff2" ContentType="font/woff2"/>',
    '  <Default Extension=".ttf" ContentType="font/ttf"/>',
    "</Types>",
    "",
  ].join("\n");
}

export function buildVsixManifestXml(
  manifest: ExtensionManifestLike,
  options?: { readonly hasReadme?: boolean; readonly hasLicense?: boolean },
): string {
  const tags = (manifest.keywords ?? []).join(",");
  const categories = (manifest.categories ?? []).join(",");
  const repoUrl = manifest.repository?.url ?? "";
  const extensionKind =
    manifest.extensionKind && manifest.extensionKind.length > 0
      ? manifest.extensionKind.join(",")
      : "workspace";
  const hasReadme = options?.hasReadme ?? true;
  const hasLicense = options?.hasLicense ?? true;
  const iconAsset = manifest.icon
    ? `    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${escapeXml(manifest.icon)}" Addressable="true"/>`
    : "";

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">',
    "  <Metadata>",
    `    <Identity Language="en-US" Id="${escapeXml(manifest.name)}" Version="${escapeXml(manifest.version)}" Publisher="${escapeXml(manifest.publisher)}"/>`,
    `    <DisplayName>${escapeXml(manifest.displayName)}</DisplayName>`,
    `    <Description xml:space="preserve">${escapeXml(manifest.description)}</Description>`,
    `    <Tags>${escapeXml(tags)}</Tags>`,
    `    <Categories>${escapeXml(categories)}</Categories>`,
    "    <GalleryFlags>Public</GalleryFlags>",
    "    <Properties>",
    `      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(manifest.engines?.vscode ?? "^1.90.0")}"/>`,
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>',
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>',
    `      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${escapeXml(extensionKind)}"/>`,
    ...(repoUrl
      ? [
          `      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${escapeXml(repoUrl)}"/>`,
        ]
      : []),
    "    </Properties>",
    ...(manifest.icon ? [`    <Icon>extension/${escapeXml(manifest.icon)}</Icon>`] : []),
    "  </Metadata>",
    "  <Installation>",
    '    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>',
    "  </Installation>",
    "  <Dependencies/>",
    "  <Assets>",
    '    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>',
    ...(hasReadme
      ? [
          '    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>',
        ]
      : []),
    ...(hasLicense
      ? [
          '    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/>',
        ]
      : []),
    ...(iconAsset ? [iconAsset] : []),
    "  </Assets>",
    "</PackageManifest>",
    "",
  ].join("\n");
}

export function sanitizeManifestForVsix(manifest: ExtensionManifestLike): Record<string, unknown> {
  const {
    dependencies: _deps,
    devDependencies: _devDeps,
    scripts: _scripts,
    private: _priv,
    type: _type,
    ...rest
  } = manifest;
  return rest;
}

function collectFilesRecursively(
  dir: string,
  basePrefix: string,
): Array<{
  readonly zipPath: string;
  readonly fsPath: string;
}> {
  if (!NodeFS.existsSync(dir)) return [];
  const entries = NodeFS.readdirSync(dir, { withFileTypes: true });
  const results: Array<{ readonly zipPath: string; readonly fsPath: string }> = [];
  for (const entry of entries) {
    const fsPath = NodePath.join(dir, entry.name);
    const zipPath = `${basePrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(fsPath, zipPath));
    } else if (entry.isFile()) {
      results.push({ zipPath, fsPath });
    }
  }
  return results;
}

export async function packageVsix(extensionRoot: string): Promise<string> {
  const manifestPath = NodePath.join(extensionRoot, "package.json");
  const manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8")) as ExtensionManifestLike;
  const distExtension = NodePath.join(extensionRoot, "dist", "extension.cjs");
  const distWebview = NodePath.join(extensionRoot, "dist", "webview");

  if (!NodeFS.existsSync(distExtension)) {
    throw new Error(`Missing built extension bundle at ${distExtension}. Run build first.`);
  }
  if (!NodeFS.existsSync(NodePath.join(distWebview, "webview.js"))) {
    throw new Error(`Missing built webview bundle in ${distWebview}. Run build first.`);
  }

  const readmePath = NodePath.join(extensionRoot, "README.md");
  const hasReadme = NodeFS.existsSync(readmePath);
  const licensePath = NodePath.resolve(extensionRoot, "..", "..", "LICENSE");
  const hasLicense = NodeFS.existsSync(licensePath);

  const zip = new JSZip();
  zip.file("[Content_Types].xml", buildContentTypesXml());
  zip.file("extension.vsixmanifest", buildVsixManifestXml(manifest, { hasReadme, hasLicense }));
  zip.file(
    "extension/package.json",
    `${JSON.stringify(sanitizeManifestForVsix(manifest), null, 2)}\n`,
  );

  if (hasReadme) {
    zip.file("extension/README.md", NodeFS.readFileSync(readmePath));
  }
  if (hasLicense) {
    zip.file("extension/LICENSE", NodeFS.readFileSync(licensePath));
  }

  zip.file("extension/dist/extension.cjs", NodeFS.readFileSync(distExtension));

  for (const item of collectFilesRecursively(distWebview, "extension/dist/webview")) {
    zip.file(item.zipPath, NodeFS.readFileSync(item.fsPath));
  }
  for (const item of collectFilesRecursively(
    NodePath.join(extensionRoot, "media"),
    "extension/media",
  )) {
    zip.file(item.zipPath, NodeFS.readFileSync(item.fsPath));
  }

  const outFile = NodePath.join(extensionRoot, "dist", `${manifest.name}-${manifest.version}.vsix`);
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
  });
  NodeFS.writeFileSync(outFile, buffer);
  return outFile;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const outFile = await packageVsix(root);
  const sizeKb = (NodeFS.statSync(outFile).size / 1024).toFixed(1);
  console.log(`Packaged ${outFile} (${sizeKb} KiB)`);
}
