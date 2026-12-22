import type { RelayClientDeviceRecord } from "@t3tools/contracts/relay";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { CloudAuthContextValue } from "../../cloud/betterAuthClient";
import { AccountSettingsPanel } from "./AccountSettingsPanel";

interface MockState {
  auth: Partial<CloudAuthContextValue>;
  devices: {
    accountId: string | null;
    data: ReadonlyArray<RelayClientDeviceRecord> | null;
    error: string | null;
    isPending: boolean;
    refresh: () => void;
  };
}

const mockState: MockState = vi.hoisted(() => ({
  auth: {},
  devices: {
    accountId: null,
    data: null,
    error: null,
    isPending: false,
    refresh: () => {},
  },
}));

vi.mock("../../cloud/betterAuthClient", () => ({
  useCloudAuth: () => ({
    status: "ready",
    isLoaded: true,
    isSignedIn: false,
    userId: null,
    user: null,
    providers: { emailPassword: true, google: false, deviceAuthorization: true },
    accountSource: { addListener: () => () => {}, getToken: async () => null },
    signInOpen: false,
    signInReturnUrl: null,
    openSignIn: vi.fn(),
    closeSignIn: vi.fn(),
    getToken: async () => null,
    refreshSession: async () => {},
    retry: vi.fn(),
    signInWithEmail: async () => ({ ok: false }),
    signUpWithEmail: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signOut: vi.fn(async () => {}),
    verifyDeviceCode: async () => ({ ok: false }),
    approveDeviceCode: async () => ({ ok: false }),
    denyDeviceCode: async () => ({ ok: false }),
    ...mockState.auth,
  }),
}));

vi.mock("../../cloud/managedRelayState", () => ({
  useManagedRelayDevices: () => mockState.devices,
}));

function setup(overrides: Partial<MockState> = {}) {
  mockState.auth = overrides.auth ?? {};
  mockState.devices = overrides.devices ?? {
    accountId: null,
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  };
}

describe("AccountSettingsPanel", () => {
  it("shows a sign-in row when signed out and opens the sign-in dialog", async () => {
    const openSignIn = vi.fn();
    setup({
      auth: {
        status: "ready",
        isSignedIn: false,
        user: null,
        openSignIn,
      },
    });

    await using screen = await render(<AccountSettingsPanel />, { router: "/settings/account" });

    await expect.element(screen.getByText("Sign in to AnyWork Connect")).toBeVisible();
    expect(screen.getByText("Mobile clients").query()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(openSignIn).toHaveBeenCalledTimes(1);
  });

  it("shows a retry action when AnyWork Connect cannot be reached", async () => {
    const retry = vi.fn();
    setup({
      auth: {
        status: "error",
        isSignedIn: false,
        user: null,
        retry,
      },
    });

    await using screen = await render(<AccountSettingsPanel />, { router: "/settings/account" });

    await expect.element(screen.getByText("Could not reach AnyWork Connect")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("renders profile and mobile clients, refreshes devices, and signs out", async () => {
    const signOut = vi.fn(async () => {});
    const refreshDevices = vi.fn();
    const device: RelayClientDeviceRecord = {
      deviceId: "ios-1",
      label: "Clamours iPhone",
      platform: "ios",
      iosMajorVersion: 18,
      appVersion: "1.4.0",
      notifications: {
        enabled: true,
        notifyOnApproval: true,
        notifyOnInput: false,
        notifyOnCompletion: true,
        notifyOnFailure: false,
      },
      liveActivities: {
        enabled: false,
      },
      updatedAt: "2026-12-20T08:00:00.000Z",
    };

    setup({
      auth: {
        status: "ready",
        isSignedIn: true,
        userId: "user-1",
        user: {
          id: "user-1",
          name: "铭轩李",
          email: "clamours0546@gmail.com",
          image: null,
        },
        signOut,
      },
      devices: {
        accountId: "user-1",
        data: [device],
        error: null,
        isPending: false,
        refresh: refreshDevices,
      },
    });

    await using screen = await render(<AccountSettingsPanel />, { router: "/settings/account" });

    await expect.element(screen.getByText("铭轩李")).toBeVisible();
    await expect.element(screen.getByText("clamours0546@gmail.com")).toBeVisible();
    await expect.element(screen.getByText("铭轩")).toBeVisible();
    await expect.element(screen.getByText("Clamours iPhone")).toBeVisible();
    await expect.element(screen.getByText("Push notifications: On")).toBeVisible();
    await expect.element(screen.getByText("Live Activities: Off")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(refreshDevices).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
