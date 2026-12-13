import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as esbuild from "esbuild";

const extensionRoot = NodePath.resolve(import.meta.dirname, "..");
const outDir = NodePath.join(extensionRoot, "dist");
NodeFS.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [NodePath.join(extensionRoot, "src/extension/extension.ts")],
  outfile: NodePath.join(outDir, "extension.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: false,
  minify: true,
  logLevel: "info",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

console.log(`Built ${NodePath.join(outDir, "extension.cjs")}`);
