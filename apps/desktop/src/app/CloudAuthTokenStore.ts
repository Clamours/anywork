// @effect-diagnostics nodeBuiltinImport:off -- Stores encrypted Better Auth session tokens in a 0700/0600 file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const AUTH_DIRECTORY_MODE = 0o700;
const AUTH_FILE_MODE = 0o600;
const AUTH_DIRECTORY_NAME = "auth";
const AUTH_TOKEN_FILE_NAME = "session-token.bin";

export interface SafeStorageLike {
  readonly isEncryptionAvailable: () => boolean;
  readonly encryptString: (plainText: string) => Buffer;
  readonly decryptString: (encrypted: Buffer) => string;
}

export interface CloudAuthTokenStore {
  readonly getToken: () => string | null;
  readonly setToken: (token: string | null) => void;
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function ensurePrivateDirectory(directory: string): void {
  NodeFS.mkdirSync(directory, { recursive: true, mode: AUTH_DIRECTORY_MODE });
  const stat = NodeFS.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Cloud auth directory "${directory}" must be a real directory.`);
  }
  NodeFS.chmodSync(directory, AUTH_DIRECTORY_MODE);
}

/**
 * Persists the Better Auth opaque session bearer token for Electron inside a private
 * `0700` directory with `0600` file permissions, encrypted with Electron `safeStorage`
 * whenever OS keychain encryption is available.
 */
export function createCloudAuthTokenStore(
  stateDir: string,
  safeStorage?: SafeStorageLike | null,
): CloudAuthTokenStore {
  const directory = NodePath.join(NodePath.resolve(stateDir), AUTH_DIRECTORY_NAME);
  const tokenPath = NodePath.join(directory, AUTH_TOKEN_FILE_NAME);
  const canEncrypt = () => {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable());
    } catch {
      return false;
    }
  };

  return {
    getToken() {
      let raw: string;
      try {
        const stat = NodeFS.lstatSync(tokenPath);
        if (stat.isSymbolicLink() || !stat.isFile()) return null;
        raw = NodeFS.readFileSync(tokenPath, "utf8").trim();
      } catch (error) {
        if (isErrno(error, "ENOENT")) return null;
        throw error;
      }
      if (!raw) return null;
      if (raw.startsWith("enc:")) {
        if (!safeStorage) return null;
        try {
          const decrypted = safeStorage.decryptString(Buffer.from(raw.slice(4), "base64")).trim();
          return decrypted.length > 0 ? decrypted : null;
        } catch {
          return null;
        }
      }
      if (raw.startsWith("plain:")) {
        const plain = raw.slice(6).trim();
        return plain.length > 0 ? plain : null;
      }
      return null;
    },
    setToken(token) {
      const normalized = token?.trim() ?? "";
      if (!normalized) {
        try {
          NodeFS.unlinkSync(tokenPath);
        } catch (error) {
          if (!isErrno(error, "ENOENT")) throw error;
        }
        return;
      }
      ensurePrivateDirectory(directory);
      const serialized =
        canEncrypt() && safeStorage
          ? `enc:${safeStorage.encryptString(normalized).toString("base64")}`
          : `plain:${normalized}`;
      const tempPath = `${tokenPath}.${process.pid}.tmp`;
      NodeFS.writeFileSync(tempPath, serialized, { encoding: "utf8", mode: AUTH_FILE_MODE });
      NodeFS.chmodSync(tempPath, AUTH_FILE_MODE);
      NodeFS.renameSync(tempPath, tokenPath);
      NodeFS.chmodSync(tokenPath, AUTH_FILE_MODE);
    },
  };
}
