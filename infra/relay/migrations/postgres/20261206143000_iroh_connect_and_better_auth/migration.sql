-- Iroh 1.0 Connect fields on environment links
ALTER TABLE "relay_environment_links"
  ADD COLUMN IF NOT EXISTS "endpoint_key" varchar(64),
  ADD COLUMN IF NOT EXISTS "iroh_endpoint_id" varchar(128),
  ADD COLUMN IF NOT EXISTS "preferred_relay_url" text,
  ADD COLUMN IF NOT EXISTS "direct_addrs_json" jsonb,
  ADD COLUMN IF NOT EXISTS "lan_hints_json" jsonb,
  ADD COLUMN IF NOT EXISTS "gateway_webhooks_enabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "gateway_guest_links_enabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "gateway_hosted_web_enabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "last_heartbeat_at" varchar(64);

CREATE UNIQUE INDEX IF NOT EXISTS "idx_relay_environment_links_endpoint_key"
  ON "relay_environment_links" ("endpoint_key");

CREATE INDEX IF NOT EXISTS "idx_relay_environment_links_iroh_endpoint"
  ON "relay_environment_links" ("iroh_endpoint_id", "revoked_at");

-- Authorized owner client peer keys (for host ALPN anywork/http-device/1 allowlists)
CREATE TABLE IF NOT EXISTS "relay_client_peers" (
  "user_id" varchar(191) NOT NULL,
  "device_id" varchar(191) NOT NULL,
  "iroh_endpoint_id" varchar(128) NOT NULL,
  "dpop_thumbprint" varchar(128),
  "label" text NOT NULL,
  "platform" varchar(16) NOT NULL,
  "last_seen_at" varchar(64) NOT NULL,
  "revoked_at" varchar(64),
  "created_at" varchar(64) NOT NULL,
  "updated_at" varchar(64) NOT NULL,
  PRIMARY KEY ("user_id", "device_id")
);

CREATE INDEX IF NOT EXISTS "idx_relay_client_peers_endpoint"
  ON "relay_client_peers" ("iroh_endpoint_id", "revoked_at");

-- Postgres-backed offline webhook inbox (replaces Cloudflare Durable Object HookInboxObject)
CREATE TABLE IF NOT EXISTS "relay_held_webhooks" (
  "delivery_id" varchar(64) PRIMARY KEY,
  "endpoint_key" varchar(64) NOT NULL,
  "hook_id" varchar(191) NOT NULL,
  "method" varchar(16) NOT NULL,
  "path_with_token" text NOT NULL,
  "headers_json" jsonb NOT NULL,
  "body_base64" text NOT NULL,
  "body_bytes" integer NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "next_attempt_at" varchar(64) NOT NULL,
  "locked_until" varchar(64),
  "expires_at" varchar(64) NOT NULL,
  "created_at" varchar(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_relay_held_webhooks_endpoint_order"
  ON "relay_held_webhooks" ("endpoint_key", "hook_id", "created_at");

CREATE INDEX IF NOT EXISTS "idx_relay_held_webhooks_due"
  ON "relay_held_webhooks" ("next_attempt_at");

CREATE INDEX IF NOT EXISTS "idx_relay_held_webhooks_expires"
  ON "relay_held_webhooks" ("expires_at");

-- Active Edge HTTP Gateway Iroh public keys (supports zero-downtime key rotation)
CREATE TABLE IF NOT EXISTS "relay_gateway_keys" (
  "iroh_endpoint_id" varchar(128) PRIMARY KEY,
  "region" varchar(64) NOT NULL DEFAULT 'ap-southeast-1',
  "active" boolean NOT NULL DEFAULT true,
  "expires_at" varchar(64),
  "created_at" varchar(64) NOT NULL,
  "updated_at" varchar(64) NOT NULL
);

-- Better Auth core + JWT + RFC 8628 Device Authorization tables
CREATE TABLE IF NOT EXISTS "user" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL DEFAULT false,
  "image" text,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" text PRIMARY KEY,
  "expiresAt" timestamp NOT NULL,
  "token" text NOT NULL UNIQUE,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_better_auth_session_user_id" ON "session" ("userId");

CREATE TABLE IF NOT EXISTS "account" (
  "id" text PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamp,
  "refreshTokenExpiresAt" timestamp,
  "scope" text,
  "password" text,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_better_auth_account_user_id" ON "account" ("userId");

CREATE TABLE IF NOT EXISTS "verification" (
  "id" text PRIMARY KEY,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" timestamp NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "jwks" (
  "id" text PRIMARY KEY,
  "publicKey" text NOT NULL,
  "privateKey" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "expiresAt" timestamp
);

CREATE TABLE IF NOT EXISTS "deviceCode" (
  "id" text PRIMARY KEY,
  "deviceCode" text NOT NULL,
  "userCode" text NOT NULL,
  "userId" text REFERENCES "user"("id") ON DELETE CASCADE,
  "expiresAt" timestamp NOT NULL,
  "status" text NOT NULL,
  "lastPolledAt" timestamp,
  "pollingInterval" integer,
  "clientId" text,
  "scope" text
);
