import { describe, expect, it } from "vite-plus/test";

import {
  extractSkillIconFrontmatter,
  isSkillIconImagePath,
  parseOpenAiSkillYamlInterface,
  parsePluginManifestIconMetadata,
  sanitizeSkillBrandColor,
  sanitizeSkillIconUrl,
} from "./skillIconMetadata.ts";

describe("skillIconMetadata", () => {
  it("sanitizes hex colors and named palettes while rejecting CSS injections", () => {
    expect(sanitizeSkillBrandColor("#f90")).toBe("#FF9900");
    expect(sanitizeSkillBrandColor(" #2563eb ")).toBe("#2563EB");
    expect(sanitizeSkillBrandColor("Emerald")).toBe("emerald");
    expect(sanitizeSkillBrandColor("url(javascript:alert(1))")).toBeUndefined();
    expect(sanitizeSkillBrandColor("#12345")).toBeUndefined();
  });

  it("allows only https remote icon URLs", () => {
    expect(sanitizeSkillIconUrl("https://cdn.example.com/icon.svg")).toBe(
      "https://cdn.example.com/icon.svg",
    );
    expect(sanitizeSkillIconUrl("http://cdn.example.com/icon.svg")).toBeUndefined();
    expect(sanitizeSkillIconUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeSkillIconUrl("data:image/svg+xml,<svg/>")).toBeUndefined();
  });

  it("extracts icon tokens, relative icon paths, URLs, and brand colors from frontmatter", () => {
    expect(
      extractSkillIconFrontmatter({
        icon: "🚀",
        "brand-color": "#0ea5e9",
      }),
    ).toEqual({
      icon: "🚀",
      brandColor: "#0EA5E9",
    });

    expect(
      extractSkillIconFrontmatter({
        icon: "./assets/logo.svg",
        color: "violet",
      }),
    ).toEqual({
      iconPathHint: "./assets/logo.svg",
      brandColor: "violet",
    });

    expect(
      extractSkillIconFrontmatter({
        metadata: {
          iconUrl: "https://example.com/skill.png",
          icon: "shield-check",
        },
      }),
    ).toEqual({
      icon: "shield-check",
      iconUrl: "https://example.com/skill.png",
    });
  });

  it("parses Codex-compatible agents/openai.yaml interface metadata", () => {
    const parsed = parseOpenAiSkillYamlInterface(`
interface:
  display_name: "AWS Compute"
  short_description: "EC2 and Lambda operations"
  icon_small: "./assets/compute.svg"
  icon_small_url: "https://example.com/aws-compute.svg"
  brand_color: "#ea580c"
`);
    expect(parsed).toEqual({
      displayName: "AWS Compute",
      shortDescription: "EC2 and Lambda operations",
      iconPathHint: "./assets/compute.svg",
      iconUrl: "https://example.com/aws-compute.svg",
      brandColor: "#EA580C",
    });
  });

  it("validates allowed skill icon image extensions", () => {
    expect(isSkillIconImagePath("icon.svg")).toBe(true);
    expect(isSkillIconImagePath("assets/logo.PNG")).toBe(true);
    expect(isSkillIconImagePath("SKILL.md")).toBe(false);
    expect(isSkillIconImagePath("icon.svg\0.txt")).toBe(false);
  });

  it("parses Codex and Claude plugin.json logo metadata and skill roots", () => {
    expect(
      parsePluginManifestIconMetadata(
        JSON.stringify({
          name: "notion",
          skills: "./skills/",
          interface: {
            displayName: "Notion",
            logo: "./assets/notion.png",
            composerIcon: "./assets/notion-small.svg",
            brandColor: "#111827",
          },
        }),
      ),
    ).toEqual({
      iconPathHint: "./assets/notion.png",
      brandColor: "#111827",
      skillsRoots: ["./skills/"],
    });

    expect(
      parsePluginManifestIconMetadata(
        JSON.stringify({
          name: "remote-plugin",
          interface: {
            logoUrl: "https://cdn.example.com/logo.svg",
          },
        }),
      ),
    ).toEqual({
      iconUrl: "https://cdn.example.com/logo.svg",
    });

    expect(parsePluginManifestIconMetadata("{invalid json")).toBeUndefined();
  });
});
