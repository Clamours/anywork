// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;

export const isSecretsFeatureEnabled = ["1", "true"].includes(
  import.meta.env.ANYWORK_FEATURE_SECRETS?.trim().toLowerCase() ?? "",
);

export function resolveBotsFeatureEnabled(
  rawValue: string | undefined,
  isDevelopment: boolean,
): boolean {
  const normalized = rawValue?.trim().toLowerCase() ?? "";
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  return isDevelopment;
}

export const isBotsFeatureEnabled = resolveBotsFeatureEnabled(
  import.meta.env.ANYWORK_FEATURE_BOTS,
  import.meta.env.DEV || import.meta.env.VITE_RELEASE_CHANNEL === "dev",
);
