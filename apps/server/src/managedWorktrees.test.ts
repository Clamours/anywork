import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as ManagedWorktrees from "./managedWorktrees.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";

const NOW_UTC = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");
const NOW_MS = DateTime.toEpochMillis(NOW_UTC);

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    createdBy: "user",
    creationSource: "web",
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feat/demo",
    worktreePath: "/tmp/worktree",
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
      sideChat: false,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: NOW_UTC,
    updatedAt: NOW_UTC,
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

describe("ManagedWorktrees", () => {
  it("reports thread idleness for safe worktree removal", () => {
    expect(
      ManagedWorktrees.isThreadIdleForWorktreeRemoval(
        makeThreadShell(),
        NOW_MS,
        DEFAULT_SERVER_SETTINGS,
      ),
    ).toBe(true);
    expect(
      ManagedWorktrees.isThreadIdleForWorktreeRemoval(
        makeThreadShell({ worktreePath: null }),
        NOW_MS,
        DEFAULT_SERVER_SETTINGS,
      ),
    ).toBe(false);
    expect(
      ManagedWorktrees.isThreadIdleForWorktreeRemoval(
        makeThreadShell({ status: "running" }),
        NOW_MS,
        DEFAULT_SERVER_SETTINGS,
      ),
    ).toBe(false);
    expect(
      ManagedWorktrees.isThreadIdleForWorktreeRemoval(
        makeThreadShell({ latestUserMessageAt: NOW_UTC }),
        NOW_MS,
        DEFAULT_SERVER_SETTINGS,
      ),
    ).toBe(false);
  });

  it.live(
    "discovers nested managed worktrees and scratch folders and refuses dirty manual removal",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-managed-worktrees-" });
        const rootReal = yield* fs.realPath(root);
        const baseDir = path.join(rootReal, "home");
        const repoDir = path.join(rootReal, "repo");
        const worktreesDir = path.join(baseDir, "worktrees");
        const nestedWorktree = path.join(worktreesDir, "repo", "replay", "42");
        const scratchFolder = path.join(baseDir, "scratch", "2026-12-15-notes");

        yield* fs.makeDirectory(repoDir, { recursive: true });
        yield* fs.makeDirectory(worktreesDir, { recursive: true });
        yield* fs.makeDirectory(scratchFolder, { recursive: true });

        const configLayer = ServerConfig.ServerConfig.layerTest(baseDir, baseDir).pipe(
          Layer.provideMerge(NodeServices.layer),
        );
        const gitLayer = GitVcsDriver.layer.pipe(
          Layer.provide(Layer.merge(NodeCrypto.layer, configLayer)),
        );
        const git = (cwd: string, args: ReadonlyArray<string>) =>
          Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
            driver.execute({ operation: "test.git", cwd, args }),
          ).pipe(Effect.provide(gitLayer));

        yield* git(repoDir, ["init", "-b", "main"]);
        yield* git(repoDir, ["config", "user.email", "test@example.com"]);
        yield* git(repoDir, ["config", "user.name", "Test"]);
        yield* fs.writeFileString(path.join(repoDir, "README.md"), "hello\n");
        yield* git(repoDir, ["add", "."]);
        yield* git(repoDir, ["commit", "-m", "init"]);
        yield* git(repoDir, ["worktree", "add", "-b", "nested-42", nestedWorktree]);

        const nestedReal = yield* fs.realPath(nestedWorktree);
        const scratchReal = yield* fs.realPath(scratchFolder);

        const sqlMock = Object.assign(
          (() => Effect.succeed([])) as unknown as SqlClient.SqlClient,
          {
            withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
          },
        );

        const serviceLayer = ManagedWorktrees.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              configLayer,
              gitLayer,
              Layer.succeed(HostProcess.HomeDirectory, rootReal),
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
              }),
              Layer.mock(ProjectStore.ProjectStoreV2)({
                listShells: () =>
                  Effect.succeed([
                    {
                      id: ProjectId.make("project-repo"),
                      title: "Repo",
                      hasCustomTitle: false,
                      workspaceRoot: repoDir,
                      repositoryIdentity: null,
                      defaultModelSelection: null,
                      defaultThreadEnvMode: null,
                      autoPull: false,
                      faviconPath: null,
                      projectIcon: null,
                      scripts: [],
                      pinnedAt: null,
                      archivedAt: null,
                      createdAt: IsoDateTime.make("2026-12-15T00:00:00.000Z"),
                      updatedAt: IsoDateTime.make("2026-12-15T00:00:00.000Z"),
                    },
                  ]),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadWorktreePaths: () => Effect.succeed([]),
                getThreadShell: () => Effect.succeed(null),
              }),
              Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
                isLive: () => Effect.succeed(false),
              }),
              Layer.succeed(SqlClient.SqlClient, sqlMock),
              Layer.mock(GitManager.GitManager)({
                invalidateStatus: () => Effect.void,
              }),
              Layer.mock(TerminalManager.TerminalManager)({
                subscribeMetadata: () => Effect.succeed(() => {}),
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* ManagedWorktrees.ManagedWorktrees;
          const discovered = yield* service.discoverWorktrees;
          expect(
            discovered.entries
              .map((entry) => ({
                realPath: entry.realPath,
                linked: entry.linked,
                scratch: entry.scratch,
              }))
              .toSorted((left, right) => left.realPath.localeCompare(right.realPath)),
          ).toEqual(
            [
              { realPath: nestedReal, linked: true, scratch: false },
              { realPath: scratchReal, linked: false, scratch: true },
            ].toSorted((left, right) => left.realPath.localeCompare(right.realPath)),
          );

          // Refuse removing a dirty worktree.
          yield* fs.writeFileString(path.join(nestedReal, "dirty.txt"), "uncommitted\n");
          const dirtyResult = yield* service.removeWorktreeNow(nestedReal);
          expect(dirtyResult.removed).toBe(false);
          expect(yield* fs.exists(nestedReal)).toBe(true);

          // Remove cleanly once uncommitted file is gone.
          yield* fs.remove(path.join(nestedReal, "dirty.txt"));
          const cleanResult = yield* service.removeWorktreeNow(nestedReal);
          expect(cleanResult.removed).toBe(true);
          expect(yield* fs.exists(nestedReal)).toBe(false);

          // Refuse removing scratch folders via removeWorktreeNow.
          const scratchResult = yield* service.removeWorktreeNow(scratchReal);
          expect(scratchResult.removed).toBe(false);
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
