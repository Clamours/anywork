import {
  EnvironmentId,
  ManagedSkillSlug,
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedSkillSummary,
  type ServerProvider,
  type ServerProviderSkill,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applySkillGroups,
  buildInstallSkillPrompt,
  buildSkillMarkdown,
  filterCustomizeSkills,
  formatExclusiveSkillGroupKey,
  formatSharedSkillGroupKey,
  humanizeSkillDisplayName,
  isCustomizeTab,
  normalizeCustomizeTab,
  normalizeSkillScopeBucket,
  reconcileCustomizeSkills,
  resolveManagedSkillSourceKind,
  resolveSkillLaunchModelSelection,
  slugifySkillName,
} from "./customizeSkills.ts";

function makeProvider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly skills?: ReadonlyArray<ServerProviderSkill>;
  readonly workspaceSkills?: ReadonlyArray<{
    readonly cwd: string;
    readonly skills: ReadonlyArray<ServerProviderSkill>;
  }>;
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
    checkedAt: "2026-01-01T00:00:00.000Z",
    slashCommands: [],
    skills: [...(input.skills ?? [])],
    workspaceSnapshots: (input.workspaceSkills ?? []).map((ws) => ({
      cwd: ws.cwd,
      status: "ready" as const,
      checkedAt: "2026-01-01T00:00:00.000Z",
      slashCommands: [],
      skills: [...ws.skills],
    })),
    models: [],
  };
}

function makeManagedSkill(input: {
  readonly slug: string;
  readonly displayName: string;
  readonly scope: "personal" | "space";
  readonly origin?: "user" | "anywork";
  readonly spaceRoot?: string;
  readonly filePath: string;
  readonly projectedPaths?: ReadonlyArray<string>;
  readonly description?: string;
  readonly pluginId?: string;
}): ManagedSkillSummary {
  return {
    id:
      input.origin === "anywork"
        ? `anywork:${input.slug}`
        : input.scope === "space"
          ? `space:${input.spaceRoot ?? ""}:${input.slug}`
          : `personal:${input.slug}`,
    slug: ManagedSkillSlug.make(input.slug),
    displayName: input.displayName,
    description: input.description ?? "",
    scope: input.scope,
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.spaceRoot ? { spaceRoot: input.spaceRoot } : {}),
    ...(input.pluginId ? { pluginId: input.pluginId as ManagedSkillSummary["pluginId"] } : {}),
    enabled: true,
    filePath: input.filePath,
    projectedPaths: [...(input.projectedPaths ?? [])],
    requiredConnectorIds: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("customizeSkills", () => {
  it("validates and normalizes customize tab keys including legacy plugins alias", () => {
    expect(isCustomizeTab("connectors")).toBe(true);
    expect(isCustomizeTab("skills")).toBe(true);
    expect(isCustomizeTab("plugins")).toBe(false);
    expect(isCustomizeTab("integrations")).toBe(false);

    expect(normalizeCustomizeTab("connectors")).toBe("connectors");
    expect(normalizeCustomizeTab("skills")).toBe("skills");
    expect(normalizeCustomizeTab("plugins")).toBe("connectors");
    expect(normalizeCustomizeTab("integrations")).toBeUndefined();
    expect(normalizeCustomizeTab(undefined)).toBeUndefined();
  });

  it("humanizes kebab-case skill slugs into readable titles", () => {
    expect(humanizeSkillDisplayName({ name: "aws-billing-and-cost-management" })).toBe(
      "AWS Billing and Cost Management",
    );
    expect(humanizeSkillDisplayName({ name: "mcp-app-development" })).toBe("MCP App Development");
    expect(humanizeSkillDisplayName({ name: "test-t3-app" })).toBe("Test T3 App");
    expect(
      humanizeSkillDisplayName({ name: "weekly-brief", displayName: "Weekly Executive Brief" }),
    ).toBe("Weekly Executive Brief");
  });

  it("normalizes skill slugs and builds valid SKILL.md", () => {
    expect(slugifySkillName("Weekly Status Update")).toBe("weekly-status-update");
    expect(slugifySkillName("  Q4_Deck__Review!! ")).toBe("q4-deck-review");
    expect(slugifySkillName("$$$")).toBe("");

    const md = buildSkillMarkdown({
      slug: "weekly-brief",
      displayName: "Weekly Brief",
      description: 'Draft an "executive" summary\nacross deliverables',
      instructions: "- Lead with outcomes\n- List blockers",
    });
    expect(md).toContain("---\nname: weekly-brief\n");
    expect(md).toContain('description: "Draft an \\"executive\\" summary across deliverables"');
    expect(md).toContain("# Weekly Brief\n\n- Lead with outcomes\n- List blockers\n");
  });

  it("maps provider skill source kinds into clean scope buckets", () => {
    expect(normalizeSkillScopeBucket("repo")).toBe("space");
    expect(normalizeSkillScopeBucket("project")).toBe("space");
    expect(normalizeSkillScopeBucket("personal")).toBe("personal");
    expect(normalizeSkillScopeBucket("other")).toBe("personal");
    expect(normalizeSkillScopeBucket("system")).toBe("provider");
    expect(normalizeSkillScopeBucket("app")).toBe("provider");
  });

  it("separates AnyWork bundled, user-installed, and per-provider exclusive skills", () => {
    const envId = EnvironmentId.make("local");
    const bundledOfficeDocx = makeManagedSkill({
      slug: "office-docx",
      displayName: "Word (.docx) Workflow",
      scope: "personal",
      origin: "anywork",
      filePath: "/home/u/.anywork/userdata/office-skills/office-docx/SKILL.md",
      projectedPaths: ["/home/u/.agents/skills/office-docx/SKILL.md"],
      description: "Read and edit Word documents",
    });
    const managedWeekly = makeManagedSkill({
      slug: "weekly-brief",
      displayName: "Weekly Brief",
      scope: "personal",
      filePath: "/home/u/.anywork/userdata/plugins/skills/weekly-brief/SKILL.md",
      projectedPaths: [
        "/home/u/.claude/skills/weekly-brief/SKILL.md",
        "/home/u/.codex/skills/weekly-brief/SKILL.md",
      ],
      description: "Executive summary workflow",
    });

    const claude = makeProvider({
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
        // Unprojected custom user copy sharing a bundled AnyWork slug stays under userDiscovered.
        {
          name: "office-docx",
          path: "/home/u/.claude/skills/office-docx/SKILL.md",
          scope: "user",
          description: "Custom Claude Word skill",
          enabled: true,
        },
        {
          name: "aws-iam",
          path: "/home/u/.claude/skills/aws-iam/SKILL.md",
          scope: "user",
          description: "IAM helper",
          enabled: true,
        },
        // Same built-in name as Codex's plugin skill — must stay strictly isolated per provider.
        {
          name: "shared-builtin",
          path: "/home/u/.claude/plugins/cache/acme/1.0/skills/shared-builtin/SKILL.md",
          scope: "user",
          description: "Claude exclusive plugin",
          enabled: true,
        },
        {
          name: "agent-only",
          path: "/home/u/.claude/skills/agent-only/SKILL.md",
          scope: "user",
          enabled: true,
          userInvocable: false,
        },
      ],
      workspaceSkills: [
        {
          cwd: "/work/repo-a",
          skills: [
            {
              name: "test-t3-app",
              path: "/work/repo-a/.agents/skills/test-t3-app/SKILL.md",
              scope: "project",
              description: "Test web app",
              enabled: true,
            },
          ],
        },
      ],
    });

    const codex = makeProvider({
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
          description: "Provides verified corrections for IAM behaviors",
          enabled: true,
        },
        {
          name: "shared-builtin",
          path: "/home/u/.codex/plugins/cache/openai-curated-remote/shared/0.1/skills/shared-builtin/SKILL.md",
          scope: "user",
          description: "Codex exclusive plugin",
          enabled: true,
        },
        // Duplicate exclusive skill within the same Codex instance dedupes cleanly.
        {
          name: "visualize:visualize",
          path: "/home/u/.codex/plugins/cache/openai-bundled/visualize/1.0/skills/visualize/SKILL.md",
          scope: "user",
          enabled: true,
        },
        {
          name: "visualize:visualize",
          path: "/home/u/.codex/plugins/cache/openai-curated-remote/visualize/1.1/skills/visualize/SKILL.md",
          scope: "user",
          description: "Inline visualizer",
          enabled: true,
        },
        // Exclusive skill sharing a slug with a user-managed skill must NOT be swallowed.
        {
          name: "weekly-brief",
          path: "/home/u/.codex/skills/.system/weekly-brief/SKILL.md",
          scope: "system",
          description: "Codex system weekly brief",
          enabled: true,
        },
      ],
      workspaceSkills: [
        {
          cwd: "/work/repo-a",
          skills: [
            {
              name: "test-t3-app",
              path: "/work/repo-a/.agents/skills/test-t3-app/SKILL.md",
              scope: "repo",
              enabled: true,
            },
          ],
        },
        {
          cwd: "/work/repo-b",
          skills: [
            {
              name: "test-t3-app",
              path: "/work/repo-b/.agents/skills/test-t3-app/SKILL.md",
              scope: "repo",
              description: "Repo B variant",
              enabled: true,
            },
          ],
        },
      ],
    });

    const devReplay = makeProvider({
      instanceId: "devReplay",
      driver: "replay",
      displayName: "Replay (dev)",
      skills: [{ name: "replay-only", path: "/tmp/replay/SKILL.md", enabled: true }],
    });

    const reconciled = reconcileCustomizeSkills({
      managedSkills: [bundledOfficeDocx, managedWeekly],
      managedEnvironmentId: envId,
      environments: [
        {
          environmentId: envId,
          environmentLabel: "Local",
          providers: [claude, codex, devReplay],
        },
      ],
      resolveProviderDisplayName: (provider) => provider.displayName ?? provider.instanceId,
    });

    // AnyWork bundled skill absorbed ONLY its exact projected path (Codex), not Claude's custom copy.
    expect(reconciled.anywork).toHaveLength(1);
    expect(reconciled.anywork[0]?.skill.slug).toBe("office-docx");
    expect(reconciled.anywork[0]?.syncedProviders.map((p) => p.providerDisplayName)).toEqual([
      "Codex",
    ]);
    const customClaudeDocx = reconciled.userDiscovered.find(
      (entry) => entry.normalizedName === "office-docx",
    );
    expect(customClaudeDocx?.providers.map((p) => p.providerDisplayName)).toEqual(["Claude"]);

    // User-managed skill absorbed both Claude & Codex projections and excluded replay/agent-only.
    expect(reconciled.userManaged).toHaveLength(1);
    expect(reconciled.userManaged[0]?.syncedProviders.map((p) => p.providerDisplayName)).toEqual([
      "Claude",
      "Codex",
    ]);
    expect(reconciled.userDiscovered.some((entry) => entry.normalizedName === "weekly-brief")).toBe(
      false,
    );
    expect(reconciled.userDiscovered.some((entry) => entry.normalizedName === "replay-only")).toBe(
      false,
    );
    expect(reconciled.userDiscovered.some((entry) => entry.normalizedName === "agent-only")).toBe(
      false,
    );

    // Same-project test-t3-app merged across Claude+Codex, while repo-b stays distinct.
    const projectSkills = reconciled.userDiscovered.filter(
      (entry) => entry.scopeBucket === "space",
    );
    expect(projectSkills).toHaveLength(2);
    const repoASkill = projectSkills.find((entry) => entry.skill.path.includes("/repo-a/"));
    expect(repoASkill?.providers.map((p) => p.providerDisplayName)).toEqual(["Claude", "Codex"]);

    // Personal aws-iam merged across Claude+Codex, preserving richer description and both paths.
    const awsIam = reconciled.userDiscovered.find((entry) => entry.normalizedName === "aws-iam");
    expect(awsIam?.providers.map((p) => p.providerDisplayName)).toEqual(["Claude", "Codex"]);
    expect(awsIam?.paths).toEqual([
      "/home/u/.claude/skills/aws-iam/SKILL.md",
      "/home/u/.codex/skills/aws-iam/SKILL.md",
    ]);
    expect(awsIam?.exclusiveProvider).toBeNull();
    expect(awsIam?.skill.description).toBe("Provides verified corrections for IAM behaviors");

    // Provider-exclusive skills are grouped strictly per provider and never merged cross-provider.
    expect(
      reconciled.providerExclusiveGroups.map((group) => ({
        provider: group.provider.providerDisplayName,
        skills: group.skills.map((entry) => entry.skill.name),
      })),
    ).toEqual([
      { provider: "Claude", skills: ["shared-builtin"] },
      { provider: "Codex", skills: ["shared-builtin", "visualize:visualize", "weekly-brief"] },
    ]);
    expect(reconciled.providerExclusive.every((entry) => entry.exclusiveProvider !== null)).toBe(
      true,
    );

    // Counts add up: 1 anywork + (1 userManaged + 4 userDiscovered) + 4 providerExclusive = 10.
    expect(reconciled.scopeCounts).toEqual({
      all: 10,
      anywork: 1,
      user: 5,
    });
    expect(reconciled.providerDisplayNames).toEqual(["Claude", "Codex"]);

    // Default shared view (providerDisplayName: null, no search query) shows only shared skills.
    const sharedDefault = filterCustomizeSkills(reconciled, {
      scope: "all",
      providerDisplayName: null,
      query: "",
    });
    expect(sharedDefault.anywork).toHaveLength(1);
    expect(sharedDefault.userManaged).toHaveLength(1);
    expect(sharedDefault.userDiscovered).toHaveLength(4);
    expect(sharedDefault.providerExclusive).toHaveLength(0);
    expect(sharedDefault.totalCount).toBe(6);

    const anyworkOnly = filterCustomizeSkills(reconciled, {
      scope: "anywork",
      providerDisplayName: null,
      query: "",
    });
    expect(anyworkOnly.anywork.map((item) => item.skill.slug)).toEqual(["office-docx"]);
    expect(anyworkOnly.totalCount).toBe(1);

    const claudeOnly = filterCustomizeSkills(reconciled, {
      scope: "all",
      providerDisplayName: "Claude",
      query: "",
    });
    expect(claudeOnly.anywork).toHaveLength(0);
    expect(claudeOnly.userManaged.map((item) => item.skill.slug)).toEqual(["weekly-brief"]);
    expect(claudeOnly.userDiscovered.map((item) => item.normalizedName)).toEqual([
      "test-t3-app",
      "aws-iam",
      "office-docx",
    ]);
    expect(claudeOnly.providerExclusiveGroups.map((g) => g.provider.providerDisplayName)).toEqual([
      "Claude",
    ]);
    expect(claudeOnly.totalCount).toBe(5);

    // Searching under the default shared view still surfaces matching assistant-exclusive skills.
    const searchedExclusive = filterCustomizeSkills(reconciled, {
      scope: "all",
      providerDisplayName: null,
      query: "visual",
    });
    expect(searchedExclusive.providerExclusive.map((item) => item.normalizedName)).toEqual([
      "visualize:visualize",
    ]);
    expect(searchedExclusive.totalCount).toBe(1);

    const codexExclusiveSearch = filterCustomizeSkills(reconciled, {
      scope: "all",
      providerDisplayName: "Codex",
      query: "visual",
    });
    expect(codexExclusiveSearch.providerExclusive.map((item) => item.normalizedName)).toEqual([
      "visualize:visualize",
    ]);
    expect(codexExclusiveSearch.totalCount).toBe(1);
  });

  it("pins exclusive skills to their owning provider and switches incompatible sticky providers for shared skills", () => {
    const codex = makeProvider({ instanceId: "codex", driver: "codex", displayName: "Codex" });
    const claudeDisabled: ServerProvider = {
      ...makeProvider({ instanceId: "claude", driver: "claudeAgent", displayName: "Claude" }),
      enabled: false,
    };
    const devin = makeProvider({
      instanceId: "acpRegistry_devin",
      driver: "acpRegistry",
      displayName: "Devin",
    });
    const providers = [codex, claudeDisabled, devin];

    // Exclusive Codex skill pins to Codex even when Devin is active.
    const codexLaunch = resolveSkillLaunchModelSelection({
      providers,
      exclusiveProviderInstanceId: codex.instanceId,
      currentProviderInstanceId: devin.instanceId,
    });
    expect(codexLaunch.unavailableExclusiveProvider).toBe(false);
    expect(codexLaunch.modelSelection?.instanceId).toBe(codex.instanceId);

    // Exclusive skill owned by a disabled provider is reported unavailable.
    expect(
      resolveSkillLaunchModelSelection({
        providers,
        exclusiveProviderInstanceId: claudeDisabled.instanceId,
        currentProviderInstanceId: codex.instanceId,
      }),
    ).toEqual({ modelSelection: null, unavailableExclusiveProvider: true });

    // Shared skill preserves sticky provider when already supported.
    expect(
      resolveSkillLaunchModelSelection({
        providers,
        supportedProviderInstanceIds: [claudeDisabled.instanceId, codex.instanceId],
        currentProviderInstanceId: codex.instanceId,
      }),
    ).toEqual({ modelSelection: null, unavailableExclusiveProvider: false });

    // Shared skill switches away from an unsupported sticky provider (Devin) to the first ready owner (Codex).
    const sharedFromDevin = resolveSkillLaunchModelSelection({
      providers,
      supportedProviderInstanceIds: [claudeDisabled.instanceId, codex.instanceId],
      currentProviderInstanceId: devin.instanceId,
    });
    expect(sharedFromDevin.unavailableExclusiveProvider).toBe(false);
    expect(sharedFromDevin.modelSelection?.instanceId).toBe(codex.instanceId);
  });

  it("partitions skills by saved AI groups, keeps unclassified skills first, and enforces minGroupSize", () => {
    const items = [
      { key: formatSharedSkillGroupKey("new-skill"), label: "New" },
      { key: formatSharedSkillGroupKey("aws-compute"), label: "Compute" },
      { key: formatSharedSkillGroupKey("aws-iam"), label: "IAM" },
      { key: formatSharedSkillGroupKey("solo-in-group"), label: "Solo" },
      { key: formatExclusiveSkillGroupKey("codex", "aws-compute"), label: "Codex AWS" },
    ];
    const catalog = {
      updatedAt: "2026-12-06T00:00:00.000Z",
      groups: [
        {
          name: "AWS",
          skillKeys: [
            formatSharedSkillGroupKey("aws-compute"),
            formatSharedSkillGroupKey("aws-iam"),
          ],
        },
        {
          name: "Partial",
          skillKeys: [
            formatSharedSkillGroupKey("solo-in-group"),
            formatSharedSkillGroupKey("filtered-out"),
          ],
        },
      ],
    };

    const defaultGrouped = applySkillGroups(items, (item) => item.key, catalog);
    expect(defaultGrouped.ungrouped.map((item) => item.label)).toEqual([
      "New",
      "Codex AWS",
      "Solo",
    ]);
    expect(defaultGrouped.groups).toEqual([
      {
        name: "AWS",
        items: [
          { key: "shared:aws-compute", label: "Compute" },
          { key: "shared:aws-iam", label: "IAM" },
        ],
      },
    ]);

    const searchGrouped = applySkillGroups(items, (item) => item.key, catalog, { minGroupSize: 1 });
    expect(searchGrouped.groups.map((group) => [group.name, group.items.length])).toEqual([
      ["AWS", 2],
      ["Partial", 1],
    ]);
  });

  it("matches disabled SKILL.disabled.md entries, resolves source kinds, and builds install prompts", () => {
    const envId = EnvironmentId.make("env-1");
    const disabledSharedSkill: ManagedSkillSummary = {
      id: "personal:ppt-master",
      slug: ManagedSkillSlug.make("ppt-master"),
      displayName: "PPT Master",
      description: "Slides",
      scope: "personal",
      sourceKind: "shared",
      enabled: false,
      filePath: "/home/u/.agents/skills/ppt-master/SKILL.disabled.md",
      projectedPaths: [],
      requiredConnectorIds: [],
      updatedAt: "2026-12-06T00:00:00.000Z",
    };
    const reconciled = reconcileCustomizeSkills({
      managedSkills: [disabledSharedSkill],
      managedEnvironmentId: envId,
      environments: [
        {
          environmentId: envId,
          environmentLabel: "Local",
          providers: [
            makeProvider({
              instanceId: "codex",
              driver: "codex",
              displayName: "Codex",
              skills: [
                {
                  name: "ppt-master",
                  path: "/home/u/.agents/skills/ppt-master/SKILL.md",
                  scope: "user",
                  enabled: true,
                },
              ],
            }),
          ],
        },
      ],
      resolveProviderDisplayName: (provider) => provider.displayName ?? provider.instanceId,
    });
    expect(reconciled.userManaged).toHaveLength(1);
    expect(reconciled.userDiscovered).toHaveLength(0);

    expect(
      resolveManagedSkillSourceKind({
        slug: ManagedSkillSlug.make("install-skill"),
        origin: "anywork",
      }),
    ).toBe("bundled");
    expect(
      resolveManagedSkillSourceKind({
        slug: ManagedSkillSlug.make("office-pptx"),
        origin: "anywork",
      }),
    ).toBe("office");
    expect(
      resolveManagedSkillSourceKind({
        slug: ManagedSkillSlug.make("ppt-master"),
        sourceKind: "shared",
      }),
    ).toBe("shared");

    expect(buildInstallSkillPrompt({ source: "  ", scope: "personal" })).toBe("$install-skill ");
    expect(
      buildInstallSkillPrompt({
        source: "https://github.com/hugohe3/ppt-master",
        scope: "personal",
      }),
    ).toBe(
      "$install-skill Install and configure the skill from: https://github.com/hugohe3/ppt-master\nTarget scope: global (~/.agents/skills)",
    );
    expect(
      buildInstallSkillPrompt({
        source: "hugohe3/ppt-master",
        scope: "space",
        spaceRoot: "/work/deck",
        spaceName: "Deck",
      }),
    ).toBe(
      '$install-skill Install and configure the skill from: hugohe3/ppt-master\nTarget scope: project "Deck" (/work/deck/.agents/skills)',
    );
  });
});
