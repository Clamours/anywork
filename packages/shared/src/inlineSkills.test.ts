import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  findProviderExclusiveSkillConflict,
  formatProviderSkillDisplayName,
  isProviderExclusiveSkill,
  matchInlineSkills,
  resolveProviderSkillSourceKind,
} from "./inlineSkills.ts";

describe("formatProviderSkillDisplayName", () => {
  it.each([
    ["mca_lab_status", "mca_lab_status"],
    ["frontend-design:frontend-design", "frontend-design:frontend-design"],
    ["superpowers:brainstorming", "superpowers:brainstorming"],
    ["DesignSync", "DesignSync"],
  ])("shows %s as its skill name when the provider sets no display name", (name, label) => {
    expect(formatProviderSkillDisplayName({ name })).toBe(label);
  });

  it("prefers the provider display name", () => {
    expect(formatProviderSkillDisplayName({ name: "gh-fix-ci", displayName: " Fix CI " })).toBe(
      "Fix CI",
    );
  });
});

describe("resolveProviderSkillSourceKind", () => {
  it.each([
    [
      {
        path: "/home/u/.codex/plugins/cache/openai-curated-remote/openai-templates/0.1.1/skills/review/SKILL.md",
        scope: "user",
      },
      "app",
      true,
    ],
    [
      {
        path: "/home/u/.codex/.tmp/bundled-marketplaces/openai-bundled/plugins/computer-use/skills/computer-use/SKILL.md",
        scope: "user",
      },
      "app",
      true,
    ],
    [
      {
        path: "/home/u/.cache/codex-runtimes/codex-primary-runtime/plugins/pdf/skills/pdf/SKILL.md",
        scope: "user",
      },
      "app",
      true,
    ],
    [
      {
        path: "/home/u/.claude/plugins/cache/acme/tools/1.0.0/skills/qa/SKILL.md",
        scope: "user",
      },
      "app",
      true,
    ],
    [{ path: "acp://skill/devin-review", scope: "agent" }, "app", true],
    [{ path: "/home/u/.codex/skills/.system/imagegen/SKILL.md", scope: "system" }, "system", true],
    [{ path: "/home/u/.cursor/skills-cursor/loop/SKILL.md", scope: "system" }, "system", true],
    [{ path: "/home/u/.grok/bundled/skills/build/SKILL.md", scope: "bundled" }, "system", true],
    [{ path: "/builtin/opencode.md" }, "system", true],
    [{ path: "/home/u/.agents/skills/aws-iam/SKILL.md", scope: "user" }, "personal", false],
    [{ path: "/home/u/.claude/skills/office-docx/SKILL.md", scope: "user" }, "personal", false],
    [{ path: "/work/repo/.agents/skills/triage/SKILL.md", scope: "repo" }, "repo", false],
    [{ path: "/work/repo/.claude/skills/deploy/SKILL.md", scope: "project" }, "project", false],
    [{ path: "/work/repo/.opencode/skills/plum/SKILL.md" }, "other", false],
  ] as const)("classifies %o as %s (exclusive=%s)", (skill, expectedKind, expectedExclusive) => {
    expect(resolveProviderSkillSourceKind(skill)).toBe(expectedKind);
    expect(isProviderExclusiveSkill(skill)).toBe(expectedExclusive);
  });
});

describe("findProviderExclusiveSkillConflict", () => {
  const codexId = ProviderInstanceId.make("codex");
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const devinId = ProviderInstanceId.make("acpRegistry_devin");
  const providers = [
    {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      slashCommands: [],
      skills: [
        {
          name: "openai-templates:artifact-template-operating-review",
          path: "/home/u/.codex/plugins/cache/openai-curated-remote/openai-templates/0.1.1/skills/artifact-template-operating-review/SKILL.md",
          scope: "user",
          enabled: true,
        },
        {
          name: "imagegen",
          path: "/home/u/.codex/skills/.system/imagegen/SKILL.md",
          scope: "system",
          enabled: true,
        },
        {
          name: "aws-iam",
          path: "/home/u/.agents/skills/aws-iam/SKILL.md",
          scope: "user",
          enabled: true,
        },
      ],
    },
    {
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      slashCommands: [{ name: "imagegen" }],
      skills: [
        {
          name: "acme:qa",
          path: "/home/u/.claude/plugins/cache/acme/1.0/skills/qa/SKILL.md",
          scope: "user",
          enabled: true,
        },
        {
          name: "imagegen",
          path: "/home/u/.claude/skills/imagegen/SKILL.md",
          scope: "user",
          enabled: true,
        },
      ],
    },
    {
      instanceId: devinId,
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: "Devin",
      enabled: true,
      slashCommands: [],
      skills: [],
    },
  ];

  it("blocks another provider's exclusive skill referenced via $mention or leading /slash", () => {
    expect(
      findProviderExclusiveSkillConflict({
        text: "Run $openai-templates:artifact-template-operating-review on Q4 data",
        targetProviderInstanceId: devinId,
        providers,
      }),
    ).toEqual({
      skillName: "openai-templates:artifact-template-operating-review",
      trigger: "mention",
      ownerProviders: [
        { instanceId: codexId, driver: ProviderDriverKind.make("codex"), displayName: "Codex" },
      ],
    });

    expect(
      findProviderExclusiveSkillConflict({
        text: "/openai-templates:artifact-template-operating-review",
        targetProviderInstanceId: devinId,
        providers,
      }),
    ).toEqual({
      skillName: "openai-templates:artifact-template-operating-review",
      trigger: "slash",
      ownerProviders: [
        { instanceId: codexId, driver: ProviderDriverKind.make("codex"), displayName: "Codex" },
      ],
    });
  });

  it("allows exclusive skills on their owning provider, shared user skills, and target overrides", () => {
    expect(
      findProviderExclusiveSkillConflict({
        text: "$openai-templates:artifact-template-operating-review draft slides",
        targetProviderInstanceId: codexId,
        providers,
      }),
    ).toBeNull();
    expect(
      findProviderExclusiveSkillConflict({
        text: "$aws-iam audit policy",
        targetProviderInstanceId: devinId,
        providers,
      }),
    ).toBeNull();
    // Claude has its own user skill named imagegen, so it is allowed on Claude.
    expect(
      findProviderExclusiveSkillConflict({
        text: "$imagegen create logo",
        targetProviderInstanceId: claudeId,
        providers,
      }),
    ).toBeNull();
    // TeX math expressions are ignored.
    expect(
      findProviderExclusiveSkillConflict({
        text: "Compute $imagegen + 1$",
        targetProviderInstanceId: devinId,
        providers,
      }),
    ).toBeNull();
  });
});

describe("matchInlineSkills", () => {
  it("preserves offsets, skill identity, first-name precedence, and unknown tokens", () => {
    const first = { name: "design", displayName: "Design" };
    const duplicate = { name: "design", displayName: "Other design" };
    const namespaced = { name: "pdf:pdf" };
    const matches = [
      ...matchInlineSkills("Use $design then $missing and $pdf:pdf, $pdf:pdf $design", [
        first,
        duplicate,
        namespaced,
      ]),
    ];
    expect(matches).toEqual([
      { start: 4, end: 11, skill: first, rawText: "$design" },
      { start: 40, end: 48, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 49, end: 56, skill: first, rawText: "$design" },
    ]);
    expect(matches[0]?.skill).toBe(first);
    expect(matches[1]?.skill).toBe(namespaced);
    expect(matches[2]?.skill).toBe(first);
  });
});
