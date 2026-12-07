import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { buildConnectCliClerkAuthorizeUrl, connectCliSignInRedirectUrl } from "./connectCliAuth";

describe("connectCliAuth", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("resolves the Better Auth RFC 8628 device endpoint from VITE_ANYWORK_RELAY_URL", () => {
    vi.stubEnv("VITE_ANYWORK_RELAY_URL", "https://api.connect.anywork.im");

    const authorizeUrl = buildConnectCliClerkAuthorizeUrl({
      state: "state-1",
      challenge: "challenge-1",
      loopbackPort: 34338,
    });
    expect(authorizeUrl).toBe("https://api.connect.anywork.im/api/auth/device");
  });

  it("returns the current /connect URL so sign-in resumes on the device approval screen", () => {
    const connectUrl = "https://app.anywork.im/connect?user_code=ABCD-EFGH";
    expect(
      connectCliSignInRedirectUrl(
        { state: "state-1", challenge: "challenge-1", loopbackPort: 34338 },
        connectUrl,
      ),
    ).toBe(connectUrl);
  });
});
