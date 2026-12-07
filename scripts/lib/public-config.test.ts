// @effect-diagnostics nodeBuiltinImport:off - Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DEFAULT_RELAY_URL, loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "ANYWORK_CLERK_PUBLISHABLE_KEY=pk_root\nANYWORK_CLERK_JWT_TEMPLATE=template_root\nANYWORK_CLERK_CLI_OAUTH_CLIENT_ID=oauth_root\nANYWORK_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "ANYWORK_CLERK_PUBLISHABLE_KEY=pk_local\nANYWORK_CLERK_JWT_TEMPLATE=template_local\nANYWORK_CLERK_CLI_OAUTH_CLIENT_ID=oauth_local\nANYWORK_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot }).ANYWORK_RELAY_URL).toBe(
      "https://local.example.test",
    );
    expect(
      loadRepoEnv({
        baseEnv: {
          ANYWORK_CLERK_PUBLISHABLE_KEY: "pk_ci",
          ANYWORK_CLERK_JWT_TEMPLATE: "template_ci",
          ANYWORK_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
          ANYWORK_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      ANYWORK_CLERK_PUBLISHABLE_KEY: "pk_ci",
      ANYWORK_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_ci",
      ANYWORK_CLERK_JWT_TEMPLATE: "template_ci",
      VITE_CLERK_JWT_TEMPLATE: "template_ci",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template_ci",
      ANYWORK_RELAY_URL: "https://ci.example.test",
      VITE_ANYWORK_RELAY_URL: "https://ci.example.test",
    });
  });

  it("defaults relayUrl to api.connect.anywork.im and supports explicit opt-out", () => {
    const repoRoot = makeTemporaryDirectory();
    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      ANYWORK_RELAY_URL: DEFAULT_RELAY_URL,
      VITE_ANYWORK_RELAY_URL: DEFAULT_RELAY_URL,
    });
    expect(loadRepoEnv({ baseEnv: { ANYWORK_RELAY_URL: "" }, repoRoot })).toMatchObject({
      ANYWORK_RELAY_URL: "",
      VITE_ANYWORK_RELAY_URL: "",
    });
    expect(loadRepoEnv({ baseEnv: { ANYWORK_RELAY_URL: "off" }, repoRoot })).toMatchObject({
      ANYWORK_RELAY_URL: "",
      VITE_ANYWORK_RELAY_URL: "",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
