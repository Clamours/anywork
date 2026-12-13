import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const DEFAULT_LOCAL_SERVER_ORIGIN = "http://127.0.0.1:3774";

export interface DiscoveredServerRecord {
  readonly origin: string;
  readonly pid: number;
  readonly sourcePath: string;
  readonly isDevState: boolean;
  readonly devUrl?: string;
}

export interface CliPairingLocation {
  readonly baseDir: string;
  readonly isDevState: boolean;
  readonly devUrl?: string;
}

export function deriveCliPairingLocation(
  discovered: Pick<DiscoveredServerRecord, "sourcePath" | "isDevState" | "devUrl"> | null,
): CliPairingLocation | null {
  if (!discovered) return null;
  // server-runtime.json lives under <baseDir>/<userdata|dev>/server-runtime.json
  const stateDir = NodePath.dirname(discovered.sourcePath);
  const baseDir = NodePath.dirname(stateDir);
  return {
    baseDir,
    isDevState: NodePath.basename(stateDir) === "dev",
    ...(discovered.devUrl ? { devUrl: discovered.devUrl } : {}),
  };
}

export interface ParsedConnectionInput {
  readonly serverOrigin: string | null;
  readonly credential: string | null;
}

export interface ServerDiscoveryDeps {
  readonly readFileSync?: (filePath: string) => string;
  readonly isProcessAlive?: (pid: number) => boolean;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export function normalizeServerOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Accepts either a plain origin, a raw pairing/bearer token, or a full AnyWork pairing URL
 * such as `http://127.0.0.1:3774/pair#token=...` or `https://host.ts.net/pair?token=...`.
 */
export function parsePairingInput(rawInput: string): ParsedConnectionInput {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return { serverOrigin: null, credential: null };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ""));
      const tokenFromHash = hashParams.get("token")?.trim() || null;
      const tokenFromQuery = parsed.searchParams.get("token")?.trim() || null;
      return {
        serverOrigin: parsed.origin,
        credential: tokenFromHash ?? tokenFromQuery,
      };
    } catch {
      return { serverOrigin: null, credential: null };
    }
  }

  return { serverOrigin: null, credential: trimmed };
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export function candidateRuntimeStatePaths(input: {
  readonly homeDir: string;
  readonly workspaceRoot?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): ReadonlyArray<string> {
  const paths: Array<string> = [];
  const envHome = input.env?.ANYWORK_HOME?.trim() || input.env?.T3CODE_HOME?.trim();
  if (envHome) {
    paths.push(
      NodePath.join(envHome, "userdata", "server-runtime.json"),
      NodePath.join(envHome, "dev", "server-runtime.json"),
    );
  }
  if (input.workspaceRoot) {
    paths.push(
      NodePath.join(input.workspaceRoot, ".t3", "userdata", "server-runtime.json"),
      NodePath.join(input.workspaceRoot, ".anywork", "userdata", "server-runtime.json"),
    );
  }
  paths.push(
    NodePath.join(input.homeDir, ".anywork", "userdata", "server-runtime.json"),
    NodePath.join(input.homeDir, ".anywork", "dev", "server-runtime.json"),
    NodePath.join(input.homeDir, ".t3", "userdata", "server-runtime.json"),
    NodePath.join(input.homeDir, ".t3", "dev", "server-runtime.json"),
  );
  return [...new Set(paths)];
}

export function discoverLiveLocalServer(
  input: { readonly workspaceRoot?: string | null },
  deps: ServerDiscoveryDeps = {},
): DiscoveredServerRecord | null {
  const readFile = deps.readFileSync ?? ((p: string) => NodeFS.readFileSync(p, "utf8"));
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive;
  const homeDir = deps.homeDir ?? NodeOS.homedir();
  const env = deps.env ?? process.env;

  for (const statePath of candidateRuntimeStatePaths({
    homeDir,
    workspaceRoot: input.workspaceRoot ?? null,
    env,
  })) {
    let raw: string;
    try {
      raw = readFile(statePath);
    } catch {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as {
        readonly version?: unknown;
        readonly pid?: unknown;
        readonly origin?: unknown;
        readonly devUrl?: unknown;
      };
      if (
        parsed.version !== 1 ||
        typeof parsed.pid !== "number" ||
        typeof parsed.origin !== "string"
      ) {
        continue;
      }
      if (!isAlive(parsed.pid)) {
        continue;
      }
      const normalized = normalizeServerOrigin(parsed.origin);
      if (!normalized) continue;
      const devUrl = typeof parsed.devUrl === "string" ? parsed.devUrl : undefined;
      const isDevState = NodePath.basename(NodePath.dirname(statePath)) === "dev";
      return {
        origin: normalized,
        pid: parsed.pid,
        sourcePath: statePath,
        isDevState,
        ...(devUrl ? { devUrl } : {}),
      };
    } catch {
      continue;
    }
  }
  return null;
}

export function readLocalDevAuthToken(
  input: { readonly workspaceRoot?: string | null; readonly serverOrigin: string },
  deps: Pick<ServerDiscoveryDeps, "readFileSync" | "env"> = {},
): string | null {
  if (!isLoopbackOrigin(input.serverOrigin)) {
    return null;
  }
  const env = deps.env ?? process.env;
  const fromEnv = env.ANYWORK_DEV_AUTH_TOKEN?.trim() || env.T3CODE_DEV_AUTH_TOKEN?.trim();
  if (fromEnv) return fromEnv;

  if (!input.workspaceRoot) return null;
  const readFile = deps.readFileSync ?? ((p: string) => NodeFS.readFileSync(p, "utf8"));
  try {
    const raw = readFile(NodePath.join(input.workspaceRoot, ".env"));
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = /^(?:ANYWORK_DEV_AUTH_TOKEN|T3CODE_DEV_AUTH_TOKEN)\s*=\s*(.+)$/.exec(trimmed);
      if (!match?.[1]) continue;
      const unquoted = match[1].trim().replace(/^['"]|['"]$/g, "");
      if (unquoted.length > 0) return unquoted;
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveEffectiveServerOrigin(input: {
  readonly configuredOrigin: string;
  readonly autoDiscoverLocalServer: boolean;
  readonly workspaceRoot?: string | null;
  readonly deps?: ServerDiscoveryDeps;
}): {
  readonly origin: string;
  readonly discovered: DiscoveredServerRecord | null;
} {
  const discovered = input.autoDiscoverLocalServer
    ? discoverLiveLocalServer({ workspaceRoot: input.workspaceRoot ?? null }, input.deps)
    : null;

  const configured = normalizeServerOrigin(input.configuredOrigin);
  if (configured) {
    return { origin: configured, discovered };
  }

  const env = input.deps?.env ?? process.env;
  const envOrigin = normalizeServerOrigin(
    env.ANYWORK_SERVER_ORIGIN ?? env.T3CODE_SERVER_ORIGIN ?? "",
  );
  if (envOrigin) {
    return { origin: envOrigin, discovered };
  }

  if (discovered) {
    return { origin: discovered.origin, discovered };
  }

  return { origin: DEFAULT_LOCAL_SERVER_ORIGIN, discovered: null };
}

export interface SaveConnectionUpdate {
  readonly serverOrigin?: string;
  readonly credential?: string;
  readonly clearToken?: boolean;
}

/**
 * Classifies single-box connection input from `anywork.configureConnection` into either
 * a server origin (including MagicDNS/LAN `host:port` forms), a full pairing URL,
 * an empty string (restore auto-discovery), or a raw pairing/access token.
 */
export function classifyConfigureConnectionInput(rawInput: string): {
  readonly serverOrigin?: string;
  readonly credential?: string;
} {
  const trimmed = rawInput.trim();
  if (trimmed === "") {
    return { serverOrigin: "" };
  }
  const parsed = parsePairingInput(trimmed);
  if (parsed.serverOrigin) {
    return {
      serverOrigin: trimmed,
      ...(parsed.credential ? { credential: parsed.credential } : {}),
    };
  }
  const looksLikeHost =
    /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[::1\]|[a-z0-9.-]+\.[a-z]{2,})(?::\d{1,5})?$/i.test(
      trimmed,
    ) || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?:\d{1,5}$/i.test(trimmed);
  const normalizedHost = looksLikeHost ? normalizeServerOrigin(trimmed) : null;
  if (normalizedHost) {
    return { serverOrigin: normalizedHost };
  }
  return parsed.credential ? { credential: parsed.credential } : {};
}

/**
 * Resolves a connection settings submission into minimal config/secret updates without
 * accidentally pinning an ephemeral auto-discovered local port into `anywork.serverOrigin`.
 */
export function resolveSaveConnectionUpdate(input: {
  readonly serverOrigin?: string;
  readonly credential?: string;
  readonly clearToken?: boolean;
  readonly configuredServerOrigin: string;
  readonly discoveredOrigin: string | null;
}): SaveConnectionUpdate {
  const configuredTrimmed = input.configuredServerOrigin.trim();
  const discoveredNormalized = input.discoveredOrigin
    ? normalizeServerOrigin(input.discoveredOrigin)
    : null;

  let nextServerOrigin: string | undefined;
  let nextCredential: string | undefined;

  if (input.serverOrigin !== undefined) {
    const trimmedOrigin = input.serverOrigin.trim();
    if (trimmedOrigin === "") {
      nextServerOrigin = "";
    } else {
      const parsedOrigin = parsePairingInput(trimmedOrigin);
      if (parsedOrigin.serverOrigin) {
        if (parsedOrigin.credential) {
          nextCredential = parsedOrigin.credential;
          // Pasting a pairing URL for the currently auto-discovered local server must not pin its ephemeral port.
          if (parsedOrigin.serverOrigin === discoveredNormalized) {
            nextServerOrigin = "";
          } else {
            nextServerOrigin = parsedOrigin.serverOrigin;
          }
        } else {
          nextServerOrigin = parsedOrigin.serverOrigin;
        }
      } else {
        const normalized = normalizeServerOrigin(trimmedOrigin);
        nextServerOrigin = normalized ?? trimmedOrigin;
      }
    }
  }

  if (input.credential !== undefined && input.credential.trim().length > 0) {
    const parsedCred = parsePairingInput(input.credential);
    if (parsedCred.credential) {
      nextCredential = parsedCred.credential;
    }
    if (parsedCred.serverOrigin) {
      const hasExplicitCustomOrigin = nextServerOrigin !== undefined && nextServerOrigin.length > 0;
      if (!hasExplicitCustomOrigin) {
        if (parsedCred.serverOrigin === discoveredNormalized) {
          nextServerOrigin = "";
        } else {
          nextServerOrigin = parsedCred.serverOrigin;
        }
      }
    }
  }

  if (nextServerOrigin !== undefined && nextServerOrigin === configuredTrimmed) {
    nextServerOrigin = undefined;
  }

  return {
    ...(nextServerOrigin !== undefined ? { serverOrigin: nextServerOrigin } : {}),
    ...(nextCredential !== undefined ? { credential: nextCredential } : {}),
    ...(input.clearToken ? { clearToken: true } : {}),
  };
}
