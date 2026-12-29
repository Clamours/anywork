import * as NodeServices from "@effect/platform-node/NodeServices";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import {
  DEFAULT_SERVER_SETTINGS,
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
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as ManagedWorktrees from "./managedWorktrees.ts";
import * as StorageUsage from "./storageUsage.ts";

describe("StorageUsage", () => {
  it.effect(
    "categorizes disk usage without double counting and safely cleans obsolete tools, caches, logs, and artifacts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-storage-usage-" });
        const configLayer = ServerConfig.ServerConfig.layerTest(baseDir, baseDir);

        // Seed files across all major categories.
        const stateDir = path.join(baseDir, "userdata");
        const cachesDir = path.join(baseDir, "caches");
        const toolsDir = path.join(baseDir, "tools");
        const devinOld = path.join(toolsDir, "devin", "3000.15.14");
        const devinCurrent = path.join(toolsDir, "devin", "3000.17.16");
        const acpRegistryCacheDir = path.join(cachesDir, "acp-registry");
        const prCacheDir = path.join(cachesDir, "pull-requests");
        const logsDir = path.join(stateDir, "logs");
        const browserArtifactsDir = path.join(stateDir, "browser-artifacts");
        const computerArtifactsDir = path.join(stateDir, "computer-artifacts");
        const cuaDriverRuntimeDir = path.join(baseDir, "runtimes", "cua-driver", "bundles", "abc");
        const attachmentsDir = path.join(stateDir, "attachments");
        const worktreesDir = path.join(baseDir, "worktrees");
        const nestedWorktreeDir = path.join(worktreesDir, "repository", "replay", "1376");
        const scratchDir = path.join(baseDir, "scratch");
        const activeScratchDir = path.join(scratchDir, "2026-12-15-quarterly-report");
        const orphanScratchDir = path.join(scratchDir, "2026-12-10-orphan");

        yield* fs.makeDirectory(devinOld, { recursive: true });
        yield* fs.makeDirectory(devinCurrent, { recursive: true });
        yield* fs.makeDirectory(path.join(acpRegistryCacheDir, "package-installs"), {
          recursive: true,
        });
        yield* fs.makeDirectory(prCacheDir, { recursive: true });
        yield* fs.makeDirectory(logsDir, { recursive: true });
        yield* fs.makeDirectory(browserArtifactsDir, { recursive: true });
        yield* fs.makeDirectory(computerArtifactsDir, { recursive: true });
        yield* fs.makeDirectory(cuaDriverRuntimeDir, { recursive: true });
        yield* fs.makeDirectory(attachmentsDir, { recursive: true });
        yield* fs.makeDirectory(nestedWorktreeDir, { recursive: true });
        yield* fs.makeDirectory(activeScratchDir, { recursive: true });
        yield* fs.makeDirectory(orphanScratchDir, { recursive: true });

        yield* fs.writeFile(path.join(devinOld, "devin.bin"), new Uint8Array(16_384));
        yield* fs.writeFile(path.join(devinCurrent, "devin.bin"), new Uint8Array(16_384));
        yield* fs.writeFile(path.join(nestedWorktreeDir, "payload.bin"), new Uint8Array(10_240));
        yield* fs.writeFile(path.join(activeScratchDir, "report.docx"), new Uint8Array(14_336));
        yield* fs.writeFile(path.join(orphanScratchDir, "draft.txt"), new Uint8Array(6_144));
        yield* fs.writeFile(
          path.join(acpRegistryCacheDir, "registry.json"),
          new TextEncoder().encode('{"version":"1.0.0","agents":[]}'),
        );
        yield* fs.writeFile(
          path.join(acpRegistryCacheDir, "package-installs", "receipt.json"),
          new TextEncoder().encode("{}"),
        );
        yield* fs.writeFile(path.join(prCacheDir, "pr.json"), new Uint8Array(8_192));
        yield* fs.writeFile(path.join(logsDir, "server.trace.ndjson"), new Uint8Array(4_096));
        yield* fs.writeFile(path.join(logsDir, "server.trace.ndjson.1"), new Uint8Array(8_192));
        yield* fs.writeFile(path.join(browserArtifactsDir, "capture.png"), new Uint8Array(12_288));
        yield* fs.writeFile(
          path.join(computerArtifactsDir, "desktop-capture.png"),
          new Uint8Array(10_240),
        );
        yield* fs.writeFile(path.join(cuaDriverRuntimeDir, "cua-driver"), new Uint8Array(20_480));
        yield* fs.writeFile(path.join(stateDir, "statev2.sqlite"), new Uint8Array(24_576));
        yield* fs.writeFile(path.join(attachmentsDir, "thread-1-img.png"), new Uint8Array(4_096));

        let prunedOld = false;
        const devinOldReal = yield* fs.realPath(devinOld);
        const devinCurrentReal = yield* fs.realPath(devinCurrent);
        const worktreesDirReal = yield* fs.realPath(worktreesDir);
        const nestedWorktreeReal = yield* fs.realPath(nestedWorktreeDir);
        const scratchDirReal = yield* fs.realPath(scratchDir);
        const activeScratchReal = yield* fs.realPath(activeScratchDir);
        const orphanScratchReal = yield* fs.realPath(orphanScratchDir);
        const nowUtc = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");
        const scratchThread: OrchestrationV2ThreadShell = {
          createdBy: "user",
          creationSource: "web",
          id: ThreadId.make("thread-scratch-1"),
          projectId: ProjectId.make("project-scratch"),
          title: "Quarterly report draft",
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: activeScratchReal,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: ThreadId.make("thread-scratch-1"),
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
          itemCount: 2,
          visibleItemCount: 2,
          createdAt: nowUtc,
          updatedAt: nowUtc,
          archivedAt: null,
          deletedAt: null,
        };

        const serviceLayer = StorageUsage.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              configLayer,
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
              }),
              Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
                listInstalledVersions: () =>
                  Effect.sync(() => [
                    {
                      agentId: "devin",
                      displayName: "Devin",
                      version: "3000.17.16",
                      directoryName: "3000.17.16",
                      installPath: devinCurrentReal,
                      distribution: "binary" as const,
                      status: "active" as const,
                      protectedReason: null,
                    },
                    ...(prunedOld
                      ? []
                      : [
                          {
                            agentId: "devin",
                            displayName: "Devin",
                            version: "3000.15.14",
                            directoryName: "3000.15.14",
                            installPath: devinOldReal,
                            distribution: "binary" as const,
                            status: "obsolete" as const,
                            protectedReason: null,
                          },
                        ]),
                  ]),
                pruneObsoleteVersions: () =>
                  Effect.gen(function* () {
                    if (prunedOld) return { removed: [], skipped: [] };
                    yield* fs
                      .remove(devinOldReal, { recursive: true, force: true })
                      .pipe(Effect.orDie);
                    prunedOld = true;
                    return {
                      removed: [
                        {
                          agentId: "devin",
                          version: "3000.15.14",
                          installPath: devinOldReal,
                        },
                      ],
                      skipped: [],
                    };
                  }),
              }),
              Layer.mock(ManagedWorktrees.ManagedWorktrees)({
                discoverWorktrees: Effect.succeed({
                  managedRoots: [worktreesDirReal],
                  scratchRoot: scratchDirReal,
                  entries: [
                    {
                      realPath: nestedWorktreeReal,
                      managedRoot: worktreesDirReal,
                      scratch: false,
                      linked: true,
                      referenced: false,
                    },
                    {
                      realPath: activeScratchReal,
                      managedRoot: scratchDirReal,
                      scratch: true,
                      linked: false,
                      referenced: true,
                    },
                    {
                      realPath: orphanScratchReal,
                      managedRoot: scratchDirReal,
                      scratch: true,
                      linked: false,
                      referenced: false,
                    },
                  ],
                }),
                listLiveTerminalPaths: Effect.succeed([]),
                removeWorktreeNow: () =>
                  Effect.succeed({ removed: false as const, reason: "Uncommitted local changes." }),
              }),
              Layer.mock(DatabaseStorage.DatabaseStorage)({
                status: Stream.make({
                  databaseBytes: 24_576,
                  reclaimableBytes: 4_096,
                  incrementalVacuumEnabled: false,
                  compactCommand: "anywork doctor",
                  canReclaim: true,
                }),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getShellSnapshot: () =>
                  Effect.succeed({
                    schemaVersion: 1,
                    snapshotSequence: 0,
                    threads: [scratchThread],
                    archivedThreads: [],
                  }),
              }),
              Layer.mock(ProjectStore.ProjectStoreV2)({
                listShells: () => Effect.succeed([]),
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const storageUsage = yield* StorageUsage.StorageUsage;
          const initial = yield* storageUsage.inspect({ refresh: true });
          const byId = new Map(initial.categories.map((category) => [category.id, category]));

          expect(byId.get("obsolete-tools")?.items.map((item) => item.label)).toEqual([
            "Devin 3000.15.14",
          ]);
          expect(byId.get("worktrees")?.items).toEqual([
            expect.objectContaining({
              label: "repository/replay/1376",
              status: "reclaimable",
              cleanAction: { kind: "remove-worktree", worktreePath: nestedWorktreeReal },
            }),
          ]);
          expect(byId.get("tools-and-runtimes")?.items.map((item) => item.label)).toEqual([
            "Computer Use driver",
            "Devin 3000.17.16",
          ]);
          const chatData = byId.get("chat-data");
          expect(chatData?.bytes).toBeGreaterThan(0);
          expect(chatData?.reclaimableBytes).toBe(4_096);
          expect(chatData?.cleanAction).toBeNull();
          expect(chatData?.items).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: "database:main", cleanAction: null }),
              expect.objectContaining({
                id: "attachments:active",
                fileCount: 1,
                cleanAction: null,
              }),
              expect.objectContaining({
                label: "Quarterly report draft",
                status: "active",
                protectedReason: "Thread files",
                cleanAction: null,
                threadId: scratchThread.id,
              }),
              expect.objectContaining({
                label: "2026-12-10-orphan",
                status: "protected",
                protectedReason: "Orphaned thread folder",
                cleanAction: null,
              }),
            ]),
          );
          expect(
            chatData?.items.find((item) => item.label === "2026-12-10-orphan")?.threadId,
          ).toBeUndefined();
          expect(byId.get("caches")?.items.some((item) => item.id === "cache:pull-requests")).toBe(
            true,
          );
          expect(
            byId.get("caches")?.items.some((item) => item.id === "cache:acp-registry-metadata"),
          ).toBe(true);
          expect(
            byId.get("tools-and-runtimes")?.items.some((item) => item.id === "runtime:cua-driver"),
          ).toBe(true);
          expect(
            byId
              .get("artifacts-and-logs")
              ?.items.map((item) => item.id)
              .sort(),
          ).toEqual(["artifacts:browser", "artifacts:computer", "logs:current", "logs:rotated"]);
          expect(initial.totalBytes).toBe(
            initial.categories.reduce((sum, category) => sum + category.bytes, 0),
          );

          // 1. Clean obsolete tools
          const pruned = yield* storageUsage.clean({
            action: { kind: "prune-obsolete-tools" },
          });
          expect(pruned.removedCount).toBe(1);
          expect(pruned.bytesFreed).toBeGreaterThan(0);
          expect(pruned.snapshot.categories.find((c) => c.id === "obsolete-tools")?.items).toEqual(
            [],
          );
          expect(yield* fs.exists(devinCurrent)).toBe(true);

          // 2. Clean caches while preserving ACP registry index & package-installs receipts
          const clearedCaches = yield* storageUsage.clean({
            action: { kind: "clear-caches" },
          });
          expect(clearedCaches.removedCount).toBeGreaterThan(0);
          expect(yield* fs.exists(prCacheDir)).toBe(false);
          expect(yield* fs.exists(path.join(acpRegistryCacheDir, "registry.json"))).toBe(true);
          expect(
            yield* fs.exists(path.join(acpRegistryCacheDir, "package-installs", "receipt.json")),
          ).toBe(true);

          // 3. Clean rotated logs while keeping active log file
          const clearedLogs = yield* storageUsage.clean({
            action: { kind: "clear-rotated-logs" },
          });
          expect(clearedLogs.removedCount).toBe(1);
          expect(yield* fs.exists(path.join(logsDir, "server.trace.ndjson.1"))).toBe(false);
          expect(yield* fs.exists(path.join(logsDir, "server.trace.ndjson"))).toBe(true);

          // 4. Clean browser and computer artifacts
          const clearedArtifacts = yield* storageUsage.clean({
            action: { kind: "clear-browser-artifacts" },
          });
          expect(clearedArtifacts.removedCount).toBe(1);
          expect(yield* fs.exists(path.join(browserArtifactsDir, "capture.png"))).toBe(false);

          const clearedComputerArtifacts = yield* storageUsage.clean({
            action: { kind: "clear-computer-artifacts" },
          });
          expect(clearedComputerArtifacts.removedCount).toBe(1);
          expect(yield* fs.exists(path.join(computerArtifactsDir, "desktop-capture.png"))).toBe(
            false,
          );
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
