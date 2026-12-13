import * as NodePath from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";
import "vite-plus/test/config";

export default defineConfig({
  root: NodePath.resolve(import.meta.dirname, "src/webview"),
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: NodePath.resolve(import.meta.dirname, "dist/webview"),
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: NodePath.resolve(import.meta.dirname, "src/webview/index.html"),
      output: {
        entryFileNames: "webview.js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] ?? "";
          if (name.endsWith(".css")) return "webview.css";
          return "assets/[name]-[hash][extname]";
        },
      },
    },
  },
  test: {
    root: import.meta.dirname,
    environment: "node",
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
