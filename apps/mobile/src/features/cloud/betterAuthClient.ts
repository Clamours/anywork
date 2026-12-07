import type { CloudAccountSource } from "@t3tools/client-runtime/relay";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { msg } from "gt-react-native";
import { useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import { resolveCloudPublicConfig } from "./publicConfig";

const SECURE_STORE_TOKEN_KEY = "anywork_connect_session_token";

export interface MobileCloudAuthUser {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly image: string | null;
  readonly primaryEmailAddress: { readonly emailAddress: string };
}

export interface MobileCloudAuthProviders {
  readonly emailPassword: boolean;
  readonly google: boolean;
}

export interface MobileCloudAuthSnapshot {
  readonly status: "loading" | "ready" | "error";
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly userId: string | null;
  readonly user: MobileCloudAuthUser | null;
  readonly providers: MobileCloudAuthProviders;
}

export interface MobileCloudAuthActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface MobileCloudAuthSource extends CloudAccountSource {
  readonly getToken: () => Promise<string | null>;
}

type AccountEmission = {
  readonly user: { readonly id: string } | null | undefined;
  readonly confirmedSignedOut?: boolean;
};

function resolveAppScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  if (typeof scheme === "string" && scheme.trim().length > 0) return scheme.trim();
  if (Array.isArray(scheme) && typeof scheme[0] === "string" && scheme[0].trim().length > 0) {
    return scheme[0].trim();
  }
  return "anywork";
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triplet = (a << 16) | (b << 8) | c;
    result += alphabet[(triplet >> 18) & 63]!;
    result += alphabet[(triplet >> 12) & 63]!;
    if (i + 1 < bytes.length) result += alphabet[(triplet >> 6) & 63]!;
    if (i + 2 < bytes.length) result += alphabet[triplet & 63]!;
  }
  return result;
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload !== "object" || payload === null) return fallback;
  const record = payload as Record<string, unknown>;
  for (const key of ["message", "error_description", "error"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return fallback;
}

function parseSessionPayload(payload: unknown): {
  readonly user: MobileCloudAuthUser;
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
  const email = typeof record.user.email === "string" ? record.user.email : "";
  const token =
    typeof record.session?.token === "string" && record.session.token.length > 0
      ? record.session.token
      : typeof record.token === "string" && record.token.length > 0
        ? record.token
        : null;
  return {
    user: {
      id: record.user.id,
      email,
      name: typeof record.user.name === "string" ? record.user.name : null,
      image: typeof record.user.image === "string" ? record.user.image : null,
      primaryEmailAddress: { emailAddress: email },
    },
    token,
  };
}

let cachedToken: string | null = null;
let tokenHydrated = false;
let bootstrapped = false;
let snapshot: MobileCloudAuthSnapshot = {
  status: "ready",
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  user: null,
  providers: { emailPassword: true, google: false },
};
let lastEmission: AccountEmission = { user: undefined };

const stateListeners = new Set<() => void>();
const accountListeners = new Set<(resources: AccountEmission) => void>();

function updateSnapshot(next: MobileCloudAuthSnapshot): void {
  snapshot = next;
  for (const listener of stateListeners) listener();
}

function emitAccount(next: AccountEmission): void {
  lastEmission = next;
  for (const listener of accountListeners) listener(next);
}

async function readToken(): Promise<string | null> {
  if (tokenHydrated) return cachedToken;
  try {
    const raw = await SecureStore.getItemAsync(SECURE_STORE_TOKEN_KEY);
    cachedToken = raw?.trim() || null;
  } catch {
    cachedToken = null;
  }
  tokenHydrated = true;
  return cachedToken;
}

async function saveToken(nextToken: string | null): Promise<void> {
  const normalized = nextToken?.trim() || null;
  cachedToken = normalized;
  tokenHydrated = true;
  try {
    if (normalized) {
      await SecureStore.setItemAsync(SECURE_STORE_TOKEN_KEY, normalized);
    } else {
      await SecureStore.deleteItemAsync(SECURE_STORE_TOKEN_KEY);
    }
  } catch {
    // Keep in-memory token active when keychain writes fail transiently.
  }
}

function resolveRelayBaseUrl(): string | null {
  const url = resolveCloudPublicConfig().relay.url;
  return url ? url.replace(/\/+$/u, "") : null;
}

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const relayBase = resolveRelayBaseUrl();
  if (!relayBase) throw new Error("AnyWork Connect relay URL is not configured.");
  const token = await readToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${token}`);
  }
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(`${relayBase}/api/auth${path}`, { ...init, headers });
  const issued = response.headers.get("set-auth-token")?.trim();
  if (issued) await saveToken(issued);
  return response;
}

export async function refreshMobileCloudSession(): Promise<void> {
  const relayBase = resolveRelayBaseUrl();
  if (!relayBase) {
    updateSnapshot({
      ...snapshot,
      status: "ready",
      isLoaded: true,
      isSignedIn: false,
      userId: null,
      user: null,
    });
    emitAccount({ user: null, confirmedSignedOut: true });
    return;
  }
  try {
    const response = await authFetch("/get-session", { method: "GET" });
    if (!response.ok) {
      if (response.status === 401) {
        await saveToken(null);
        updateSnapshot({
          ...snapshot,
          status: "ready",
          isLoaded: true,
          isSignedIn: false,
          userId: null,
          user: null,
        });
        emitAccount({ user: null, confirmedSignedOut: true });
        return;
      }
      updateSnapshot({ ...snapshot, status: "error", isLoaded: true });
      emitAccount({ user: null, confirmedSignedOut: false });
      return;
    }
    const payload: unknown = await response.json().catch(() => null);
    const parsed = parseSessionPayload(payload);
    if (parsed) {
      if (parsed.token) await saveToken(parsed.token);
      updateSnapshot({
        ...snapshot,
        status: "ready",
        isLoaded: true,
        isSignedIn: true,
        userId: parsed.user.id,
        user: parsed.user,
      });
      emitAccount({ user: { id: parsed.user.id } });
    } else {
      await saveToken(null);
      updateSnapshot({
        ...snapshot,
        status: "ready",
        isLoaded: true,
        isSignedIn: false,
        userId: null,
        user: null,
      });
      emitAccount({ user: null, confirmedSignedOut: true });
    }
  } catch {
    updateSnapshot({ ...snapshot, status: "error", isLoaded: true });
    emitAccount({ user: null, confirmedSignedOut: false });
  }
}

async function fetchAuthProviders(): Promise<void> {
  const relayBase = resolveRelayBaseUrl();
  if (!relayBase) return;
  try {
    const response = await fetch(`${relayBase}/.well-known/anywork-connect`, { method: "GET" });
    if (!response.ok) return;
    const payload = (await response.json().catch(() => null)) as {
      readonly providers?: { readonly emailPassword?: unknown; readonly google?: unknown };
    } | null;
    if (payload?.providers) {
      updateSnapshot({
        ...snapshot,
        providers: {
          emailPassword: payload.providers.emailPassword !== false,
          google: payload.providers.google === true,
        },
      });
    }
  } catch {
    // Keep default provider availability while offline.
  }
}

export function bootstrapMobileCloudAuth(): void {
  if (bootstrapped) return;
  bootstrapped = true;
  if (!resolveRelayBaseUrl()) return;
  updateSnapshot({ ...snapshot, status: "loading", isLoaded: false });
  void fetchAuthProviders();
  void refreshMobileCloudSession();
}

export async function signInWithEmail(input: {
  readonly email: string;
  readonly password: string;
}): Promise<MobileCloudAuthActionResult> {
  try {
    const response = await authFetch("/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email: input.email.trim(), password: input.password }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, m(msg("Invalid email or password."))),
      };
    }
    const parsed = parseSessionPayload(payload);
    if (parsed?.token) await saveToken(parsed.token);
    await refreshMobileCloudSession();
    return { ok: true };
  } catch {
    return { ok: false, error: m(msg("Could not reach AnyWork Connect.")) };
  }
}

export async function signUpWithEmail(input: {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}): Promise<MobileCloudAuthActionResult> {
  try {
    const response = await authFetch("/sign-up/email", {
      method: "POST",
      body: JSON.stringify({
        name: input.name.trim() || input.email.trim().split("@")[0] || "AnyWork User",
        email: input.email.trim(),
        password: input.password,
      }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        error: extractErrorMessage(payload, m(msg("Could not create account."))),
      };
    }
    const parsed = parseSessionPayload(payload);
    if (parsed?.token) await saveToken(parsed.token);
    await refreshMobileCloudSession();
    return { ok: true };
  } catch {
    return { ok: false, error: m(msg("Could not reach AnyWork Connect.")) };
  }
}

export async function signInWithGoogle(): Promise<MobileCloudAuthActionResult> {
  const relayBase = resolveRelayBaseUrl();
  if (!relayBase) return { ok: false, error: m(msg("AnyWork Connect is not configured.")) };
  try {
    const scheme = resolveAppScheme();
    const state = bytesToBase64Url(Crypto.getRandomBytes(24));
    const returnRedirect = `${scheme}://app/auth/callback`;
    const callbackURL = `${relayBase}/api/auth/desktop-complete?scheme=${encodeURIComponent(scheme)}&state=${encodeURIComponent(state)}`;
    const response = await authFetch("/sign-in/social", {
      method: "POST",
      body: JSON.stringify({
        provider: "google",
        callbackURL,
        disableRedirect: true,
      }),
    });
    const payload = (await response.json().catch(() => null)) as { readonly url?: unknown } | null;
    if (!response.ok || typeof payload?.url !== "string" || payload.url.length === 0) {
      return {
        ok: false,
        error: extractErrorMessage(payload, m(msg("Google sign-in is unavailable."))),
      };
    }
    const result = await WebBrowser.openAuthSessionAsync(payload.url, returnRedirect);
    if (result.type !== "success" || !result.url) {
      return { ok: false, error: m(msg("Google sign-in was cancelled.")) };
    }
    const parsedUrl = new URL(result.url);
    const code = parsedUrl.searchParams.get("code")?.trim() ?? "";
    const returnedState = parsedUrl.searchParams.get("state")?.trim() ?? "";
    if (!code || returnedState !== state) {
      return { ok: false, error: m(msg("Invalid Google sign-in callback.")) };
    }
    const exchangeResponse = await fetch(`${relayBase}/api/auth/desktop-exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, state }),
    });
    const exchangePayload = (await exchangeResponse.json().catch(() => null)) as {
      readonly token?: unknown;
    } | null;
    if (
      !exchangeResponse.ok ||
      typeof exchangePayload?.token !== "string" ||
      exchangePayload.token.length === 0
    ) {
      return {
        ok: false,
        error: extractErrorMessage(exchangePayload, m(msg("Could not complete Google sign-in."))),
      };
    }
    await saveToken(exchangePayload.token);
    await refreshMobileCloudSession();
    return { ok: true };
  } catch {
    return { ok: false, error: m(msg("Could not complete Google sign-in.")) };
  }
}

export async function signOutMobileCloud(): Promise<void> {
  try {
    if (resolveRelayBaseUrl()) {
      await authFetch("/sign-out", { method: "POST", body: JSON.stringify({}) });
    }
  } catch {
    // Always clear local token even if sign-out request fails while offline.
  }
  await saveToken(null);
  updateSnapshot({
    ...snapshot,
    status: "ready",
    isLoaded: true,
    isSignedIn: false,
    userId: null,
    user: null,
  });
  emitAccount({ user: null, confirmedSignedOut: true });
}

export const mobileCloudAuthSource: MobileCloudAuthSource = {
  addListener(listener) {
    accountListeners.add(listener);
    listener(lastEmission);
    return () => {
      accountListeners.delete(listener);
    };
  },
  getToken: readToken,
};

function subscribe(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function getSnapshot(): MobileCloudAuthSnapshot {
  return snapshot;
}

export function useCloudAuth() {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...current,
    getToken: (_options?: unknown) => readToken(),
    refreshSession: refreshMobileCloudSession,
    signInWithEmail,
    signUpWithEmail,
    signInWithGoogle,
    signOut: signOutMobileCloud,
  };
}

export function useAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }) {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    isLoaded: current.isLoaded,
    isSignedIn: current.isSignedIn,
    userId: current.userId,
    getToken: (_options?: unknown) => readToken(),
    signOut: signOutMobileCloud,
  };
}

export function useUser() {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    isLoaded: current.isLoaded,
    isSignedIn: current.isSignedIn,
    user: current.user,
  };
}
