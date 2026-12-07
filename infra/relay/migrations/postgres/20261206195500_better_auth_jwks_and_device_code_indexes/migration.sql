-- Better Auth 1.7.29 jwt() and deviceAuthorization() schema alignment
ALTER TABLE "jwks"
  ADD COLUMN IF NOT EXISTS "alg" text,
  ADD COLUMN IF NOT EXISTS "crv" text;

CREATE UNIQUE INDEX IF NOT EXISTS "deviceCode_deviceCode_uidx"
  ON "deviceCode" ("deviceCode");

CREATE UNIQUE INDEX IF NOT EXISTS "deviceCode_userCode_uidx"
  ON "deviceCode" ("userCode");
