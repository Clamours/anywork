import { type ConnectAuthorizeRequest } from "@t3tools/shared/connectAuth";

import { isHostedStaticApp } from "../hostedPairing";
import { hasCloudPublicConfig, resolveCloudPublicConfig } from "./publicConfig";

export function connectCliAuthRoutesEnabled(): boolean {
  return isHostedStaticApp() && hasCloudPublicConfig();
}

export function buildConnectCliClerkAuthorizeUrl(_request: ConnectAuthorizeRequest): string | null {
  const { authBaseUrl } = resolveCloudPublicConfig();
  return authBaseUrl ? `${authBaseUrl}/device` : null;
}

export function connectCliSignInRedirectUrl(
  _request: ConnectAuthorizeRequest,
  currentHref: string,
): string {
  return currentHref;
}
