import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Schema from "effect/Schema";

export class CloudPublicConfigMissingError extends Schema.TaggedError<CloudPublicConfigMissingError>()(
  "CloudPublicConfigMissingError",
  {
    key: Schema.Literals(["ANYWORK_RELAY_URL", "ANYWORK_CLERK_JWT_TEMPLATE"]),
  },
) {
  override get message(): string {
    return `${this.key} is not configured.`;
  }
}

export interface CloudPublicConfig {
  /** Retained optional legacy field; unused under Better Auth. */
  readonly clerkPublishableKey: string | null;
  /** Retained optional legacy field; unused under Better Auth. */
  readonly clerkJwtTemplate: string | null;
  readonly relayUrl: string | null;
  readonly authBaseUrl: string | null;
  readonly relayTracing: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

export function trimNonEmpty(value: string | undefined): string | null {
  return value?.trim() || null;
}

function normalizeSecureUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function resolveCloudPublicConfig(): CloudPublicConfig {
  const relayUrl = normalizeSecureRelayUrl(
    (import.meta.env.VITE_ANYWORK_RELAY_URL as string | undefined) ?? "",
  );
  const authBaseOverride = normalizeSecureRelayUrl(
    (import.meta.env.VITE_ANYWORK_AUTH_URL as string | undefined) ?? "",
  );
  return {
    clerkPublishableKey: trimNonEmpty(
      import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined,
    ),
    clerkJwtTemplate: trimNonEmpty(import.meta.env.VITE_CLERK_JWT_TEMPLATE as string | undefined),
    relayUrl,
    authBaseUrl: authBaseOverride
      ? `${authBaseOverride.replace(/\/+$/u, "")}/api/auth`
      : relayUrl
        ? `${relayUrl.replace(/\/+$/u, "")}/api/auth`
        : null,
    relayTracing: {
      tracesUrl: normalizeSecureUrl(
        (import.meta.env.VITE_RELAY_OTLP_TRACES_URL as string | undefined) ?? "",
      ),
      tracesDataset: trimNonEmpty(
        import.meta.env.VITE_RELAY_OTLP_TRACES_DATASET as string | undefined,
      ),
      tracesToken: trimNonEmpty(import.meta.env.VITE_RELAY_OTLP_TRACES_TOKEN as string | undefined),
    },
  };
}

let desktopRelayTelemetry: boolean | null = null;

/** Whether relay spans may be exported now; the desktop host may not know yet at startup. */
export function relayTelemetryEnabled(): boolean | null {
  if (typeof window === "undefined" || !window.desktopBridge) return true;
  desktopRelayTelemetry ??= window.desktopBridge.getRelayTelemetryEnabled();
  return desktopRelayTelemetry;
}

export function resolveRelayTracingConfig() {
  // The relay exporter is created during module initialization, so this must be synchronous.
  if (relayTelemetryEnabled() === false) {
    return null;
  }
  const { relayTracing } = resolveCloudPublicConfig();
  return relayTracing.tracesUrl && relayTracing.tracesDataset && relayTracing.tracesToken
    ? {
        tracesUrl: relayTracing.tracesUrl,
        tracesDataset: relayTracing.tracesDataset,
        tracesToken: relayTracing.tracesToken,
      }
    : null;
}

export function hasCloudPublicConfig(): boolean {
  return resolveCloudPublicConfig().relayUrl !== null;
}

/** Retained helper shape for callers requesting a session bearer token. */
export function resolveRelayClerkTokenOptions(): Record<string, never> {
  return {};
}
