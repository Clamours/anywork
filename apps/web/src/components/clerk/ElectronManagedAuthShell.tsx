import type { ReactNode } from "react";

import BrowserManagedAuthShell from "./BrowserManagedAuthShell";

/** Electron shares the same Better Auth shell (token persistence uses desktopBridge.cloudAuth). */
export default function ElectronManagedAuthShell({
  children,
}: {
  readonly publishableKey?: string;
  readonly children: ReactNode;
}) {
  return <BrowserManagedAuthShell>{children}</BrowserManagedAuthShell>;
}
