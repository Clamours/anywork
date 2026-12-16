// @effect-diagnostics nodeBuiltinImport:off -- Secret bundle tests create isolated secret directories on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { SECRET_REDACTED } from "../settingsSecrets.ts";

import {
  collectPortableSecretFiles,
  decryptMigrationSecretsBundle,
  encryptMigrationSecretsBundle,
  isPortableSecretName,
  sanitizeSettingsJsonForExport,
  stripConnectorLiteralSecretsFromJson,
  writePortableSecretFiles,
} from "./MigrationSecrets.ts";

describe("MigrationSecrets", () => {
  it("exports strictly whitelisted portable secrets and blocks machine, signing, cloud, and iroh keys", () => {
    const allowed = [
      "provider-config-claude-apiKey",
      "provider-env-codex-OPENAI_API_KEY",
      "provider-auth-cursor",
      "source-control-github-personal",
      "usage-limit-source-1",
      "text-generator-openai",
      "device-host-lab",
      "simlock-device-host-1",
      "voice-cloud-openai",
      "mcp-hub-linear",
      "mcp-connector-oauth-notion",
      "mcp-connector-oauth-dcr-notion",
      "issue-tracker-jira-token",
      "bot-notification-channel-feishu-1",
      "bitbucket-access-token",
      "bitbucket-api-token",
      "github-token-default",
    ];
    for (const name of allowed) {
      expect(isPortableSecretName(name)).toBe(true);
    }

    const forbidden = [
      "server-signing-key",
      "asset-access-signing-key",
      "mcp-oauth-signing-key",
      "guest-share-signing-key",
      "cloud-refresh-token",
      "peer-link-host-1",
      "dpop-proof-1",
      "secret-request-abc",
      "iroh-host",
      "iroh-client",
      "environment-id",
      "anonymous-id",
      "usage-host-id",
      "../escape",
      "nested/key",
    ];
    for (const name of forbidden) {
      expect(isPortableSecretName(name)).toBe(false);
    }
  });

  it.effect("collects and restores only whitelisted .bin files from secretsDir", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "migration-secrets-dir-" });
        const srcDir = NodePath.join(dir, "src");
        const dstDir = NodePath.join(dir, "dst");
        yield* Effect.promise(() => NodeFSP.mkdir(srcDir, { recursive: true }));
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(srcDir, "provider-config-openai.bin"), "sk-123"),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(srcDir, "server-signing-key.bin"), "DO-NOT-EXPORT"),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(srcDir, "cloud-session.bin"), "DO-NOT-EXPORT"),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(srcDir, "iroh-host.key"), "DO-NOT-EXPORT"),
        );

        const collected = yield* collectPortableSecretFiles(srcDir);
        expect(collected.map((entry) => entry.name)).toEqual(["provider-config-openai"]);

        // Writing also rejects any forged non-portable name even if supplied directly.
        const written = yield* writePortableSecretFiles({
          secretsDir: dstDir,
          files: [
            ...collected,
            {
              name: "server-signing-key",
              base64: Buffer.from("forged").toString("base64"),
            },
          ],
          overwriteExisting: true,
        });
        expect(written.written).toBe(1);
        expect(written.skipped).toBe(1);
        const dstFiles = yield* Effect.promise(() => NodeFSP.readdir(dstDir));
        expect(dstFiles).toEqual(["provider-config-openai.bin"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("clears redacted and inline secrets in settings.json when exporting without credentials while keeping external secret refs", () => {
    const rawSettings = JSON.stringify({
      theme: "dark",
      providers: {
        codex: {
          apiKey: SECRET_REDACTED,
          env: [
            {
              name: "OPENAI_API_KEY",
              value: SECRET_REDACTED,
              valueRedacted: true,
              sensitive: true,
            },
            { name: "PUBLIC_FLAG", value: "1", sensitive: false },
          ],
        },
        claude: {
          apiKey: "sk-ant-inline-secret",
          externalToken: { provider: "1password", reference: "op://vault/item/token" },
        },
      },
    });

    const withoutCreds = sanitizeSettingsJsonForExport({
      rawSettingsJson: rawSettings,
      includeCredentials: false,
    });
    expect(withoutCreds).not.toContain(SECRET_REDACTED);
    expect(withoutCreds).not.toContain("valueRedacted");
    expect(withoutCreds).not.toContain("sk-ant-inline-secret");

    const parsed = JSON.parse(withoutCreds) as {
      theme: string;
      providers: {
        codex: {
          apiKey?: string;
          env: Array<{ name: string; value?: string; valueRedacted?: boolean }>;
        };
        claude: { apiKey?: string; externalToken: { provider: string; reference: string } };
      };
    };
    expect(parsed.theme).toBe("dark");
    expect(parsed.providers.codex.apiKey ?? "").toBe("");
    expect(parsed.providers.codex.env[0]?.value ?? "").toBe("");
    expect(parsed.providers.codex.env[0]?.valueRedacted).toBeUndefined();
    expect(parsed.providers.codex.env[1]?.value).toBe("1");
    expect(parsed.providers.claude.apiKey ?? "").toBe("");
    expect(parsed.providers.claude.externalToken).toEqual({
      provider: "1password",
      reference: "op://vault/item/token",
    });

    const strippedConnectors = stripConnectorLiteralSecretsFromJson(
      JSON.stringify({
        connectors: [
          {
            id: "c1",
            name: "Remote",
            transport: {
              kind: "http",
              url: "https://mcp.example.test",
              bearer: { kind: "literal", secretName: "mcp-hub-c1" },
              secretHeaders: {
                Authorization: { kind: "literal", secretName: "mcp-hub-c1-auth" },
                "X-Ref-Header": {
                  kind: "reference",
                  reference: { provider: "1password", path: "op://vault/item/hdr" },
                },
              },
            },
          },
          {
            id: "c2",
            name: "Local",
            transport: {
              kind: "stdio",
              command: "node",
              secretEnv: {
                API_TOKEN: { kind: "literal", secretName: "mcp-hub-c2-token" },
                REF_TOKEN: {
                  kind: "reference",
                  reference: { provider: "1password", path: "op://vault/item/env" },
                },
              },
            },
          },
        ],
      }),
    );
    expect(strippedConnectors).not.toContain("mcp-hub-c1");
    expect(strippedConnectors).not.toContain("mcp-hub-c2-token");
    expect(strippedConnectors).toContain("op://vault/item/hdr");
    expect(strippedConnectors).toContain("op://vault/item/env");
  });

  it("sanitizes schema-valid ServerSettings via mapSettingsSecrets and extracts inline secrets when includeCredentials is true", () => {
    const schemaSettings = JSON.stringify({
      defaultRuntimeMode: "full-access",
      secretProviders: {
        "op-1": { kind: "1password", label: "1Password" },
      },
      providerInstances: {
        codex: {
          driver: "codex",
          enabled: true,
          environment: [
            { name: "OPENAI_API_KEY", value: "", valueRedacted: true, sensitive: true },
            { name: "INLINE_SECRET", value: "sk-inline-env", sensitive: true },
            {
              name: "REF_SECRET",
              value: "",
              sensitive: true,
              secret: { provider: "op-1", reference: "op://vault/item/key" },
            },
            { name: "PUBLIC_FLAG", value: "yes", sensitive: false },
          ],
        },
      },
      textGenerators: {
        "tg-1": {
          kind: "openaiCompatible",
          label: "OpenAI",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-tg-inline",
          enabled: true,
        },
      },
      cloudSpeechCredentials: {
        openai: "sk-speech-inline",
      },
    });

    const withoutCreds = sanitizeSettingsJsonForExport({
      rawSettingsJson: schemaSettings,
      includeCredentials: false,
    });
    expect(withoutCreds).not.toContain("sk-inline-env");
    expect(withoutCreds).not.toContain("sk-tg-inline");
    expect(withoutCreds).not.toContain("sk-speech-inline");
    expect(withoutCreds).not.toContain(SECRET_REDACTED);
    expect(withoutCreds).not.toContain("valueRedacted");
    expect(withoutCreds).toContain("op://vault/item/key");
    expect(withoutCreds).toContain("PUBLIC_FLAG");

    const inlineSecretsOut = new Map<string, Uint8Array>();
    const withCreds = sanitizeSettingsJsonForExport({
      rawSettingsJson: schemaSettings,
      includeCredentials: true,
      inlineSecretsOut,
    });
    expect(withCreds).not.toContain("sk-inline-env");
    expect(withCreds).not.toContain("sk-tg-inline");
    expect(withCreds).not.toContain("sk-speech-inline");
    expect(withCreds).toContain(SECRET_REDACTED);
    expect(withCreds).toContain("valueRedacted");
    expect(withCreds).toContain("op://vault/item/key");
    expect(Buffer.from(inlineSecretsOut.get("voice-cloud-openai") ?? []).toString("utf8")).toBe(
      "sk-speech-inline",
    );
    expect(
      [...inlineSecretsOut.entries()].some(
        ([k, v]) =>
          k.startsWith("provider-env-") && Buffer.from(v).toString("utf8") === "sk-inline-env",
      ),
    ).toBe(true);
    expect(
      [...inlineSecretsOut.entries()].some(
        ([k, v]) =>
          k.startsWith("text-generator-") && Buffer.from(v).toString("utf8") === "sk-tg-inline",
      ),
    ).toBe(true);
  });

  it.effect(
    "encrypts and decrypts secrets.enc with scrypt + AES-256-GCM and rejects wrong passphrase or tampered AAD",
    () =>
      Effect.gen(function* () {
        const aadContext = {
          schemaVersion: 1,
          createdAt: "2026-12-15T00:00:00.000Z",
          appVersion: "1.2.3",
          sourceEnvironmentId: "env-a",
        };
        const bundle = {
          version: 1 as const,
          secretFiles: [
            {
              name: "provider-config-codex",
              base64: Buffer.from("top-secret-key").toString("base64"),
            },
          ],
          scheduledTaskWebhooks: [
            {
              taskId: "task-1",
              webhookToken: "wh-token",
              webhookSecret: "wh-secret",
            },
          ],
        };

        const encrypted = yield* encryptMigrationSecretsBundle({
          bundle,
          passphrase: "correct-horse-battery-staple",
          aadContext,
        });
        expect(Buffer.from(encrypted).toString("utf8")).not.toContain("top-secret-key");
        expect(Buffer.from(encrypted).toString("utf8")).not.toContain("wh-secret");

        const decrypted = yield* decryptMigrationSecretsBundle({
          encryptedBytes: encrypted,
          passphrase: "correct-horse-battery-staple",
          aadContext,
        });
        expect(decrypted).toEqual(bundle);

        const wrongPassErr = yield* decryptMigrationSecretsBundle({
          encryptedBytes: encrypted,
          passphrase: "wrong-passphrase",
          aadContext,
        }).pipe(Effect.flip);
        expect(wrongPassErr.code).toBe("invalid_passphrase");

        const tamperedAadErr = yield* decryptMigrationSecretsBundle({
          encryptedBytes: encrypted,
          passphrase: "correct-horse-battery-staple",
          aadContext: { ...aadContext, sourceEnvironmentId: "env-tampered" },
        }).pipe(Effect.flip);
        expect(tamperedAadErr.code).toBe("invalid_passphrase");
      }),
  );
});
