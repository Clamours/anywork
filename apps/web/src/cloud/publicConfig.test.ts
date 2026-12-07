import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hasCloudPublicConfig, resolveCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hasCloudPublicConfig", () => {
  it("rejects an insecure or missing relay URL", () => {
    vi.stubEnv("VITE_ANYWORK_RELAY_URL", "");
    expect(hasCloudPublicConfig()).toBe(false);

    vi.stubEnv("VITE_ANYWORK_RELAY_URL", "http://relay.example.test");
    expect(hasCloudPublicConfig()).toBe(false);
  });

  it("enables Better Auth when only VITE_ANYWORK_RELAY_URL is configured", () => {
    vi.stubEnv("VITE_ANYWORK_RELAY_URL", "https://api.connect.anywork.im");
    vi.stubGlobal("window", { location: new URL("https://app.anywork.im") });

    expect(hasCloudPublicConfig()).toBe(true);
    expect(resolveCloudPublicConfig().authBaseUrl).toBe("https://api.connect.anywork.im/api/auth");
  });

  it("supports an explicit VITE_ANYWORK_AUTH_URL override", () => {
    vi.stubEnv("VITE_ANYWORK_RELAY_URL", "https://api.connect.anywork.im");
    vi.stubEnv("VITE_ANYWORK_AUTH_URL", "https://auth.anywork.im/");

    expect(resolveCloudPublicConfig().authBaseUrl).toBe("https://auth.anywork.im/api/auth");
  });

  it("enables auth in the Electron desktop runtime with a secure relay URL", () => {
    vi.stubEnv("VITE_ANYWORK_RELAY_URL", "https://api.connect.anywork.im");
    vi.stubGlobal("window", { location: new URL("anywork://app/"), desktopBridge: {} });

    expect(hasCloudPublicConfig()).toBe(true);
  });
});
