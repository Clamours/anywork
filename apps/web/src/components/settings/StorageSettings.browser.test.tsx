import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import { DEFAULT_SERVER_SETTINGS, ThreadId, type StorageUsageSnapshot } from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  settings: {} as typeof DEFAULT_SERVER_SETTINGS,
  targets: [] as Array<{ environmentId: string; settings: typeof DEFAULT_SERVER_SETTINGS }>,
  run: vi.fn(),
  usage: null as StorageUsageSnapshot | null,
  canCleanStorage: true,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const usage = Atom.make(() => ({ _tag: "Success", value: state.usage, waiting: false }));
  const cleanAllowed = Atom.make(() => state.canCleanStorage);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      storageUsage: (() => usage) as never,
      cleanStorage: {
        ...actual.serverEnvironment.cleanStorage,
        permissionAtom: () => cleanAllowed,
      },
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.run) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environments = state.targets.map(({ environmentId, settings }) => ({
      environmentId,
      label: environmentId,
      serverConfig: {
        settings,
        environment: {
          capabilities: {
            storageUsage: true,
          },
        },
      },
    }));
    return {
      scope: { kind: "all" },
      environments,
      connectedEnvironments: environments,
      targets: state.targets,
      target: null,
    };
  }) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: vi.fn() } };
});

import { StorageSettingsPanel } from "./StorageSettings";

function setup() {
  state.settings = {
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {},
  };
  state.targets = ["env-a", "env-b"].map((environmentId) => ({
    environmentId,
    settings: state.settings,
  }));
  state.usage = null;
  state.canCleanStorage = true;
  state.run.mockReset();
}

it("displays disk usage breakdown, prunes old tool versions directly, confirms worktree deletion, and links chat data threads", async () => {
  setup();
  const initialSnapshot: StorageUsageSnapshot = {
    scannedAt: "2026-12-14T16:00:00.000Z",
    durationMs: 42,
    totalBytes: 1_000_000_000,
    reclaimableBytes: 750_000_000,
    volumeTotalBytes: 500_000_000_000,
    volumeAvailableBytes: 120_000_000_000,
    partial: false,
    categories: [
      {
        id: "obsolete-tools",
        bytes: 500_000_000,
        reclaimableBytes: 500_000_000,
        itemCount: 1,
        partial: false,
        omittedCount: 0,
        omittedBytes: 0,
        cleanAction: { kind: "prune-obsolete-tools" },
        items: [
          {
            id: "acp:devin:3000.15.14",
            label: "Devin 3000.15.14",
            detail: "ACP Registry (binary) · devin",
            bytes: 500_000_000,
            fileCount: 12,
            modifiedAt: "2026-11-30T00:00:00.000Z",
            status: "reclaimable",
            protectedReason: null,
            cleanAction: {
              kind: "prune-obsolete-tools",
              agentId: "devin",
              version: "3000.15.14",
            },
          },
        ],
      },
      {
        id: "worktrees",
        bytes: 250_000_000,
        reclaimableBytes: 250_000_000,
        itemCount: 1,
        partial: false,
        omittedCount: 0,
        omittedBytes: 0,
        cleanAction: null,
        items: [
          {
            id: "worktree:/tmp/wt-feature",
            label: "Repo · Feature thread",
            detail: "feat/storage · /tmp/wt-feature",
            bytes: 250_000_000,
            fileCount: 200,
            modifiedAt: "2026-12-10T00:00:00.000Z",
            status: "reclaimable",
            protectedReason: null,
            cleanAction: { kind: "remove-worktree", worktreePath: "/tmp/wt-feature" },
          },
        ],
      },
      {
        id: "chat-data",
        bytes: 250_000_000,
        reclaimableBytes: 0,
        itemCount: 2,
        partial: false,
        omittedCount: 0,
        omittedBytes: 0,
        cleanAction: null,
        items: [
          {
            id: "chat:scratch:/tmp/scratch/report",
            label: "Quarterly report draft",
            detail: "/tmp/scratch/report",
            bytes: 150_000_000,
            fileCount: 3,
            modifiedAt: "2026-12-14T00:00:00.000Z",
            status: "active",
            protectedReason: "Thread files",
            cleanAction: null,
            threadId: ThreadId.make("thread-scratch-1"),
          },
          {
            id: "database:main",
            label: "statev2.sqlite",
            detail: "userdata/statev2.sqlite",
            bytes: 100_000_000,
            fileCount: 3,
            modifiedAt: "2026-12-14T00:00:00.000Z",
            status: "active",
            protectedReason: null,
            cleanAction: null,
          },
        ],
      },
    ],
  };
  const afterPrune: StorageUsageSnapshot = {
    ...initialSnapshot,
    scannedAt: "2026-12-14T16:01:00.000Z",
    totalBytes: 500_000_000,
    reclaimableBytes: 250_000_000,
    categories: initialSnapshot.categories.map((category) =>
      category.id === "obsolete-tools"
        ? { ...category, bytes: 0, reclaimableBytes: 0, itemCount: 0, items: [], cleanAction: null }
        : category,
    ),
  };
  state.usage = initialSnapshot;
  state.run.mockResolvedValue({
    _tag: "Success",
    value: {
      bytesFreed: 500_000_000,
      removedCount: 1,
      skipped: [],
      snapshot: afterPrune,
    },
  });

  await using screen = await render(
    <RegistryProvider>
      <StorageSettingsPanel />
    </RegistryProvider>,
  );

  await expect.element(screen.getByText("Devin 3000.15.14")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Clean up" }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId: "env-a",
    input: { action: { kind: "prune-obsolete-tools" } },
  });
  await expect.element(screen.getByText("Devin 3000.15.14")).not.toBeInTheDocument();

  // Worktree deletion requires confirmation before invoking the RPC.
  await userEvent.click(screen.getByRole("button", { name: /Worktrees/i }));
  await expect.element(screen.getByText("Repo · Feature thread")).toBeVisible();
  state.run.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Remove Repo · Feature thread" }));
  expect(state.run).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Delete worktree?")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Delete worktree" }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId: "env-a",
    input: { action: { kind: "remove-worktree", worktreePath: "/tmp/wt-feature" } },
  });

  // Chat data displays scratch thread folders read-only with a thread link.
  await userEvent.click(screen.getByRole("button", { name: /Chat data/i }));
  await expect.element(screen.getByText("Quarterly report draft")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open Quarterly report draft" }))
    .toBeVisible();
});
