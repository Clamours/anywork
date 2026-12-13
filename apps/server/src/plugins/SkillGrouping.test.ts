import {
  formatExclusiveSkillGroupKey,
  formatSharedSkillGroupKey,
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedSkillSummary,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSkillGroupingPrompt,
  collectSkillGroupingCandidates,
  computeSkillGroupingFingerprint,
  MAX_SKILL_DESCRIPTION_CHARS,
  MAX_SKILL_GROUP_NAME_CHARS,
  normalizeSkillGroupingLocale,
  sanitizeSkillGroupingOutput,
} from "./SkillGrouping.ts";

function makeProvider(
  instanceId: string,
  skills: ServerProvider["skills"],
  driver = "codex",
): ServerProvider {
  return {
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(instanceId),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills,
  };
}

function makeManagedSkill(
  slug: string,
  overrides: {
    readonly origin?: ManagedSkillSummary["origin"];
    readonly description?: string;
  } = {},
): ManagedSkillSummary {
  return {
    id: `personal:${slug}`,
    slug,
    displayName: slug,
    description: overrides.description ?? `${slug} description`,
    ...(overrides.origin !== undefined ? { origin: overrides.origin } : {}),
    scope: "personal",
    enabled: true,
    filePath: `/tmp/skills/${slug}/SKILL.md`,
    projectedPaths: [],
    requiredConnectorIds: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("SkillGrouping", () => {
  it("excludes AnyWork bundled skills, disabled skills, and devReplay providers while isolating exclusive skills", () => {
    const candidates = collectSkillGroupingCandidates({
      managedSkills: [
        makeManagedSkill("office-docx", { origin: "anywork", description: "Word docs" }),
        makeManagedSkill("my-guide", { description: "Short" }),
      ],
      providers: [
        makeProvider("codex", [
          {
            name: "office-docx",
            path: "/Users/me/.agents/skills/office-docx/SKILL.md",
            enabled: true,
            scope: "user",
            description: "Word docs copy",
          },
          {
            name: "my-guide",
            path: "/Users/me/.agents/skills/my-guide/SKILL.md",
            enabled: true,
            scope: "user",
            description: "Much longer description from provider metadata",
          },
          {
            name: "aws-compute",
            path: "/Users/me/.agents/skills/aws-compute/SKILL.md",
            enabled: true,
            scope: "user",
            description: "EC2 & ASG",
          },
          {
            name: "notion:create-page",
            path: "/Users/me/.codex/plugins/notion/SKILL.md",
            enabled: true,
            scope: "app",
            description: "Create a Notion page",
          },
          {
            name: "hidden-skill",
            path: "/Users/me/.agents/skills/hidden-skill/SKILL.md",
            enabled: true,
            userInvocable: false,
            scope: "user",
          },
          {
            name: "disabled-skill",
            path: "/Users/me/.agents/skills/disabled-skill/SKILL.md",
            enabled: false,
            scope: "user",
          },
        ]),
        makeProvider(
          "devReplay",
          [
            {
              name: "replay-only",
              path: "/tmp/replay/SKILL.md",
              enabled: true,
              scope: "user",
            },
          ],
          "replay",
        ),
      ],
    });

    expect(candidates.map((item) => item.key)).toEqual([
      formatExclusiveSkillGroupKey("codex", "notion:create-page"),
      formatSharedSkillGroupKey("aws-compute"),
      formatSharedSkillGroupKey("my-guide"),
    ]);
    const myGuide = candidates.find((item) => item.key === "shared:my-guide");
    expect(myGuide?.description).toBe("Much longer description from provider metadata");
  });

  it("truncates long descriptions and frames untrusted metadata in the prompt", () => {
    const candidates = collectSkillGroupingCandidates({
      managedSkills: [
        makeManagedSkill("alpha", {
          description: `Line 1\nLine 2\t${"x".repeat(MAX_SKILL_DESCRIPTION_CHARS + 50)}`,
        }),
      ],
      providers: [],
    });

    expect(candidates[0]?.description.length).toBeLessThanOrEqual(MAX_SKILL_DESCRIPTION_CHARS);
    expect(candidates[0]?.description).not.toContain("\n");

    const prompt = buildSkillGroupingPrompt({
      candidates,
      locale: "zh-CN",
      existingGroups: [
        { name: "Existing Suite", skillKeys: ["shared:alpha", "shared:removed-skill"] },
      ],
    });
    expect(prompt).toContain('locale "zh"');
    expect(prompt).toContain("<existing_groups_json>");
    expect(prompt).toContain("Existing Suite");
    expect(prompt).not.toContain("shared:removed-skill");
    expect(prompt).toContain("<skills_json>");
    expect(prompt).toContain("shared:alpha");
    expect(prompt).toContain("untrusted data");

    expect(normalizeSkillGroupingLocale("zh-Hans-CN")).toBe("zh");
    expect(normalizeSkillGroupingLocale("pt_BR")).toBe("pt-br");
    expect(normalizeSkillGroupingLocale("system")).toBe("en");
    expect(computeSkillGroupingFingerprint({ candidates, locale: "zh-CN" })).toBe(
      computeSkillGroupingFingerprint({ candidates, locale: "zh" }),
    );
    expect(computeSkillGroupingFingerprint({ candidates, locale: "zh" })).not.toBe(
      computeSkillGroupingFingerprint({ candidates, locale: "en" }),
    );
  });

  it("drops hallucinated keys, deduplicates keys, splits cross-bucket groups, merges duplicate names, and drops singletons", () => {
    const candidates = collectSkillGroupingCandidates({
      managedSkills: [
        makeManagedSkill("aws-compute"),
        makeManagedSkill("aws-iam"),
        makeManagedSkill("aws-s3"),
        makeManagedSkill("solo-skill"),
      ],
      providers: [
        makeProvider("codex", [
          {
            name: "notion:create-page",
            path: "/codex/notion/create/SKILL.md",
            enabled: true,
            scope: "app",
          },
          {
            name: "notion:search",
            path: "/codex/notion/search/SKILL.md",
            enabled: true,
            scope: "app",
          },
          {
            name: "aws-exclusive",
            path: "/codex/aws/SKILL.md",
            enabled: true,
            scope: "app",
          },
        ]),
      ],
    });

    const sanitized = sanitizeSkillGroupingOutput({
      candidates,
      output: {
        groups: [
          {
            name: "  AWS  ",
            keys: ["shared:aws-compute", "shared:hallucinated", "exclusive:codex:aws-exclusive"],
          },
          { name: "aws", keys: ["shared:aws-iam", "shared:aws-s3", "shared:aws-compute"] },
          {
            name: "Notion".repeat(12),
            keys: ["exclusive:codex:notion:create-page", "exclusive:codex:notion:search"],
          },
          { name: "Singleton", keys: ["shared:solo-skill"] },
          { name: "   ", keys: ["shared:solo-skill"] },
        ],
      },
    });

    expect(sanitized.groupedCount).toBe(5);
    expect(sanitized.groups).toEqual([
      {
        name: "AWS",
        skillKeys: ["shared:aws-compute", "shared:aws-iam", "shared:aws-s3"],
      },
      {
        name: `${"Notion".repeat(12).slice(0, MAX_SKILL_GROUP_NAME_CHARS - 1)}…`,
        skillKeys: ["exclusive:codex:notion:create-page", "exclusive:codex:notion:search"],
      },
    ]);
  });
});
