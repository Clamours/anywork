import type { ComputerRuntimeStatus } from "@t3tools/contracts";

export type ComputerRuntimeNoticeKind =
  | "missing-remote-available"
  | "missing-no-remote"
  | "ready"
  | "binary-unexecutable"
  | "mac-permissions-missing-desktop"
  | "mac-permissions-missing-terminal"
  | "win-uia-unavailable"
  | "linux-no-display"
  | "linux-at-spi-unavailable"
  | "unsupported-platform"
  | "generic-setup-required";

export interface ComputerRuntimeNotice {
  readonly kind: ComputerRuntimeNoticeKind;
  readonly showRawDiagnostics: boolean;
  readonly watchMacPermissionFocus: boolean;
}

export function classifyComputerRuntimeNotice(
  status: ComputerRuntimeStatus,
): ComputerRuntimeNotice {
  const watchMacPermissionFocus =
    status.platform === "darwin" &&
    status.binarySource !== "missing" &&
    status.version !== null &&
    (status.permissions.accessibility !== true || status.permissions.screenRecording !== true);

  if (status.binarySource === "missing") {
    return {
      kind: status.remoteAvailable ? "missing-remote-available" : "missing-no-remote",
      showRawDiagnostics: false,
      watchMacPermissionFocus: false,
    };
  }

  if (status.available) {
    return {
      kind: "ready",
      showRawDiagnostics: false,
      watchMacPermissionFocus,
    };
  }

  if (status.version === null) {
    return {
      kind: "binary-unexecutable",
      showRawDiagnostics: status.diagnostics.length > 0,
      watchMacPermissionFocus: false,
    };
  }

  if (
    status.platform === "darwin" &&
    (status.permissions.accessibility === false || status.permissions.screenRecording === false)
  ) {
    return {
      kind:
        status.permissions.macTccOwnerHint === "terminal"
          ? "mac-permissions-missing-terminal"
          : "mac-permissions-missing-desktop",
      showRawDiagnostics: false,
      watchMacPermissionFocus: true,
    };
  }

  if (status.platform === "win32" && status.permissions.uiaReady === false) {
    return {
      kind: "win-uia-unavailable",
      showRawDiagnostics: false,
      watchMacPermissionFocus: false,
    };
  }

  if (status.platform === "linux") {
    if (status.permissions.linuxDisplayServer === "unknown") {
      return {
        kind: "linux-no-display",
        showRawDiagnostics: false,
        watchMacPermissionFocus: false,
      };
    }
    if (status.permissions.atSpiReady === false) {
      return {
        kind: "linux-at-spi-unavailable",
        showRawDiagnostics: false,
        watchMacPermissionFocus: false,
      };
    }
  }

  if (status.platform === "other") {
    return {
      kind: "unsupported-platform",
      showRawDiagnostics: false,
      watchMacPermissionFocus: false,
    };
  }

  return {
    kind: "generic-setup-required",
    showRawDiagnostics: status.diagnostics.length > 0,
    watchMacPermissionFocus,
  };
}
