import type { ServerConfig } from "../config.ts";

export function isServerBotsFeatureEnabled(
  config: Pick<ServerConfig["Service"], "devUrl">,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const normalized = env.ANYWORK_FEATURE_BOTS?.trim().toLowerCase() ?? "";
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  return config.devUrl !== undefined || env.ANYWORK_BUILT_DEV === "1";
}
