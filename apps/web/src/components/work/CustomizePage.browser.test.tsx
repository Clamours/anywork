import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ManagedSkillSlug,
  McpConnectorId,
  PluginId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedSkillListResult,
  type McpConnectorListResult,
  type PluginPackageListResult,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { CustomizePage, type CustomizeRouteSearch } from "./CustomizePage";

const environmentId = EnvironmentId.make("local");
const secondEnvId = EnvironmentId.make("remote");

const testState = vi.hoisted(() => ({
  multiEnv: false,
  withPackage: false,
}));

const permissionAtoms = new Map<string, Atom.Writable<boolean>>();
const connectorsAtom = Atom.make<AsyncResult.AsyncResult<McpConnectorListResult, Error>>(
  AsyncResult.success({ connectors: [], catalog: [] }),
);
const packagesAtom = Atom.make<AsyncResult.AsyncResult<PluginPackageListResult, Error>>(
  AsyncResult.success({ packages: [] }),
);
const skillsAtom = Atom.make<AsyncResult.AsyncResult<ManagedSkillListResult, Error>>(
  AsyncResult.success({ skills: [] }),
);
const settingsAtom = Atom.make(DEFAULT_SERVER_SETTINGS);

function makeProvider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly skills: ServerProvider["skills"];
}): ServerProvider {
  return {
    driver: ProviderDriverKind.make(input.driver),
    instanceId: ProviderInstanceId.make(input.instanceId),
    displayName: input.displayName,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T00:00:00.000Z",
    slashCommands: [],
    skills: input.skills,
    workspaceSnapshots: [],
    models: [],
  };
}

function makeFixtures(registry: AtomRegistry.AtomRegistry) {
  const pkgId = PluginId.make("team-kit");
  const connectorId = McpConnectorId.make("notion");
  const managedSkill = {
    id: "personal:weekly-brief",
    slug: ManagedSkillSlug.make("weekly-brief"),
    displayName: "Weekly Brief",
    description: "Summarize weekly updates",
    scope: "personal" as const,
    ...(testState.withPackage ? { pluginId: pkgId } : {}),
    enabled: true,
    filePath: "/home/u/.t3/userdata/plugins/skills/weekly-brief/SKILL.md",
    projectedPaths: [
      "/home/u/.claude/skills/weekly-brief/SKILL.md",
      "/home/u/.codex/skills/weekly-brief/SKILL.md",
    ],
    requiredConnectorIds: [],
    updatedAt: "2026-11-28T00:00:00.000Z",
  };

  registry.set(
    connectorsAtom,
    AsyncResult.success({
      connectors: [
        {
          id: connectorId,
          name: "Notion",
          description: "Notion workspace tools",
          enabled: true,
          source: "catalog",
          ...(testState.withPackage ? { pluginId: pkgId } : {}),
          transport: {
            kind: "http",
            url: "https://mcp.notion.com/mcp",
            authMode: "oauth",
            headers: {},
            secretHeaderKeys: [],
            bearerConfigured: false,
            bearerMode: "unset",
          },
          status: "connected",
          tools: [],
          toolCount: 12,
          uiAppCount: 0,
          updatedAt: "2026-11-28T00:00:00.000Z",
        },
      ],
      catalog: [],
    }),
  );

  registry.set(
    packagesAtom,
    AsyncResult.success({
      packages: testState.withPackage
        ? [
            {
              id: pkgId,
              name: "Team Kit",
              version: "1.2.0",
              description: "Shared workflows and Notion tools",
              scope: "personal",
              source: { kind: "git", url: "https://github.com/acme/team-kit.git" },
              enabled: true,
              skills: [managedSkill],
              connectorIds: [connectorId],
              installedAt: "2026-11-28T00:00:00.000Z",
              updatedAt: "2026-11-28T00:00:00.000Z",
            },
          ]
        : [],
    }),
  );

  registry.set(
    skillsAtom,
    AsyncResult.success({
      skills: [managedSkill],
    }),
  );
}

function setup() {
  testState.multiEnv = false;
  testState.withPackage = false;
  permissionAtoms.clear();
  permissionAtoms.set(environmentId, Atom.make(true));
  permissionAtoms.set(secondEnvId, Atom.make(true));
  permissionAtoms.set("", Atom.make(false));
}

function permissionAtomFor(envId: EnvironmentId | null) {
  return permissionAtoms.get(envId ?? "") ?? permissionAtoms.get("")!;
}

const noopCommand = {
  label: "noop",
  run: () => Effect.succeed({}),
  permissionAtom: (envId: EnvironmentId | null) => permissionAtomFor(envId),
};

vi.mock("../../state/plugins", () => ({
  pluginsEnvironment: {
    listConnectors: () => connectorsAtom,
    listPackages: () => packagesAtom,
    listSkills: () => skillsAtom,
    getSkill: noopCommand,
    upsertSkill: noopCommand,
    deleteSkill: noopCommand,
    setSkillEnabled: noopCommand,
    upsertConnector: noopCommand,
    deleteConnector: noopCommand,
    setConnectorEnabled: noopCommand,
    refreshConnectors: noopCommand,
    startConnectorOAuth: noopCommand,
    completeConnectorOAuth: noopCommand,
    disconnectConnectorOAuth: noopCommand,
    discoverLocalConnectors: noopCommand,
    importLocalConnectors: noopCommand,
    importPackage: noopCommand,
    setPackageEnabled: noopCommand,
    deletePackage: noopCommand,
    refreshPackage: noopCommand,
  },
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: () => settingsAtom,
    updateSettings: noopCommand,
  },
}));

vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => environmentId,
  useEnvironments: () => ({
    environments: testState.multiEnv
      ? [
          {
            environmentId,
            label: "MacBook Pro",
            connection: { phase: "connected" },
            serverConfig: { environment: { platform: { machine: "laptop" } } },
          },
          {
            environmentId: secondEnvId,
            label: "Linux Server",
            connection: { phase: "connected" },
            serverConfig: { environment: { platform: { machine: "linux" } } },
          },
        ]
      : [
          {
            environmentId,
            label: "MacBook Pro",
            connection: { phase: "connected" },
            serverConfig: { environment: { platform: { machine: "laptop" } } },
          },
        ],
  }),
  useEnvironmentProviders: () =>
    new Map<EnvironmentId, ReadonlyArray<ServerProvider>>([
      [
        environmentId,
        [
          makeProvider({
            instanceId: "claude",
            driver: "claudeAgent",
            displayName: "Claude",
            skills: [
              {
                name: "weekly-brief",
                path: "/home/u/.claude/skills/weekly-brief/SKILL.md",
                scope: "user",
                enabled: true,
              },
              {
                name: "aws-iam",
                path: "/home/u/.claude/skills/aws-iam/SKILL.md",
                scope: "user",
                description: "IAM helper",
                enabled: true,
              },
            ],
          }),
          makeProvider({
            instanceId: "codex",
            driver: "codex",
            displayName: "Codex",
            skills: [
              {
                name: "weekly-brief",
                path: "/home/u/.codex/skills/weekly-brief/SKILL.md",
                scope: "user",
                enabled: true,
              },
              {
                name: "aws-iam",
                path: "/home/u/.codex/skills/aws-iam/SKILL.md",
                scope: "user",
                description: "Verified IAM helper",
                enabled: true,
              },
            ],
          }),
        ],
      ],
    ]),
}));

vi.mock("../../state/entities", () => ({
  useProjects: () => [],
}));

vi.mock("../../hooks/useSidebarProjectGroups", () => ({
  useSidebarProjectGroups: () => [],
}));

vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (selector: (settings: typeof DEFAULT_UNIFIED_SETTINGS) => unknown) =>
    selector(DEFAULT_UNIFIED_SETTINGS),
}));

vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => vi.fn(),
}));

describe("CustomizePage", () => {
  it("renders strictly Connectors and Skills tabs with zero Outbound MCP or empty package section clutter", async () => {
    setup();
    const registry = AtomRegistry.make();
    makeFixtures(registry);
    const onSearchChange = vi.fn<(next: CustomizeRouteSearch) => void>();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "connectors" }} onSearchChange={onSearchChange} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize" },
    );

    await expect.element(screen.getByRole("heading", { name: "Connectors" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Connectors" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Skills" })).toBeVisible();
    expect(screen.getByText("Workspace & Apps").query()).toBeNull();
    expect(screen.getByText("Expose via MCP").query()).toBeNull();
    expect(screen.getByText("Installed plugin packages").query()).toBeNull();
    expect(screen.getByText(/Imported packages/i).query()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(onSearchChange).toHaveBeenCalledWith({ tab: "skills" });
  });

  it("deduplicates managed projections and merges shared discovered skills across providers", async () => {
    setup();
    const registry = AtomRegistry.make();
    makeFixtures(registry);

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "skills" }} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize?tab=skills" },
    );

    await expect.element(screen.getByRole("heading", { name: "Skills" })).toBeVisible();
    // Weekly Brief appears once under Managed by AnyWork, never duplicated under discovered.
    expect(screen.getByText("Weekly Brief").elements()).toHaveLength(1);
    // aws-iam was reported by both Claude and Codex, merged into a single discovered card.
    await expect.element(screen.getByText("1 discovered skill")).toBeVisible();
    expect(screen.getByText("AWS IAM").elements()).toHaveLength(1);
  });

  it("shows on-demand Imported packages button only when packages exist and links to bundled items", async () => {
    setup();
    testState.withPackage = true;
    const registry = AtomRegistry.make();
    makeFixtures(registry);
    const onSearchChange = vi.fn<(next: CustomizeRouteSearch) => void>();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "connectors" }} onSearchChange={onSearchChange} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize" },
    );

    const packagesButton = screen.getByRole("button", { name: "Imported packages (1)" });
    await expect.element(packagesButton).toBeVisible();
    await userEvent.click(packagesButton);

    await expect.element(page.getByText("Team Kit")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "/weekly-brief" }));
    expect(onSearchChange).toHaveBeenCalledWith({
      tab: "skills",
      q: "weekly-brief",
    });
  });
});
