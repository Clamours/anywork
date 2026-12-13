import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const TOKEN_EXCHANGE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange";
const BOOTSTRAP_TOKEN_TYPE = "urn:t3:params:oauth:token-type:environment-bootstrap";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

export type AuthFetch = typeof fetch;

export type AnyworkAuthResult =
  | {
      readonly ok: true;
      readonly wsTicket?: string;
      readonly bearerToken: string | null;
      readonly exchangedNewToken: boolean;
    }
  | {
      readonly ok: false;
      readonly kind: "auth_required" | "unreachable";
      readonly message: string;
    };

export function buildAnyworkSocketUrl(input: {
  readonly serverOrigin: string;
  readonly wsTicket?: string;
}): string {
  const url = new URL(input.serverOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("orchestrationProtocol", "2");
  url.searchParams.set("clientSurface", "web");
  url.searchParams.set("clientDeviceType", "desktop");
  if (input.wsTicket) {
    url.searchParams.set("wsTicket", input.wsTicket);
  }
  return url.toString();
}

async function mintWebSocketTicket(
  normalizedBase: string,
  bearerToken: string,
  fetchFn: AuthFetch,
): Promise<{ readonly status: number; readonly ticket: string | null }> {
  const res = await fetchFn(`${normalizedBase}/api/auth/websocket-ticket/rpc`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearerToken}`,
    },
  });
  if (!res.ok) {
    return { status: res.status, ticket: null };
  }
  const payload = (await res.json().catch(() => null)) as { readonly ticket?: unknown } | null;
  return {
    status: res.status,
    ticket:
      typeof payload?.ticket === "string" && payload.ticket.length > 0 ? payload.ticket : null,
  };
}

async function exchangeBootstrapToken(
  normalizedBase: string,
  bootstrapToken: string,
  fetchFn: AuthFetch,
): Promise<{ readonly status: number; readonly accessToken: string | null }> {
  const form = new URLSearchParams({
    grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
    subject_token: bootstrapToken,
    subject_token_type: BOOTSTRAP_TOKEN_TYPE,
    requested_token_type: ACCESS_TOKEN_TYPE,
    client_label: "AnyWork for VS Code",
    client_device_type: "desktop",
  });
  const res = await fetchFn(`${normalizedBase}/oauth/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  if (!res.ok) {
    return { status: res.status, accessToken: null };
  }
  const payload = (await res.json().catch(() => null)) as {
    readonly access_token?: unknown;
  } | null;
  return {
    status: res.status,
    accessToken:
      typeof payload?.access_token === "string" && payload.access_token.length > 0
        ? payload.access_token
        : null,
  };
}

export async function authenticateAnyworkConnection(input: {
  readonly serverOrigin: string;
  readonly credential: string | null;
  readonly fetchFn?: AuthFetch;
}): Promise<AnyworkAuthResult> {
  const fetchFn = input.fetchFn ?? fetch;
  const normalizedBase = input.serverOrigin.replace(/\/+$/, "");
  const credential = input.credential?.trim() || null;

  try {
    if (credential) {
      const directTicket = await mintWebSocketTicket(normalizedBase, credential, fetchFn);
      if (directTicket.ticket) {
        return {
          ok: true,
          wsTicket: directTicket.ticket,
          bearerToken: credential,
          exchangedNewToken: false,
        };
      }

      if (directTicket.status === 401 || directTicket.status === 403) {
        const exchanged = await exchangeBootstrapToken(normalizedBase, credential, fetchFn);
        if (exchanged.accessToken) {
          const ticketAfterExchange = await mintWebSocketTicket(
            normalizedBase,
            exchanged.accessToken,
            fetchFn,
          );
          if (ticketAfterExchange.ticket) {
            return {
              ok: true,
              wsTicket: ticketAfterExchange.ticket,
              bearerToken: exchanged.accessToken,
              exchangedNewToken: true,
            };
          }
        }
        return {
          ok: false,
          kind: "auth_required",
          message:
            "Authentication failed. Paste a fresh pairing link/token or pair via local AnyWork CLI.",
        };
      }

      return {
        ok: false,
        kind: "unreachable",
        message: `AnyWork server returned HTTP ${directTicket.status} while creating a WebSocket ticket.`,
      };
    }

    const sessionRes = await fetchFn(`${normalizedBase}/api/auth/session`, {
      method: "GET",
    });
    if (!sessionRes.ok) {
      return {
        ok: false,
        kind: "unreachable",
        message: `AnyWork server at ${normalizedBase} returned HTTP ${sessionRes.status}.`,
      };
    }
    const sessionPayload = (await sessionRes.json().catch(() => null)) as {
      readonly authenticated?: unknown;
    } | null;
    if (sessionPayload?.authenticated === true) {
      return {
        ok: true,
        bearerToken: null,
        exchangedNewToken: false,
      };
    }
    return {
      ok: false,
      kind: "auth_required",
      message: "Pairing required to connect to this AnyWork server.",
    };
  } catch (error) {
    return {
      ok: false,
      kind: "unreachable",
      message:
        error instanceof Error
          ? `Cannot reach AnyWork server at ${normalizedBase}: ${error.message}`
          : `Cannot reach AnyWork server at ${normalizedBase}.`,
    };
  }
}

export function extractCredentialFromCliJson(rawOutput: string): string | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      readonly credential?: unknown;
      readonly token?: unknown;
    };
    if (typeof parsed.credential === "string" && parsed.credential.trim().length > 0) {
      return parsed.credential.trim();
    }
    if (typeof parsed.token === "string" && parsed.token.trim().length > 0) {
      return parsed.token.trim();
    }
  } catch {
    return null;
  }
  return null;
}

function execFileAsync(
  command: string,
  args: ReadonlyArray<string>,
  cwd?: string,
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      {
        ...(cwd ? { cwd } : {}),
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: error === null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
      },
    );
  });
}

const DEV_VARIANT_PLACEHOLDER_URL = "http://localhost";

export function buildCliPairingArgs(options: {
  readonly baseDir?: string | null;
  readonly isDevState?: boolean;
  readonly devUrl?: string | null;
}): ReadonlyArray<string> {
  const args = ["auth", "pairing", "create", "--label", "AnyWork for VS Code", "--json"];
  if (options.isDevState) {
    // ServerConfig.deriveServerPaths only selects `<defaultHome>/dev` when `--base-dir` is
    // omitted and `--dev-url` is provided; passing an explicit `--base-dir` always forces `userdata`.
    args.push("--dev-url", options.devUrl?.trim() || DEV_VARIANT_PLACEHOLDER_URL);
  } else if (options.baseDir) {
    args.push("--base-dir", options.baseDir);
  }
  return args;
}

export async function mintLocalCliPairingToken(options: {
  readonly workspaceRoot?: string | null;
  readonly baseDir?: string | null;
  readonly isDevState?: boolean;
  readonly devUrl?: string | null;
}): Promise<
  | { readonly ok: true; readonly credential: string }
  | { readonly ok: false; readonly message: string }
> {
  const pairingArgs = buildCliPairingArgs(options);
  const candidates: Array<{
    readonly cmd: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd?: string;
  }> = [
    {
      cmd: "anywork",
      args: pairingArgs,
    },
    {
      cmd: "t3",
      args: pairingArgs,
    },
  ];

  if (options.workspaceRoot) {
    const localBin = NodePath.join(options.workspaceRoot, "apps", "server", "src", "bin.ts");
    if (NodeFS.existsSync(localBin)) {
      candidates.push({
        cmd: "node",
        args: [localBin, ...pairingArgs],
        cwd: options.workspaceRoot,
      });
    }
  }

  let lastError = "Neither `anywork` nor `t3` CLI was found on PATH.";
  for (const candidate of candidates) {
    const res = await execFileAsync(candidate.cmd, candidate.args, candidate.cwd);
    if (res.ok) {
      const credential = extractCredentialFromCliJson(res.stdout);
      if (credential) {
        return { ok: true, credential };
      }
    } else if (res.stderr.trim().length > 0) {
      lastError = res.stderr.trim();
    }
  }

  return { ok: false, message: lastError };
}
