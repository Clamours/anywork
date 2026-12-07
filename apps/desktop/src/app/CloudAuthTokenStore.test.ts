// @effect-diagnostics nodeBuiltinImport:off -- Tests private filesystem token storage permissions.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { afterAll } from "vite-plus/test";

import { createCloudAuthTokenStore } from "./CloudAuthTokenStore.ts";

const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "anywork-cloud-auth-"));
afterAll(() => {
  NodeFS.rmSync(tempDir, { recursive: true, force: true });
});

describe("CloudAuthTokenStore", () => {
  it("encrypts tokens with safeStorage when available and enforces 0700/0600 permissions", () => {
    const stateDir = NodePath.join(tempDir, "encrypted");
    const store = createCloudAuthTokenStore(stateDir, {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`sealed:${text}`, "utf8"),
      decryptString: (buf) => buf.toString("utf8").replace(/^sealed:/u, ""),
    });
    assert.isNull(store.getToken());
    store.setToken("ba_session_secret_123");
    assert.equal(store.getToken(), "ba_session_secret_123");

    const dirPath = NodePath.join(stateDir, "auth");
    const filePath = NodePath.join(dirPath, "session-token.bin");
    const raw = NodeFS.readFileSync(filePath, "utf8");
    assert.isTrue(raw.startsWith("enc:"));
    assert.isFalse(raw.includes("ba_session_secret_123"));
    if (NodePath.sep === "/") {
      assert.equal(NodeFS.lstatSync(dirPath).mode & 0o777, 0o700);
      assert.equal(NodeFS.lstatSync(filePath).mode & 0o777, 0o600);
    }

    store.setToken(null);
    assert.isNull(store.getToken());
    assert.isFalse(NodeFS.existsSync(filePath));
  });

  it("falls back to 0600 plaintext storage when OS encryption is unavailable", () => {
    const stateDir = NodePath.join(tempDir, "plain");
    const store = createCloudAuthTokenStore(stateDir, {
      isEncryptionAvailable: () => false,
      encryptString: () => {
        throw new Error("should not call");
      },
      decryptString: () => {
        throw new Error("should not call");
      },
    });
    store.setToken("ba_plain_token");
    assert.equal(store.getToken(), "ba_plain_token");
    store.setToken("");
    assert.isNull(store.getToken());
  });
});
