import { type ComputerRuntimeStatus, IsoDateTime } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { classifyComputerRuntimeNotice } from "./ComputerUseSettingsPanel.logic";

function makeStatus(overrides: Partial<ComputerRuntimeStatus> = {}): ComputerRuntimeStatus {
  return {
    available: true,
    platform: "darwin",
    binarySource: "remote",
    binaryPath: "/tmp/cua-driver",
    remoteAvailable: true,
    provisioning: false,
    downloadProgress: null,
    version: "cua-driver 0.76.3",
    permissions: {
      accessibility: true,
      screenRecording: true,
      macTccOwnerHint: "desktop-app",
      uiaReady: null,
      atSpiReady: null,
    },
    capabilities: {
      backgroundDelivery: true,
      accessibilityTree: true,
      screenshot: true,
    },
    effectiveDeliveryMode: "background",
    degradedReason: null,
    diagnostics: [],
    checkedAt: IsoDateTime.make("2026-12-29T00:00:00.000Z"),
    ...overrides,
  };
}

describe("classifyComputerRuntimeNotice", () => {
  it("hides redundant English diagnostics and enables focus refresh when macOS permissions are missing", () => {
    const desktopNotice = classifyComputerRuntimeNotice(
      makeStatus({
        available: false,
        permissions: {
          accessibility: false,
          screenRecording: false,
          macTccOwnerHint: "desktop-app",
          uiaReady: null,
          atSpiReady: null,
        },
        diagnostics: ["Grant Accessibility permission to AnyWork in macOS System Settings."],
      }),
    );
    expect(desktopNotice).toEqual({
      kind: "mac-permissions-missing-desktop",
      showRawDiagnostics: false,
      watchMacPermissionFocus: true,
    });

    const terminalNotice = classifyComputerRuntimeNotice(
      makeStatus({
        available: false,
        permissions: {
          accessibility: false,
          screenRecording: true,
          macTccOwnerHint: "terminal",
          uiaReady: null,
          atSpiReady: null,
        },
        diagnostics: [
          "Grant Accessibility permission to your terminal app in macOS System Settings.",
        ],
      }),
    );
    expect(terminalNotice).toEqual({
      kind: "mac-permissions-missing-terminal",
      showRawDiagnostics: false,
      watchMacPermissionFocus: true,
    });
  });

  it("keeps raw diagnostics visible when an installed driver binary cannot execute", () => {
    const notice = classifyComputerRuntimeNotice(
      makeStatus({
        available: false,
        version: null,
        diagnostics: ["Failed to execute cua-driver binary during runtime probe."],
      }),
    );
    expect(notice).toEqual({
      kind: "binary-unexecutable",
      showRawDiagnostics: true,
      watchMacPermissionFocus: false,
    });
  });

  it("stops watching window focus once both macOS permissions are granted", () => {
    const notice = classifyComputerRuntimeNotice(makeStatus());
    expect(notice).toEqual({
      kind: "ready",
      showRawDiagnostics: false,
      watchMacPermissionFocus: false,
    });
  });
});
