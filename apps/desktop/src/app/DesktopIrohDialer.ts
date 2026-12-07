// @effect-diagnostics nodeBuiltinImport:off - supervises the native `anywork-tunnel dial` Rust sidecar binary in Electron main.
// @effect-diagnostics globalTimers:off - subprocess readiness and graceful shutdown timeouts use Node timers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type * as NodeStream from "node:stream";
import type {
  DesktopIrohDialForwardInput,
  DesktopIrohDialForwardResult,
  DesktopIrohDialStatus,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const READY_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 2_000;
const IROH_ENDPOINT_ID_PATTERN = /^[0-9a-f]{64}$/i;
const SOCKET_ADDR_PATTERN = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}$/;

const DialReadyEvent = Schema.Struct({
  event: Schema.Literal("ready"),
  mode: Schema.Literal("dial"),
  endpointId: Schema.String,
  adminAddr: Schema.String,
});
const decodeDialReady = Schema.decodeUnknownOption(Schema.fromJsonString(DialReadyEvent));

const ForwardResponse = Schema.Struct({
  endpointId: Schema.String,
  listenAddr: Schema.String,
  relayUrl: Schema.NullOr(Schema.String),
});
const decodeForwardResponse = Schema.decodeUnknownOption(ForwardResponse);

export function isValidIrohEndpointId(value: string): boolean {
  return IROH_ENDPOINT_ID_PATTERN.test(value.trim());
}

export function filterValidSocketAddrs(
  values: readonly string[] | undefined,
): ReadonlyArray<string> {
  if (!values || values.length === 0) return [];
  const valid: Array<string> = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (SOCKET_ADDR_PATTERN.test(trimmed)) {
      valid.push(trimmed);
    }
  }
  return valid;
}

function isExecutableFile(candidate: string, isWindows: boolean): boolean {
  try {
    const stat = NodeFS.statSync(candidate);
    if (!stat.isFile()) return false;
    if (!isWindows) {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the `anywork-tunnel` binary via env override, Electron bundled resources,
 * dev Cargo build artifacts, or `PATH`.
 */
function resolveDesktopIrohTunnelBinary(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options?: {
    readonly isWindows?: boolean;
    readonly execPath?: string;
    readonly resourcesPath?: string;
    readonly moduleDir?: string;
  },
): string | null {
  const isWindows = options?.isWindows ?? NodePath.sep === "\\";
  const binaryName = isWindows ? "anywork-tunnel.exe" : "anywork-tunnel";
  const explicit = env.ANYWORK_IROH_TUNNEL_PATH?.trim();
  if (explicit) {
    return isExecutableFile(explicit, isWindows) ? explicit : null;
  }

  const execDir = NodePath.dirname(options?.execPath ?? process.execPath);
  const resourcesPath =
    options?.resourcesPath ??
    (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath;
  const moduleDir = options?.moduleDir ?? import.meta.dirname;

  const candidates = [
    ...(resourcesPath ? [NodePath.join(resourcesPath, "bin", binaryName)] : []),
    NodePath.join(execDir, "bin", binaryName),
    NodePath.join(execDir, "..", "Resources", "bin", binaryName),
    NodePath.resolve(moduleDir, "../../../../infra/iroh-tunnel/target/release", binaryName),
    NodePath.resolve(moduleDir, "../../../../infra/iroh-tunnel/target/debug", binaryName),
  ];

  for (const candidate of candidates) {
    if (isExecutableFile(candidate, isWindows)) {
      return candidate;
    }
  }

  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, binaryName);
    if (isExecutableFile(candidate, isWindows)) {
      return candidate;
    }
  }
  return null;
}

type DialerChildProcess = NodeChildProcess.ChildProcessByStdio<
  null,
  NodeStream.Readable,
  NodeStream.Readable
>;

interface RunningDialer {
  readonly child: DialerChildProcess;
  readonly endpointId: string;
  readonly adminAddr: string;
  readonly adminToken: string;
  alive: boolean;
}

export interface DesktopIrohDialer {
  readonly getStatus: () => Promise<DesktopIrohDialStatus>;
  readonly ensureForward: (
    input: DesktopIrohDialForwardInput,
  ) => Promise<DesktopIrohDialForwardResult>;
  readonly removeForward: (endpointId: string) => Promise<void>;
  readonly notifyNetworkChange: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export interface CreateDesktopIrohDialerOptions {
  readonly stateDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly resolveBinary?: () => string | null;
  readonly spawnImpl?: (
    command: string,
    args: readonly string[],
    options: NodeChildProcess.SpawnOptionsWithStdioTuple<"ignore", "pipe", "pipe">,
  ) => DialerChildProcess;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly readyTimeoutMs?: number;
}

function isLoopbackAdminAddr(addr: string): boolean {
  return addr.startsWith("127.0.0.1:") || addr.startsWith("[::1]:");
}

/**
 * Supervises a lazy singleton `anywork-tunnel dial` sidecar inside Electron main.
 * When the binary is absent, `getStatus()` reports `{ available: false }` so the
 * renderer transparently stays on the hosted Edge Gateway.
 */
export function createDesktopIrohDialer(
  options: CreateDesktopIrohDialerOptions,
): DesktopIrohDialer {
  const env = options.env ?? process.env;
  const resolveBinary = options.resolveBinary ?? (() => resolveDesktopIrohTunnelBinary(env));
  const spawnImpl =
    options.spawnImpl ??
    ((command, args, spawnOptions) => NodeChildProcess.spawn(command, args, spawnOptions));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const keyFilePath = NodePath.join(options.stateDir, "iroh-client.key");

  let active: RunningDialer | null = null;
  let starting: Promise<RunningDialer> | null = null;
  let closed = false;

  const terminateChild = async (running: RunningDialer): Promise<void> => {
    if (!running.alive) return;
    running.alive = false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SHUTDOWN_TIMEOUT_MS);
      timer.unref?.();
      try {
        await fetchImpl(`http://${running.adminAddr}/shutdown`, {
          method: "POST",
          headers: { authorization: `Bearer ${running.adminToken}` },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Fall through to SIGTERM below if admin shutdown didn't complete.
    }
    if (running.child.exitCode === null && !running.child.killed) {
      running.child.kill("SIGTERM");
    }
  };

  const spawnDialer = async (): Promise<RunningDialer> => {
    if (closed) {
      throw new Error("Desktop Iroh dialer has been shut down.");
    }
    const executable = resolveBinary();
    if (!executable) {
      throw new Error("anywork-tunnel binary not found.");
    }
    NodeFS.mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });
    const adminToken = NodeCrypto.randomBytes(32).toString("hex");
    const args = ["dial", "--key-file", keyFilePath, "--admin-addr", "127.0.0.1:0"];
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      ANYWORK_TUNNEL_ADMIN_TOKEN: adminToken,
    };

    const child = spawnImpl(executable, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
      windowsHide: true,
    });

    const stderrTail: Array<string> = [];
    const stderrReader = NodeReadline.createInterface({ input: child.stderr });
    stderrReader.on("line", (line) => {
      if (stderrTail.length >= 20) stderrTail.shift();
      stderrTail.push(line);
    });

    const stdoutReader = NodeReadline.createInterface({ input: child.stdout });
    const ready = await new Promise<{ readonly endpointId: string; readonly adminAddr: string }>(
      (resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stdoutReader.close();
          fn();
        };
        const timer = setTimeout(() => {
          finish(() => {
            child.kill("SIGTERM");
            reject(new Error(`Timed out waiting for anywork-tunnel dial readiness.`));
          });
        }, readyTimeoutMs);
        timer.unref?.();

        stdoutReader.on("line", (line) => {
          const decoded = decodeDialReady(line);
          if (Option.isNone(decoded)) return;
          if (!isLoopbackAdminAddr(decoded.value.adminAddr)) {
            finish(() => {
              child.kill("SIGTERM");
              reject(new Error(`Refused non-loopback dial adminAddr: ${decoded.value.adminAddr}`));
            });
            return;
          }
          finish(() =>
            resolve({
              endpointId: decoded.value.endpointId,
              adminAddr: decoded.value.adminAddr,
            }),
          );
        });

        child.once("error", (err) => {
          finish(() => reject(err));
        });
        child.once("exit", (code, signal) => {
          const tail = stderrTail.length > 0 ? `: ${stderrTail.slice(-3).join(" | ")}` : "";
          finish(() =>
            reject(
              new Error(
                `anywork-tunnel dial exited before ready (code=${String(code)}, signal=${String(signal)})${tail}`,
              ),
            ),
          );
        });
      },
    );

    const running: RunningDialer = {
      child,
      endpointId: ready.endpointId,
      adminAddr: ready.adminAddr,
      adminToken,
      alive: true,
    };

    child.once("exit", () => {
      running.alive = false;
      stderrReader.close();
      if (active === running) {
        active = null;
      }
    });

    if (closed) {
      await terminateChild(running);
      throw new Error("Desktop Iroh dialer was stopped during startup.");
    }
    active = running;
    return running;
  };

  const ensureRunning = async (): Promise<RunningDialer> => {
    if (active?.alive) return active;
    if (starting) return starting;
    const pending = spawnDialer().finally(() => {
      if (starting === pending) starting = null;
    });
    starting = pending;
    return pending;
  };

  return {
    async getStatus(): Promise<DesktopIrohDialStatus> {
      if (closed) {
        return { available: false, running: false, endpointId: null, reason: "closed" };
      }
      if (active?.alive) {
        return { available: true, running: true, endpointId: active.endpointId };
      }
      if (!resolveBinary()) {
        return { available: false, running: false, endpointId: null, reason: "binary_not_found" };
      }
      try {
        const running = await ensureRunning();
        return { available: true, running: true, endpointId: running.endpointId };
      } catch (error) {
        return {
          available: false,
          running: false,
          endpointId: null,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async ensureForward(input: DesktopIrohDialForwardInput): Promise<DesktopIrohDialForwardResult> {
      const endpointId = input.endpointId.trim().toLowerCase();
      if (!isValidIrohEndpointId(endpointId)) {
        throw new Error("Invalid Iroh endpointId: expected 64 hex characters.");
      }
      const running = await ensureRunning();
      const response = await fetchImpl(`http://${running.adminAddr}/forwards`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${running.adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          endpointId,
          relayUrl: input.relayUrl ?? null,
          directAddrs: filterValidSocketAddrs(input.directAddrs),
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `anywork-tunnel dial rejected forward (${response.status})${detail ? `: ${detail}` : ""}`,
        );
      }
      const decoded = decodeForwardResponse(await response.json());
      if (Option.isNone(decoded) || !isLoopbackAdminAddr(decoded.value.listenAddr)) {
        throw new Error("anywork-tunnel dial returned an invalid forward response.");
      }
      return {
        endpointId: decoded.value.endpointId,
        clientEndpointId: running.endpointId,
        listenAddr: decoded.value.listenAddr,
        httpBaseUrl: `http://${decoded.value.listenAddr}`,
        wsBaseUrl: `ws://${decoded.value.listenAddr}`,
      };
    },

    async removeForward(endpointId: string): Promise<void> {
      const normalized = endpointId.trim().toLowerCase();
      if (!isValidIrohEndpointId(normalized) || !active?.alive) return;
      await fetchImpl(`http://${active.adminAddr}/forwards/${encodeURIComponent(normalized)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${active.adminToken}` },
      }).catch(() => undefined);
    },

    async notifyNetworkChange(): Promise<void> {
      if (!active?.alive) return;
      await fetchImpl(`http://${active.adminAddr}/network-change`, {
        method: "POST",
        headers: { authorization: `Bearer ${active.adminToken}` },
      }).catch(() => undefined);
    },

    async stop(): Promise<void> {
      closed = true;
      const current = active;
      active = null;
      if (current) {
        await terminateChild(current);
      }
      if (starting) {
        await starting.then(terminateChild).catch(() => undefined);
      }
    },
  };
}
