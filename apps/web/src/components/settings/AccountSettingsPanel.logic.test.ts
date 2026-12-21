import type { EnvironmentId } from "@t3tools/contracts";
import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { describe, expect, it } from "vite-plus/test";

import {
  accountAvatarInitials,
  accountEnvironmentEndpointLabel,
  accountEnvironmentLinkedAtLabel,
  mobileClientNotificationDetail,
  mobileClientPlatformLabel,
  mobileClientUpdatedAtLabel,
} from "./AccountSettingsPanel.logic";

function makeDevice(overrides: Partial<RelayClientDeviceRecord> = {}): RelayClientDeviceRecord {
  return {
    deviceId: "device-1",
    label: "iPhone 16 Pro",
    platform: "ios",
    iosMajorVersion: 18,
    appVersion: "1.2.0",
    notifications: {
      enabled: true,
      notifyOnApproval: true,
      notifyOnInput: false,
      notifyOnCompletion: true,
      notifyOnFailure: false,
    },
    liveActivities: {
      enabled: true,
    },
    updatedAt: "2026-12-20T08:00:00.000Z",
    ...overrides,
  };
}

function makeEnvironment(
  providerKind: RelayClientEnvironmentRecord["endpoint"]["providerKind"],
): RelayClientEnvironmentRecord {
  return {
    environmentId: "env-1" as EnvironmentId,
    label: "MacBook Pro",
    linkedAt: "2026-12-19T10:00:00.000Z",
    endpoint: {
      httpBaseUrl: "https://env-1.connect.anywork.im",
      wsBaseUrl: "wss://env-1.connect.anywork.im",
      providerKind,
    },
  };
}

describe("AccountSettingsPanel.logic", () => {
  it("computes avatar initials from multi-word names, single names, emails, and empty fallbacks", () => {
    expect(accountAvatarInitials("Ada Lovelace", "ada@example.com")).toBe("AL");
    expect(accountAvatarInitials("铭轩李", "ming@example.com")).toBe("铭轩");
    expect(accountAvatarInitials(null, "clamours@example.com")).toBe("CL");
    expect(accountAvatarInitials("   ", "")).toBe("A");
  });

  it("formats environment link dates and endpoint labels", () => {
    expect(accountEnvironmentLinkedAtLabel("not-a-date")).toBe("Link date unavailable");
    expect(accountEnvironmentLinkedAtLabel("2026-12-19T10:00:00.000Z")).toMatch(/^Linked /);
    expect(accountEnvironmentEndpointLabel(makeEnvironment("iroh"))).toBe("Managed tunnel");
    expect(accountEnvironmentEndpointLabel(makeEnvironment("cloudflare_tunnel"))).toBe(
      "Managed tunnel",
    );
    expect(accountEnvironmentEndpointLabel(makeEnvironment("manual"))).toBe(
      "Activity publishing only",
    );
  });

  it("formats mobile client platform labels, notification details, and update timestamps", () => {
    expect(mobileClientPlatformLabel(makeDevice())).toBe("iOS 18 · AnyWork 1.2.0");
    expect(
      mobileClientPlatformLabel(
        makeDevice({ platform: "ios", iosMajorVersion: null, appVersion: null }),
      ),
    ).toBe("iOS");
    expect(
      mobileClientPlatformLabel(
        makeDevice({ platform: "android", iosMajorVersion: null, appVersion: "2.0.0" }),
      ),
    ).toBe("Android · AnyWork 2.0.0");

    expect(mobileClientNotificationDetail(makeDevice())).toBe(
      "Alerts enabled for approvals, completions.",
    );
    expect(
      mobileClientNotificationDetail(
        makeDevice({
          notifications: {
            enabled: false,
            notifyOnApproval: true,
            notifyOnInput: true,
            notifyOnCompletion: true,
            notifyOnFailure: true,
          },
        }),
      ),
    ).toBe("Push notifications are disabled on this device.");
    expect(
      mobileClientNotificationDetail(
        makeDevice({
          notifications: {
            enabled: true,
            notifyOnApproval: false,
            notifyOnInput: false,
            notifyOnCompletion: false,
            notifyOnFailure: false,
          },
        }),
      ),
    ).toBe("Push notifications are enabled, but no alert types are selected.");

    expect(mobileClientUpdatedAtLabel("invalid")).toBe("Update time unavailable");
    expect(mobileClientUpdatedAtLabel("2026-12-20T08:00:00.000Z")).toMatch(/^Updated /);
  });
});
