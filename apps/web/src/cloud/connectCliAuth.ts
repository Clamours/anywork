import { isHostedStaticApp } from "../hostedPairing";
import { hasCloudPublicConfig } from "./publicConfig";

export function connectCliAuthRoutesEnabled(): boolean {
  return isHostedStaticApp() && hasCloudPublicConfig();
}
