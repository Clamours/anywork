// @effect-diagnostics nodeBuiltinImport:off - standalone server-rendered device authorization page helpers.
import * as NodeCrypto from "node:crypto";

export const DEVICE_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const DEVICE_ERROR_MESSAGES = {
  missing_code: "Enter the verification code shown in your terminal.",
  invalid_code: "That verification code was not found. Double-check the terminal and try again.",
  expired_code:
    "This verification code has expired. Start the sign-in command again to get a new code.",
  already_processed: "This verification code has already been used.",
  not_authorized:
    "This verification code was opened under a different account. Switch accounts or request a new code.",
  decision_failed: "Could not update this terminal authorization request. Please try again.",
  missing_credentials: "Enter both your email address and password.",
  invalid_credentials: "Incorrect email address or password.",
  oauth_unavailable: "Google sign-in is not configured on this AnyWork Connect server.",
  oauth_failed: "Google sign-in was not completed. Please try again.",
  session_expired: "Your session expired. Sign in again to authorize this terminal.",
  invalid_request:
    "The form expired or failed security verification. Refresh this page and try again.",
} as const;

export type DevicePageErrorCode = keyof typeof DEVICE_ERROR_MESSAGES;

export function isDevicePageErrorCode(value: string): value is DevicePageErrorCode {
  return Object.hasOwn(DEVICE_ERROR_MESSAGES, value);
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function deviceCsrfCookieName(baseUrl: string): string {
  return baseUrl.startsWith("https://") ? "__Host-anywork_device_csrf" : "anywork_device_csrf";
}

export function formatDeviceCsrfSetCookie(baseUrl: string, token: string): string {
  const secure = baseUrl.startsWith("https://") ? "; Secure" : "";
  return `${deviceCsrfCookieName(baseUrl)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=900${secure}`;
}

export function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() === name) {
      const value = trimmed.slice(eq + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function isSameOriginDevicePost(input: {
  readonly origin: string | undefined;
  readonly secFetchSite: string | undefined;
  readonly expectedOrigin: string;
}): boolean {
  const normalizedExpected = input.expectedOrigin.trim().replace(/\/+$/u, "");
  const origin = input.origin?.trim().replace(/\/+$/u, "");
  // Browsers send `Origin: null` on form POSTs under `Referrer-Policy: no-referrer`
  // (including already-open tabs after switching to `same-origin`). Treat `"null"`
  // like an absent Origin and require `Sec-Fetch-Site: same-origin` alongside the
  // double-submit `__Host-` CSRF cookie.
  if (origin && origin.toLowerCase() !== "null") {
    return origin === normalizedExpected;
  }
  return input.secFetchSite?.trim().toLowerCase() === "same-origin";
}

export function verifyDeviceCsrfToken(
  cookieHeader: string | undefined,
  submitted: string,
  baseUrl: string,
): boolean {
  const cookieToken = readCookieValue(cookieHeader, deviceCsrfCookieName(baseUrl));
  const candidate = submitted.trim();
  if (!cookieToken || cookieToken.length < 16 || candidate.length < 16) {
    return false;
  }
  const a = Buffer.from(cookieToken, "utf8");
  const b = Buffer.from(candidate, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
}

export function sanitizeDeviceUserCode(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/gu, "")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 32);
}

export function formatDeviceUserCodeDisplay(raw: string): string {
  const sanitized = sanitizeDeviceUserCode(raw);
  if (!sanitized || sanitized.includes("-") || sanitized.length !== 8) {
    return sanitized;
  }
  return `${sanitized.slice(0, 4)}-${sanitized.slice(4)}`;
}

export function buildDevicePagePath(input: {
  readonly userCode?: string;
  readonly status?: "approved" | "denied";
  readonly error?: DevicePageErrorCode;
}): string {
  const params = new URLSearchParams();
  const code = sanitizeDeviceUserCode(input.userCode);
  if (code) params.set("user_code", code);
  if (input.status) params.set("status", input.status);
  if (input.error) params.set("error", input.error);
  const query = params.toString();
  return query ? `/device?${query}` : "/device";
}

type DevicePageState =
  | {
      readonly mode: "completed";
      readonly status: "approved" | "denied";
    }
  | {
      readonly mode: "sign_in";
      readonly userCode: string;
      readonly csrfToken: string;
      readonly googleEnabled: boolean;
      readonly error?: DevicePageErrorCode;
    }
  | {
      readonly mode: "review";
      readonly userCode: string;
      readonly csrfToken: string;
      readonly accountLabel: string;
      readonly error?: DevicePageErrorCode;
    };

function renderShell(title: string, content: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;padding:24px;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#fafafa;color:#111}
  main{width:100%;max-width:420px;padding:32px;border:1px solid #e5e5e5;border-radius:12px;background:#fff}
  .eyebrow{margin:0 0 6px;font-size:12px;font-weight:500;letter-spacing:.02em;color:#71717a}
  h1{margin:0 0 8px;font-size:20px;font-weight:600;letter-spacing:-.01em}
  p{margin:0;font-size:14px;line-height:1.5;color:#52525b}
  .code-pill{margin:20px 0 0;padding:12px 16px;border:1px solid #e4e4e7;border-radius:8px;background:#f4f4f5;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:22px;font-weight:600;letter-spacing:.14em;color:#111}
  .alert{margin:16px 0 0;padding:10px 12px;border:1px solid #fecaca;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:13px;line-height:1.45}
  .stack{margin-top:20px;display:flex;flex-direction:column;gap:12px}
  .row{display:flex;gap:10px}
  .field{display:flex;flex-direction:column;gap:6px}
  label{font-size:13px;font-weight:500;color:#27272a}
  input[type=text],input[type=email],input[type=password]{width:100%;padding:10px 12px;border:1px solid #d4d4d8;border-radius:8px;background:#fff;color:#111;font-size:14px;outline:none}
  input.code-input{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:18px;font-weight:600;letter-spacing:.12em;text-align:center;text-transform:uppercase}
  input:focus{border-color:#111}
  .btn{display:inline-flex;align-items:center;justify-content:center;width:100%;padding:10px 16px;border:1px solid transparent;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none;cursor:pointer;font-family:inherit}
  .btn-primary{background:#111;color:#fff}
  .btn-primary:hover{background:#27272a}
  .btn-secondary{background:#fff;color:#111;border-color:#d4d4d8}
  .btn-secondary:hover{background:#f4f4f5}
  .divider{display:flex;align-items:center;gap:10px;margin:18px 0 4px;font-size:12px;color:#71717a}
  .divider::before,.divider::after{content:"";flex:1;height:1px;background:#e4e4e7}
  .account-bar{margin-top:16px;padding:10px 12px;border:1px solid #e4e4e7;border-radius:8px;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;color:#3f3f46}
  .account-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .link-btn{padding:0;border:0;background:none;color:#52525b;font-size:12px;text-decoration:underline;cursor:pointer;font-family:inherit;white-space:nowrap}
  .link-btn:hover{color:#111}
  @media (prefers-color-scheme:dark){
    body{background:#09090b;color:#f4f4f5}
    main{background:#111113;border-color:#27272a}
    .eyebrow,.divider{color:#a1a1aa}
    .divider::before,.divider::after{background:#27272a}
    p{color:#a1a1aa}
    label{color:#e4e4e7}
    .code-pill{background:#18181b;border-color:#27272a;color:#fafafa}
    .alert{background:#2a1215;border-color:#7f1d1d;color:#fca5a5}
    input[type=text],input[type=email],input[type=password]{background:#18181b;border-color:#3f3f46;color:#fafafa}
    input:focus{border-color:#f4f4f5}
    .btn-primary{background:#f4f4f5;color:#09090b}
    .btn-primary:hover{background:#e4e4e7}
    .btn-secondary{background:#18181b;color:#f4f4f5;border-color:#3f3f46}
    .btn-secondary:hover{background:#27272a}
    .account-bar{border-color:#27272a;color:#d4d4d8}
    .link-btn{color:#a1a1aa}
    .link-btn:hover{color:#f4f4f5}
  }
</style>
</head>
<body><main>${content}</main></body>
</html>`;
}

export function renderDevicePage(state: DevicePageState): string {
  if (state.mode === "completed") {
    const approved = state.status === "approved";
    const title = approved ? "Terminal authorized" : "Authorization denied";
    const body = approved
      ? "Your headless AnyWork instance is now signed in. You can close this tab and return to your terminal."
      : "The sign-in request was rejected. You can close this tab and return to your terminal.";
    return renderShell(
      `${title} — AnyWork Connect`,
      `<p class="eyebrow">AnyWork Connect</p><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>`,
    );
  }

  const displayCode = formatDeviceUserCodeDisplay(state.userCode);
  const errorBlock = state.error
    ? `<div class="alert" role="alert">${escapeHtml(DEVICE_ERROR_MESSAGES[state.error])}</div>`
    : "";

  if (state.mode === "sign_in") {
    const oauthParams = new URLSearchParams();
    if (state.userCode) oauthParams.set("user_code", state.userCode);
    const oauthHref = oauthParams.toString()
      ? `/device/oauth-start?${oauthParams.toString()}`
      : "/device/oauth-start";
    const codeBadge = displayCode ? `<div class="code-pill">${escapeHtml(displayCode)}</div>` : "";
    const googleBlock = state.googleEnabled
      ? `<div class="stack"><a class="btn btn-primary" href="${escapeHtml(oauthHref)}">Continue with Google</a></div><div class="divider">or sign in with email</div>`
      : "";
    const submitClass = state.googleEnabled ? "btn btn-secondary" : "btn btn-primary";

    return renderShell(
      "Authorize terminal — AnyWork Connect",
      `<p class="eyebrow">AnyWork Connect</p>
<h1>Sign in to authorize terminal</h1>
<p>Confirm the code matches your terminal, then sign in with your AnyWork Connect account.</p>
${codeBadge}
${errorBlock}
${googleBlock}
<form class="stack" method="post" action="/device/sign-in">
  <input type="hidden" name="csrf" value="${escapeHtml(state.csrfToken)}" />
  <input type="hidden" name="user_code" value="${escapeHtml(state.userCode)}" />
  <div class="field">
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="email" required />
  </div>
  <div class="field">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required />
  </div>
  <button class="${submitClass}" type="submit">Sign in</button>
</form>`,
    );
  }

  return renderShell(
    "Authorize terminal — AnyWork Connect",
    `<p class="eyebrow">AnyWork Connect</p>
<h1>Authorize this terminal?</h1>
<p>Verify that the code below matches the one shown in your SSH or command-line session.</p>
<div class="account-bar">
  <span class="account-label">${escapeHtml(state.accountLabel)}</span>
  <form method="post" action="/device/sign-out">
    <input type="hidden" name="csrf" value="${escapeHtml(state.csrfToken)}" />
    <input type="hidden" name="user_code" value="${escapeHtml(state.userCode)}" />
    <button class="link-btn" type="submit">Switch account</button>
  </form>
</div>
${errorBlock}
<form class="stack" method="post" action="/device/decision">
  <input type="hidden" name="csrf" value="${escapeHtml(state.csrfToken)}" />
  <div class="field">
    <label for="user_code">Verification code</label>
    <input id="user_code" class="code-input" name="user_code" type="text" value="${escapeHtml(displayCode)}" placeholder="ABCD-1234" autocomplete="off" spellcheck="false" maxlength="32" required />
  </div>
  <div class="row">
    <button class="btn btn-secondary" type="submit" name="action" value="deny">Deny</button>
    <button class="btn btn-primary" type="submit" name="action" value="approve">Approve</button>
  </div>
</form>`,
  );
}
