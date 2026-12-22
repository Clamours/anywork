import type { EnvironmentId } from "@t3tools/contracts";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { EnvironmentPresentation } from "../../state/environments";
import { ConnectionsSettings } from "./ConnectionsSettings";

interface MockState {
  environments: ReadonlyArray<EnvironmentPresentation>;
  primaryEnvironment: EnvironmentPresentation | null;
  relayEnvironments: Map<
    string,
    {
      readonly environment: RelayClientEnvironmentRecord;
      readonly availability: "online" | "offline" | "checking" | "error";
      readonly status: Option.Option<never>;
      readonly error: Option.Option<never>;
    }
  >;
  accountId: string | null;
  deregisterCalls: Array<{ readonly accountId: string; readonly environmentId: EnvironmentId }>;
  removeCalls: Array<EnvironmentId>;
  retryCalls: Array<EnvironmentId>;
}

const mockState: MockState = vi.hoisted(() => ({
  environments: [],
  primaryEnvironment: null,
  relayEnvironments: new Map(),
  accountId: "user-1",
  deregisterCalls: [],
  removeCalls: [],
  retryCalls: [],
}));

const {
  DEREGISTER_TOKEN,
  REMOVE_ENV_TOKEN,
  RETRY_ENV_TOKEN,
  REFRESH_DISCOVERY_TOKEN,
  REFRESH_AFTER_MUTATION_TOKEN,
} = vi.hoisted(() => ({
  DEREGISTER_TOKEN: Symbol("deregister"),
  REMOVE_ENV_TOKEN: Symbol("remove-env"),
  RETRY_ENV_TOKEN: Symbol("retry-env"),
  REFRESH_DISCOVERY_TOKEN: Symbol("refresh-discovery"),
  REFRESH_AFTER_MUTATION_TOKEN: Symbol("refresh-after-mutation"),
}));

vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown) => {
      if (atom === "managed-relay-session-atom") {
        return mockState.accountId ? { accountId: mockState.accountId } : null;
      }
      if (typeof atom === "string" && atom.startsWith("env-update:")) {
        return { status: "idle" };
      }
      if (typeof atom === "string" && atom.startsWith("env-updates:")) {
        return mockState.environments
          .filter((env) => env.entry.target._tag !== "PrimaryConnectionTarget")
          .map(() => ({ status: "idle" }));
      }
      return actual.useAtomValue(atom as never);
    },
  };
});

vi.mock("@t3tools/client-runtime/relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/relay")>()),
  managedRelaySessionAtom: "managed-relay-session-atom",
}));

vi.mock("~/cloud/publicConfig", () => ({
  hasCloudPublicConfig: () => true,
  resolveCloudPublicConfig: () => ({
    clerkPublishableKey: null,
    clerkJwtTemplate: null,
    relayUrl: "https://connect.anywork.im",
    authBaseUrl: "https://connect.anywork.im/api/auth",
  }),
  resolveRelayClerkTokenOptions: () => ({}),
}));

vi.mock("~/cloud/betterAuthClient", () => ({
  useCloudAuth: () => ({
    status: "ready",
    isLoaded: true,
    isSignedIn: true,
    userId: mockState.accountId,
    user: {
      id: "user-1",
      name: "Test User",
      email: "test@example.com",
      image: null,
    },
    openSignIn: vi.fn(),
    signOut: vi.fn(async () => {}),
    retry: vi.fn(),
  }),
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: mockState.accountId,
    getToken: async () => "token",
  }),
}));

vi.mock("~/cloud/managedRelayState", () => ({
  deregisterManagedRelayEnvironmentCommand: DEREGISTER_TOKEN,
  refreshManagedRelayEnvironments: vi.fn(),
}));

vi.mock("~/cloud/useCloudLinkController", () => ({
  useCloudLinkController: () => ({
    isSignedIn: true,
    linkState: {
      data: {
        linked: true,
        cloudUserId: "user-1",
        managedTunnelActive: true,
        publishAgentActivity: false,
        holdWebhooksWhileOffline: false,
        reachability: { status: "reachable", readyConnections: 1, protocol: "iroh-quic" },
      },
      error: null,
      isPending: false,
      refresh: vi.fn(),
    },
    linkRevoked: false,
    managedTunnelActive: true,
    managedTunnelOutOfSync: false,
    publishAgentActivity: false,
    holdWebhooksWhileOffline: false,
    operationError: null,
    needsRelayConfiguration: () => false,
    reconcileCloudState: vi.fn(async () => true),
  }),
}));

vi.mock("~/cloud/useT3ConnectTurnOn", () => ({
  useT3ConnectTurnOn: () => ({ kind: "direct" }),
}));

vi.mock("~/state/entities", () => ({
  useServerConfigs: () => [],
  useProjects: () => [],
}));

vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({ environments: mockState.environments }),
  usePrimaryEnvironment: () => mockState.primaryEnvironment,
  usePrimaryEnvironmentId: () => mockState.primaryEnvironment?.environmentId ?? null,
  useRelayEnvironmentDiscovery: () => ({
    environments: mockState.relayEnvironments,
    listed: true,
    refreshing: false,
    offline: false,
    error: { _tag: "None" },
  }),
}));

vi.mock("~/state/peerLinks", () => ({
  usePeerLinkHosts: () => [],
}));

vi.mock("~/state/relay", () => ({
  relayEnvironmentDiscovery: {
    refresh: REFRESH_DISCOVERY_TOKEN,
    refreshAfterMutation: REFRESH_AFTER_MUTATION_TOKEN,
  },
}));

vi.mock("~/state/server", () => ({
  environmentUpdateStatesAtom: (key: string) => `env-updates:${key}`,
  environmentServerConfigsAtom: null,
  updateOutdatedServer: Symbol("update-outdated"),
  serverEnvironment: {
    updateStateAtom: (id: EnvironmentId) => `env-update:${id}`,
  },
}));

vi.mock("~/state/session", () => ({
  environmentSession: {},
  environmentSessionStatesAtom: null,
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => [],
  useEnvironmentCanConfigureRelay: () => true,
  readEnvironmentCanConfigureRelay: () => true,
  useEnvironmentSessionState: () => ({
    data: { authenticated: true, permissions: ["access:read", "access:write"] },
    hasError: false,
    isPending: false,
  }),
  usePreparedConnection: () => ({ _tag: "None" }),
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));

vi.mock("~/state/managedPolicy", () => ({
  useManagedPolicy: () => undefined,
}));

vi.mock("~/state/desktopUpdate", () => ({
  useDesktopUpdateState: () => null,
}));

vi.mock("~/state/auth", () => ({
  authEnvironment: {
    accessChanges: () => null,
    revokePairingLink: Symbol("revoke-link"),
    revokeClient: Symbol("revoke-client"),
    revokeOtherClients: Symbol("revoke-other"),
  },
}));

vi.mock("~/state/desktopNetworkAccess", () => ({
  desktopNetworkAccessStateAtom: null,
  refreshDesktopNetworkAccessState: vi.fn(),
}));

vi.mock("~/state/desktopWslState", () => ({
  desktopWslAccessStateAtom: null,
  refreshDesktopWslState: vi.fn(),
}));

vi.mock("~/connection/catalog", () => ({
  environmentCatalog: {
    remove: REMOVE_ENV_TOKEN,
    setEnabled: Symbol("set-enabled"),
    retryNow: RETRY_ENV_TOKEN,
    register: Symbol("register"),
  },
}));

vi.mock("~/hooks/useSettings", () => ({
  PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE: "Unavailable",
  usePrimarySettingsAvailable: () => true,
  useUpdateEnvironmentSettings: () => vi.fn(),
  useUpdatePrimarySettings: () => vi.fn(),
  persistClientSettingsPatch: vi.fn(),
  persistClientSettingsUpdate: vi.fn(),
  updateClientSettings: vi.fn(),
  getClientSettings: () => ({}),
  useClientSettings: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector({}) : {},
  useMergedSettings: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector({}) : {},
  usePrimarySettings: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector({}) : {},
  useEnvironmentSettings: (
    _environmentId: unknown,
    selector?: (s: Record<string, unknown>) => unknown,
  ) => (selector ? selector({}) : {}),
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => {
    if (command === DEREGISTER_TOKEN) {
      return async (input: {
        readonly accountId: string;
        readonly environmentId: EnvironmentId;
      }) => {
        mockState.deregisterCalls.push(input);
        return { _tag: "Success" as const, value: undefined };
      };
    }
    if (command === REMOVE_ENV_TOKEN) {
      return async (environmentId: EnvironmentId) => {
        mockState.removeCalls.push(environmentId);
        return { _tag: "Success" as const, value: undefined };
      };
    }
    if (command === RETRY_ENV_TOKEN) {
      return async (environmentId: EnvironmentId) => {
        mockState.retryCalls.push(environmentId);
        return { _tag: "Success" as const, value: undefined };
      };
    }
    return async () => ({ _tag: "Success" as const, value: undefined });
  },
}));

vi.mock("../ServerUpdateAction", () => ({
  OutdatedServerUpdateAction: () => null,
  ServerUpdateAction: () => null,
  ServerUpdateProgress: () => null,
  ServerUpdatesAction: () => null,
}));

vi.mock("./SettingsScopeSentence", () => ({
  SettingsScopeSentence: () => null,
}));

vi.mock("./useScopedSettings", () => ({
  useClearProjectOverrides: () => vi.fn(),
  useClearScopedSettings: () => vi.fn(),
}));

vi.mock("./LinkedEnvironmentsSettings", () => ({
  LinkedEnvironmentsSettings: () => null,
}));

vi.mock("./AddEnvironmentDialog", () => ({
  AddEnvironmentDialog: () => null,
}));

vi.mock("./EnvironmentIconPicker", () => ({
  EnvironmentIconMenu: () => null,
}));

vi.mock("./AuthorizedClientsSettings", () => ({
  AuthorizedClientsHeaderAction: () => null,
  PairingClientsList: () => null,
}));

vi.mock("./ConnectionDiagnosisDetails", () => ({
  useConnectionDiagnosis: () => ({
    diagnosis: null,
    state: { phase: "idle", attempt: 0 },
    relayOnly: false,
  }),
  ConnectionDiagnosisSummary: () => null,
  ConnectionDiagnosisPanel: () => null,
}));

function makePrimaryEnvironment(): EnvironmentPresentation {
  return {
    environmentId: "env-local" as EnvironmentId,
    label: "MacBook Pro",
    displayUrl: "http://127.0.0.1:13773/",
    relayManaged: false,
    entry: {
      environmentId: "env-local" as EnvironmentId,
      enabled: true,
      target: { _tag: "PrimaryConnectionTarget" },
      profile: Option.none(),
      routes: [],
    },
    connection: {
      phase: "connected",
      error: null,
      traceId: null,
    },
    serverConfig: {
      environment: {
        environmentId: "env-local" as EnvironmentId,
        label: "MacBook Pro",
        serverVersion: "0.1.0-alpha.1",
        platform: { os: "darwin", arch: "arm64" },
        capabilities: {
          previewTunnelSetting: true,
        },
      },
      settings: {
        requireConnectDeviceApproval: false,
        enablePreviewTunnel: true,
      },
    },
  } as unknown as EnvironmentPresentation;
}

function makeRemoteEnvironment(): EnvironmentPresentation {
  return {
    environmentId: "env-remote" as EnvironmentId,
    label: "bcc-bj-f-a800-133",
    displayUrl: null,
    relayManaged: true,
    entry: {
      environmentId: "env-remote" as EnvironmentId,
      enabled: true,
      target: {
        _tag: "RelayConnectionTarget",
        environmentId: "env-remote" as EnvironmentId,
        label: "bcc-bj-f-a800-133",
      },
      profile: Option.none(),
      routes: [
        {
          target: {
            _tag: "RelayConnectionTarget",
            environmentId: "env-remote" as EnvironmentId,
            label: "bcc-bj-f-a800-133",
          },
          learned: false,
        },
      ],
    },
    connection: {
      phase: "error",
      error: null,
      traceId: null,
    },
    serverConfig: null,
  } as unknown as EnvironmentPresentation;
}

function setup() {
  const primary = makePrimaryEnvironment();
  const remote = makeRemoteEnvironment();
  mockState.primaryEnvironment = primary;
  mockState.environments = [primary, remote];
  mockState.accountId = "user-1";
  mockState.deregisterCalls = [];
  mockState.removeCalls = [];
  mockState.retryCalls = [];
  mockState.relayEnvironments = new Map([
    [
      "env-local",
      {
        environment: {
          environmentId: "env-local" as EnvironmentId,
          label: "MacBook Pro",
          linkedAt: "2026-12-07T00:00:00.000Z",
          endpoint: {
            httpBaseUrl: "https://local.connect.anywork.im",
            wsBaseUrl: "wss://local.connect.anywork.im",
            providerKind: "iroh",
          },
        },
        availability: "online",
        status: Option.none(),
        error: Option.none(),
      },
    ],
    [
      "env-remote",
      {
        environment: {
          environmentId: "env-remote" as EnvironmentId,
          label: "bcc-bj-f-a800-133",
          linkedAt: "2026-12-07T00:00:00.000Z",
          endpoint: {
            httpBaseUrl: "https://remote.connect.anywork.im",
            wsBaseUrl: "wss://remote.connect.anywork.im",
            providerKind: "iroh",
          },
        },
        availability: "offline",
        status: Option.none(),
        error: Option.none(),
      },
    ],
  ]);
}

describe("ConnectionsSettings", () => {
  it("lists This machine and remote environments together, switches details on row selection, and offers remove and deregister inline", async () => {
    setup();
    await using screen = await render(<ConnectionsSettings />, { router: "/settings/connections" });

    await expect.element(screen.getByText("MacBook Pro")).toBeVisible();
    await expect.element(screen.getByText("This machine")).toBeVisible();
    await expect.element(screen.getByText("bcc-bj-f-a800-133")).toBeVisible();
    await expect.element(screen.getByText("Remote access · MacBook Pro")).toBeVisible();
    await expect.element(screen.getByText("Authorized clients")).toBeVisible();
    expect(screen.getByText("Showing access for").query()).toBeNull();

    // Selecting the disconnected remote environment updates the detail panel below.
    await userEvent.click(screen.getByRole("button", { name: "Manage bcc-bj-f-a800-133" }));
    await expect.element(screen.getByText("Remote access · bcc-bj-f-a800-133")).toBeVisible();
    await expect.element(screen.getByText("bcc-bj-f-a800-133 is not connected")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockState.retryCalls).toEqual(["env-remote"]);

    // Removing a cloud-registered remote environment offers Remove and deregister in-place.
    await userEvent.click(
      screen.getByRole("button", { name: "More actions for bcc-bj-f-a800-133" }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Remove from this device…" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Remove and deregister" }));

    await vi.waitFor(() => {
      expect(mockState.deregisterCalls).toEqual([
        { accountId: "user-1", environmentId: "env-remote" },
      ]);
      expect(mockState.removeCalls).toEqual(["env-remote"]);
    });
  });

  it("deregisters This machine from AnyWork Connect through its row menu", async () => {
    setup();
    await using screen = await render(<ConnectionsSettings />, { router: "/settings/connections" });

    await userEvent.click(screen.getByRole("button", { name: "More actions for MacBook Pro" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Deregister from AnyWork Connect…" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/MacBook Pro/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Deregister" }));

    await vi.waitFor(() => {
      expect(mockState.deregisterCalls).toEqual([
        { accountId: "user-1", environmentId: "env-local" },
      ]);
    });
  });
});
