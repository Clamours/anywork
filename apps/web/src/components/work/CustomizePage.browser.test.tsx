import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ManagedSkillSlug,
  McpConnectorId,
  PluginError,
  PluginId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedSkillListResult,
  type ManagedSkillSetEnabledInput,
  type ManagedSkillSummary,
  type McpConnectorListResult,
  type McpConnectorOAuthCancelInput,
  type McpConnectorOAuthStartInput,
  type McpConnectorOAuthStartResult,
  type McpConnectorOAuthWaitInput,
  type McpConnectorUpsertInput,
  type McpConnectorView,
  type McpRegistrySearchInput,
  type McpRegistrySearchResult,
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
import { toastManager } from "../ui/toast";
import { CustomizePage, type CustomizeRouteSearch } from "./CustomizePage";

const environmentId = EnvironmentId.make("local");
const secondEnvId = EnvironmentId.make("remote");

const testState = vi.hoisted(() => ({
  multiEnv: false,
  withPackage: false,
  startNewThread: vi.fn(),
  searchRegistryCalls: [] as Array<McpRegistrySearchInput>,
  upsertConnectorCalls: [] as Array<McpConnectorUpsertInput>,
  cancelOAuthCalls: [] as Array<McpConnectorOAuthCancelInput>,
  setSkillEnabledCalls: [] as Array<ManagedSkillSetEnabledInput>,
  skillsData: { skills: [] } as ManagedSkillListResult,
  onSkillsRefresh: null as (() => void) | null,
  startOAuthRun: (_args: {
    readonly environmentId: EnvironmentId;
    readonly input: McpConnectorOAuthStartInput;
  }): Effect.Effect<McpConnectorOAuthStartResult, PluginError> => {
    throw new Error("startOAuthRun called before initialization");
  },
  waitOAuthRun: (_args: {
    readonly environmentId: EnvironmentId;
    readonly input: McpConnectorOAuthWaitInput;
  }): Effect.Effect<McpConnectorView, PluginError> => {
    throw new Error("waitOAuthRun called before initialization");
  },
  cancelOAuthRun: (_args: {
    readonly environmentId: EnvironmentId;
    readonly input: McpConnectorOAuthCancelInput;
  }): Effect.Effect<void, PluginError> => {
    throw new Error("cancelOAuthRun called before initialization");
  },
  searchRegistryRun: (_args: {
    readonly environmentId: EnvironmentId;
    readonly input: McpRegistrySearchInput;
  }): Effect.Effect<McpRegistrySearchResult> => {
    throw new Error("searchRegistryRun called before initialization");
  },
  upsertConnectorRun: (_args: {
    readonly environmentId: EnvironmentId;
    readonly input: McpConnectorUpsertInput;
  }): Effect.Effect<Record<string, unknown>> => {
    throw new Error("upsertConnectorRun called before initialization");
  },
  noopRun: (): Effect.Effect<Record<string, never>> => {
    throw new Error("noopRun called before initialization");
  },
  permissionAtomFor: (_envId: EnvironmentId | null): Atom.Writable<boolean> => {
    throw new Error("permissionAtomFor called before initialization");
  },
}));

const noopCommand = vi.hoisted(() => ({
  label: "noop",
  run: () => testState.noopRun(),
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const setSkillEnabledCommand = vi.hoisted(() => ({
  label: "set-skill-enabled",
  run: (
    _registry: unknown,
    args: { readonly environmentId: EnvironmentId; readonly input: ManagedSkillSetEnabledInput },
  ) => {
    testState.setSkillEnabledCalls.push(args.input);
    return Effect.succeed({});
  },
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const searchRegistryCommand = vi.hoisted(() => ({
  label: "search-registry",
  run: (
    _registry: unknown,
    args: { readonly environmentId: EnvironmentId; readonly input: McpRegistrySearchInput },
  ) => testState.searchRegistryRun(args),
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const upsertConnectorCommand = vi.hoisted(() => ({
  label: "upsert-connector",
  run: (
    _registry: unknown,
    args: { readonly environmentId: EnvironmentId; readonly input: McpConnectorUpsertInput },
  ) => testState.upsertConnectorRun(args),
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const startOAuthCommand = vi.hoisted(() => ({
  label: "start-connector-oauth",
  run: (
    _registry: unknown,
    args: { readonly environmentId: EnvironmentId; readonly input: McpConnectorOAuthStartInput },
  ) => testState.startOAuthRun(args),
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const waitOAuthCommand = vi.hoisted(() => ({
  label: "wait-connector-oauth",
  run: (
    _registry: unknown,
    args: { readonly environmentId: EnvironmentId; readonly input: McpConnectorOAuthWaitInput },
  ) => testState.waitOAuthRun(args),
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const cancelOAuthCommand = vi.hoisted(() => ({
  label: "cancel-connector-oauth",
  run: (
    _registry: unknown,
    args: { readonly environmentId: EnvironmentId; readonly input: McpConnectorOAuthCancelInput },
  ) => testState.cancelOAuthRun(args),
  permissionAtom: (envId: EnvironmentId | null) => testState.permissionAtomFor(envId),
}));

const permissionAtoms = new Map<string, Atom.Writable<boolean>>();
const connectorsAtom = Atom.make<AsyncResult.AsyncResult<McpConnectorListResult, Error>>(
  AsyncResult.success({ connectors: [], catalog: [] }),
);
const packagesAtom = Atom.make<AsyncResult.AsyncResult<PluginPackageListResult, Error>>(
  AsyncResult.success({ packages: [] }),
);
const skillsAtom = Atom.make<AsyncResult.AsyncResult<ManagedSkillListResult, Error>>(() => {
  testState.onSkillsRefresh?.();
  return AsyncResult.success(testState.skillsData);
});

function setSkillsFixture(
  registry: AtomRegistry.AtomRegistry,
  value: ManagedSkillListResult,
): void {
  testState.skillsData = value;
  registry.refresh(skillsAtom);
}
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
  const bundledOfficeSkill: ManagedSkillSummary = {
    id: "anywork:office-docx",
    slug: ManagedSkillSlug.make("office-docx"),
    displayName: "Word (.docx) Workflow",
    description: "Read and edit Word documents",
    scope: "personal",
    origin: "anywork",
    enabled: true,
    filePath: "/home/u/.anywork/userdata/office-skills/office-docx/SKILL.md",
    projectedPaths: [
      "/home/u/.claude/skills/office-docx/SKILL.md",
      "/home/u/.agents/skills/office-docx/SKILL.md",
    ],
    requiredConnectorIds: [],
    updatedAt: "2026-11-28T00:00:00.000Z",
  };
  const managedSkill: ManagedSkillSummary = {
    id: "personal:weekly-brief",
    slug: ManagedSkillSlug.make("weekly-brief"),
    displayName: "Weekly Brief",
    description: "Summarize weekly updates",
    scope: "personal",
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

  setSkillsFixture(registry, {
    skills: [bundledOfficeSkill, managedSkill],
  });
}

function setup() {
  testState.multiEnv = false;
  testState.withPackage = false;
  testState.startNewThread.mockReset();
  testState.searchRegistryCalls = [];
  testState.upsertConnectorCalls = [];
  testState.setSkillEnabledCalls = [];
  testState.searchRegistryRun = ({ input }) => {
    testState.searchRegistryCalls.push(input);
    return Effect.succeed({
      source: input.source,
      entries:
        input.source === "github"
          ? [
              {
                serverName: "microsoft/markitdown",
                title: "Markitdown",
                description: "Convert files to Markdown",
                version: "0.0.1a4",
                source: "github",
                trustTier: "github_curated",
                namespace: "microsoft",
                repositoryUrl: "https://github.com/microsoft/markitdown",
                stargazerCount: 199898,
                installOptions: [
                  {
                    kind: "stdio",
                    registryType: "pypi",
                    packageIdentifier: "markitdown-mcp",
                    packageVersion: "0.0.1a4",
                    command: "uvx",
                    args: ["markitdown-mcp==0.0.1a4"],
                    envVars: [
                      {
                        name: "MARKITDOWN_API_KEY",
                        description: "Optional service token",
                        isRequired: true,
                        isSecret: true,
                      },
                    ],
                  },
                ],
                hasRemote: false,
                hasLocal: true,
              },
            ]
          : [],
      totalCount: input.source === "github" ? 1142 : undefined,
      fetchedAt: "2026-12-06T00:00:00.000Z",
      fromCache: false,
    });
  };
  testState.upsertConnectorRun = ({ input }) => {
    testState.upsertConnectorCalls.push(input);
    return Effect.succeed({
      id: input.id,
      name: input.name,
      enabled: true,
      source: input.source ?? "custom",
      status: "connected",
      tools: [],
      toolCount: 1,
      uiAppCount: 0,
      updatedAt: "2026-12-06T00:00:00.000Z",
      transport:
        input.transport.kind === "http"
          ? {
              kind: "http",
              url: input.transport.url,
              authMode: input.transport.authMode,
              headers: {},
              secretHeaderKeys: [],
              bearerConfigured: false,
              bearerMode: "unset",
            }
          : {
              kind: "stdio",
              command: input.transport.command,
              args: input.transport.args ?? [],
              env: {},
              secretEnvKeys: [],
            },
    });
  };
  testState.noopRun = () => Effect.succeed({});
  testState.cancelOAuthCalls = [];
  testState.startOAuthRun = ({ input }) =>
    Effect.succeed({
      kind: "authorization_code",
      connectorId: input.id,
      authorizationUrl: "https://auth.example.test/authorize",
      state: "state-1",
      redirectUri: "http://127.0.0.1:3774/oauth/mcp-connector/callback",
    });
  testState.waitOAuthRun = () => Effect.never;
  testState.cancelOAuthRun = ({ input }) => {
    testState.cancelOAuthCalls.push(input);
    return Effect.void;
  };
  testState.skillsData = { skills: [] };
  testState.onSkillsRefresh = null;
  testState.permissionAtomFor = (envId) => permissionAtomFor(envId);
  permissionAtoms.clear();
  permissionAtoms.set(environmentId, Atom.make(true));
  permissionAtoms.set(secondEnvId, Atom.make(true));
  permissionAtoms.set("", Atom.make(false));
}

function permissionAtomFor(envId: EnvironmentId | null) {
  return permissionAtoms.get(envId ?? "") ?? permissionAtoms.get("")!;
}

vi.mock("../../composerDraftStore", async () => {
  const Schema = await import("effect/Schema");
  return {
    DraftId: Schema.String.pipe(Schema.brand("DraftId")),
    clearComposerDraftsEnvironment: () => {},
    useComposerDraftStore: {
      getState: () => ({
        stickyActiveProvider: null,
        stickyModelSelectionByProvider: {},
      }),
    },
  };
});

vi.mock("../../state/plugins", () => ({
  pluginsEnvironment: {
    listConnectors: () => connectorsAtom,
    connectorsLive: () => connectorsAtom,
    listPackages: () => packagesAtom,
    listSkills: () => skillsAtom,
    getSkill: noopCommand,
    upsertSkill: noopCommand,
    deleteSkill: noopCommand,
    setSkillEnabled: setSkillEnabledCommand,
    upsertConnector: upsertConnectorCommand,
    approveConnectorProposal: noopCommand,
    deleteConnector: noopCommand,
    setConnectorEnabled: noopCommand,
    refreshConnectors: noopCommand,
    startConnectorOAuth: startOAuthCommand,
    waitConnectorOAuth: waitOAuthCommand,
    cancelConnectorOAuth: cancelOAuthCommand,
    completeConnectorOAuth: noopCommand,
    disconnectConnectorOAuth: noopCommand,
    discoverLocalConnectors: noopCommand,
    importLocalConnectors: noopCommand,
    searchRegistryConnectors: searchRegistryCommand,
    importPackage: noopCommand,
    setPackageEnabled: noopCommand,
    deletePackage: noopCommand,
    refreshPackage: noopCommand,
  },
}));

vi.mock("../../state/server", async () => {
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  return {
    environmentServerConfigsAtom: ReactivityAtom.make(new Map()),
    serverEnvironment: {
      settingsValueAtom: () => settingsAtom,
      updateSettings: noopCommand,
    },
  };
});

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
                name: "office-docx",
                path: "/home/u/.claude/skills/office-docx/SKILL.md",
                scope: "user",
                enabled: true,
              },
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
              {
                name: "acme:qa",
                path: "/home/u/.claude/plugins/cache/acme/1.0/skills/qa/SKILL.md",
                scope: "user",
                displayName: "Acme QA",
                description: "Claude plugin QA workflow",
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
                name: "office-docx",
                path: "/home/u/.agents/skills/office-docx/SKILL.md",
                scope: "user",
                enabled: true,
              },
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
              {
                name: "openai-templates:artifact-template-operating-review",
                path: "/home/u/.codex/plugins/cache/openai-curated-remote/openai-templates/0.1.1/skills/artifact-template-operating-review/SKILL.md",
                scope: "user",
                displayName: "Operating Review",
                description: "Create a presentation using Operating Review",
                enabled: true,
              },
            ],
          }),
        ],
      ],
    ]),
}));

vi.mock("../../state/entities", () => ({
  useProjects: () => [
    {
      id: ProjectId.make("project-1"),
      environmentId,
      title: "Demo Project",
      workspaceRoot: "/work/demo",
      archivedAt: null,
    },
  ],
}));

vi.mock("../../hooks/useSidebarProjectGroups", () => ({
  useSidebarProjectGroups: () => [],
}));

vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (selector: (settings: typeof DEFAULT_UNIFIED_SETTINGS) => unknown) =>
    selector(DEFAULT_UNIFIED_SETTINGS),
}));

vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => testState.startNewThread,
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
    await expect.element(screen.getByRole("tab", { name: "Connectors" })).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: "Skills" })).toBeVisible();
    expect(screen.getByText("Workspace & Apps").query()).toBeNull();
    expect(screen.getByText("Expose via MCP").query()).toBeNull();
    expect(screen.getByText("Installed plugin packages").query()).toBeNull();
    expect(screen.getByText(/Imported packages/i).query()).toBeNull();

    // Connected connector management actions live cleanly inside its overflow menu.
    await userEvent.click(screen.getByRole("button", { name: "Actions for Notion" }));
    await expect.element(page.getByRole("menuitem", { name: "Configure connector" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Remove connector" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByRole("tab", { name: "Skills" }));
    expect(onSearchChange).toHaveBeenCalledWith({ tab: "skills" });
  });

  it("separates AnyWork, user-installed, and per-provider exclusive skills and pins exclusive launch to its owning provider", async () => {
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
    // Bundled Office skill appears once under Provided by AnyWork.
    await expect.element(screen.getByText("Provided by AnyWork")).toBeVisible();
    expect(screen.getByText("Word (.docx) Workflow").elements()).toHaveLength(1);
    // User-managed Weekly Brief and shared discovered AWS IAM appear under My skills with Global scope.
    await expect.element(screen.getByRole("heading", { name: "My skills" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Assistant-only" }).query()).toBeNull();
    expect(screen.getByText("Weekly Brief").elements()).toHaveLength(1);
    expect(screen.getByText("AWS IAM").elements()).toHaveLength(1);
    expect(screen.getByText("Personal").query()).toBeNull();
    expect(screen.getByText("Provider").query()).toBeNull();
    expect(screen.getByText("Claude · Codex").query()).toBeNull();
    // Default "Shared" view omits assistant-exclusive plugin skills until an assistant is picked.
    expect(screen.getByTestId("customize-provider-skills-claude").query()).toBeNull();
    expect(screen.getByTestId("customize-provider-skills-codex").query()).toBeNull();

    // Shared discovered skill dialog shows scope only, without misleading assistant attribution.
    await userEvent.click(screen.getByRole("button", { name: /AWS IAM/i }));
    await expect.element(page.getByText("$aws-iam")).toBeVisible();
    expect(page.getByText("Claude · Codex · Global").query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Close" }).first());

    // Switching the assistant filter to Claude reveals Claude's exclusive skills only.
    await userEvent.click(screen.getByRole("button", { name: "Filter by assistant: Shared" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Claude" }));
    await expect.element(screen.getByTestId("customize-provider-skills-claude")).toBeVisible();
    await expect.element(screen.getByText("Acme QA")).toBeVisible();
    expect(screen.getByTestId("customize-provider-skills-codex").query()).toBeNull();

    // Switching to Codex reveals Codex's exclusive skills, and launching seeds `$name ` pinned to Codex.
    await userEvent.click(screen.getByRole("button", { name: "Filter by assistant: Claude" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Codex" }));
    await expect.element(screen.getByTestId("customize-provider-skills-codex")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Operating Review/i }));
    await expect
      .element(page.getByText("$openai-templates:artifact-template-operating-review"))
      .toBeVisible();
    await expect.element(page.getByText(/Only available in Codex/i)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Use in Codex" }));
    expect(testState.startNewThread).toHaveBeenCalledWith(
      { environmentId, projectId: ProjectId.make("project-1") },
      {
        prompt: "$openai-templates:artifact-template-operating-review ",
        modelSelection: expect.objectContaining({
          instanceId: ProviderInstanceId.make("codex"),
        }),
      },
    );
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
    await userEvent.click(page.getByRole("button", { name: "$weekly-brief" }));
    expect(onSearchChange).toHaveBeenCalledWith({
      tab: "skills",
      q: "weekly-brief",
    });
  });

  it("loads featured GitHub MCP Registry entries, gates Community tab on 3-char queries, and routes registry secrets into secretEnv upon confirmation", async () => {
    setup();
    const registry = AtomRegistry.make();
    makeFixtures(registry);

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "connectors" }} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize" },
    );

    await expect.element(screen.getByText("Markitdown")).toBeVisible();
    await expect.element(screen.getByText("200k")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await expect.element(page.getByText("Review and add Markitdown")).toBeVisible();
    await expect.element(page.getByText("uvx markitdown-mcp==0.0.1a4")).toBeVisible();
    expect(testState.upsertConnectorCalls).toHaveLength(0);

    const confirmButton = page.getByRole("button", { name: "Confirm & add" });
    await expect.element(confirmButton).toBeDisabled();

    const secretInput = page.getByPlaceholder("Stored securely outside connectors.json");
    await userEvent.type(secretInput, "sk-top-secret");
    await expect.element(confirmButton).toBeEnabled();
    await userEvent.click(confirmButton);

    await vi.waitFor(() => {
      expect(testState.upsertConnectorCalls).toHaveLength(1);
    });
    const saved = testState.upsertConnectorCalls[0]!;
    expect(saved.source).toBe("registry");
    expect(saved.registrySource).toBe("github");
    expect(saved.registryServerName).toBe("microsoft/markitdown");
    expect(saved.transport).toMatchObject({
      kind: "stdio",
      command: "uvx",
      args: ["markitdown-mcp==0.0.1a4"],
      env: {},
      secretEnv: {
        MARKITDOWN_API_KEY: { kind: "literal", value: "sk-top-secret" },
      },
    });

    const callsBeforeCommunity = testState.searchRegistryCalls.length;
    await userEvent.click(screen.getByRole("tab", { name: "Community" }));
    await expect.element(screen.getByText("Search the Official MCP Registry")).toBeVisible();
    expect(testState.searchRegistryCalls.length).toBe(callsBeforeCommunity);
  });

  it("auto-refreshes background skill groups with no visible organize button, collapses large groups, and expands them during search", async () => {
    setup();
    const registry = AtomRegistry.make();
    makeFixtures(registry);

    const extraAwsSkills: Array<ManagedSkillSummary> = Array.from({ length: 7 }, (_, index) => ({
      id: `personal:aws-service-${index + 1}`,
      slug: ManagedSkillSlug.make(`aws-service-${index + 1}`),
      displayName: `AWS Service ${index + 1}`,
      description: `AWS helper ${index + 1}`,
      scope: "personal",
      enabled: true,
      filePath: `/home/u/.t3/userdata/plugins/skills/aws-service-${index + 1}/SKILL.md`,
      projectedPaths: [],
      requiredConnectorIds: [],
      updatedAt: "2026-12-06T00:00:00.000Z",
    }));

    const largeCatalog = {
      updatedAt: "2026-12-06T00:00:00.000Z",
      model: "gpt-5.3-codex-spark",
      fingerprint: "v1:0123456789abcdef01234567",
      locale: "en",
      groups: [
        {
          name: "AWS Suite",
          skillKeys: extraAwsSkills.map((skill) => `shared:${skill.slug}`),
        },
      ],
    };

    setSkillsFixture(registry, { skills: extraAwsSkills, skillGroupsPending: true });
    let readCount = 0;
    testState.onSkillsRefresh = () => {
      readCount += 1;
      if (readCount >= 2) {
        testState.skillsData = { skills: extraAwsSkills, skillGroups: largeCatalog };
      }
    };

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "skills" }} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize" },
    );

    // No manual AI organize or clear buttons are shown.
    await expect
      .element(screen.getByRole("button", { name: "Organize with AI" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Re-organize" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Clear groups" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("AWS Service 1")).toBeVisible();

    // Once background grouping settles, the silent refresh switches to collapsed groups (> 6 skills).
    const awsGroupToggle = screen.getByRole("button", { name: /AWS Suite/ });
    await expect.element(awsGroupToggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("AWS Service 1")).not.toBeInTheDocument();

    // Active search automatically expands matching collapsed groups.
    const searchInput = screen.getByPlaceholder("Search skills…");
    await userEvent.type(searchInput, "Service 1");
    await expect.element(awsGroupToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("AWS Service 1")).toBeVisible();

    await userEvent.clear(searchInput);
    await expect.element(awsGroupToggle).toHaveAttribute("aria-expanded", "false");

    // Manual toggle expands the group cleanly.
    await userEvent.click(awsGroupToggle);
    await expect.element(awsGroupToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("AWS Service 1")).toBeVisible();
  });

  it("replaces Skills package import with Install with agent, toggles bundled skills, and protects shared skills from form edit", async () => {
    setup();
    const registry = AtomRegistry.make();
    makeFixtures(registry);
    const bundledInstallSkill: ManagedSkillSummary = {
      id: "anywork:install-skill",
      slug: ManagedSkillSlug.make("install-skill"),
      displayName: "Install Skill in AnyWork",
      description: "Install third-party skills safely",
      scope: "personal",
      origin: "anywork",
      sourceKind: "bundled",
      enabled: true,
      filePath: "/home/u/.anywork/userdata/bundled-skills/install-skill/SKILL.md",
      projectedPaths: ["/home/u/.agents/skills/install-skill/SKILL.md"],
      requiredConnectorIds: [],
      updatedAt: "2026-12-06T00:00:00.000Z",
    };
    const sharedPptSkill: ManagedSkillSummary = {
      id: "personal:ppt-master",
      slug: ManagedSkillSlug.make("ppt-master"),
      displayName: "PPT Master",
      description: "Generate editable decks",
      scope: "personal",
      sourceKind: "shared",
      enabled: true,
      filePath: "/home/u/.agents/skills/ppt-master/SKILL.md",
      projectedPaths: [],
      requiredConnectorIds: [],
      updatedAt: "2026-12-06T00:00:00.000Z",
    };
    setSkillsFixture(registry, {
      skills: [...testState.skillsData.skills, bundledInstallSkill, sharedPptSkill],
    });

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "skills" }} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize" },
    );

    // Skills tab exposes "Install with agent" instead of "Import package".
    await expect
      .element(screen.getByRole("button", { name: "Import package" }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Install with agent" }));
    await userEvent.type(
      page.getByPlaceholder("https://github.com/org/my-skill"),
      "https://github.com/hugohe3/ppt-master",
    );
    await userEvent.click(page.getByRole("button", { name: "Start install chat" }));

    expect(testState.startNewThread).toHaveBeenCalledTimes(1);
    expect(testState.startNewThread.mock.calls[0]?.[1]?.prompt).toBe(
      "$install-skill Install and configure the skill from: https://github.com/hugohe3/ppt-master\nTarget scope: global (~/.agents/skills)",
    );

    // Bundled AnyWork skill card exposes a toggle switch that sends origin: "anywork".
    await userEvent.click(screen.getByRole("switch", { name: "Word (.docx) Workflow" }));
    expect(testState.setSkillEnabledCalls).toContainEqual({
      scope: "personal",
      slug: "office-docx",
      origin: "anywork",
      enabled: false,
    });

    // Core bundled skill detail dialog does not show "Office settings".
    await userEvent.click(screen.getByRole("button", { name: /Install Skill in AnyWork/ }));
    await expect.element(page.getByText("Built into AnyWork")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Office settings" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    // Shared ~/.agents/skills detail dialog allows toggle & Delete without exposing lossy form Edit.
    await userEvent.click(screen.getByRole("button", { name: /PPT Master/ }));
    await expect
      .element(page.getByText("Installed in ~/.agents/skills · synced across assistants"))
      .toBeVisible();
    await expect
      .element(page.getByRole("dialog").getByRole("switch", { name: "PPT Master" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Delete" })).toBeVisible();
  });

  it("shows error toast on OAuth start failure and renders/cancels Device Flow dialog", async () => {
    setup();
    const registry = AtomRegistry.make();
    makeFixtures(registry);
    const githubId = McpConnectorId.make("github");
    registry.set(
      connectorsAtom,
      AsyncResult.success({
        connectors: [
          {
            id: githubId,
            name: "GitHub",
            description: "GitHub MCP server",
            enabled: true,
            source: "catalog",
            catalogId: "github",
            transport: {
              kind: "http",
              url: "https://api.githubcopilot.com/mcp/",
              authMode: "oauth",
              headers: {},
              secretHeaderKeys: [],
              bearerConfigured: false,
              bearerMode: "unset",
            },
            status: "auth_required",
            errorMessage: "Sign in with OAuth to connect this MCP server.",
            tools: [],
            toolCount: 0,
            uiAppCount: 0,
            updatedAt: "2026-12-08T00:00:00.000Z",
          },
        ],
        catalog: [],
      }),
    );

    testState.startOAuthRun = () =>
      Effect.fail(
        new PluginError({
          code: "oauth_error",
          message: "Supply an OAuth Client ID (with Device Flow enabled) in connector settings.",
        }),
      );

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <CustomizePage search={{ tab: "connectors" }} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/customize?tab=connectors" },
    );

    using openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    using toastSpy = vi.spyOn(toastManager, "add");

    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await vi.waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          title: "Could not start sign-in for GitHub",
          description:
            "Supply an OAuth Client ID (with Device Flow enabled) in connector settings.",
        }),
      );
    });
    expect(openSpy).not.toHaveBeenCalled();

    testState.startOAuthRun = () =>
      Effect.succeed({
        kind: "device_code",
        connectorId: githubId,
        flowId: "flow-gh-1",
        authorizationUrl: "https://github.com/login/device",
        verificationUri: "https://github.com/login/device",
        userCode: "WDJB-MJHT",
        expiresAt: "2026-12-09T13:00:00.000Z",
        intervalSeconds: 5,
      });

    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await expect.element(page.getByText("WDJB-MJHT")).toBeVisible();
    await expect.element(page.getByText("https://github.com/login/device")).toBeVisible();
    await expect.element(page.getByText("Waiting for browser approval…")).toBeVisible();
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/login/device",
      "_blank",
      "noopener,noreferrer",
    );

    await userEvent.click(page.getByRole("button", { name: "Cancel sign-in" }));
    await vi.waitFor(() => {
      expect(testState.cancelOAuthCalls).toEqual([{ id: githubId, flowId: "flow-gh-1" }]);
    });
    await expect.element(page.getByText("WDJB-MJHT")).not.toBeInTheDocument();
  });
});
