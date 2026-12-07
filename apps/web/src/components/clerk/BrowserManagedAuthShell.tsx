import type { ReactNode } from "react";

import { CloudAuthProvider } from "../../cloud/betterAuthClient";
import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";
import { CloudAccountDialog } from "../cloud/CloudAccountDialog";
import { CloudSignInDialog } from "../cloud/CloudSignInDialog";

/** Lazy-loaded Better Auth shell so cloudless local mode stays free of cloud auth UI. */
export default function BrowserManagedAuthShell({
  children,
}: {
  readonly publishableKey?: string;
  readonly children: ReactNode;
}) {
  return (
    <CloudAuthProvider>
      <ManagedRelayAuthProvider>
        {children}
        <CloudSignInDialog />
        <CloudAccountDialog />
      </ManagedRelayAuthProvider>
    </CloudAuthProvider>
  );
}
