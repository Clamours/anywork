import type { CloudAccountSource } from "@t3tools/client-runtime/relay";
import { msg } from "gt-react";
import { createContext, type ReactNode, use, useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "../env";
import { m } from "../i18n/messages";
import { resolveCloudPublicConfig } from "./publicConfig";

export interface CloudAuthUser {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly image: string | null;
}

export interface CloudAuthProviders {
  readonly emailPassword: boolean;
  readonly google: boolean;
  readonly deviceAuthorization: boolean;
}

export type CloudAuthStatus = "loading" | "ready" | "error";

export type CloudAccountModalPage = "t3-connect" | "mobile-clients" | "t3-chat";

export interface CloudAuthActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface CloudAuthAccountSource extends CloudAccountSource {
  readonly getToken: () => Promise<string | null>;
}

export interface CloudAuthContextValue {
  readonly status: CloudAuthStatus;
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly userId: string | null;
  readonly user: CloudAuthUser | null;
  readonly providers: CloudAuthProviders;
  readonly accountSource: CloudAuthAccountSource;
  readonly signInOpen: boolean;
  readonly signInReturnUrl: string | null;
  readonly accountDialogPage: CloudAccountModalPage | null;
  readonly openSignIn: (options?: { readonly returnUrl?: string }) => void;
  readonly closeSignIn: () => void;
  readonly openAccountProfile: (page?: CloudAccountModalPage) => void;
  readonly closeAccountProfile: () => void;
  readonly getToken: (options?: unknown) => Promise<string | null>;
  readonly refreshSession: () => Promise<void>;
  readonly retry: () => void;
  readonly signInWithEmail: (input: {
    readonly email: string;
    readonly password: string;
  }) => Promise<CloudAuthActionResult>;
  readonly signUpWithEmail: (input: {
    readonly name: string;
    readonly email: string;
    readonly password: string;
  }) => Promise<CloudAuthActionResult>;
  readonly signInWithGoogle: (returnUrl?: string) => Promise<CloudAuthActionResult>;
  readonly signOut: () => Promise<void>;
  readonly verifyDeviceCode: (userCode: string) => Promise<{
    readonly ok: boolean;
    readonly status?: "pending" | "approved" | "denied";
    readonly clientId?: string | null;
    readonly scope?: string | null;
    readonly error?: string;
  }>;
  readonly approveDeviceCode: (userCode: string) => Promise<CloudAuthActionResult>;
  readonly denyDeviceCode: (userCode: string) => Promise<CloudAuthActionResult>;
}

const BROWSER_TOKEN_STORAGE_KEY = "anywork.connect.session_token";
const DESKTOP_OAUTH_STATE_STORAGE_KEY = "anywork.connect.desktop_oauth_state";

const DEFAULT_PROVIDERS: CloudAuthProviders = {
  emailPassword: true,
  google: false,
  deviceAuthorization: true,
};

function randomOAuthState(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function readBrowserStoredToken(): string | null {
  try {
    const raw = window.localStorage.getItem(BROWSER_TOKEN_STORAGE_KEY)?.trim();
    return raw ? raw : null;
  } catch {
    return null;
  }
}

function writeBrowserStoredToken(token: string | null): void {
  try {
    if (token && token.trim().length > 0) {
      window.localStorage.setItem(BROWSER_TOKEN_STORAGE_KEY, token.trim());
    } else {
      window.localStorage.removeItem(BROWSER_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Private browsing or blocked storage falls back to in-memory + cookie session.
  }
}

async function readPersistedToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (isElectron && window.desktopBridge?.cloudAuth) {
    try {
      return await window.desktopBridge.cloudAuth.getToken();
    } catch {
      return null;
    }
  }
  return readBrowserStoredToken();
}

async function persistToken(token: string | null): Promise<void> {
  if (typeof window === "undefined") return;
  const normalized = token?.trim() || null;
  if (isElectron && window.desktopBridge?.cloudAuth) {
    try {
      await window.desktopBridge.cloudAuth.setToken(normalized);
    } catch {
      // Best-effort secure storage persistence.
    }
    return;
  }
  writeBrowserStoredToken(normalized);
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload !== "object" || payload === null) return fallback;
  const record = payload as Record<string, unknown>;
  for (const key of ["message", "error_description", "error"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return fallback;
}

function parseSessionResponse(payload: unknown): {
  readonly user: CloudAuthUser;
  readonly token: string | null;
} | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as {
    readonly user?: {
      readonly id?: unknown;
      readonly email?: unknown;
      readonly name?: unknown;
      readonly image?: unknown;
    } | null;
    readonly session?: { readonly token?: unknown } | null;
    readonly token?: unknown;
  };
  if (!record.user || typeof record.user.id !== "string" || record.user.id.length === 0) {
    return null;
  }
  const token =
    typeof record.session?.token === "string" && record.session.token.length > 0
      ? record.session.token
      : typeof record.token === "string" && record.token.length > 0
        ? record.token
        : null;
  return {
    user: {
      id: record.user.id,
      email: typeof record.user.email === "string" ? record.user.email : "",
      name: typeof record.user.name === "string" ? record.user.name : null,
      image: typeof record.user.image === "string" ? record.user.image : null,
    },
    token,
  };
}

function parseWellKnownProviders(payload: unknown): CloudAuthProviders | null {
  if (typeof payload !== "object" || payload === null) return null;
  const providers = (payload as { readonly providers?: unknown }).providers;
  if (typeof providers !== "object" || providers === null) return null;
  const record = providers as Record<string, unknown>;
  return {
    emailPassword: record.emailPassword !== false,
    google: record.google === true,
    deviceAuthorization: record.deviceAuthorization !== false,
  };
}

const noopAccountSource: CloudAuthAccountSource = {
  addListener: () => () => {},
  getToken: async () => null,
};

const FALLBACK_AUTH_CONTEXT: CloudAuthContextValue = {
  status: "ready",
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  user: null,
  providers: DEFAULT_PROVIDERS,
  accountSource: noopAccountSource,
  signInOpen: false,
  signInReturnUrl: null,
  accountDialogPage: null,
  openSignIn: () => {},
  closeSignIn: () => {},
  openAccountProfile: () => {},
  closeAccountProfile: () => {},
  getToken: async () => null,
  refreshSession: async () => {},
  retry: () => {},
  signInWithEmail: async () => ({
    ok: false,
    error: m(msg("AnyWork Connect is not configured.")),
  }),
  signUpWithEmail: async () => ({
    ok: false,
    error: m(msg("AnyWork Connect is not configured.")),
  }),
  signInWithGoogle: async () => ({
    ok: false,
    error: m(msg("AnyWork Connect is not configured.")),
  }),
  signOut: async () => {},
  verifyDeviceCode: async () => ({
    ok: false,
    error: m(msg("AnyWork Connect is not configured.")),
  }),
  approveDeviceCode: async () => ({
    ok: false,
    error: m(msg("AnyWork Connect is not configured.")),
  }),
  denyDeviceCode: async () => ({
    ok: false,
    error: m(msg("AnyWork Connect is not configured.")),
  }),
};

const CloudAuthContext = createContext<CloudAuthContextValue>(FALLBACK_AUTH_CONTEXT);

interface AccountEmission {
  readonly user: { readonly id: string } | null | undefined;
  readonly confirmedSignedOut?: boolean;
}

export function CloudAuthProvider({ children }: { readonly children: ReactNode }) {
  const { relayUrl, authBaseUrl } = resolveCloudPublicConfig();
  const [status, setStatus] = useState<CloudAuthStatus>(() => (authBaseUrl ? "loading" : "ready"));
  const [user, setUser] = useState<CloudAuthUser | null>(null);
  const [providers, setProviders] = useState<CloudAuthProviders>(DEFAULT_PROVIDERS);
  const [signInOpen, setSignInOpen] = useState(false);
  const [signInReturnUrl, setSignInReturnUrl] = useState<string | null>(null);
  const [accountDialogPage, setAccountDialogPage] = useState<CloudAccountModalPage | null>(null);

  const [store] = useState(() => {
    let token: string | null = null;
    let tokenHydrated = false;
    let lastEmission: AccountEmission = { user: undefined };
    const listeners = new Set<(resources: AccountEmission) => void>();

    const readCurrentToken = async (): Promise<string | null> => {
      if (!tokenHydrated) {
        token = await readPersistedToken();
        tokenHydrated = true;
      }
      return token;
    };

    const applyToken = async (nextToken: string | null) => {
      const normalized = nextToken?.trim() || null;
      token = normalized;
      tokenHydrated = true;
      await persistToken(normalized);
    };

    const emitAccount = (next: AccountEmission) => {
      lastEmission = next;
      for (const listener of listeners) {
        listener(next);
      }
    };

    const accountSource: CloudAuthAccountSource = {
      addListener(listener) {
        listeners.add(listener);
        listener(lastEmission);
        return () => {
          listeners.delete(listener);
        };
      },
      getToken: readCurrentToken,
    };

    return { readCurrentToken, applyToken, emitAccount, accountSource };
  });
  const { readCurrentToken, applyToken, emitAccount, accountSource } = store;

  const authFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    if (!authBaseUrl) {
      throw new Error("AnyWork Connect auth endpoint is not configured.");
    }
    const token = await readCurrentToken();
    const headers = new Headers(init.headers);
    if (token && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${token}`);
    }
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(`${authBaseUrl}${path}`, {
      ...init,
      headers,
      credentials: "include",
    });
    const issuedToken = response.headers.get("set-auth-token")?.trim();
    if (issuedToken) {
      await applyToken(issuedToken);
    }
    return response;
  };

  const loadSession = async (): Promise<void> => {
    if (!authBaseUrl) {
      setUser(null);
      setStatus("ready");
      emitAccount({ user: null, confirmedSignedOut: true });
      return;
    }
    try {
      const response = await authFetch("/get-session", { method: "GET" });
      if (!response.ok) {
        if (response.status === 401) {
          await applyToken(null);
          setUser(null);
          setStatus("ready");
          emitAccount({ user: null, confirmedSignedOut: true });
          return;
        }
        setStatus("error");
        emitAccount({ user: null, confirmedSignedOut: false });
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      const parsed = parseSessionResponse(data);
      if (parsed) {
        if (parsed.token) {
          await applyToken(parsed.token);
        }
        setUser(parsed.user);
        setStatus("ready");
        emitAccount({ user: { id: parsed.user.id } });
      } else {
        await applyToken(null);
        setUser(null);
        setStatus("ready");
        emitAccount({ user: null, confirmedSignedOut: true });
      }
    } catch {
      // Offline / unreachable control plane: do NOT emit confirmedSignedOut so saved relay routes survive.
      setStatus("error");
      emitAccount({ user: null, confirmedSignedOut: false });
    }
  };

  const fetchProviders = async (): Promise<CloudAuthProviders | null> => {
    if (!relayUrl) return null;
    try {
      const res = await fetch(`${relayUrl.replace(/\/+$/u, "")}/.well-known/anywork-connect`, {
        method: "GET",
      });
      if (!res.ok) return null;
      return parseWellKnownProviders(await res.json().catch(() => null));
    } catch {
      return null;
    }
  };

  const runInitialLoad = useEffectEvent(async (isCancelled: () => boolean) => {
    const discovered = await fetchProviders();
    if (!isCancelled() && discovered) setProviders(discovered);
    if (!isCancelled()) await loadSession();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches initial Better Auth session and server capability descriptor from external auth API on mount
  useEffect(() => {
    if (!authBaseUrl || !relayUrl) return;
    let cancelled = false;
    void Promise.resolve().then(() => runInitialLoad(() => cancelled));
    return () => {
      cancelled = true;
    };
  }, [authBaseUrl, relayUrl]);

  const handleDesktopOAuthCallback = useEffectEvent(async (rawUrl: string) => {
    if (!authBaseUrl) return;
    try {
      const parsed = new URL(rawUrl);
      const code = parsed.searchParams.get("code")?.trim() ?? "";
      const state = parsed.searchParams.get("state")?.trim() ?? "";
      const expectedState = window.sessionStorage.getItem(DESKTOP_OAUTH_STATE_STORAGE_KEY) ?? "";
      window.sessionStorage.removeItem(DESKTOP_OAUTH_STATE_STORAGE_KEY);
      if (!code || !state || !expectedState || state !== expectedState) {
        return;
      }
      const response = await fetch(`${authBaseUrl}/desktop-exchange`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, state }),
      });
      if (!response.ok) return;
      const payload = (await response.json().catch(() => null)) as {
        readonly token?: unknown;
      } | null;
      if (typeof payload?.token === "string" && payload.token.length > 0) {
        await applyToken(payload.token);
        setSignInOpen(false);
        setSignInReturnUrl(null);
        await loadSession();
      }
    } catch {
      // Ignore malformed external callback URLs.
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Electron main-process OAuth protocol callback IPC
  useEffect(() => {
    if (!isElectron || !window.desktopBridge?.cloudAuth || !authBaseUrl) return;
    return window.desktopBridge.cloudAuth.onCallback((rawUrl) => {
      void handleDesktopOAuthCallback(rawUrl);
    });
  }, [authBaseUrl]);

  const finishInteractiveSignIn = async (payload: unknown): Promise<CloudAuthActionResult> => {
    const parsed = parseSessionResponse(payload);
    if (parsed?.token) {
      await applyToken(parsed.token);
    }
    await loadSession();
    const target = signInReturnUrl;
    setSignInOpen(false);
    setSignInReturnUrl(null);
    if (!isElectron && target && target !== window.location.href) {
      try {
        const nextUrl = new URL(target, window.location.href);
        if (nextUrl.origin === window.location.origin) {
          window.location.assign(nextUrl.toString());
        }
      } catch {
        // Ignore invalid returnUrl.
      }
    }
    return { ok: true };
  };

  const signInWithEmail: CloudAuthContextValue["signInWithEmail"] = async ({ email, password }) => {
    try {
      const response = await authFetch("/sign-in/email", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        return {
          ok: false,
          error: extractErrorMessage(payload, m(msg("Invalid email or password."))),
        };
      }
      return await finishInteractiveSignIn(payload);
    } catch {
      return { ok: false, error: m(msg("Could not reach AnyWork Connect.")) };
    }
  };

  const signUpWithEmail: CloudAuthContextValue["signUpWithEmail"] = async ({
    name,
    email,
    password,
  }) => {
    try {
      const response = await authFetch("/sign-up/email", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim() || email.trim().split("@")[0] || "AnyWork User",
          email: email.trim(),
          password,
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        return {
          ok: false,
          error: extractErrorMessage(payload, m(msg("Could not create account."))),
        };
      }
      return await finishInteractiveSignIn(payload);
    } catch {
      return { ok: false, error: m(msg("Could not reach AnyWork Connect.")) };
    }
  };

  const signInWithGoogle: CloudAuthContextValue["signInWithGoogle"] = async (returnUrl) => {
    if (!authBaseUrl) {
      return { ok: false, error: m(msg("AnyWork Connect is not configured.")) };
    }
    try {
      if (isElectron && window.desktopBridge?.cloudAuth) {
        const scheme = window.desktopBridge.cloudAuth.getScheme();
        const state = randomOAuthState();
        window.sessionStorage.setItem(DESKTOP_OAUTH_STATE_STORAGE_KEY, state);
        // Open directly in the system browser so Better Auth sets and checks its HttpOnly OAuth state cookie in the same cookie jar.
        const startUrl = `${authBaseUrl}/desktop-start?provider=google&scheme=${encodeURIComponent(scheme)}&state=${encodeURIComponent(state)}`;
        await window.desktopBridge.openExternal(startUrl);
        return { ok: true };
      }
      const callbackURL = returnUrl ?? signInReturnUrl ?? window.location.href;
      const response = await authFetch("/sign-in/social", {
        method: "POST",
        body: JSON.stringify({
          provider: "google",
          callbackURL,
          disableRedirect: true,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        readonly url?: unknown;
      } | null;
      if (!response.ok || typeof payload?.url !== "string" || payload.url.length === 0) {
        return {
          ok: false,
          error: extractErrorMessage(payload, m(msg("Google sign-in is unavailable."))),
        };
      }
      window.location.assign(payload.url);
      return { ok: true };
    } catch {
      return { ok: false, error: m(msg("Could not start Google sign-in.")) };
    }
  };

  const signOut = async () => {
    try {
      if (authBaseUrl) {
        await authFetch("/sign-out", { method: "POST", body: JSON.stringify({}) });
      }
    } catch {
      // Always clear local credentials even if the network request fails.
    }
    await applyToken(null);
    setUser(null);
    setAccountDialogPage(null);
    setStatus("ready");
    emitAccount({ user: null, confirmedSignedOut: true });
  };

  const verifyDeviceCode: CloudAuthContextValue["verifyDeviceCode"] = async (userCode) => {
    try {
      const normalized = userCode.trim().toUpperCase();
      const response = await authFetch(`/device?user_code=${encodeURIComponent(normalized)}`, {
        method: "GET",
      });
      const payload = (await response.json().catch(() => null)) as {
        readonly status?: "pending" | "approved" | "denied";
        readonly client_id?: string | null;
        readonly scope?: string | null;
      } | null;
      if (!response.ok || !payload) {
        return {
          ok: false,
          error: extractErrorMessage(payload, m(msg("Invalid or expired device code."))),
        };
      }
      return {
        ok: true,
        ...(payload.status ? { status: payload.status } : {}),
        clientId: payload.client_id ?? null,
        scope: payload.scope ?? null,
      };
    } catch {
      return { ok: false, error: m(msg("Could not verify the device code.")) };
    }
  };

  const submitDeviceDecision = async (
    action: "approve" | "deny",
    userCode: string,
    fallbackMessage: string,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
    const normalized = userCode.trim().toUpperCase();
    try {
      // Better Auth 1.7 requires claiming the pending device code via GET /device before approve/deny.
      const claim = await authFetch(`/device?user_code=${encodeURIComponent(normalized)}`, {
        method: "GET",
      });
      if (!claim.ok) {
        const claimPayload: unknown = await claim.json().catch(() => null);
        return {
          ok: false,
          error: extractErrorMessage(claimPayload, fallbackMessage),
        };
      }
      const response = await authFetch(`/device/${action}`, {
        method: "POST",
        body: JSON.stringify({ userCode: normalized }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        return {
          ok: false,
          error: extractErrorMessage(payload, fallbackMessage),
        };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: m(msg("Could not reach AnyWork Connect.")) };
    }
  };

  const approveDeviceCode: CloudAuthContextValue["approveDeviceCode"] = (userCode) =>
    submitDeviceDecision("approve", userCode, m(msg("Could not approve this device.")));

  const denyDeviceCode: CloudAuthContextValue["denyDeviceCode"] = (userCode) =>
    submitDeviceDecision("deny", userCode, m(msg("Could not deny this device.")));

  const value: CloudAuthContextValue = {
    status,
    isLoaded: status !== "loading",
    isSignedIn: user !== null,
    userId: user?.id ?? null,
    user,
    providers,
    accountSource,
    signInOpen,
    signInReturnUrl,
    accountDialogPage,
    openSignIn: (options) => {
      setSignInReturnUrl(options?.returnUrl ?? null);
      setSignInOpen(true);
    },
    closeSignIn: () => {
      setSignInOpen(false);
      setSignInReturnUrl(null);
    },
    openAccountProfile: (page = "t3-connect") => {
      setAccountDialogPage(page);
    },
    closeAccountProfile: () => {
      setAccountDialogPage(null);
    },
    getToken: () => readCurrentToken(),
    refreshSession: loadSession,
    retry: () => {
      setStatus("loading");
      void (async () => {
        const discovered = await fetchProviders();
        if (discovered) setProviders(discovered);
        await loadSession();
      })();
    },
    signInWithEmail,
    signUpWithEmail,
    signInWithGoogle,
    signOut,
    verifyDeviceCode,
    approveDeviceCode,
    denyDeviceCode,
  };

  return <CloudAuthContext value={value}>{children}</CloudAuthContext>;
}

export function useCloudAuth(): CloudAuthContextValue {
  return use(CloudAuthContext);
}

/** Drop-in session hook compatible with existing AnyWork Connect web callers. */
export function useAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }) {
  const auth = use(CloudAuthContext);
  return {
    isLoaded: auth.isLoaded,
    isSignedIn: auth.isSignedIn,
    userId: auth.userId,
    getToken: auth.getToken,
    signOut: auth.signOut,
  };
}
