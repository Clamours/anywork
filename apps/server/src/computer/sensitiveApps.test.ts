import { describe, expect, it } from "@effect/vitest";

import {
  evaluateAppPolicy,
  isProtectedSensitiveApp,
  normalizeAppIdentityKey,
} from "./sensitiveApps.ts";

describe("sensitiveApps", () => {
  it("normalizes app identity keys across macOS bundle IDs, executable paths, and app names", () => {
    expect(
      normalizeAppIdentityKey({
        bundleId: " com.TinySpeck.SlackMacGap ",
        appName: "Slack",
      }),
    ).toBe("com.tinyspeck.slackmacgap");
    expect(
      normalizeAppIdentityKey({
        executablePath: "C:\\Program Files\\Slack\\Slack.exe",
        appName: "Slack",
      }),
    ).toBe("slack");
    expect(normalizeAppIdentityKey({ appName: "Figma.app" })).toBe("figma");
    expect(normalizeAppIdentityKey({})).toBe("unknown");
  });

  it("hard-blocks built-in protected password managers and OS security prompts even when allowlisted", () => {
    const protectedCases = [
      { appKey: "com.apple.keychainaccess", appName: "Keychain Access" },
      { appKey: "com.apple.passwords", appName: "Passwords" },
      { appKey: "com.1password.1password", appName: "1Password" },
      { appKey: "1password 7", appName: "1Password 7" },
      { appKey: "1password 8", appName: "1Password 8" },
      { appKey: "com.bitwarden.desktop", appName: "Bitwarden" },
      { appKey: "bitwarden desktop", appName: "Bitwarden Desktop" },
      { appKey: "org.keepassxc.keepassxc", appName: "KeePassXC" },
      { appKey: "keepass2", appName: "KeePass 2" },
      { appKey: "consent", appName: "Consent" },
    ];
    for (const target of protectedCases) {
      expect(isProtectedSensitiveApp(target)).toBe(true);
      const verdict = evaluateAppPolicy({
        ...target,
        settings: {
          appPolicyMode: "allowlist",
          allowedApps: [target.appKey, target.appName],
          blockedApps: [],
        },
      });
      expect(verdict.allowed).toBe(false);
      if (!verdict.allowed) {
        expect(verdict.error.code).toBe("protected_app");
      }
    }
    // Non-protected apps whose names merely contain a generic word are not false-matched.
    expect(isProtectedSensitiveApp({ appKey: "consent form", appName: "Consent Form" })).toBe(
      false,
    );
  });

  it("enforces allowlist and blocklist modes for non-protected apps", () => {
    const slack = {
      appKey: "com.tinyspeck.slackmacgap",
      appName: "Slack",
      bundleId: "com.tinyspeck.slackmacgap",
    };

    expect(
      evaluateAppPolicy({
        ...slack,
        settings: {
          appPolicyMode: "allowlist",
          allowedApps: ["Slack"],
          blockedApps: [],
        },
      }),
    ).toEqual({ allowed: true });

    const deniedAllowlist = evaluateAppPolicy({
      ...slack,
      settings: {
        appPolicyMode: "allowlist",
        allowedApps: ["Figma"],
        blockedApps: [],
      },
    });
    expect(deniedAllowlist.allowed).toBe(false);
    if (!deniedAllowlist.allowed) {
      expect(deniedAllowlist.error.code).toBe("not_in_allowlist");
    }

    const deniedBlocklist = evaluateAppPolicy({
      ...slack,
      settings: {
        appPolicyMode: "blocklist",
        allowedApps: [],
        blockedApps: ["com.tinyspeck.slackmacgap"],
      },
    });
    expect(deniedBlocklist.allowed).toBe(false);
    if (!deniedBlocklist.allowed) {
      expect(deniedBlocklist.error.code).toBe("in_blocklist");
    }
  });
});
