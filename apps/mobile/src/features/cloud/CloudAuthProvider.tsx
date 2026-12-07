import type { ReactNode } from "react";

import { bootstrapMobileCloudAuth, mobileCloudAuthSource } from "./betterAuthClient";
import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";
import { resolveCloudPublicConfig } from "./publicConfig";

const cloudConfig = resolveCloudPublicConfig();
const relayUrl = cloudConfig.relay.url;

if (relayUrl) {
  cloudAccountService.attach(mobileCloudAuthSource);
  bootstrapMobileCloudAuth();
} else {
  // Without cloud config no account can ever activate, so drop anything a
  // previous build with cloud enabled left registered.
  deactivateCloudRelayAccount();
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  return props.children;
}
