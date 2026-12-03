import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("reads no HEAD path from a removed worktree without spawning Git", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-removed-wt-" });
      const removed = `${parent}/removed`;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      assert.strictEqual(yield* workflow.headPath(removed), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) => Effect.die(`spawned Git in ${input.cwd}`),
            }),
          ),
        ),
      ),
    ),
  );

  it.effect(
    "returns real Workspace Git review diffs for Git repos and empty results for non-Git dirs",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const gitDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-review-git-" });
        const plainDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-review-plain-" });
        const workflow = yield* GitWorkflowService.GitWorkflowService;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* fileSystem.writeFileString(`${gitDir}/app.ts`, 'export const value = "before";\n');
        for (const args of [
          ["init", "-b", "main"],
          ["add", "app.ts"],
          ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "initial"],
        ]) {
          yield* driver.execute({ operation: "test.setupRepo", cwd: gitDir, args });
        }
        yield* fileSystem.writeFileString(`${gitDir}/app.ts`, 'export const value = "after";\n');

        const gitPreview = yield* workflow.getReviewDiffPreview({
          cwd: gitDir,
          sourceKind: "working-tree",
        });
        const workingTreeSource = gitPreview.sources.find(
          (source) => source.kind === "working-tree",
        );
        assert.isDefined(workingTreeSource);
        assert.include(workingTreeSource!.diff, '-export const value = "before";');
        assert.include(workingTreeSource!.diff, '+export const value = "after";');

        const gitContents = yield* workflow.getReviewDiffFileContents({
          cwd: gitDir,
          sourceKind: "working-tree",
          changeType: "change",
          baseRef: null,
          headRef: null,
          oldPath: "app.ts",
          newPath: "app.ts",
        });
        assert.equal(gitContents.oldContents, 'export const value = "before";\n');
        assert.equal(gitContents.newContents, 'export const value = "after";\n');

        const plainPreview = yield* workflow.getReviewDiffPreview({ cwd: plainDir });
        assert.deepEqual(plainPreview.sources, []);
        const plainCommits = yield* workflow.getReviewBranchCommits({ cwd: plainDir });
        assert.deepEqual(plainCommits, { commits: [], truncated: false });
        const plainContents = yield* workflow.getReviewDiffFileContents({
          cwd: plainDir,
          sourceKind: "working-tree",
          changeType: "change",
          baseRef: null,
          headRef: null,
          oldPath: "app.ts",
          newPath: "app.ts",
        });
        assert.deepEqual(plainContents, { oldContents: "", newContents: "" });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          GitWorkflowService.layer.pipe(
            Layer.provide(
              Layer.effect(
                VcsDriverRegistry.VcsDriverRegistry,
                Effect.gen(function* () {
                  const fs = yield* FileSystem.FileSystem;
                  return VcsDriverRegistry.VcsDriverRegistry.of({
                    get: () => Effect.die("unused"),
                    detect: ({ cwd }) =>
                      fs.exists(`${cwd}/.git`).pipe(
                        Effect.map((isRepo) =>
                          isRepo ? ({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle) : null,
                        ),
                        Effect.orElseSucceed(() => null),
                      ),
                    resolve: () =>
                      Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
                    isGitRepository: (cwd) =>
                      fs.exists(`${cwd}/.git`).pipe(Effect.orElseSucceed(() => false)),
                  });
                }),
              ),
            ),
            Layer.provide(Layer.mock(GitManager.GitManager)({})),
            Layer.provideMerge(GitVcsDriver.layer),
            Layer.provideMerge(VcsProcess.layer),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-review-git-" }).pipe(
                Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
              ),
            ),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
});
