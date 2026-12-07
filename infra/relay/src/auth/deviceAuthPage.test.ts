import { assert, describe, it } from "@effect/vitest";

import {
  buildDevicePagePath,
  formatDeviceCsrfSetCookie,
  formatDeviceUserCodeDisplay,
  isDevicePageErrorCode,
  isSameOriginDevicePost,
  renderDevicePage,
  sanitizeDeviceUserCode,
  verifyDeviceCsrfToken,
} from "./deviceAuthPage.ts";

describe("deviceAuthPage", () => {
  it("normalizes and formats user codes safely", () => {
    assert.equal(sanitizeDeviceUserCode("  ab-cd_12<script>34 "), "AB-CD12SCRIPT34");
    assert.equal(sanitizeDeviceUserCode("----abcd--1234---"), "ABCD-1234");
    assert.equal(formatDeviceUserCodeDisplay("abcd1234"), "ABCD-1234");
    assert.equal(formatDeviceUserCodeDisplay("ABCD-1234"), "ABCD-1234");
    assert.equal(
      buildDevicePagePath({ userCode: "abcd1234", error: "expired_code" }),
      "/device?user_code=ABCD1234&error=expired_code",
    );
    assert.isTrue(isDevicePageErrorCode("invalid_code"));
    assert.isFalse(isDevicePageErrorCode("arbitrary_attacker_text"));
  });

  it("enforces same-origin and constant-time double-submit CSRF checks", () => {
    const httpsBase = "https://api.connect.anywork.im";
    assert.isTrue(
      isSameOriginDevicePost({
        origin: "https://api.connect.anywork.im",
        secFetchSite: undefined,
        expectedOrigin: httpsBase,
      }),
    );
    assert.isFalse(
      isSameOriginDevicePost({
        origin: "https://evil.example",
        secFetchSite: "same-origin",
        expectedOrigin: httpsBase,
      }),
    );
    assert.isTrue(
      isSameOriginDevicePost({
        origin: undefined,
        secFetchSite: "same-origin",
        expectedOrigin: httpsBase,
      }),
    );
    assert.isFalse(
      isSameOriginDevicePost({
        origin: undefined,
        secFetchSite: "cross-site",
        expectedOrigin: httpsBase,
      }),
    );
    assert.isTrue(
      isSameOriginDevicePost({
        origin: "null",
        secFetchSite: "same-origin",
        expectedOrigin: httpsBase,
      }),
    );
    assert.isFalse(
      isSameOriginDevicePost({
        origin: "null",
        secFetchSite: "cross-site",
        expectedOrigin: httpsBase,
      }),
    );
    assert.isFalse(
      isSameOriginDevicePost({
        origin: "null",
        secFetchSite: undefined,
        expectedOrigin: httpsBase,
      }),
    );

    const token = "abcdefghijklmnop1234567890";
    const setCookie = formatDeviceCsrfSetCookie(httpsBase, token);
    assert.include(setCookie, "__Host-anywork_device_csrf=");
    assert.include(setCookie, "Secure");
    assert.include(setCookie, "HttpOnly");
    assert.isTrue(
      verifyDeviceCsrfToken(`foo=bar; __Host-anywork_device_csrf=${token}`, token, httpsBase),
    );
    assert.isFalse(
      verifyDeviceCsrfToken(`__Host-anywork_device_csrf=${token}`, "wrong-token-123456", httpsBase),
    );
    assert.isFalse(verifyDeviceCsrfToken(`anywork_device_csrf=${token}`, token, httpsBase));
  });

  it("escapes user-controlled values and omits Google button when disabled", () => {
    const signInHtml = renderDevicePage({
      mode: "sign_in",
      userCode: "ABCD1234",
      csrfToken: "tok_1234567890abcdef",
      googleEnabled: false,
      error: "invalid_credentials",
    });
    assert.notInclude(signInHtml, "/device/oauth-start");
    assert.include(signInHtml, "ABCD-1234");
    assert.include(signInHtml, "Incorrect email address or password.");

    const reviewHtml = renderDevicePage({
      mode: "review",
      userCode: "WXYZ5678",
      csrfToken: "tok_1234567890abcdef",
      accountLabel: "alice+<img src=x>@example.com",
    });
    assert.include(reviewHtml, "alice+&lt;img src=x&gt;@example.com");
    assert.include(reviewHtml, 'action="/device/decision"');
    assert.include(reviewHtml, 'action="/device/sign-out"');
  });
});
