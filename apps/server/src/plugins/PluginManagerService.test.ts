import {
  DEFAULT_SERVER_SETTINGS,
  ManagedSkillSlug,
  PluginId,
  ProviderDriverKind,
  ProviderInstanceId,
  TextGenerationError,
  type ModelSelection,
  type ServerSettings as ServerSettingsContract,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeServices } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as McpHubService from "./McpHubService.ts";
import * as McpOAuthClient from "./McpOAuthClient.ts";
import * as PluginManagerService from "./PluginManagerService.ts";

const decodeSkillSlug = Schema.decodeSync(ManagedSkillSlug);
const decodePluginId = Schema.decodeSync(PluginId);

function makeTestLayer() {
  return McpHubService.layer.pipe(
    Layer.provideMerge(McpOAuthClient.layer),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-plugin-mgr-test-" }),
    ),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
}

/**
 * Recursively copies a local fixture repo into `destDir` while preserving
 * symbolic links (including escaping symlinks) and POSIX file modes so tests
 * exercise `PluginManagerService`'s full git import pipeline deterministically.
 */
const copyFixtureTreePreservingSymlinks = Effect.fn("test.copyFixtureTree")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  srcDir: string,
  destDir: string,
): Effect.fn.Return<void, PlatformError.PlatformError> {
  const platform = yield* HostProcess.Platform;
  yield* fs.makeDirectory(destDir, { recursive: true });
  const entries = yield* fs.readDirectoryEntries(srcDir);
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.type === "SymbolicLink") {
      const target = yield* fs.readLink(srcPath);
      yield* fs.symlink(target, destPath);
    } else if (entry.type === "Directory") {
      yield* copyFixtureTreePreservingSymlinks(fs, path, srcPath, destPath);
    } else if (entry.type === "File") {
      const info = yield* fs.stat(srcPath);
      yield* fs.copyFile(srcPath, destPath);
      if (platform !== "win32") {
        yield* fs.chmod(destPath, info.mode & 0o777).pipe(Effect.ignore);
      }
    }
  }
});

function makeStubGitCloneSpawner(input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly reposByUrl: ReadonlyMap<string, string>;
  readonly recordedArgs?: Array<ReadonlyArray<string>>;
}) {
  return ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command) || command.command !== "git") {
      return Effect.fail(
        PlatformError.systemError({
          _tag: "PermissionDenied",
          module: "ChildProcess",
          method: "spawn",
          description: "Only `git clone` is stubbed in PluginManagerService tests.",
        }),
      );
    }
    const args = command.args.map((arg) => String(arg));
    input.recordedArgs?.push(args);
    const separatorIndex = args.indexOf("--");
    const repoUrl = separatorIndex >= 0 ? args[separatorIndex + 1] : undefined;
    const cloneDir = separatorIndex >= 0 ? args[separatorIndex + 2] : undefined;
    const fixtureDir = repoUrl ? input.reposByUrl.get(repoUrl) : undefined;
    if (!fixtureDir || !cloneDir) {
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(900_000_001),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(128)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.encodeText(
            Stream.make(`fatal: repository '${repoUrl ?? ""}' not found\n`),
          ),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    }
    return copyFixtureTreePreservingSymlinks(input.fs, input.path, fixtureDir, cloneDir).pipe(
      Effect.as(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(900_000_002),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
  });
}

describe("PluginManagerService", () => {
  it.effect(
    "manages Space and Personal skills with full directory projection while preserving user-authored skills",
    () => {
      const testLayer = makeTestLayer();

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;

          const spaceRoot = path.join(config.stateDir, "test-space");
          const personalClaudeProjection = path.join(config.stateDir, "mock-home-claude-skills");
          const personalAgentsProjection = path.join(config.stateDir, "mock-home-agents-skills");
          yield* fs.makeDirectory(spaceRoot, { recursive: true });

          // Pre-create a user-authored Claude skill that must NEVER be overwritten.
          const userClaudeSkillDir = path.join(spaceRoot, ".claude", "skills", "custom-review");
          yield* fs.makeDirectory(userClaudeSkillDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(userClaudeSkillDir, "SKILL.md"),
            "# User Owned Claude Skill\nDo not touch.\n",
          );

          // Pre-create a user-authored symlink at a personal projection slot that must NEVER be touched.
          const userSymlinkTarget = path.join(config.stateDir, "user-external-skill");
          yield* fs.makeDirectory(userSymlinkTarget, { recursive: true });
          yield* fs.writeFileString(path.join(userSymlinkTarget, "SKILL.md"), "# External Link\n");
          yield* fs.makeDirectory(personalClaudeProjection, { recursive: true });
          yield* fs.symlink(userSymlinkTarget, path.join(personalClaudeProjection, "linked-skill"));

          const pluginLayer = PluginManagerService.layerWithOptions({
            personalProjectionRoots: [personalClaudeProjection, personalAgentsProjection],
          });

          yield* Effect.gen(function* () {
            const manager = yield* PluginManagerService.PluginManagerService;

            // 1. Create a Space skill, add companion files, edit SKILL.md, and verify full directory sync.
            const created = yield* manager.upsertSkill({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("weekly-brief"),
              displayName: "Weekly Brief",
              description: "Summarize weekly metrics",
              instructions: "1. Summarize wins.\n2. List risks.",
            });
            expect(created.enabled).toBe(true);
            expect(created.assetCount).toBe(0);

            const spaceSkillDir = path.join(spaceRoot, ".agents", "skills", "weekly-brief");
            yield* fs.makeDirectory(path.join(spaceSkillDir, "scripts"), { recursive: true });
            yield* fs.writeFileString(
              path.join(spaceSkillDir, "scripts", "compile.py"),
              "#!/usr/bin/env python3\nprint('ok')\n",
            );
            yield* fs.makeDirectory(path.join(spaceSkillDir, "templates"), { recursive: true });
            const binarySample = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0xfe]);
            yield* fs.writeFile(path.join(spaceSkillDir, "templates", "deck.pptx"), binarySample);

            const updatedWithAssets = yield* manager.upsertSkill({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("weekly-brief"),
              displayName: "Weekly Brief",
              description: "Summarize weekly metrics with deck",
              instructions: "Run scripts/compile.py with templates/deck.pptx.",
              overwrite: true,
            });
            expect(updatedWithAssets.assetCount).toBe(2);
            expect(updatedWithAssets.hasScripts).toBe(true);
            expect(updatedWithAssets.assetPaths).toEqual([
              "scripts/compile.py",
              "templates/deck.pptx",
            ]);
            expect(
              yield* fs.exists(
                path.join(spaceRoot, ".claude", "skills", "weekly-brief", "scripts", "compile.py"),
              ),
            ).toBe(true);
            const projectedDeck = yield* fs.readFile(
              path.join(spaceRoot, ".claude", "skills", "weekly-brief", "templates", "deck.pptx"),
            );
            expect(Array.from(projectedDeck)).toEqual(Array.from(binarySample));

            // 2. Overwrite guard fails unless overwrite: true is explicitly passed.
            const dupAttempt = yield* manager
              .upsertSkill({
                scope: "space",
                spaceRoot,
                slug: decodeSkillSlug("weekly-brief"),
                displayName: "Weekly Brief",
                description: "Updated",
                instructions: "New body",
              })
              .pipe(Effect.result);
            expect(dupAttempt._tag).toBe("Failure");
            if (dupAttempt._tag === "Failure") {
              expect(dupAttempt.failure.code).toBe("already_exists");
            }

            // 3. Disabling removes projected directory & renames SKILL.md -> SKILL.disabled.md
            //    without losing companion files; re-enabling restores full directory projection.
            const disabled = yield* manager.setSkillEnabled({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("weekly-brief"),
              enabled: false,
            });
            expect(disabled.enabled).toBe(false);
            expect(disabled.assetCount).toBe(2);
            expect(yield* fs.exists(path.join(spaceSkillDir, "SKILL.disabled.md"))).toBe(true);
            expect(yield* fs.exists(path.join(spaceSkillDir, "scripts", "compile.py"))).toBe(true);
            expect(
              yield* fs.exists(path.join(spaceRoot, ".claude", "skills", "weekly-brief")),
            ).toBe(false);

            const reenabled = yield* manager.setSkillEnabled({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("weekly-brief"),
              enabled: true,
            });
            expect(reenabled.enabled).toBe(true);
            expect(
              yield* fs.exists(
                path.join(spaceRoot, ".claude", "skills", "weekly-brief", "scripts", "compile.py"),
              ),
            ).toBe(true);
            expect(
              yield* fs.exists(
                path.join(spaceRoot, ".claude", "skills", "weekly-brief", "templates", "deck.pptx"),
              ),
            ).toBe(true);

            // 4. User-authored .claude/skills/custom-review must NOT be overwritten.
            yield* manager.upsertSkill({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("custom-review"),
              displayName: "Custom Review",
              description: "Space skill",
              instructions: "Space version",
            });
            const preservedClaudeContent = yield* fs.readFileString(
              path.join(userClaudeSkillDir, "SKILL.md"),
            );
            expect(preservedClaudeContent).toContain("User Owned Claude Skill");

            // 5. User-authored symlink in personal projection root must NOT be overwritten or deleted.
            yield* manager.upsertSkill({
              scope: "personal",
              slug: decodeSkillSlug("linked-skill"),
              displayName: "Linked Skill",
              description: "Personal copy",
              instructions: "Body",
            });
            const linkStat = yield* fs.lstat(path.join(personalClaudeProjection, "linked-skill"));
            expect(linkStat.type).toBe("SymbolicLink");
            expect(yield* fs.readFileString(path.join(userSymlinkTarget, "SKILL.md"))).toContain(
              "External Link",
            );
            expect(
              yield* fs.exists(path.join(personalAgentsProjection, "linked-skill", "SKILL.md")),
            ).toBe(true);

            // 6. Import JSON plugin bundle with bundled skill + MCP connector, toggle, and uninstall.
            const imported = yield* manager.importPackage({
              kind: "manifest",
              scope: "personal",
              enableConnectors: false,
              manifestJson: JSON.stringify({
                id: "finance-kit",
                name: "Finance Kit",
                version: "1.2.0",
                description: "Financial review skills and connector",
                skills: [
                  {
                    slug: "variance-audit",
                    name: "Variance Audit",
                    description: "Audit budget vs actual variance",
                    instructions: "Compare actuals against budget and flag >5% deltas.",
                  },
                ],
                mcpServers: {
                  ledger: {
                    name: "Ledger API",
                    url: "https://ledger.example.com/mcp",
                    authMode: "oauth",
                  },
                },
              }),
            });
            expect(imported.id).toBe(decodePluginId("finance-kit"));
            expect(imported.skills).toHaveLength(1);
            expect(imported.connectorIds).toEqual(["finance-kit-ledger"]);
            expect(
              yield* fs.exists(path.join(personalClaudeProjection, "variance-audit", "SKILL.md")),
            ).toBe(true);

            const hub = yield* McpHubService.McpHubService;
            const hubBefore = yield* hub.list();
            expect(hubBefore.connectors.some((c) => c.id === "finance-kit-ledger")).toBe(true);

            // Deleting package removes both projected skills and plugin-owned connectors.
            yield* manager.deletePackage({ id: imported.id });
            expect(
              yield* fs.exists(path.join(personalClaudeProjection, "variance-audit", "SKILL.md")),
            ).toBe(false);
            const hubAfter = yield* hub.list();
            expect(hubAfter.connectors.some((c) => c.id === "finance-kit-ledger")).toBe(false);
          }).pipe(Effect.provide(pluginLayer));
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "preserves and projects full Git skill directories (scripts, binary templates, workflows, in-repo symlinks, manifest skill paths) across import, toggle, refresh, and uninstall",
    () => {
      const testLayer = makeTestLayer();

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const platform = yield* HostProcess.Platform;
          const config = yield* ServerConfig.ServerConfig;

          const personalClaudeProjection = path.join(config.stateDir, "mock-home-claude-skills");
          const personalAgentsProjection = path.join(config.stateDir, "mock-home-agents-skills");

          // Fixture structured like hugohe3/ppt-master plus a manifest-declared custom skill path.
          const repoDir = path.join(config.stateDir, "upstream-ppt-master");
          const skillRoot = path.join(repoDir, "skills", "ppt-master");
          const customSkillRoot = path.join(repoDir, "extras", "deck-qa");
          yield* fs.makeDirectory(path.join(repoDir, ".claude-plugin"), { recursive: true });
          yield* fs.makeDirectory(path.join(repoDir, "docs"), { recursive: true });
          yield* fs.makeDirectory(path.join(skillRoot, "scripts"), { recursive: true });
          yield* fs.makeDirectory(path.join(skillRoot, "workflows"), { recursive: true });
          yield* fs.makeDirectory(path.join(skillRoot, "references"), { recursive: true });
          yield* fs.makeDirectory(path.join(skillRoot, "templates"), { recursive: true });
          yield* fs.makeDirectory(path.join(skillRoot, "__pycache__"), { recursive: true });
          yield* fs.makeDirectory(path.join(customSkillRoot, "references"), { recursive: true });

          yield* fs.writeFileString(
            path.join(repoDir, ".claude-plugin", "plugin.json"),
            JSON.stringify({
              name: "ppt-master",
              version: "1.0.0",
              description: "Native PPTX generation workflow",
              skills: ["./extras/deck-qa"],
            }),
          );
          yield* fs.writeFileString(
            path.join(repoDir, "docs", "shared-style.md"),
            "# Shared Visual Guidelines\n",
          );
          yield* fs.writeFileString(
            path.join(skillRoot, "SKILL.md"),
            "---\nname: ppt-master\ndescription: Build native editable decks\n---\n\n# PPT Master\n\nUse scripts/project_manager.py.\n",
          );
          const scriptPath = path.join(skillRoot, "scripts", "project_manager.py");
          yield* fs.writeFileString(scriptPath, "#!/usr/bin/env python3\nprint('v1')\n");
          if (platform !== "win32") {
            yield* fs.chmod(scriptPath, 0o755);
          }
          yield* fs.writeFileString(
            path.join(skillRoot, "workflows", "routing.md"),
            "# Routing rules v1\n",
          );
          const binaryPptx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff, 0xfe, 0x88]);
          yield* fs.writeFile(path.join(skillRoot, "templates", "brand.pptx"), binaryPptx);
          // Safe in-repo symlink pointing to repo-level docs/shared-style.md.
          yield* fs.symlink(
            path.join("..", "..", "..", "docs", "shared-style.md"),
            path.join(skillRoot, "references", "shared-style.md"),
          );
          // Cache junk that must be excluded on import.
          yield* fs.writeFileString(path.join(skillRoot, "__pycache__", "temp.pyc"), "junk");

          yield* fs.writeFileString(
            path.join(customSkillRoot, "SKILL.md"),
            "---\nname: deck-qa\ndescription: Audit slide decks\n---\n\n# Deck QA\n\nCheck checklist.\n",
          );
          yield* fs.writeFileString(
            path.join(customSkillRoot, "references", "checklist.md"),
            "- Check alignment\n",
          );

          const repoUrl = "https://github.com/hugohe3/ppt-master.git";
          const recordedArgs: Array<ReadonlyArray<string>> = [];
          const spawnerLayer = Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            makeStubGitCloneSpawner({
              fs,
              path,
              reposByUrl: new Map([[repoUrl, repoDir]]),
              recordedArgs,
            }),
          );
          const pluginLayer = PluginManagerService.layerWithOptions({
            personalProjectionRoots: [personalClaudeProjection, personalAgentsProjection],
          }).pipe(Layer.provide(spawnerLayer));

          yield* Effect.gen(function* () {
            const manager = yield* PluginManagerService.PluginManagerService;

            const imported = yield* manager.importPackage({
              kind: "git",
              url: repoUrl,
              ref: "main",
              scope: "personal",
              enableConnectors: false,
            });
            expect(recordedArgs).toHaveLength(1);
            expect(recordedArgs[0]).toContain("--branch");
            expect(recordedArgs[0]).toContain("main");

            expect(imported.id).toBe(decodePluginId("ppt-master"));
            expect(imported.skills.map((s) => s.slug)).toEqual(["deck-qa", "ppt-master"]);
            const pptSummary = imported.skills.find((s) => s.slug === "ppt-master")!;
            expect(pptSummary.assetCount).toBe(4);
            expect(pptSummary.hasScripts).toBe(true);
            expect(pptSummary.projectedPaths).toHaveLength(2);

            const detail = yield* manager.getSkill({
              scope: "personal",
              slug: decodeSkillSlug("ppt-master"),
              pluginId: imported.id,
            });
            expect(detail.assetPaths).toEqual([
              "references/shared-style.md",
              "scripts/project_manager.py",
              "templates/brand.pptx",
              "workflows/routing.md",
            ]);

            // Verify projected copies exist with binary fidelity, materialized in-repo symlink,
            // preserved executable bit, and excluded __pycache__.
            for (const projectionRoot of [personalClaudeProjection, personalAgentsProjection]) {
              const projectedDir = path.join(projectionRoot, "ppt-master");
              expect(
                yield* fs.readFileString(path.join(projectedDir, "scripts", "project_manager.py")),
              ).toContain("v1");
              expect(
                yield* fs.readFileString(path.join(projectedDir, "references", "shared-style.md")),
              ).toContain("Shared Visual Guidelines");
              expect(
                yield* fs.readFileString(path.join(projectedDir, "workflows", "routing.md")),
              ).toContain("Routing rules v1");
              const projectedBinary = yield* fs.readFile(
                path.join(projectedDir, "templates", "brand.pptx"),
              );
              expect(Array.from(projectedBinary)).toEqual(Array.from(binaryPptx));
              expect(yield* fs.exists(path.join(projectedDir, "__pycache__"))).toBe(false);
              expect(
                yield* fs.exists(
                  path.join(projectionRoot, "deck-qa", "references", "checklist.md"),
                ),
              ).toBe(true);

              if (platform !== "win32") {
                const projectedScriptStat = yield* fs.stat(
                  path.join(projectedDir, "scripts", "project_manager.py"),
                );
                expect(projectedScriptStat.mode & 0o111).not.toBe(0);
              }
            }

            // Disable package -> projected folders are removed; re-enable -> full asset tree returns.
            yield* manager.setPackageEnabled({ id: imported.id, enabled: false });
            expect(yield* fs.exists(path.join(personalClaudeProjection, "ppt-master"))).toBe(false);
            expect(yield* fs.exists(path.join(personalAgentsProjection, "ppt-master"))).toBe(false);

            yield* manager.setPackageEnabled({ id: imported.id, enabled: true });
            expect(
              yield* fs.exists(
                path.join(personalClaudeProjection, "ppt-master", "scripts", "project_manager.py"),
              ),
            ).toBe(true);
            expect(
              yield* fs.exists(
                path.join(personalAgentsProjection, "ppt-master", "templates", "brand.pptx"),
              ),
            ).toBe(true);

            // Simulate upstream update: modify script, add new template, remove old workflow.
            yield* fs.writeFileString(scriptPath, "#!/usr/bin/env python3\nprint('v2')\n");
            yield* fs.writeFile(
              path.join(skillRoot, "templates", "executive.pptx"),
              new Uint8Array([0x50, 0x4b, 0x05, 0x06]),
            );
            yield* fs.remove(path.join(skillRoot, "workflows", "routing.md"));

            const refreshed = yield* manager.refreshPackage({ id: imported.id });
            const refreshedPpt = refreshed.skills.find((s) => s.slug === "ppt-master")!;
            expect(refreshedPpt.assetCount).toBe(4);
            for (const projectionRoot of [personalClaudeProjection, personalAgentsProjection]) {
              const projectedDir = path.join(projectionRoot, "ppt-master");
              expect(
                yield* fs.readFileString(path.join(projectedDir, "scripts", "project_manager.py")),
              ).toContain("v2");
              expect(yield* fs.exists(path.join(projectedDir, "templates", "executive.pptx"))).toBe(
                true,
              );
              expect(yield* fs.exists(path.join(projectedDir, "workflows", "routing.md"))).toBe(
                false,
              );
            }

            // Uninstall cleans up both canonical and projected directories.
            yield* manager.deletePackage({ id: imported.id });
            expect(yield* fs.exists(path.join(personalClaudeProjection, "ppt-master"))).toBe(false);
            expect(yield* fs.exists(path.join(personalAgentsProjection, "ppt-master"))).toBe(false);
            expect(yield* fs.exists(path.join(personalClaudeProjection, "deck-qa"))).toBe(false);
          }).pipe(Effect.provide(pluginLayer));
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "handles root-level Git skill repos in Space scope without duplicate listing and rolls back on escaping symlinks",
    () => {
      const testLayer = makeTestLayer();

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;

          const spaceRoot = path.join(config.stateDir, "deck-space");
          yield* fs.makeDirectory(spaceRoot, { recursive: true });

          // Root-level single-skill repo without plugin.json (like ref-to-pptx-skill).
          const repoDir = path.join(config.stateDir, "upstream-ref-to-pptx");
          yield* fs.makeDirectory(path.join(repoDir, "scripts"), { recursive: true });
          yield* fs.makeDirectory(path.join(repoDir, "templates"), { recursive: true });
          yield* fs.makeDirectory(path.join(repoDir, ".github", "workflows"), { recursive: true });

          yield* fs.writeFileString(
            path.join(repoDir, "SKILL.md"),
            "---\nname: ref-to-pptx\ndescription: Recreate reference slide decks as editable PPTX\n---\n\n# Ref to PPTX\n\nRun scripts/extract.py.\n",
          );
          yield* fs.writeFileString(
            path.join(repoDir, "scripts", "extract.py"),
            "print('extract v1')\n",
          );
          yield* fs.writeFile(
            path.join(repoDir, "templates", "ref.png"),
            new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
          );
          yield* fs.writeFileString(
            path.join(repoDir, ".github", "workflows", "ci.yml"),
            "name: ci\n",
          );

          const repoUrl = "https://github.com/forguse/ref-to-pptx-skill.git";
          const spawnerLayer = Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            makeStubGitCloneSpawner({
              fs,
              path,
              reposByUrl: new Map([[repoUrl, repoDir]]),
            }),
          );
          const pluginLayer = PluginManagerService.layerWithOptions({
            personalProjectionRoots: [],
          }).pipe(Layer.provide(spawnerLayer));

          yield* Effect.gen(function* () {
            const manager = yield* PluginManagerService.PluginManagerService;

            const imported = yield* manager.importPackage({
              kind: "git",
              url: repoUrl,
              scope: "space",
              spaceRoot,
              enableConnectors: false,
            });
            // Uses repository/frontmatter names instead of temp clone-<uuid>.
            expect(imported.id).toBe(decodePluginId("ref-to-pptx-skill"));
            expect(imported.skills).toHaveLength(1);
            expect(imported.skills[0]?.slug).toBe("ref-to-pptx");
            expect(imported.skills[0]?.assetCount).toBe(2);
            expect(imported.skills[0]?.projectedPaths).toHaveLength(2);

            // .github repo wrapper files must not be copied into the skill directory.
            const spaceAgentsDir = path.join(spaceRoot, ".agents", "skills", "ref-to-pptx");
            const spaceClaudeDir = path.join(spaceRoot, ".claude", "skills", "ref-to-pptx");
            for (const dir of [spaceAgentsDir, spaceClaudeDir]) {
              expect(yield* fs.exists(path.join(dir, "scripts", "extract.py"))).toBe(true);
              expect(yield* fs.exists(path.join(dir, "templates", "ref.png"))).toBe(true);
              expect(yield* fs.exists(path.join(dir, ".github"))).toBe(false);
            }

            // listSkills must not duplicate Space-scoped plugin projections in .agents/skills.
            const listed = yield* manager.listSkills({ spaceRoots: [spaceRoot] });
            expect(listed.skills.filter((s) => s.slug === "ref-to-pptx")).toHaveLength(1);

            // Disabling and re-enabling the plugin skill toggles BOTH .agents/skills and .claude/skills.
            yield* manager.setSkillEnabled({
              scope: "space",
              spaceRoot,
              pluginId: imported.id,
              slug: decodeSkillSlug("ref-to-pptx"),
              enabled: false,
            });
            expect(yield* fs.exists(spaceAgentsDir)).toBe(false);
            expect(yield* fs.exists(spaceClaudeDir)).toBe(false);

            yield* manager.setSkillEnabled({
              scope: "space",
              spaceRoot,
              pluginId: imported.id,
              slug: decodeSkillSlug("ref-to-pptx"),
              enabled: true,
            });
            expect(yield* fs.exists(path.join(spaceAgentsDir, "scripts", "extract.py"))).toBe(true);
            expect(yield* fs.exists(path.join(spaceClaudeDir, "templates", "ref.png"))).toBe(true);

            // Introduce an escaping symlink outside the repo and verify refresh fails
            // without corrupting the existing working installation.
            const outsideSecret = path.join(config.stateDir, "outside-secret.txt");
            yield* fs.writeFileString(outsideSecret, "TOP-SECRET");
            yield* fs.symlink(outsideSecret, path.join(repoDir, "scripts", "leak.txt"));

            const failedRefresh = yield* manager
              .refreshPackage({ id: imported.id })
              .pipe(Effect.result);
            expect(failedRefresh._tag).toBe("Failure");
            if (failedRefresh._tag === "Failure") {
              expect(failedRefresh.failure.code).toBe("path_out_of_bounds");
            }

            // Existing working skill and projected assets remain completely intact.
            expect(
              yield* fs.readFileString(path.join(spaceClaudeDir, "scripts", "extract.py")),
            ).toContain("extract v1");
            expect(yield* fs.exists(path.join(spaceClaudeDir, "scripts", "leak.txt"))).toBe(false);
          }).pipe(Effect.provide(pluginLayer));
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "caches listSkills within its TTL, invalidates immediately on mutations, and refreshes after expiry",
    () => {
      const testLayer = makeTestLayer();

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;
          const spaceRoot = path.join(config.stateDir, "cache-space");
          yield* fs.makeDirectory(spaceRoot, { recursive: true });

          const pluginLayer = PluginManagerService.layerWithOptions({
            personalProjectionRoots: [],
          });

          yield* Effect.gen(function* () {
            const manager = yield* PluginManagerService.PluginManagerService;

            yield* manager.upsertSkill({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("alpha-skill"),
              displayName: "Alpha Skill",
              description: "First skill",
              instructions: "Do alpha.",
            });

            const first = yield* manager.listSkills({ spaceRoots: [spaceRoot] });
            expect(first.skills.map((s) => s.slug)).toEqual(["alpha-skill"]);

            // Out-of-band disk addition is served from cache within TTL.
            const externalDir = path.join(spaceRoot, ".agents", "skills", "external-skill");
            yield* fs.makeDirectory(externalDir, { recursive: true });
            yield* fs.writeFileString(
              path.join(externalDir, "SKILL.md"),
              "---\nname: external-skill\ndescription: Added directly on disk\n---\n\n# External\n",
            );
            const cached = yield* manager.listSkills({ spaceRoots: [spaceRoot] });
            expect(cached).toBe(first);

            // Advancing past the 15s TTL refreshes from disk.
            yield* TestClock.adjust("16 seconds");
            const refreshed = yield* manager.listSkills({ spaceRoots: [spaceRoot] });
            expect(refreshed.skills.map((s) => s.slug)).toEqual(["alpha-skill", "external-skill"]);

            // In-app mutation invalidates the cache immediately without waiting for TTL.
            yield* manager.deleteSkill({
              scope: "space",
              spaceRoot,
              slug: decodeSkillSlug("alpha-skill"),
            });
            const afterDelete = yield* manager.listSkills({ spaceRoots: [spaceRoot] });
            expect(afterDelete.skills.map((s) => s.slug)).toEqual(["external-skill"]);
          }).pipe(Effect.provide(pluginLayer));
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "lists bundled AnyWork Office skills with origin 'anywork' and only includes managed projections",
    () => {
      const testLayer = makeTestLayer();
      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;
          const claudeRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-claude-" });
          const agentsRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-agents-" });

          const officeDocxDir = path.join(config.stateDir, "office-skills", "office-docx");
          yield* fs.makeDirectory(officeDocxDir, { recursive: true });
          const officeMarkdown =
            '---\nname: office-docx\ndescription: "Word helper"\n---\n\n# Word (.docx) Workflow\n\nUse "$ANYWORK_OFFICE_PYTHON".\n';
          yield* fs.writeFileString(path.join(officeDocxDir, "SKILL.md"), officeMarkdown);

          // Managed projection in ~/.agents/skills/office-docx
          const managedAgentsSlot = path.join(agentsRoot, "office-docx");
          yield* fs.makeDirectory(managedAgentsSlot, { recursive: true });
          yield* fs.writeFileString(path.join(managedAgentsSlot, "SKILL.md"), officeMarkdown);
          yield* fs.writeFileString(
            path.join(managedAgentsSlot, ".t3-managed-projection"),
            "managed-by-t3-work\n",
          );

          // User-owned custom copy in ~/.claude/skills/office-docx (no managed marker)
          const userClaudeSlot = path.join(claudeRoot, "office-docx");
          yield* fs.makeDirectory(userClaudeSlot, { recursive: true });
          yield* fs.writeFileString(
            path.join(userClaudeSlot, "SKILL.md"),
            "---\nname: office-docx\ndescription: Custom user docx skill\n---\n\n# Custom\n",
          );

          const pluginLayer = PluginManagerService.layerWithOptions({
            personalProjectionRoots: [claudeRoot, agentsRoot],
          });

          yield* Effect.gen(function* () {
            const manager = yield* PluginManagerService.PluginManagerService;
            const listed = yield* manager.listSkills({});
            const bundled = listed.skills.find((s) => s.slug === "office-docx");
            expect(bundled).toMatchObject({
              id: "anywork:office-docx",
              slug: "office-docx",
              origin: "anywork",
              scope: "personal",
              enabled: true,
              projectedPaths: [path.join(managedAgentsSlot, "SKILL.md")],
            });

            const detail = yield* manager.getSkill({
              scope: "personal",
              slug: decodeSkillSlug("office-docx"),
              origin: "anywork",
            });
            expect(detail.origin).toBe("anywork");
            expect(detail.filePath).toBe(path.join(officeDocxDir, "SKILL.md"));

            // User-created personal skill with the same slug overrides the bundled listing.
            yield* manager.upsertSkill({
              scope: "personal",
              slug: decodeSkillSlug("office-docx"),
              displayName: "My DOCX",
              description: "Personal override",
              instructions: "Custom steps.",
            });
            const afterOverride = yield* manager.listSkills({});
            const entries = afterOverride.skills.filter((s) => s.slug === "office-docx");
            expect(entries).toHaveLength(1);
            expect(entries[0]?.id).toBe("personal:office-docx");
            expect(entries[0]?.origin).toBeUndefined();
          }).pipe(Effect.provide(pluginLayer));
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "automatically organizes skills in the background using settings.textGenerationModelSelection, caches by fingerprint, preserves groups on failure, and recovers on model change",
    () => {
      const testLayer = makeTestLayer();
      let activeModel: ModelSelection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.3-codex-spark",
      };
      let failNextCall = false;
      const seenModels: Array<ModelSelection> = [];
      const seenPrompts: Array<string> = [];

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tmpRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-org-test-" });
          const projectionRoot = path.join(tmpRoot, "agents");
          const settingsChanges = yield* PubSub.unbounded<ServerSettingsContract>();

          const makeExtraServices = () =>
            Layer.mergeAll(
              Layer.succeed(ServerSettings.ServerSettingsService, {
                getSettings: Effect.sync(() => ({
                  ...DEFAULT_SERVER_SETTINGS,
                  textGenerationModelSelection: activeModel,
                })),
                streamChanges: Stream.fromPubSub(settingsChanges),
              } as unknown as ServerSettings.ServerSettingsService["Service"]),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([
                  {
                    driver: ProviderDriverKind.make("codex"),
                    instanceId: ProviderInstanceId.make("codex"),
                    enabled: true,
                    installed: true,
                    version: "1.0.0",
                    status: "ready",
                    auth: { status: "authenticated" },
                    checkedAt: "2026-01-01T00:00:00.000Z",
                    models: [],
                    slashCommands: [],
                    skills: [
                      {
                        name: "aws-compute",
                        path: "/tmp/agents/aws-compute/SKILL.md",
                        enabled: true,
                        scope: "user",
                        description: "EC2 compute",
                      },
                      {
                        name: "aws-iam",
                        path: "/tmp/agents/aws-iam/SKILL.md",
                        enabled: true,
                        scope: "user",
                        description: "IAM policies",
                      },
                      {
                        name: "notion:search",
                        path: "/tmp/codex/notion-search/SKILL.md",
                        enabled: true,
                        scope: "app",
                        description: "Search Notion",
                      },
                      {
                        name: "notion:create",
                        path: "/tmp/codex/notion-create/SKILL.md",
                        enabled: true,
                        scope: "app",
                        description: "Create Notion page",
                      },
                    ],
                  },
                ]),
                refresh: () => Effect.succeed([]),
                streamChanges: Stream.empty,
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(TextGeneration.TextGeneration, {
                generateTranscriptionPostProcessing: () => Effect.die("unused"),
                generateBotMemoryDistillation: () => Effect.die("unused"),
                generateCommitMessage: () => Effect.die("unused"),
                generatePrContent: () => Effect.die("unused"),
                generateBranchName: () => Effect.die("unused"),
                generateThreadTitle: () => Effect.die("unused"),
                generateReviewGuide: () => Effect.die("unused"),
                generateSkillGrouping: (input) => {
                  seenModels.push(input.modelSelection);
                  seenPrompts.push(input.prompt);
                  if (failNextCall) {
                    failNextCall = false;
                    return Effect.fail(
                      new TextGenerationError({
                        operation: "generateSkillGrouping",
                        detail: "temporary model error",
                      }),
                    );
                  }
                  return Effect.succeed({
                    groups: [
                      {
                        name: "AWS",
                        keys: ["shared:aws-compute", "shared:aws-iam", "shared:does-not-exist"],
                      },
                      {
                        name: "Notion",
                        keys: ["exclusive:codex:notion:search", "exclusive:codex:notion:create"],
                      },
                      {
                        name: "Solo",
                        keys: ["shared:custom-solo"],
                      },
                    ],
                  });
                },
              }),
            );

          const makePluginLayer = () =>
            PluginManagerService.layerWithOptions({
              personalProjectionRoots: [projectionRoot],
              skillGroupingDebounceMs: 0,
            }).pipe(Layer.provide(makeExtraServices()));

          yield* Effect.scoped(
            Effect.gen(function* () {
              const manager = yield* PluginManagerService.PluginManagerService;
              yield* manager.waitForSkillGroupingIdle;

              const listedZh = yield* manager.listSkills({ locale: "zh" });
              yield* manager.waitForSkillGroupingIdle;
              const settledZh = yield* manager.listSkills({ locale: "zh-CN" });

              expect(settledZh.skillGroupsPending).toBeUndefined();
              expect(settledZh.skillGroups?.locale).toBe("zh");
              expect(settledZh.skillGroups?.model).toBe("gpt-5.3-codex-spark");
              expect(settledZh.skillGroups?.fingerprint).toMatch(/^v1:[a-f0-9]{24}$/);
              expect(settledZh.skillGroups?.groups).toEqual([
                { name: "AWS", skillKeys: ["shared:aws-compute", "shared:aws-iam"] },
                {
                  name: "Notion",
                  skillKeys: ["exclusive:codex:notion:search", "exclusive:codex:notion:create"],
                },
              ]);
              expect(seenModels.at(-1)).toEqual(activeModel);
              expect(seenPrompts.at(-1)).toContain('locale "zh"');
              // Calling listSkills with regional alias zh-CN reuses the cached zh fingerprint without re-running.
              const callsAfterZh = seenPrompts.length;
              expect(listedZh.skills.length).toBeGreaterThanOrEqual(0);
              yield* manager.waitForSkillGroupingIdle;
              expect(seenPrompts.length).toBe(callsAfterZh);

              // A skill mutation triggers incremental re-grouping and passes existing group names for stability.
              yield* manager.upsertSkill({
                scope: "personal",
                slug: decodeSkillSlug("custom-solo"),
                displayName: "Custom Solo",
                description: "Standalone skill",
                instructions: "Do one thing.",
              });
              yield* manager.waitForSkillGroupingIdle;
              expect(seenPrompts.length).toBe(callsAfterZh + 1);
              expect(seenPrompts.at(-1)).toContain("<existing_groups_json>");
              expect(seenPrompts.at(-1)).toContain("AWS");

              // Failure preserves existing groups, backs off repeated requests, and recovers when model changes.
              failNextCall = true;
              const failedLocaleList = yield* manager.listSkills({ locale: "en" });
              expect(failedLocaleList.skillGroupsPending).toBe(true);
              yield* manager.waitForSkillGroupingIdle;
              const callsAfterFailure = seenPrompts.length;

              const afterFailure = yield* manager.listSkills({ locale: "en" });
              expect(afterFailure.skillGroupsPending).toBeUndefined();
              expect(afterFailure.skillGroups?.groups).toHaveLength(2);
              yield* manager.waitForSkillGroupingIdle;
              expect(seenPrompts.length).toBe(callsAfterFailure);

              activeModel = {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4-mini",
              };
              yield* PubSub.publish(settingsChanges, {
                ...DEFAULT_SERVER_SETTINGS,
                textGenerationModelSelection: activeModel,
              });
              yield* manager.waitForSkillGroupingIdle;
              const recovered = yield* manager.listSkills({ locale: "en" });
              expect(recovered.skillGroups?.locale).toBe("en");
              expect(recovered.skillGroups?.model).toBe("gpt-5.4-mini");
              expect(seenPrompts.at(-1)).not.toContain("<existing_groups_json>");
            }).pipe(Effect.provide(makePluginLayer())),
          );

          // Reloading from registry.json with the same skills & locale makes zero extra LLM calls.
          const callsBeforeReload = seenPrompts.length;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const manager = yield* PluginManagerService.PluginManagerService;
              yield* manager.waitForSkillGroupingIdle;
              const reloaded = yield* manager.listSkills({ locale: "en-US" });
              expect(reloaded.skillGroupsPending).toBeUndefined();
              expect(reloaded.skillGroups?.groups).toHaveLength(2);
              expect(seenPrompts.length).toBe(callsBeforeReload);
            }).pipe(Effect.provide(makePluginLayer())),
          );
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );

  it.effect(
    "omits ~/.codex/skills by default, syncs bundled install-skill, and toggles bundled anywork skills reversibly",
    () => {
      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fakeHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-plugin-home-" });
          const claudeRoot = path.join(fakeHome, ".claude", "skills");
          const agentsRoot = path.join(fakeHome, ".agents", "skills");
          const codexRoot = path.join(fakeHome, ".codex", "skills");

          // Pre-seed one legacy AnyWork-managed projection and one user-owned skill under ~/.codex/skills.
          const legacyManagedCodex = path.join(codexRoot, "weekly-note");
          yield* fs.makeDirectory(legacyManagedCodex, { recursive: true });
          yield* fs.writeFileString(path.join(legacyManagedCodex, "SKILL.md"), "# Legacy\n");
          yield* fs.writeFileString(
            path.join(legacyManagedCodex, ".t3-managed-projection"),
            "managed-by-t3-work\n",
          );
          const userOwnedCodex = path.join(codexRoot, "custom-codex");
          yield* fs.makeDirectory(userOwnedCodex, { recursive: true });
          yield* fs.writeFileString(path.join(userOwnedCodex, "SKILL.md"), "# User Codex\n");

          const scopedLayer = makeTestLayer().pipe(
            Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, fakeHome)),
          );

          yield* Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;

            // Pre-seed a cross-state-directory managed Office skill projection (no local office-skills copy).
            const officePptxMarkdown =
              '---\nname: office-pptx\ndescription: "Slides"\n---\n\n# Slides\n\nUse "$ANYWORK_OFFICE_PYTHON".\n';
            const crossStateOfficeSlot = path.join(agentsRoot, "office-pptx");
            yield* fs.makeDirectory(crossStateOfficeSlot, { recursive: true });
            yield* fs.writeFileString(
              path.join(crossStateOfficeSlot, "SKILL.md"),
              officePptxMarkdown,
            );
            yield* fs.writeFileString(
              path.join(crossStateOfficeSlot, ".t3-managed-projection"),
              "managed-by-t3-work\n",
            );

            const providerRefreshed = yield* Deferred.make<void>();
            const pluginLayer = PluginManagerService.layerWithOptions({
              autoOrganizeSkills: false,
            }).pipe(
              Layer.provide(
                Layer.succeed(ProviderRegistry.ProviderRegistry, {
                  getProviders: Effect.succeed([]),
                  refresh: () => Deferred.succeed(providerRefreshed, undefined).pipe(Effect.as([])),
                  streamChanges: Stream.empty,
                } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              ),
            );

            yield* Effect.gen(function* () {
              const manager = yield* PluginManagerService.PluginManagerService;

              // Default startup projects bundled install-skill to ~/.claude and ~/.agents only (never ~/.codex).
              expect(yield* fs.exists(path.join(agentsRoot, "install-skill", "SKILL.md"))).toBe(
                true,
              );
              expect(yield* fs.exists(path.join(claudeRoot, "install-skill", "SKILL.md"))).toBe(
                true,
              );
              expect(yield* fs.exists(path.join(codexRoot, "install-skill"))).toBe(false);

              const initial = yield* manager.listSkills({});
              const installSkill = initial.skills.find((s) => s.id === "anywork:install-skill");
              expect(installSkill).toMatchObject({
                origin: "anywork",
                sourceKind: "bundled",
                enabled: true,
              });

              // Disabling install-skill removes projections while keeping it listed so it can be re-enabled.
              const disabledInstall = yield* manager.setSkillEnabled({
                scope: "personal",
                slug: decodeSkillSlug("install-skill"),
                origin: "anywork",
                enabled: false,
              });
              expect(disabledInstall.enabled).toBe(false);
              yield* Deferred.await(providerRefreshed);
              expect(yield* fs.exists(path.join(agentsRoot, "install-skill"))).toBe(false);
              expect(yield* fs.exists(path.join(claudeRoot, "install-skill"))).toBe(false);
              expect(
                (yield* manager.listSkills({})).skills.find((s) => s.id === "anywork:install-skill")
                  ?.enabled,
              ).toBe(false);

              // Re-enabling restores projections cleanly.
              const reenabledInstall = yield* manager.setSkillEnabled({
                scope: "personal",
                slug: decodeSkillSlug("install-skill"),
                origin: "anywork",
                enabled: true,
              });
              expect(reenabledInstall.enabled).toBe(true);
              expect(yield* fs.exists(path.join(agentsRoot, "install-skill", "SKILL.md"))).toBe(
                true,
              );

              // Disabling a cross-state-dir Office skill materializes it into local staging first.
              const disabledOffice = yield* manager.setSkillEnabled({
                scope: "personal",
                slug: decodeSkillSlug("office-pptx"),
                origin: "anywork",
                enabled: false,
              });
              expect(disabledOffice).toMatchObject({
                id: "anywork:office-pptx",
                origin: "anywork",
                sourceKind: "office",
                enabled: false,
              });
              expect(yield* fs.exists(crossStateOfficeSlot)).toBe(false);
              expect(
                yield* fs.exists(
                  path.join(config.stateDir, "office-skills", "office-pptx", "SKILL.md"),
                ),
              ).toBe(true);

              const reenabledOffice = yield* manager.setSkillEnabled({
                scope: "personal",
                slug: decodeSkillSlug("office-pptx"),
                origin: "anywork",
                enabled: true,
              });
              expect(reenabledOffice.enabled).toBe(true);
              expect(yield* fs.exists(path.join(agentsRoot, "office-pptx", "SKILL.md"))).toBe(true);

              // Upserting a personal skill does not write to ~/.codex/skills, and deleting cleans legacy managed copies only.
              yield* manager.upsertSkill({
                scope: "personal",
                slug: decodeSkillSlug("weekly-note"),
                displayName: "Weekly Note",
                description: "Summary",
                instructions: "Write summary.",
              });
              expect(yield* fs.exists(path.join(agentsRoot, "weekly-note", "SKILL.md"))).toBe(true);
              expect(yield* fs.exists(path.join(claudeRoot, "weekly-note", "SKILL.md"))).toBe(true);
              expect(yield* fs.readFileString(path.join(legacyManagedCodex, "SKILL.md"))).toBe(
                "# Legacy\n",
              );

              yield* manager.deleteSkill({
                scope: "personal",
                slug: decodeSkillSlug("weekly-note"),
              });
              expect(yield* fs.exists(legacyManagedCodex)).toBe(false);
              expect(yield* fs.exists(path.join(userOwnedCodex, "SKILL.md"))).toBe(true);
            }).pipe(Effect.provide(pluginLayer));
          }).pipe(Effect.provide(scopedLayer));
        }).pipe(Effect.provide(NodeServices.layer)),
      );
    },
  );

  it.effect(
    "lists, toggles, guards against shadowing, and deletes directly installed ~/.agents/skills entries safely",
    () => {
      const testLayer = makeTestLayer();
      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const claudeRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-claude-" });
          const agentsRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-agents-" });

          // External agent-installed skill with custom frontmatter metadata.
          const pptDir = path.join(agentsRoot, "ppt-master");
          yield* fs.makeDirectory(path.join(pptDir, "scripts"), { recursive: true });
          const rawSkill =
            '---\nname: ppt-master\ndescription: "Slides generator"\nmetadata:\n  version: "6.10.1"\n---\n\n# PPT Master\n\nWorkflow body.\n';
          yield* fs.writeFileString(path.join(pptDir, "SKILL.md"), rawSkill);
          yield* fs.writeFileString(path.join(pptDir, "scripts", "guard.py"), "print('ok')\n");

          // Symlink in ~/.claude/skills pointing to ~/.agents/skills/ppt-master (standalone claude CLI).
          const linkedClaudePpt = path.join(claudeRoot, "ppt-master");
          yield* fs.symlink(pptDir, linkedClaudePpt);

          // Another shared skill with an independent user-authored directory in ~/.claude/skills.
          const independentDir = path.join(agentsRoot, "independent-skill");
          yield* fs.makeDirectory(independentDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(independentDir, "SKILL.md"),
            "---\nname: independent-skill\ndescription: Agents copy\n---\n\n# Independent\n",
          );
          const independentClaudeDir = path.join(claudeRoot, "independent-skill");
          yield* fs.makeDirectory(independentClaudeDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(independentClaudeDir, "SKILL.md"),
            "# Separate Claude copy\n",
          );

          const pluginLayer = PluginManagerService.layerWithOptions({
            personalProjectionRoots: [claudeRoot, agentsRoot],
            personalAgentsSkillsRoot: agentsRoot,
            syncBundledSkills: false,
            autoOrganizeSkills: false,
          });

          yield* Effect.gen(function* () {
            const manager = yield* PluginManagerService.PluginManagerService;

            const listed = yield* manager.listSkills({});
            const pptSummary = listed.skills.find((s) => s.slug === "ppt-master");
            expect(pptSummary).toMatchObject({
              id: "personal:ppt-master",
              scope: "personal",
              sourceKind: "shared",
              enabled: true,
              filePath: path.join(pptDir, "SKILL.md"),
              projectedPaths: [path.join(linkedClaudePpt, "SKILL.md")],
            });
            // listSkills avoids recursive asset scanning for shared skills; getSkill loads assets on demand.
            expect(pptSummary?.assetCount).toBeUndefined();

            const pptDetail = yield* manager.getSkill({
              scope: "personal",
              slug: decodeSkillSlug("ppt-master"),
            });
            expect(pptDetail.sourceKind).toBe("shared");
            expect(pptDetail.assetCount).toBe(1);
            expect(pptDetail.hasScripts).toBe(true);
            expect(pptDetail.rawMarkdown).toBe(rawSkill);

            // upsertSkill refuses to silently shadow an existing unmanaged ~/.agents/skills entry.
            const conflict = yield* Effect.flip(
              manager.upsertSkill({
                scope: "personal",
                slug: decodeSkillSlug("ppt-master"),
                displayName: "Duplicate",
                description: "Should fail",
                instructions: "Body",
              }),
            );
            expect(conflict.code).toBe("already_exists");

            // Disabling renames SKILL.md -> SKILL.disabled.md in place without rewriting frontmatter or copying.
            const disabled = yield* manager.setSkillEnabled({
              scope: "personal",
              slug: decodeSkillSlug("ppt-master"),
              enabled: false,
            });
            expect(disabled.enabled).toBe(false);
            expect(yield* fs.exists(path.join(pptDir, "SKILL.md"))).toBe(false);
            expect(yield* fs.readFileString(path.join(pptDir, "SKILL.disabled.md"))).toBe(rawSkill);

            const reenabled = yield* manager.setSkillEnabled({
              scope: "personal",
              slug: decodeSkillSlug("ppt-master"),
              enabled: true,
            });
            expect(reenabled.enabled).toBe(true);
            expect(yield* fs.readFileString(path.join(pptDir, "SKILL.md"))).toBe(rawSkill);

            // Deleting removes the shared directory and unlinks matching ~/.claude/skills symlink only.
            yield* manager.deleteSkill({
              scope: "personal",
              slug: decodeSkillSlug("ppt-master"),
            });
            expect(yield* fs.exists(pptDir)).toBe(false);
            expect(
              yield* fs.lstat(linkedClaudePpt).pipe(Effect.orElseSucceed(() => undefined)),
            ).toBe(undefined);

            // Deleting a shared skill never deletes an independent directory under ~/.claude/skills.
            yield* manager.deleteSkill({
              scope: "personal",
              slug: decodeSkillSlug("independent-skill"),
            });
            expect(yield* fs.exists(independentDir)).toBe(false);
            expect(yield* fs.readFileString(path.join(independentClaudeDir, "SKILL.md"))).toBe(
              "# Separate Claude copy\n",
            );
          }).pipe(Effect.provide(pluginLayer));
        }),
      ).pipe(Effect.provide(testLayer));
    },
  );
});
