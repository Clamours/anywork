// @effect-diagnostics nodeBuiltinImport:off -- scrypt, AES-256-GCM, and direct secret directory reads require Node crypto/fs APIs.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { MigrationError, ServerSettings, isSecretReference } from "@t3tools/contracts";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { SECRET_REDACTED, mapSettingsSecrets } from "../settingsSecrets.ts";

export const SECRETS_ARCHIVE_ENTRY_PATH = "secrets.enc";

const SCRYPT_N = 32_768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const AAD_DOMAIN = "anywork-migration-secrets-v1";

/** Strict prefix whitelist for portable user/provider/MCP/bot secrets in `userdata/secrets/*.bin`. */
const PORTABLE_SECRET_PREFIXES = [
  "provider-config-",
  "provider-env-",
  "provider-auth-",
  "source-control-",
  "usage-limit-source-",
  "text-generator-",
  "device-host-",
  "simlock-device-host-",
  "voice-cloud-",
  "mcp-hub-",
  "mcp-connector-oauth-",
  "mcp-connector-oauth-dcr-",
  "bot-notification-channel-",
  "github-token-",
] as const;

const PORTABLE_SECRET_EXACT_NAMES = new Set<string>([
  "bitbucket-access-token",
  "bitbucket-api-token",
]);

const PORTABLE_ISSUE_TRACKER_TOKEN_PATTERN = /^issue-tracker-.+-token$/;

/** Defense-in-depth denylist for machine/signing/cloud keys that must never leave the host. */
const FORBIDDEN_SECRET_PREFIXES = [
  "cloud-",
  "peer-link-",
  "dpop-proof-",
  "secret-request-",
  "iroh-",
] as const;

const FORBIDDEN_SECRET_EXACT_NAMES = new Set<string>([
  "server-signing-key",
  "asset-access-signing-key",
  "mcp-oauth-signing-key",
  "guest-share-signing-key",
  "environment-id",
  "anonymous-id",
  "usage-host-id",
]);

export function isPortableSecretName(name: string): boolean {
  if (name.length === 0 || /[/\\\0]/.test(name) || name.includes("..")) {
    return false;
  }
  if (FORBIDDEN_SECRET_EXACT_NAMES.has(name)) {
    return false;
  }
  if (FORBIDDEN_SECRET_PREFIXES.some((prefix) => name.startsWith(prefix))) {
    return false;
  }
  if (PORTABLE_SECRET_EXACT_NAMES.has(name)) {
    return true;
  }
  if (PORTABLE_ISSUE_TRACKER_TOKEN_PATTERN.test(name)) {
    return true;
  }
  return PORTABLE_SECRET_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export function isMcpConnectorSecretName(name: string): boolean {
  return (
    isPortableSecretName(name) &&
    (name.startsWith("mcp-hub-") ||
      name.startsWith("mcp-connector-oauth-") ||
      name.startsWith("mcp-connector-oauth-dcr-"))
  );
}

export function isBotChannelSecretName(name: string): boolean {
  return isPortableSecretName(name) && name.startsWith("bot-notification-channel-");
}

export function isSettingsSecretName(name: string): boolean {
  return (
    isPortableSecretName(name) && !isMcpConnectorSecretName(name) && !isBotChannelSecretName(name)
  );
}

export const MigrationSecretFileRecord = Schema.Struct({
  name: Schema.String,
  base64: Schema.String,
});
export type MigrationSecretFileRecord = typeof MigrationSecretFileRecord.Type;

export const MigrationScheduledTaskWebhookSecret = Schema.Struct({
  taskId: Schema.String,
  webhookToken: Schema.NullOr(Schema.String),
  webhookSecret: Schema.NullOr(Schema.String),
});
export type MigrationScheduledTaskWebhookSecret = typeof MigrationScheduledTaskWebhookSecret.Type;

export const MigrationSecretsBundle = Schema.Struct({
  version: Schema.Literal(1),
  secretFiles: Schema.Array(MigrationSecretFileRecord),
  scheduledTaskWebhooks: Schema.Array(MigrationScheduledTaskWebhookSecret),
});
export type MigrationSecretsBundle = typeof MigrationSecretsBundle.Type;

const EncryptedSecretsEnvelope = Schema.Struct({
  version: Schema.Literal(1),
  kdf: Schema.Literal("scrypt"),
  scrypt: Schema.Struct({
    N: Schema.Int,
    r: Schema.Int,
    p: Schema.Int,
    keyLen: Schema.Int,
  }),
  salt: Schema.String,
  cipher: Schema.Literal("aes-256-gcm"),
  iv: Schema.String,
  authTag: Schema.String,
  ciphertext: Schema.String,
});
type EncryptedSecretsEnvelope = typeof EncryptedSecretsEnvelope.Type;

export interface SecretsAadContext {
  readonly schemaVersion: number;
  readonly createdAt: string;
  readonly appVersion: string;
  readonly sourceEnvironmentId: string;
}

const decodeBundleJson = Schema.decodeUnknownOption(Schema.fromJsonString(MigrationSecretsBundle));
const encodeBundleJson = Schema.encodeSync(Schema.fromJsonString(MigrationSecretsBundle));
const decodeEnvelopeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(EncryptedSecretsEnvelope),
);
const encodeEnvelopeJson = Schema.encodeSync(Schema.fromJsonString(EncryptedSecretsEnvelope));

const decodeLenientRecord = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeServerSettingsOption = Schema.decodeUnknownOption(ServerSettings);
const encodeServerSettingsOption = Schema.encodeUnknownOption(ServerSettings);
const encodePrettyUnknown = Schema.encodeSync(fromJsonStringPretty(Schema.Unknown));

function buildAadBuffer(context: SecretsAadContext): Buffer {
  return Buffer.from(
    JSON.stringify([
      AAD_DOMAIN,
      context.schemaVersion,
      context.createdAt,
      context.appVersion,
      context.sourceEnvironmentId,
    ]),
    "utf8",
  );
}

async function deriveScryptKey(
  passphrase: string,
  salt: Buffer,
  params: { readonly N: number; readonly r: number; readonly p: number; readonly keyLen: number },
): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    NodeCrypto.scrypt(
      passphrase,
      salt,
      params.keyLen,
      { N: params.N, r: params.r, p: params.p, maxmem: SCRYPT_MAXMEM },
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

export const encryptMigrationSecretsBundle = Effect.fn("MigrationSecrets.encrypt")(
  function* (input: {
    readonly bundle: MigrationSecretsBundle;
    readonly passphrase: string;
    readonly aadContext: SecretsAadContext;
  }) {
    if (input.passphrase.length === 0) {
      return yield* new MigrationError({
        code: "passphrase_required",
        detail: "A passphrase is required when exporting credentials.",
      });
    }
    const filteredFiles = input.bundle.secretFiles.filter((file) =>
      isPortableSecretName(file.name),
    );
    const sanitizedBundle: MigrationSecretsBundle = {
      version: 1,
      secretFiles: filteredFiles,
      scheduledTaskWebhooks: input.bundle.scheduledTaskWebhooks,
    };
    const plaintext = Buffer.from(encodeBundleJson(sanitizedBundle), "utf8");
    const salt = NodeCrypto.randomBytes(32);
    const iv = NodeCrypto.randomBytes(12);
    const aad = buildAadBuffer(input.aadContext);

    const encryptedBytes = yield* Effect.tryPromise({
      try: async () => {
        const key = await deriveScryptKey(input.passphrase, salt, {
          N: SCRYPT_N,
          r: SCRYPT_R,
          p: SCRYPT_P,
          keyLen: SCRYPT_KEY_LEN,
        });
        const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const authTag = cipher.getAuthTag();
        const envelope: EncryptedSecretsEnvelope = {
          version: 1,
          kdf: "scrypt",
          scrypt: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, keyLen: SCRYPT_KEY_LEN },
          salt: salt.toString("base64"),
          cipher: "aes-256-gcm",
          iv: iv.toString("base64"),
          authTag: authTag.toString("base64"),
          ciphertext: ciphertext.toString("base64"),
        };
        return Buffer.from(`${encodeEnvelopeJson(envelope)}\n`, "utf8");
      },
      catch: (cause) =>
        new MigrationError({
          code: "internal_error",
          detail: `Failed to encrypt credentials bundle: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });
    return new Uint8Array(encryptedBytes);
  },
);

export const decryptMigrationSecretsBundle = Effect.fn("MigrationSecrets.decrypt")(
  function* (input: {
    readonly encryptedBytes: Uint8Array;
    readonly passphrase: string;
    readonly aadContext: SecretsAadContext;
  }) {
    if (input.passphrase.length === 0) {
      return yield* new MigrationError({
        code: "passphrase_required",
        detail: "Enter the archive passphrase to decrypt credentials.",
      });
    }
    const envelopeOpt = decodeEnvelopeJson(Buffer.from(input.encryptedBytes).toString("utf8"));
    if (Option.isNone(envelopeOpt)) {
      return yield* new MigrationError({
        code: "invalid_archive",
        detail: "Encrypted credentials payload (secrets.enc) is malformed.",
      });
    }
    const envelope = envelopeOpt.value;
    if (
      envelope.scrypt.N < 16_384 ||
      envelope.scrypt.N > 262_144 ||
      envelope.scrypt.r < 1 ||
      envelope.scrypt.r > 16 ||
      envelope.scrypt.p < 1 ||
      envelope.scrypt.p > 8 ||
      envelope.scrypt.keyLen !== 32
    ) {
      return yield* new MigrationError({
        code: "invalid_archive",
        detail: "Unsupported key derivation parameters in secrets.enc.",
      });
    }
    const salt = Buffer.from(envelope.salt, "base64");
    const iv = Buffer.from(envelope.iv, "base64");
    const authTag = Buffer.from(envelope.authTag, "base64");
    const ciphertext = Buffer.from(envelope.ciphertext, "base64");
    if (salt.byteLength < 16 || iv.byteLength !== 12 || authTag.byteLength !== 16) {
      return yield* new MigrationError({
        code: "invalid_archive",
        detail: "Invalid cryptographic parameters in secrets.enc.",
      });
    }

    const aad = buildAadBuffer(input.aadContext);
    const plaintext = yield* Effect.tryPromise({
      try: async () => {
        const key = await deriveScryptKey(input.passphrase, salt, envelope.scrypt);
        const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(authTag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      },
      catch: () =>
        new MigrationError({
          code: "invalid_passphrase",
          detail: "Incorrect passphrase or tampered credentials bundle.",
        }),
    });

    const bundleOpt = decodeBundleJson(plaintext);
    if (Option.isNone(bundleOpt)) {
      return yield* new MigrationError({
        code: "invalid_archive",
        detail: "Decrypted credentials payload is malformed.",
      });
    }
    // Enforce the whitelist again on import so tampered archives cannot inject machine keys.
    const secretFiles = bundleOpt.value.secretFiles.filter((file) =>
      isPortableSecretName(file.name),
    );
    return {
      version: 1,
      secretFiles,
      scheduledTaskWebhooks: bundleOpt.value.scheduledTaskWebhooks,
    } satisfies MigrationSecretsBundle;
  },
);

/** Reads only top-level whitelisted `*.bin` files from `secretsDir`, ignoring subdirectories and symlinks. */
export const collectPortableSecretFiles = Effect.fn("MigrationSecrets.collectPortableSecretFiles")(
  function* (secretsDir: string) {
    return yield* Effect.tryPromise({
      try: async () => {
        let entries: ReadonlyArray<string>;
        try {
          entries = await NodeFSP.readdir(secretsDir);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
            return [] as ReadonlyArray<MigrationSecretFileRecord>;
          }
          throw cause;
        }
        const collected: MigrationSecretFileRecord[] = [];
        for (const entryName of [...entries].toSorted((a, b) => a.localeCompare(b))) {
          if (!entryName.endsWith(".bin")) continue;
          const secretName = entryName.slice(0, -".bin".length);
          if (!isPortableSecretName(secretName)) continue;
          const fullPath = NodePath.join(secretsDir, entryName);
          const stat = await NodeFSP.lstat(fullPath).catch(() => null);
          if (stat === null || stat.isSymbolicLink() || !stat.isFile()) continue;
          const bytes = await NodeFSP.readFile(fullPath);
          if (bytes.byteLength === 0) continue;
          collected.push({
            name: secretName,
            base64: bytes.toString("base64"),
          });
        }
        return collected;
      },
      catch: (cause) =>
        new MigrationError({
          code: "internal_error",
          detail: `Failed to read portable secrets: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });
  },
);

/** Estimates byte size and count of whitelisted portable secrets without reading secret contents. */
export const estimatePortableSecretFiles = Effect.fn(
  "MigrationSecrets.estimatePortableSecretFiles",
)(function* (secretsDir: string) {
  return yield* Effect.tryPromise({
    try: async () => {
      let entries: ReadonlyArray<string>;
      try {
        entries = await NodeFSP.readdir(secretsDir);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
          return { bytes: 0, itemCount: 0 };
        }
        throw cause;
      }
      let bytes = 0;
      let itemCount = 0;
      for (const entryName of entries) {
        if (!entryName.endsWith(".bin")) continue;
        const secretName = entryName.slice(0, -".bin".length);
        if (!isPortableSecretName(secretName)) continue;
        const stat = await NodeFSP.lstat(NodePath.join(secretsDir, entryName)).catch(() => null);
        if (stat === null || stat.isSymbolicLink() || !stat.isFile() || stat.size === 0) continue;
        bytes += stat.size;
        itemCount += 1;
      }
      return { bytes, itemCount };
    },
    catch: (cause) =>
      new MigrationError({
        code: "internal_error",
        detail: `Failed to estimate portable secrets: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  }).pipe(Effect.orElseSucceed(() => ({ bytes: 0, itemCount: 0 })));
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const SECRET_MAP_PARENT_KEYS = new Set<string>(["cloudSpeechCredentials"]);

function clearLeafSecretStrings(value: unknown): unknown {
  if (typeof value === "string") return "";
  if (Array.isArray(value)) return value.map((item) => clearLeafSecretStrings(item));
  if (!isPlainRecord(value) || isSecretReference(value)) return value;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    next[key] = clearLeafSecretStrings(entry);
  }
  return next;
}

/**
 * Recursively clears `SECRET_REDACTED` sentinels and `valueRedacted` flags from a raw settings JSON tree.
 * External `SecretReference` objects (e.g. 1Password references) are preserved because they carry no literal secret.
 */
function stripRedactedPlaceholdersDeep(value: unknown): unknown {
  if (typeof value === "string") {
    return value === SECRET_REDACTED ? "" : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripRedactedPlaceholdersDeep(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  if (isSecretReference(value)) {
    return value;
  }
  const next: Record<string, unknown> = {};
  const isSensitiveEnvEntry =
    typeof value.name === "string" &&
    (value.valueRedacted === true || value.sensitive === true) &&
    ("value" in value || "valueRedacted" in value);

  const isSensitiveKey = (key: string): boolean =>
    !key.startsWith("$") &&
    /(?:apiKey|accessToken|refreshToken|bearerToken|clientSecret|webhookSecret|managementKey|secret|password|privateKey)$/i.test(
      key,
    );

  for (const [key, entry] of Object.entries(value)) {
    if (key === "valueRedacted") {
      continue;
    }
    if (SECRET_MAP_PARENT_KEYS.has(key) && isPlainRecord(entry)) {
      next[key] = clearLeafSecretStrings(entry);
      continue;
    }
    if (isSensitiveEnvEntry && key === "value" && !isSecretReference(entry)) {
      next[key] = "";
      continue;
    }
    if (typeof entry === "string" && isSensitiveKey(key)) {
      next[key] = "";
      continue;
    }
    next[key] = stripRedactedPlaceholdersDeep(entry);
  }
  return next;
}

/**
 * Sanitizes raw `settings.json` for export: clears redacted/inline secrets when `!includeCredentials`,
 * or extracts stray inline secrets into `inlineSecretsOut` when `includeCredentials` is true.
 */
export function sanitizeSettingsJsonForExport(input: {
  readonly rawSettingsJson: string;
  readonly includeCredentials: boolean;
  readonly inlineSecretsOut?: Map<string, Uint8Array>;
}): string {
  const parsedOpt = decodeLenientRecord(input.rawSettingsJson);
  if (Option.isNone(parsedOpt)) {
    return input.rawSettingsJson;
  }
  const rawRecord = parsedOpt.value;
  // ServerSettings supplies decoding defaults directly on encoded JSON; do not spread decoded defaults.
  const fullDecodedOpt = decodeServerSettingsOption(rawRecord);

  if (Option.isNone(fullDecodedOpt)) {
    if (input.includeCredentials) {
      return `${encodePrettyUnknown(rawRecord)}\n`;
    }
    return `${encodePrettyUnknown(stripRedactedPlaceholdersDeep(rawRecord))}\n`;
  }

  const sanitizedFull = mapSettingsSecrets(fullDecodedOpt.value, (secret) => {
    if (!secret.sensitive) {
      return { value: secret.value, redacted: false };
    }
    if (!input.includeCredentials) {
      return { value: "", redacted: false };
    }
    if (!secret.redacted && secret.value.length > 0 && isPortableSecretName(secret.secretName)) {
      input.inlineSecretsOut?.set(secret.secretName, new TextEncoder().encode(secret.value));
      return { value: "", redacted: true };
    }
    return { value: secret.value, redacted: secret.redacted };
  });

  const encodedFullOpt = encodeServerSettingsOption(sanitizedFull);
  if (Option.isNone(encodedFullOpt) || !isPlainRecord(encodedFullOpt.value)) {
    return input.includeCredentials
      ? `${encodePrettyUnknown(rawRecord)}\n`
      : `${encodePrettyUnknown(stripRedactedPlaceholdersDeep(rawRecord))}\n`;
  }

  const encodedRecord: Readonly<Record<string, unknown>> = encodedFullOpt.value;
  // Keep only keys that existed in the user's sparse `settings.json` so export stays minimal and faithful.
  const preservedSparse: Record<string, unknown> = {};
  for (const key of Object.keys(rawRecord)) {
    if (Object.hasOwn(encodedRecord, key)) {
      preservedSparse[key] = encodedRecord[key];
    } else {
      preservedSparse[key] = rawRecord[key];
    }
  }
  const finalTree = input.includeCredentials
    ? preservedSparse
    : stripRedactedPlaceholdersDeep(preservedSparse);
  return `${encodePrettyUnknown(finalTree)}\n`;
}

/**
 * Strips sensitive literal/redacted secret bindings from `connectors.json` when exporting or merging
 * without credentials (keeps external SecretReference bindings intact).
 */
export function stripConnectorLiteralSecretsFromJson(rawConnectorsJson: string): string {
  const parsedOpt = decodeLenientRecord(rawConnectorsJson);
  if (Option.isNone(parsedOpt)) return rawConnectorsJson;
  const doc = parsedOpt.value;
  if (!Array.isArray(doc.connectors)) return rawConnectorsJson;
  const connectors = doc.connectors.map((connector) => {
    if (!isPlainRecord(connector) || !isPlainRecord(connector.transport)) return connector;
    const transport = { ...connector.transport };
    if (transport.kind === "http") {
      if (isPlainRecord(transport.bearer) && transport.bearer.kind === "literal") {
        delete transport.bearer;
      }
      if (isPlainRecord(transport.secretHeaders)) {
        const keptHeaders: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(transport.secretHeaders)) {
          if (isPlainRecord(v) && v.kind === "reference") {
            keptHeaders[k] = v;
          }
        }
        transport.secretHeaders = keptHeaders;
      }
    } else if (transport.kind === "stdio") {
      if (isPlainRecord(transport.secretEnv)) {
        const keptEnv: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(transport.secretEnv)) {
          if (isPlainRecord(v) && v.kind === "reference") {
            keptEnv[k] = v;
          }
        }
        transport.secretEnv = keptEnv;
      }
    }
    return { ...connector, transport };
  });
  return `${encodePrettyUnknown({ ...doc, connectors })}\n`;
}

/** Writes portable secrets into `secretsDir` atomically with `0o600` permissions. */
export const writePortableSecretFiles = Effect.fn("MigrationSecrets.writePortableSecretFiles")(
  function* (input: {
    readonly secretsDir: string;
    readonly files: ReadonlyArray<MigrationSecretFileRecord>;
    readonly overwriteExisting: boolean;
    readonly filter?: (secretName: string) => boolean;
  }) {
    return yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(input.secretsDir, { recursive: true, mode: 0o700 });
        await NodeFSP.chmod(input.secretsDir, 0o700).catch(() => undefined);
        let written = 0;
        let skipped = 0;
        for (const file of input.files) {
          if (!isPortableSecretName(file.name)) {
            skipped += 1;
            continue;
          }
          if (input.filter !== undefined && !input.filter(file.name)) continue;
          const targetPath = NodePath.join(input.secretsDir, `${file.name}.bin`);
          if (!input.overwriteExisting) {
            const exists = await NodeFSP.lstat(targetPath)
              .then(() => true)
              .catch(() => false);
            if (exists) {
              skipped += 1;
              continue;
            }
          }
          const bytes = Buffer.from(file.base64, "base64");
          if (bytes.byteLength === 0) continue;
          const tempPath = `${targetPath}.${NodeCrypto.randomUUID().slice(0, 8)}.tmp`;
          try {
            await NodeFSP.writeFile(tempPath, bytes, { mode: 0o600 });
            await NodeFSP.chmod(tempPath, 0o600).catch(() => undefined);
            await NodeFSP.rename(tempPath, targetPath);
            await NodeFSP.chmod(targetPath, 0o600).catch(() => undefined);
            written += 1;
          } catch (cause) {
            await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
            throw cause;
          }
        }
        return { written, skipped };
      },
      catch: (cause) =>
        new MigrationError({
          code: "internal_error",
          detail: `Failed to restore credentials: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });
  },
);
