import type { EnvironmentId } from "@t3tools/contracts";
import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { CloudAuthContextValue } from "../../cloud/betterAuthClient";
import { AccountSettingsPanel } from "./AccountSettingsPanel";

interface MockState {
  auth: Partial<CloudAuthContextValue>;
  environments: {
    accountId: string | null;
    data: ReadonlyArray<RelayClientEnvironmentRecord> | null;
    error: string | null;
    isPending: boolean;
    refresh: () => void;
  };
  devices: {
    accountId: string | null;
    data: ReadonlyArray<RelayClientDeviceRecord> | null;
    error: string | null;
    isPending: boolean;
    refresh: () => void;
  };
  deregisterResult: { _tag: "Success"; value: undefined } | { _tag: "Failure"; cause: unknown };
  deregisterCalls: Array<{ readonly accountId: string; readonly environmentId: EnvironmentId }>;
  refreshDiscoveryCalls: number;
}

const mockState: MockState = vi.hoisted(() => ({
  auth: {},
  environments: {
    accountId: null,
    data: null,
    error: null,
    isPending: false,
    refresh: () => {},
  },
  devices: {
    accountId: null,
    data: null,
    error: null,
    isPending: false,
    refresh: () => {},
  },
  deregisterResult: { _tag: "Success" as const, value: undefined },
  deregisterCalls: [],
  refreshDiscoveryCalls: 0,
}));

const { DEREGISTER_TOKEN, REFRESH_DISCOVERY_TOKEN } = vi.hoisted(() => ({
  DEREGISTER_TOKEN: Symbol("deregister"),
  REFRESH_DISCOVERY_TOKEN: Symbol("refresh-discovery"),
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
  deregisterManagedRelayEnvironmentCommand: DEREGISTER_TOKEN,
  useManagedRelayEnvironments: () => mockState.environments,
  useManagedRelayDevices: () => mockState.devices,
}));

vi.mock("../../state/relay", () => ({
  relayEnvironmentDiscovery: {
    refreshAfterMutation: REFRESH_DISCOVERY_TOKEN,
  },
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => {
    if (command === DEREGISTER_TOKEN) {
      return async (input: {
        readonly accountId: string;
        readonly environmentId: EnvironmentId;
      }) => {
        mockState.deregisterCalls.push(input);
        return mockState.deregisterResult;
      };
    }
    if (command === REFRESH_DISCOVERY_TOKEN) {
      return async () => {
        mockState.refreshDiscoveryCalls += 1;
        return { _tag: "Success", value: undefined };
      };
    }
    return async () => ({ _tag: "Success", value: undefined });
  },
}));

function setup(overrides: Partial<MockState> = {}) {
  mockState.auth = overrides.auth ?? {};
  mockState.environments = overrides.environments ?? {
    accountId: null,
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  };
  mockState.devices = overrides.devices ?? {
    accountId: null,
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  };
  mockState.deregisterResult = overrides.deregisterResult ?? { _tag: "Success", value: undefined };
  mockState.deregisterCalls = [];
  mockState.refreshDiscoveryCalls = 0;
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

  it("renders profile, environments, mobile clients, and deregisters after confirmation", async () => {
    const signOut = vi.fn(async () => {});
    const refreshEnvironments = vi.fn();
    const refreshDevices = vi.fn();
    const environment: RelayClientEnvironmentRecord = {
      environmentId: "env-studio" as EnvironmentId,
      label: "Mac Studio",
      linkedAt: "2026-12-19T10:00:00.000Z",
      endpoint: {
        httpBaseUrl: "https://studio.connect.anywork.im",
        wsBaseUrl: "wss://studio.connect.anywork.im",
        providerKind: "iroh",
      },
    };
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
      environments: {
        accountId: "user-1",
        data: [environment],
        error: null,
        isPending: false,
        refresh: refreshEnvironments,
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
    await expect.element(screen.getByText("Mac Studio")).toBeVisible();
    await expect.element(screen.getByText("Clamours iPhone")).toBeVisible();
    await expect.element(screen.getByText("Push notifications: On")).toBeVisible();
    await expect.element(screen.getByText("Live Activities: Off")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Deregister" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/Mac Studio/)).toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: "Deregister" }));

    await vi.waitFor(() => {
      expect(mockState.deregisterCalls).toEqual([
        { accountId: "user-1", environmentId: "env-studio" },
      ]);
    });
    expect(refreshEnvironments).toHaveBeenCalledTimes(1);
    expect(mockState.refreshDiscoveryCalls).toBe(1);
    await expect.element(screen.getByText("No AnyWork Connect environments")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
