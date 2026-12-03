import { describe, expect, it } from "vite-plus/test";

import { checkBotMemorySecretGuard } from "./botMemorySecretGuard.ts";

describe("checkBotMemorySecretGuard", () => {
  it("allows normal durable facts, dates, and placeholder examples", () => {
    const safeCases = [
      "User prefers concise Chinese responses with bullet lists.",
      "Project release cut is every Friday at 2026-04-17 18:00 UTC.",
      "Always run vp run check:changed before pushing.",
      "Set api_key=your_api_key_here in .env.local when onboarding.",
      "Issue number 4111-1111 is tracked in Linear.",
    ];
    for (const sample of safeCases) {
      expect(checkBotMemorySecretGuard(sample)).toEqual({ blocked: false });
    }
  });

  it("blocks API keys, tokens, private keys, JWTs, URL credentials, and secret assignments", () => {
    const syntheticSlackBotToken = ["xoxb", "1234567890", "1234567890", "abcdefghijklmnop"].join(
      "-",
    );
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["OpenAI key sk-proj-abcdefghijklmnopqrstuvwxyz123456", "api_token"],
      ["GitHub token ghp_1234567890abcdefghijklmnopqrstuv", "api_token"],
      [`Slack bot ${syntheticSlackBotToken}`, "api_token"],
      ["AWS key AKIAIOSFODNN7EXAMPLE in prod", "api_token"],
      ["-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK...", "private_key"],
      [
        "Token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
        "jwt",
      ],
      ["Header Authorization: Bearer abcdefghijklmnopqrstuvwxyz1234", "bearer_token"],
      ["Connect via postgres://admin:s3cr3tPass@db.internal:5432/app", "url_credentials"],
      ["Staging db password=SuperSecretPassword123!", "credential_assignment"],
    ];
    for (const [sample, category] of cases) {
      const result = checkBotMemorySecretGuard(sample);
      expect(result.blocked).toBe(true);
      if (result.blocked) {
        expect(result.category).toBe(category);
      }
    }
  });

  it("blocks Luhn-valid payment card numbers while allowing invalid digit sequences", () => {
    const blocked = checkBotMemorySecretGuard("Corp card 4111 1111 1111 1111 for travel.");
    expect(blocked.blocked).toBe(true);
    if (blocked.blocked) {
      expect(blocked.category).toBe("payment_card");
    }

    // Same prefix/length, fails Luhn checksum.
    expect(checkBotMemorySecretGuard("Tracking ID 4111 1111 1111 1112 for shipment.")).toEqual({
      blocked: false,
    });
  });
});
