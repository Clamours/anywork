/**
 * Pure secret/credential guard for Bot Markdown memory writes.
 * Blocks high-confidence secrets, API tokens, private keys, embedded URL credentials,
 * explicit credential assignments, and Luhn-valid payment card numbers before hitting disk.
 */

export type BotMemorySecretGuardResult =
  | { readonly blocked: false }
  | {
      readonly blocked: true;
      readonly category: string;
      readonly message: string;
    };

interface SecretPatternRule {
  readonly category: string;
  readonly pattern: RegExp;
  readonly message: string;
}

const SECRET_RULES: ReadonlyArray<SecretPatternRule> = [
  {
    category: "private_key",
    pattern: /-----BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE KEY-----/,
    message: "Memory cannot store private key material.",
  },
  {
    category: "api_token",
    pattern:
      /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}|xai-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|xapp-[0-9]+-[A-Za-z0-9-]+|AIza[0-9A-Za-z_-]{35}|(?:AKIA|ASIA)[0-9A-Z]{16}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{24,}|hf_[A-Za-z0-9]{20,}|pk_(?:live|test)_[A-Za-z0-9]{16,}|rk_(?:live|test)_[A-Za-z0-9]{16,})\b/,
    message: "Memory cannot store API keys or provider access tokens.",
  },
  {
    category: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    message: "Memory cannot store JSON Web Tokens.",
  },
  {
    category: "bearer_token",
    pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
    message: "Memory cannot store Authorization header credentials.",
  },
  {
    category: "url_credentials",
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]{3,}@[^/\s]+/i,
    message: "Memory cannot store URLs with embedded credentials.",
  },
  {
    category: "credential_assignment",
    pattern:
      /\b(?:password|passwd|pwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|app[_-]?secret|auth[_-]?token|private[_-]?key|webhook[_-]?secret|signing[_-]?secret)\s*(?:=|:|is)\s*["']?([A-Za-z0-9._~+/!@#$%^&*-]{10,})["']?/i,
    message: "Memory cannot store passwords or secret assignments.",
  },
];

const PLACEHOLDER_VALUE =
  /^(?:(?:your|example|placeholder|redacted|changeme|dummy|test)[_-].*|your|example|placeholder|redacted|changeme|dummy|<[^>]+>|\$\{[^}]+\}|\$[A-Z0-9_]+|x{6,}|\*{4,})$/i;

function isLuhnValid(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

const CARD_CANDIDATE_PATTERN = /(?<![A-Za-z0-9])(?:\d[ -]?){13,19}(?![A-Za-z0-9])/g;

function containsPaymentCardNumber(text: string): boolean {
  for (const match of text.matchAll(CARD_CANDIDATE_PATTERN)) {
    const raw = match[0].trim();
    // Skip ISO timestamps, simple numeric ranges, or pure repeated digits.
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) continue;
    const digits = raw.replace(/[ -]/g, "");
    if (digits.length < 13 || digits.length > 19) continue;
    if (/^(\d)\1+$/.test(digits)) continue;
    // Standard IIN prefixes: Visa (4), Mastercard (51-55, 2221-2720), Amex (34/37), Discover (6011/65), UnionPay (62), JCB (35).
    const looksLikeCardPrefix =
      digits.startsWith("4") ||
      /^5[1-5]/.test(digits) ||
      /^2(?:22[1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720)/.test(digits) ||
      /^3[47]/.test(digits) ||
      /^(?:6011|65|62|35)/.test(digits);
    if (!looksLikeCardPrefix) continue;
    if (isLuhnValid(digits)) return true;
  }
  return false;
}

export function checkBotMemorySecretGuard(content: string): BotMemorySecretGuardResult {
  for (const rule of SECRET_RULES) {
    const match = rule.pattern.exec(content);
    if (!match) continue;
    if (rule.category === "credential_assignment") {
      const captured = match[1]?.trim() ?? "";
      if (captured.length === 0 || PLACEHOLDER_VALUE.test(captured)) {
        continue;
      }
    }
    return {
      blocked: true,
      category: rule.category,
      message: rule.message,
    };
  }

  if (containsPaymentCardNumber(content)) {
    return {
      blocked: true,
      category: "payment_card",
      message: "Memory cannot store payment card numbers.",
    };
  }

  return { blocked: false };
}
