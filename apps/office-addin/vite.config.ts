// @effect-diagnostics-next-line nodeBuiltinImport:off -- Vite config runs before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Vite config runs before any Effect runtime.
import * as NodePath from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";
import "vite-plus/test/config";

const port = Number(process.env.OFFICE_ADDIN_PORT ?? process.env.PORT ?? 3775);
const host = process.env.HOST?.trim() || "localhost";
const serverOrigin = process.env.ANYWORK_SERVER_ORIGIN?.trim() || "http://127.0.0.1:3773";

function resolveDevHttpsOptions(): { cert: Buffer; key: Buffer } | undefined {
  const explicitCert = process.env.ANYWORK_OFFICE_ADDIN_SSL_CERT?.trim();
  const explicitKey = process.env.ANYWORK_OFFICE_ADDIN_SSL_KEY?.trim();
  const defaultCertDir = NodePath.join(NodeOS.homedir(), ".office-addin-dev-certs");
  const certPath = explicitCert || NodePath.join(defaultCertDir, "localhost.crt");
  const keyPath = explicitKey || NodePath.join(defaultCertDir, "localhost.key");
  try {
    if (!NodeFS.existsSync(certPath) || !NodeFS.existsSync(keyPath)) {
      return undefined;
    }
    return {
      cert: NodeFS.readFileSync(certPath),
      key: NodeFS.readFileSync(keyPath),
    };
  } catch {
    return undefined;
  }
}

export default defineConfig(({ command }) => {
  const httpsOptions = command === "serve" ? resolveDevHttpsOptions() : undefined;
  return {
    plugins: [react(), tailwindcss()],
    server: {
      host,
      port,
      strictPort: false,
      ...(httpsOptions ? { https: httpsOptions } : {}),
      proxy: {
        "/api": {
          target: serverOrigin,
          changeOrigin: false,
        },
        "/oauth": {
          target: serverOrigin,
          changeOrigin: false,
        },
        "/.well-known": {
          target: serverOrigin,
          changeOrigin: false,
        },
        "/ws": {
          target: serverOrigin,
          ws: true,
          changeOrigin: false,
        },
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      sourcemap: true,
    },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
