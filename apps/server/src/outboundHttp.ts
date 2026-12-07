import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

import type * as Undici from "undici";

// undici is external to the CLI bundle; Node single-executables can load it from disk only with require.
const requireUndici = NodeModule.createRequire(import.meta.url);

/** Node 26 bundles h2-capable undici 8; Node 22/24 and Electron stay on HTTP/1.1 with 6/7. */
export const builtinFetchUsesHttp2 = (bundledUndiciVersion: string | undefined) =>
  Number.parseInt(bundledUndiciVersion ?? "", 10) >= 8;

const LOOPBACK_NO_PROXY_HOSTS = ["localhost", "127.0.0.1", "::1"] as const;
const BARE_HOST_PORT_PATTERN = /^[A-Za-z0-9._-]+:\d+$/u;

type EnvMap = Readonly<Record<string, string | undefined>>;

/** Normalizes an HTTP(S) proxy env var, ignoring unsupported schemes (e.g. socks5) or invalid values. */
export function parseHttpProxyUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const candidate = BARE_HOST_PORT_PATTERN.test(trimmed) ? `http://${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname) {
      return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function resolveOutboundProxyEnv(env: EnvMap): {
  readonly httpProxy: string | undefined;
  readonly httpsProxy: string | undefined;
  readonly hasProxy: boolean;
} {
  const httpProxy = parseHttpProxyUrl(env.http_proxy?.trim() || env.HTTP_PROXY);
  const httpsProxy = parseHttpProxyUrl(env.https_proxy?.trim() || env.HTTPS_PROXY);
  return {
    httpProxy,
    httpsProxy,
    hasProxy: httpProxy !== undefined || httpsProxy !== undefined,
  };
}

/**
 * Ensures loopback traffic (local server RPC, `anywork-tunnel` admin socket) always bypasses
 * `EnvHttpProxyAgent`, because undici proxies every host when `NO_PROXY` is unset or omits them.
 */
export function resolveOutboundNoProxy(env: EnvMap): string {
  const raw = env.no_proxy?.trim() || env.NO_PROXY?.trim() || "";
  const entries = raw
    ? raw
        .split(/[,\s]+/u)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : [];
  if (entries.includes("*")) return "*";
  const seen = new Set(entries.map((entry) => entry.toLowerCase()));
  for (const host of LOOPBACK_NO_PROXY_HOSTS) {
    if (!seen.has(host)) {
      entries.push(host);
      seen.add(host);
    }
  }
  return entries.join(",");
}

/**
 * Keeps outbound `fetch` on HTTP/1.1 and honors `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`
 * automatically (as well as `--use-env-proxy` / `NODE_USE_ENV_PROXY=1`).
 */
export function installHttp1FetchDispatcher(env: EnvMap = process.env): void {
  const undici = requireUndici("undici") as typeof Undici;
  // Node's agent comes from its internal undici copy, so `instanceof` against the npm class is false.
  const usesEnvProxy = undici.getGlobalDispatcher().constructor.name === "EnvHttpProxyAgent";
  const proxy = resolveOutboundProxyEnv(env);
  undici.setGlobalDispatcher(
    usesEnvProxy || proxy.hasProxy
      ? new undici.EnvHttpProxyAgent({
          allowH2: false,
          ...(proxy.httpProxy !== undefined ? { httpProxy: proxy.httpProxy } : {}),
          ...(proxy.httpsProxy !== undefined ? { httpsProxy: proxy.httpsProxy } : {}),
          noProxy: resolveOutboundNoProxy(env),
          // ProxyAgent's connector forces h2 and ignores allowH2; replace it for HTTPS proxies.
          clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
        })
      : new undici.Agent({ allowH2: false }),
  );
}

/** Avoids uncaught idle-timeout errors on h2 streams (https://github.com/nodejs/undici/issues/5936) and enables env HTTP(S) proxies. */
export function keepOutboundFetchOnHttp1(env: EnvMap = process.env): void {
  if (builtinFetchUsesHttp2(process.versions.undici) || resolveOutboundProxyEnv(env).hasProxy) {
    installHttp1FetchDispatcher(env);
  }
}

// @types/node does not declare setTypeOfService yet.
type TypeOfServiceSocket = {
  setTypeOfService?: (this: NodeNet.Socket, typeOfService: number) => NodeNet.Socket;
};

// Bundled undici calls this from a socket callback without catching. On macOS,
// EINVAL after a peer reset must not exit the server over an optional QoS hint.
export function ignoreMacosTypeOfServiceEinval(
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before ACP dispatch without loading the Effect graph.
  platform = process.platform,
  socketPrototype: TypeOfServiceSocket = NodeNet.Socket.prototype as TypeOfServiceSocket,
): void {
  if (platform !== "darwin") return;
  const setTypeOfService = socketPrototype.setTypeOfService;
  if (typeof setTypeOfService !== "function") return;
  socketPrototype.setTypeOfService = function (...args) {
    try {
      return setTypeOfService.apply(this, args);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EINVAL") return this;
      throw error;
    }
  };
}

/**
 * Node's 250 ms Happy Eyeballs attempt timeout abandons a working-but-slow IPv4
 * connect when IPv6 is advertised but unroutable, which broke the ACP registry
 * fetch. A larger `--network-family-autoselection-attempt-timeout` still wins.
 */
export function extendConnectionAttemptTimeout(): void {
  NodeNet.setDefaultAutoSelectFamilyAttemptTimeout(
    Math.max(NodeNet.getDefaultAutoSelectFamilyAttemptTimeout(), 1_000),
  );
}
