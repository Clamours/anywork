import { describe, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  enrichProviderSkillsWithIcons,
  probeSkillDirectoryIconMetadata,
  resolveContainedSkillIconFile,
  resolveKnownSkillIconFile,
} from "./SkillIconDiscovery.ts";

describe("SkillIconDiscovery", () => {
  it.effect(
    "discovers local icon files and agents/openai.yaml metadata inside a skill folder",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-skill-icon-discovery-",
        });
        const skillDir = path.join(root, "aws-compute");
        const skillPath = path.join(skillDir, "SKILL.md");
        const iconFile = path.join(skillDir, "assets", "custom.svg");

        yield* fileSystem.makeDirectory(path.join(skillDir, "agents"), { recursive: true });
        yield* fileSystem.makeDirectory(path.join(skillDir, "assets"), { recursive: true });
        yield* fileSystem.writeFileString(skillPath, "---\nname: aws-compute\n---\n# Compute\n");
        yield* fileSystem.writeFileString(iconFile, "<svg></svg>");
        yield* fileSystem.writeFileString(
          path.join(skillDir, "agents", "openai.yaml"),
          `interface:\n  display_name: "AWS Compute"\n  icon_small: "./assets/custom.svg"\n  brand_color: "#ea580c"\n`,
        );

        const probed = yield* probeSkillDirectoryIconMetadata(skillPath);
        const canonicalIcon = yield* fileSystem.realPath(iconFile);

        expect(probed).toMatchObject({
          displayName: "AWS Compute",
          iconPath: canonicalIcon,
          brandColor: "#EA580C",
        });

        const enriched = yield* enrichProviderSkillsWithIcons([
          { name: "aws-compute", path: skillPath, enabled: true },
        ]);
        expect(enriched[0]).toMatchObject({
          name: "aws-compute",
          displayName: "AWS Compute",
          iconPath: canonicalIcon,
          brandColor: "#EA580C",
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects symlinks escaping the skill directory", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-skill-icon-symlink-",
      });
      const skillDir = path.join(root, "my-skill");
      const outsideFile = path.join(root, "secret.svg");
      yield* fileSystem.makeDirectory(skillDir, { recursive: true });
      yield* fileSystem.writeFileString(outsideFile, "<svg>secret</svg>");
      yield* fileSystem.symlink(outsideFile, path.join(skillDir, "icon.svg"));

      const resolved = yield* resolveContainedSkillIconFile(skillDir, "icon.svg");
      expect(resolved).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("resolves only known discovered or managed skills and rejects unknown paths", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-skill-icon-known-",
      });
      const knownDir = path.join(root, "known");
      const unknownDir = path.join(root, "unknown");
      yield* fileSystem.makeDirectory(knownDir, { recursive: true });
      yield* fileSystem.makeDirectory(unknownDir, { recursive: true });
      const knownSkillPath = path.join(knownDir, "SKILL.md");
      const unknownSkillPath = path.join(unknownDir, "SKILL.md");
      const knownIconPath = path.join(knownDir, "icon.svg");
      yield* fileSystem.writeFileString(knownSkillPath, "---\nname: known\n---\n");
      yield* fileSystem.writeFileString(unknownSkillPath, "---\nname: unknown\n---\n");
      yield* fileSystem.writeFileString(knownIconPath, "<svg>ok</svg>");
      yield* fileSystem.writeFileString(path.join(unknownDir, "icon.svg"), "<svg>nope</svg>");

      const canonicalKnownDir = yield* fileSystem.realPath(knownDir);
      const canonicalKnownIcon = yield* fileSystem.realPath(knownIconPath);

      const provider: ServerProvider = {
        instanceId: ProviderInstanceId.make("claude"),
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [
          {
            name: "known",
            path: knownSkillPath,
            enabled: true,
            iconPath: canonicalKnownIcon,
          },
        ],
      };

      expect(
        yield* resolveKnownSkillIconFile({
          skillPath: knownSkillPath,
          providers: [provider],
          managedSkills: [],
        }),
      ).toEqual({
        skillDir: canonicalKnownDir,
        filePath: canonicalKnownIcon,
      });

      expect(
        yield* resolveKnownSkillIconFile({
          skillPath: unknownSkillPath,
          providers: [provider],
          managedSkills: [],
        }),
      ).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("inherits the owning plugin manifest logo when a skill has no icon of its own", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-skill-plugin-logo-",
      });
      const pluginRoot = path.join(root, "notion");
      const skillDir = path.join(pluginRoot, "skills", "notion-wiki");
      const skillPath = path.join(skillDir, "SKILL.md");
      const pluginLogo = path.join(pluginRoot, "assets", "notion.png");

      yield* fileSystem.makeDirectory(path.join(pluginRoot, ".codex-plugin"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(pluginRoot, "assets"), { recursive: true });
      yield* fileSystem.makeDirectory(skillDir, { recursive: true });
      yield* fileSystem.writeFileString(pluginLogo, "fake-png");
      yield* fileSystem.writeFileString(skillPath, "---\nname: notion-wiki\n---\n# Wiki\n");
      yield* fileSystem.writeFileString(
        path.join(pluginRoot, ".codex-plugin", "plugin.json"),
        JSON.stringify({
          name: "notion",
          skills: "./skills/",
          interface: {
            logo: "./assets/notion.png",
            brandColor: "#111827",
          },
        }),
      );

      const canonicalPluginRoot = yield* fileSystem.realPath(pluginRoot);
      const canonicalPluginLogo = yield* fileSystem.realPath(pluginLogo);

      const enriched = yield* enrichProviderSkillsWithIcons([
        { name: "notion-wiki", path: skillPath, enabled: true },
      ]);
      expect(enriched[0]).toMatchObject({
        name: "notion-wiki",
        iconPath: canonicalPluginLogo,
        brandColor: "#111827",
      });

      const provider: ServerProvider = {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [...enriched],
      };

      expect(
        yield* resolveKnownSkillIconFile({
          skillPath,
          providers: [provider],
          managedSkills: [],
        }),
      ).toEqual({
        skillDir: canonicalPluginRoot,
        filePath: canonicalPluginLogo,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "prefers skill-level icon over parent plugin logo and ignores unrelated parent manifests",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-skill-plugin-boundary-",
        });
        const pluginRoot = path.join(root, "suite");
        const ownedSkillDir = path.join(pluginRoot, "skills", "custom-skill");
        const ownedSkillPath = path.join(ownedSkillDir, "SKILL.md");
        const ownIcon = path.join(ownedSkillDir, "icon.svg");
        const unrelatedSkillDir = path.join(pluginRoot, "other", "unrelated-skill");
        const unrelatedSkillPath = path.join(unrelatedSkillDir, "SKILL.md");

        yield* fileSystem.makeDirectory(path.join(pluginRoot, ".codex-plugin"), {
          recursive: true,
        });
        yield* fileSystem.makeDirectory(path.join(pluginRoot, "assets"), { recursive: true });
        yield* fileSystem.makeDirectory(ownedSkillDir, { recursive: true });
        yield* fileSystem.makeDirectory(unrelatedSkillDir, { recursive: true });
        yield* fileSystem.writeFileString(path.join(pluginRoot, "assets", "logo.svg"), "<svg/>");
        yield* fileSystem.writeFileString(
          path.join(pluginRoot, ".codex-plugin", "plugin.json"),
          JSON.stringify({
            name: "suite",
            skills: "./skills/",
            interface: { logo: "./assets/logo.svg" },
          }),
        );
        yield* fileSystem.writeFileString(ownedSkillPath, "---\nname: custom-skill\n---\n");
        yield* fileSystem.writeFileString(ownIcon, "<svg>own</svg>");
        yield* fileSystem.writeFileString(unrelatedSkillPath, "---\nname: unrelated-skill\n---\n");

        const canonicalOwnIcon = yield* fileSystem.realPath(ownIcon);
        const ownedProbed = yield* probeSkillDirectoryIconMetadata(ownedSkillPath);
        expect(ownedProbed.iconPath).toBe(canonicalOwnIcon);

        const unrelatedProbed = yield* probeSkillDirectoryIconMetadata(unrelatedSkillPath);
        expect(unrelatedProbed.iconPath).toBeUndefined();
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
