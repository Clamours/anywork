import { describe, expect, it } from "vite-plus/test";

import { resolveSkillIcon, skillPaletteFromColor } from "./skillIcons.ts";

describe("skillIcons", () => {
  it("prioritizes local icon assets over remote URLs, explicit icons, and monogram fallback", () => {
    const resolved = resolveSkillIcon({
      name: "aws-database",
      displayName: "AWS Database",
      path: "/skills/aws-database/SKILL.md",
      iconPath: "/skills/aws-database/icon.svg",
      iconUrl: "https://example.com/icon.svg",
      brandColor: "#1d4ed8",
    });

    expect(resolved.kind).toBe("image");
    if (resolved.kind === "image" && resolved.source === "local") {
      expect(resolved.skillPath).toBe("/skills/aws-database/SKILL.md");
      expect(resolved.iconPath).toBe("/skills/aws-database/icon.svg");
      expect(resolved.palette.bg).toBe("#1D4ED8");
      expect(resolved.fallback).toEqual({
        kind: "monogram",
        letters: "AD",
        palette: resolved.palette,
      });
    }
  });

  it("supports remote HTTPS icon URLs and explicit frontmatter emoji or Lucide icons", () => {
    expect(
      resolveSkillIcon({
        name: "custom-remote",
        iconUrl: "https://example.com/badge.png",
      }),
    ).toMatchObject({
      kind: "image",
      source: "remote",
      iconUrl: "https://example.com/badge.png",
    });

    expect(
      resolveSkillIcon({
        name: "unsafe-remote",
        iconUrl: "javascript:alert(1)",
      }),
    ).toMatchObject({
      kind: "monogram",
      letters: "UR",
    });

    expect(
      resolveSkillIcon({
        name: "weekly-brief",
        icon: "📊",
        brandColor: "#0f766e",
      }),
    ).toMatchObject({
      kind: "emoji",
      emoji: "📊",
      palette: { bg: "#0F766E", fg: "#FFFFFF" },
    });

    expect(
      resolveSkillIcon({
        name: "custom-audit",
        icon: "shield-check",
      }),
    ).toMatchObject({
      kind: "lucide",
      name: "shield-check",
    });
  });

  it("falls back to clean deterministic monograms without guessing from descriptions", () => {
    expect(
      resolveSkillIcon({
        name: "launch-with-aws",
        displayName: "Launch with AWS",
        description: "Migrates JavaScript/Node web apps to AWS production",
      }),
    ).toMatchObject({
      kind: "monogram",
      letters: "LW",
    });

    expect(
      resolveSkillIcon({
        name: "coderabbit:code-review",
      }),
    ).toMatchObject({
      kind: "monogram",
      letters: "CR",
    });

    expect(
      resolveSkillIcon({
        name: "playwright",
      }),
    ).toMatchObject({
      kind: "monogram",
      letters: "PL",
    });

    expect(
      resolveSkillIcon({
        name: "code-review-zh",
        displayName: "代码审查",
      }),
    ).toMatchObject({
      kind: "monogram",
      letters: "代",
    });
  });

  it("computes WCAG-friendly contrast for light vs dark custom hex colors", () => {
    expect(skillPaletteFromColor("#FACC15")?.fg).toBe("#18181B");
    expect(skillPaletteFromColor("#1E3A8A")?.fg).toBe("#FFFFFF");
  });
});
