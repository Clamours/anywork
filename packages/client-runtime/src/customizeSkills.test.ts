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
  buildSkillMarkdown,
  filterCustomizeSkills,
  humanizeSkillDisplayName,
  isCustomizeTab,
  normalizeCustomizeTab,
  normalizeSkillScopeBucket,
  reconcileCustomizeSkills,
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
  readonly spaceRoot?: string;
  readonly filePath: string;
  readonly projectedPaths?: ReadonlyArray<string>;
  readonly description?: string;
  readonly pluginId?: string;
}): ManagedSkillSummary {
  return {
    id:
      input.scope === "space"
        ? `space:${input.spaceRoot ?? ""}:${input.slug}`
        : `personal:${input.slug}`,
    slug: ManagedSkillSlug.make(input.slug),
    displayName: input.displayName,
    description: input.description ?? "",
    scope: input.scope,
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
    expect(normalizeSkillScopeBucket("system")).toBe("builtin");
    expect(normalizeSkillScopeBucket("app")).toBe("builtin");
  });

  it("folds projected managed skills out of discovered skills and deduplicates shared provider skills", () => {
    const envId = EnvironmentId.make("local");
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
        {
          name: "aws-iam",
          path: "/home/u/.claude/skills/aws-iam/SKILL.md",
          scope: "user",
          description: "IAM helper",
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
          name: "builtin-doc",
          path: "/app/.codex/plugins/doc/SKILL.md",
          scope: "system",
          description: "Built-in doc tool",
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
      managedSkills: [managedWeekly],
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

    // Managed skill absorbed both Claude & Codex projections and does not reappear in discovered.
    expect(reconciled.managed).toHaveLength(1);
    expect(reconciled.managed[0]?.syncedProviders.map((p) => p.providerDisplayName)).toEqual([
      "Claude",
      "Codex",
    ]);
    expect(reconciled.discovered.some((entry) => entry.normalizedName === "weekly-brief")).toBe(
      false,
    );
    expect(reconciled.discovered.some((entry) => entry.normalizedName === "replay-only")).toBe(
      false,
    );
    expect(reconciled.discovered.some((entry) => entry.normalizedName === "agent-only")).toBe(
      false,
    );

    // Same-project test-t3-app merged across Claude+Codex, while repo-b stays distinct.
    const projectSkills = reconciled.discovered.filter((entry) => entry.scopeBucket === "space");
    expect(projectSkills).toHaveLength(2);
    const repoASkill = projectSkills.find((entry) => entry.skill.path.includes("/repo-a/"));
    expect(repoASkill?.providers.map((p) => p.providerDisplayName)).toEqual(["Claude", "Codex"]);

    // Personal aws-iam merged across Claude+Codex and preserved the richer description.
    const awsIam = reconciled.discovered.find((entry) => entry.normalizedName === "aws-iam");
    expect(awsIam?.providers.map((p) => p.providerDisplayName)).toEqual(["Claude", "Codex"]);
    expect(awsIam?.skill.description).toBe("Provides verified corrections for IAM behaviors");

    // Counts add up cleanly: 1 managed personal + 2 project + 1 personal + 1 builtin = 5.
    expect(reconciled.scopeCounts).toEqual({
      all: 5,
      space: 2,
      personal: 2,
      builtin: 1,
    });
    expect(reconciled.providerDisplayNames).toEqual(["Claude", "Codex"]);

    // Provider filter applies consistently to BOTH managed and discovered skills.
    const claudeOnly = filterCustomizeSkills(reconciled, {
      scope: "all",
      providerDisplayName: "Claude",
      query: "",
    });
    expect(claudeOnly.managed.map((item) => item.skill.slug)).toEqual(["weekly-brief"]);
    expect(claudeOnly.discovered.map((item) => item.normalizedName)).toEqual([
      "test-t3-app",
      "aws-iam",
    ]);
    expect(claudeOnly.totalCount).toBe(3);

    const codexBuiltin = filterCustomizeSkills(reconciled, {
      scope: "builtin",
      providerDisplayName: "Codex",
      query: "doc",
    });
    expect(codexBuiltin.managed).toHaveLength(0);
    expect(codexBuiltin.discovered.map((item) => item.normalizedName)).toEqual(["builtin-doc"]);
    expect(codexBuiltin.totalCount).toBe(1);
  });
});
