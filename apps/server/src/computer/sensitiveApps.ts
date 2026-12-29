import {
  ComputerAutomationPolicyError,
  type ComputerAppIdentityKey,
  type ComputerUseSettings,
} from "@t3tools/contracts";

export interface AppIdentityInput {
  readonly bundleId?: string | null | undefined;
  readonly appName?: string | null | undefined;
  readonly executablePath?: string | null | undefined;
}

const PROTECTED_BUNDLE_ID_PREFIXES: ReadonlyArray<string> = [
  "com.apple.keychainaccess",
  "com.apple.passwords",
  "com.apple.securityagent",
  "com.apple.localauthentication",
  "com.1password.",
  "com.agilebits.onepassword",
  "com.bitwarden.",
  "org.keepassxc.",
  "in.sinew.enpass",
  "com.dashlane.",
  "com.lastpass.",
  "ch.protonmail.pass",
  "me.proton.pass",
];

const PROTECTED_APP_NAMES: ReadonlySet<string> = new Set([
  "keychain access",
  "passwords",
  "securityagent",
  "1password",
  "bitwarden",
  "keepassxc",
  "keepass",
  "enpass",
  "dashlane",
  "lastpass",
  "proton pass",
  "protonpass",
  "credentialuibroker",
  "consent",
  "lsass",
  "polkit-gnome-authentication-agent-1",
  "polkit-kde-authentication-agent-1",
]);

const PROTECTED_APP_NAME_PREFIXES: ReadonlyArray<string> = [
  "keychain access",
  "securityagent",
  "1password",
  "bitwarden",
  "keepass",
  "enpass",
  "dashlane",
  "lastpass",
  "proton pass",
  "protonpass",
];

function matchesProtectedNamePrefix(candidate: string): boolean {
  return PROTECTED_APP_NAME_PREFIXES.some((prefix) => {
    if (candidate === prefix) return true;
    if (!candidate.startsWith(prefix)) return false;
    return /^[\s._\-0-9]/u.test(candidate.slice(prefix.length));
  });
}

function stripBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/u, "");
  const slashIndex = normalized.lastIndexOf("/");
  const base = slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
  return base
    .replace(/\.(?:exe|app|bin|cmd|bat)$/iu, "")
    .trim()
    .toLowerCase();
}

export function normalizeAppIdentityKey(input: AppIdentityInput): ComputerAppIdentityKey {
  const bundleId = input.bundleId?.trim().toLowerCase();
  if (bundleId) return bundleId;
  const executable = input.executablePath?.trim();
  if (executable) {
    const base = stripBasename(executable);
    if (base) return base;
  }
  const appName = input.appName?.trim().toLowerCase();
  if (appName) {
    const base = stripBasename(appName);
    if (base) return base;
  }
  return "unknown";
}

function normalizePolicyEntry(entry: string): string {
  return entry.trim().toLowerCase();
}

export function isProtectedSensitiveApp(input: {
  readonly appKey: string;
  readonly appName?: string | null | undefined;
  readonly bundleId?: string | null | undefined;
}): boolean {
  const candidates = [
    input.appKey.trim().toLowerCase(),
    input.bundleId?.trim().toLowerCase() ?? "",
    input.appName ? stripBasename(input.appName) : "",
    input.appName?.trim().toLowerCase() ?? "",
  ].filter((value) => value.length > 0);

  for (const candidate of candidates) {
    if (PROTECTED_APP_NAMES.has(candidate) || matchesProtectedNamePrefix(candidate)) {
      return true;
    }
    if (
      PROTECTED_BUNDLE_ID_PREFIXES.some(
        (prefix) => candidate === prefix || candidate.startsWith(prefix),
      )
    ) {
      return true;
    }
  }
  return false;
}

function matchesAppRuleList(
  list: ReadonlyArray<string>,
  target: {
    readonly appKey: string;
    readonly appName?: string | null | undefined;
    readonly bundleId?: string | null | undefined;
  },
): boolean {
  const targetKeys = new Set(
    [
      target.appKey.trim().toLowerCase(),
      target.bundleId?.trim().toLowerCase() ?? "",
      target.appName?.trim().toLowerCase() ?? "",
      target.appName ? stripBasename(target.appName) : "",
    ].filter((value) => value.length > 0),
  );
  for (const rawEntry of list) {
    const entry = normalizePolicyEntry(rawEntry);
    if (!entry) continue;
    if (targetKeys.has(entry) || targetKeys.has(stripBasename(entry))) {
      return true;
    }
  }
  return false;
}

export function evaluateAppPolicy(input: {
  readonly appKey: string;
  readonly appName?: string | null | undefined;
  readonly bundleId?: string | null | undefined;
  readonly settings: Pick<ComputerUseSettings, "appPolicyMode" | "allowedApps" | "blockedApps">;
}):
  | { readonly allowed: true }
  | { readonly allowed: false; readonly error: ComputerAutomationPolicyError } {
  const displayName = input.appName?.trim() || input.appKey;
  if (isProtectedSensitiveApp(input)) {
    return {
      allowed: false,
      error: new ComputerAutomationPolicyError({
        code: "protected_app",
        appName: displayName,
        appKey: input.appKey,
        detail: `${displayName} is protected by AnyWork's built-in sensitive app policy and cannot be inspected or controlled.`,
      }),
    };
  }

  if (input.settings.appPolicyMode === "allowlist") {
    if (!matchesAppRuleList(input.settings.allowedApps, input)) {
      return {
        allowed: false,
        error: new ComputerAutomationPolicyError({
          code: "not_in_allowlist",
          appName: displayName,
          appKey: input.appKey,
          detail: `${displayName} (${input.appKey}) is not in the Computer Use allowlist.`,
        }),
      };
    }
    return { allowed: true };
  }

  if (matchesAppRuleList(input.settings.blockedApps, input)) {
    return {
      allowed: false,
      error: new ComputerAutomationPolicyError({
        code: "in_blocklist",
        appName: displayName,
        appKey: input.appKey,
        detail: `${displayName} (${input.appKey}) is blocked by the Computer Use blocklist.`,
      }),
    };
  }

  return { allowed: true };
}
