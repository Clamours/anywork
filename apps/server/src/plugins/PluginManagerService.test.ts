import { ManagedSkillSlug, PluginId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeServices } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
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
});
