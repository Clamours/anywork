// @effect-diagnostics nodeBuiltinImport:off - resolves and supervises the native `anywork-tunnel` Rust sidecar binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { RelayGatewayCapabilities } from "@t3tools/contracts/relay";
import * as Schema from "effect/Schema";

import { startIrohLoopbackProxies, type IrohLoopbackProxies } from "./IrohLoopbackGuards.ts";

const READY_TIMEOUT_MS = 15_000;

const SidecarReadyEvent = Schema.Struct({
  event: Schema.Literal("ready"),
  mode: Schema.Literal("host"),
  endpointId: Schema.String,
  relayUrl: Schema.NullOr(Schema.String),
  directAddrs: Schema.Array(Schema.String),
  adminAddr: Schema.String,
});
const decodeSidecarReady = Schema.decodeUnknownOption(Schema.fromJsonString(SidecarReadyEvent));

export interface IrohTunnelRuntimeInfo {
  readonly pid: number;
  readonly endpointId: string;
  readonly relayUrl: string | null;
  readonly directAddrs: ReadonlyArray<string>;
  readonly adminAddr: string;
  readonly deviceProxyAddr: string;
  readonly gatewayProxyAddr: string;
}

export interface IrohPolicySyncInput {
  readonly devicePeers: ReadonlyArray<string>;
  readonly gatewayPeers: ReadonlyArray<string>;
  readonly capabilities: RelayGatewayCapabilities;
}

export interface ActiveIrohTunnelSidecar {
  readonly info: IrohTunnelRuntimeInfo;
  readonly isRunning: () => boolean;
  readonly updatePolicy: (policy: IrohPolicySyncInput) => Promise<void>;
  readonly notifyNetworkChange: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly onExit: Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>;
}

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = NodeFS.statSync(candidate);
    if (!stat.isFile()) return false;
    if (platform !== "win32") {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/** Resolves `anywork-tunnel` via env override, bundled sidecar dirs, dev Cargo target, or `PATH`. */
export function resolveIrohTunnelBinary(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = NodePath.sep === "\\" ? "win32" : "linux",
): string | null {
  const binaryName = platform === "win32" ? "anywork-tunnel.exe" : "anywork-tunnel";
  const explicit = env.ANYWORK_IROH_TUNNEL_PATH?.trim();
  if (explicit) {
    return isExecutableFile(explicit, platform) ? explicit : null;
  }

  const execDir = NodePath.dirname(process.execPath);
  const moduleDir = import.meta.dirname;
  const candidates = [
    NodePath.join(execDir, "bin", binaryName),
    NodePath.join(execDir, "..", "Resources", "bin", binaryName),
    NodePath.resolve(moduleDir, "../../../../infra/iroh-tunnel/target/release", binaryName),
    NodePath.resolve(moduleDir, "../../../../infra/iroh-tunnel/target/debug", binaryName),
  ];

  for (const candidate of candidates) {
    if (isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }

  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, binaryName);
    if (isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }
  return null;
}

export async function spawnIrohTunnelSidecar(input: {
  readonly executablePath: string;
  readonly keyFilePath: string;
  readonly upstreamHost: string;
  readonly upstreamPort: number;
  readonly relayUrls: ReadonlyArray<string>;
  readonly relayAuthToken: string | null;
  readonly initialDevicePeers?: ReadonlyArray<string>;
  readonly initialGatewayPeers?: ReadonlyArray<string>;
  readonly initialCapabilities: RelayGatewayCapabilities;
  readonly onIngressSecret?: (secret: string | null) => void;
  readonly onStderrLine?: (line: string) => void;
}): Promise<ActiveIrohTunnelSidecar> {
  let capabilities: RelayGatewayCapabilities = { ...input.initialCapabilities };
  const proxies: IrohLoopbackProxies = await startIrohLoopbackProxies({
    upstreamHost: input.upstreamHost,
    upstreamPort: input.upstreamPort,
    getCapabilities: () => capabilities,
  });
  input.onIngressSecret?.(proxies.ingressSecret);

  const adminToken = NodeCrypto.randomBytes(32).toString("hex");
  const gatewayEnabled = capabilities.webhooks || capabilities.guestLinks || capabilities.hostedWeb;

  const args: Array<string> = [
    "host",
    "--key-file",
    input.keyFilePath,
    "--device-target",
    proxies.deviceAddr,
    "--gateway-target",
    proxies.gatewayAddr,
    "--admin-addr",
    "127.0.0.1:0",
  ];
  for (const url of input.relayUrls) {
    const trimmed = url.trim();
    if (trimmed) args.push("--relay-url", trimmed);
  }
  for (const peer of input.initialDevicePeers ?? []) {
    if (peer.trim()) args.push("--allow-device", peer.trim());
  }
  for (const peer of input.initialGatewayPeers ?? []) {
    if (peer.trim()) args.push("--allow-gateway", peer.trim());
  }
  if (gatewayEnabled) {
    args.push("--gateway-enabled");
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ANYWORK_TUNNEL_ADMIN_TOKEN: adminToken,
    ...(input.relayAuthToken ? { ANYWORK_RELAY_AUTH_TOKEN: input.relayAuthToken } : {}),
  };

  let child: NodeChildProcess.ChildProcess;
  try {
    child = NodeChildProcess.spawn(input.executablePath, args, {
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    input.onIngressSecret?.(null);
    await proxies.close();
    throw error;
  }

  let exited = false;
  const onExit = new Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => {
      exited = true;
      resolve({ code, signal });
    });
  });

  if (child.stderr && input.onStderrLine) {
    const stderrReader = NodeReadline.createInterface({ input: child.stderr });
    stderrReader.on("line", (line) => input.onStderrLine?.(line));
  }

  const ready = await new Promise<typeof SidecarReadyEvent.Type>((resolve, reject) => {
    // @effect-diagnostics-next-line globalTimers:off - child-process startup deadline outside Effect runtime.
    const timer = setTimeout(() => {
      reject(new Error(`anywork-tunnel did not report ready within ${READY_TIMEOUT_MS}ms`));
    }, READY_TIMEOUT_MS);

    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`anywork-tunnel exited before ready (code=${code}, signal=${signal})`));
    });
    if (!child.stdout) {
      clearTimeout(timer);
      reject(new Error("anywork-tunnel stdout pipe is missing"));
      return;
    }
    const reader = NodeReadline.createInterface({ input: child.stdout });
    reader.on("line", (line) => {
      const parsed = decodeSidecarReady(line.trim());
      if (parsed._tag === "Some") {
        clearTimeout(timer);
        reader.close();
        resolve(parsed.value);
      }
    });
  }).catch(async (error) => {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
    input.onIngressSecret?.(null);
    await proxies.close();
    throw error;
  });

  const info: IrohTunnelRuntimeInfo = {
    pid: child.pid ?? 0,
    endpointId: ready.endpointId,
    relayUrl: ready.relayUrl,
    directAddrs: ready.directAddrs,
    adminAddr: ready.adminAddr,
    deviceProxyAddr: proxies.deviceAddr,
    gatewayProxyAddr: proxies.gatewayAddr,
  };

  const adminFetch = async (path: string, method: "PUT" | "POST", body?: unknown) => {
    // @effect-diagnostics-next-line globalFetch:off - local loopback control call to spawned sidecar.
    const resp = await fetch(`http://${info.adminAddr}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${adminToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) {
      throw new Error(`anywork-tunnel admin ${method} ${path} failed with status ${resp.status}`);
    }
  };

  return {
    info,
    isRunning: () => !exited && child.exitCode === null,
    updatePolicy: async (policy) => {
      capabilities = { ...policy.capabilities };
      const nextGatewayEnabled =
        capabilities.webhooks || capabilities.guestLinks || capabilities.hostedWeb;
      await adminFetch("/policy", "PUT", {
        devicePeers: [...policy.devicePeers],
        gatewayPeers: [...policy.gatewayPeers],
        gatewayEnabled: nextGatewayEnabled,
      });
    },
    notifyNetworkChange: async () => {
      await adminFetch("/network-change", "POST");
    },
    stop: async () => {
      try {
        if (!exited) {
          await adminFetch("/shutdown", "POST").catch(() => undefined);
          await Promise.race([
            onExit,
            new Promise<void>((resolve) => {
              // @effect-diagnostics-next-line globalTimers:off - graceful shutdown grace timer.
              setTimeout(() => {
                if (!exited) {
                  try {
                    child.kill("SIGTERM");
                  } catch {
                    // ignore
                  }
                }
                resolve();
              }, 1_500);
            }),
          ]);
          if (!exited) {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }
        }
      } finally {
        input.onIngressSecret?.(null);
        await proxies.close();
      }
    },
    onExit,
  };
}
