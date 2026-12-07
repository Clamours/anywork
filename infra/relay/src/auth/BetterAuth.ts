import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import { toNodeHandler } from "better-auth/node";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { Pool } from "pg";

export class CloudBearerVerificationError extends Schema.TaggedError<CloudBearerVerificationError>()(
  "CloudBearerVerificationError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Cloud bearer verification failed: ${this.reason}`;
  }
}

export interface VerifiedCloudBearer {
  readonly sub: string;
  readonly mode:
    | "better_auth_session"
    | "better_auth_jwt"
    | "clerk_session_bearer"
    | "clerk_oauth_bearer";
  readonly email?: string | null;
}

/** Provider-agnostic bearer verifier wired into `RelayClientAuth`. */
export class CloudBearerVerifier extends Context.Service<
  CloudBearerVerifier,
  {
    readonly verify: (
      token: string,
    ) => Effect.Effect<VerifiedCloudBearer, CloudBearerVerificationError>;
  }
>()("t3code-relay/auth/BetterAuth/CloudBearerVerifier") {}

export interface BetterAuthServerOptions {
  readonly pool: Pool;
  readonly baseUrl: string;
  readonly secret: string;
  readonly trustedOrigins: ReadonlyArray<string>;
  readonly google?: {
    readonly clientId: string;
    readonly clientSecret: string;
  };
  readonly deviceVerificationUri?: string;
}

export function createAnyWorkBetterAuth(options: BetterAuthServerOptions) {
  const normalizedBaseUrl = options.baseUrl.trim().replace(/\/+$/u, "");
  return betterAuth({
    appName: "AnyWork Connect",
    database: options.pool,
    baseURL: normalizedBaseUrl,
    basePath: "/api/auth",
    secret: options.secret,
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
    },
    ...(options.google
      ? {
          socialProviders: {
            google: {
              clientId: options.google.clientId,
              clientSecret: options.google.clientSecret,
            },
          },
        }
      : {}),
    trustedOrigins: [...options.trustedOrigins],
    plugins: [
      bearer(),
      jwt({
        jwt: {
          issuer: normalizedBaseUrl,
          audience: normalizedBaseUrl,
          expirationTime: "15m",
        },
      }),
      deviceAuthorization({
        verificationUri: options.deviceVerificationUri ?? "https://app.anywork.im/connect",
        expiresIn: "15m",
        interval: "5s",
      }),
      expo(),
    ],
  });
}

export type AnyWorkBetterAuth = ReturnType<typeof createAnyWorkBetterAuth>;

export function createBetterAuthNodeHandler(auth: AnyWorkBetterAuth) {
  return toNodeHandler(auth);
}

/**
 * Verifies an incoming Better Auth Bearer token (either an opaque session token from
 * `bearer()` / Expo / Device Authorization, or an EdDSA JWT issued by `jwt()`).
 */
export function makeBetterAuthBearerVerifierLayer(auth: AnyWorkBetterAuth) {
  return Layer.succeed(
    CloudBearerVerifier,
    CloudBearerVerifier.of({
      verify: Effect.fn("relay.auth.better_auth.verify")(function* (token: string) {
        const trimmed = token.trim();
        if (trimmed.length === 0) {
          return yield* new CloudBearerVerificationError({ reason: "empty_token" });
        }

        // First try Better Auth session resolution (handles bearer session tokens,
        // Expo tokens, and RFC 8628 device authorization access tokens).
        const session = yield* Effect.tryPromise({
          try: () =>
            auth.api.getSession({
              headers: new Headers({
                authorization: `Bearer ${trimmed}`,
              }),
            }),
          catch: (cause) =>
            new CloudBearerVerificationError({ reason: "session_lookup_failed", cause }),
        }).pipe(Effect.option);

        if (session._tag === "Some" && session.value?.user?.id) {
          return {
            sub: session.value.user.id,
            mode: "better_auth_session" as const,
            email: session.value.user.email ?? null,
          };
        }

        // If the token looks like a 3-segment JWT, verify it against Better Auth's jwt() plugin.
        if (trimmed.split(".").length === 3) {
          const verifiedJwt = yield* Effect.tryPromise({
            try: async () => {
              const api = auth.api as unknown as {
                verifyJWT?: (input: { body: { token: string } }) => Promise<{
                  payload?: { sub?: unknown; email?: unknown } | null;
                }>;
              };
              if (typeof api.verifyJWT !== "function") {
                return null;
              }
              return await api.verifyJWT({ body: { token: trimmed } });
            },
            catch: (cause) =>
              new CloudBearerVerificationError({ reason: "jwt_verify_failed", cause }),
          }).pipe(Effect.option);

          const sub = verifiedJwt._tag === "Some" ? verifiedJwt.value?.payload?.sub : undefined;
          const email = verifiedJwt._tag === "Some" ? verifiedJwt.value?.payload?.email : undefined;
          if (typeof sub === "string" && sub.length > 0) {
            return {
              sub,
              mode: "better_auth_jwt" as const,
              email: typeof email === "string" ? email : null,
            };
          }
        }

        return yield* new CloudBearerVerificationError({ reason: "invalid_token" });
      }),
    }),
  );
}
