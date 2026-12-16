import {
  DEFAULT_MIGRATION_MERGE_CATEGORIES,
  ProjectId,
  type MigrationEstimateResult,
  type MigrationPreflightReport,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPathMappings,
  canExecutePreparedImport,
  computeEstimatedExportBytes,
  countSelectedMergeCategories,
  initialPathMappingsDraft,
} from "./DataMigrationSection.logic";

const sampleEstimate: MigrationEstimateResult = {
  totalBytes: 1000,
  database: { bytes: 500, itemCount: 1 },
  config: { bytes: 50, itemCount: 3 },
  plugins: { bytes: 100, itemCount: 5 },
  bots: { bytes: 50, itemCount: 2 },
  attachments: { bytes: 200, itemCount: 4 },
  managedWorkspaces: { bytes: 80, itemCount: 6 },
  credentials: { bytes: 20, itemCount: 2 },
};

const basePreflight: MigrationPreflightReport = {
  uploadId: "up-1",
  manifest: {
    schemaVersion: 1,
    createdAt: "2026-12-15T00:00:00.000Z",
    appVersion: "1.0.0",
    databaseMigrationHead: 110,
    source: {
      platform: "darwin",
      arch: "arm64",
      baseDir: "/old/.t3",
      stateDir: "/old/.t3/userdata",
      environmentId: "env-old",
    },
    contents: {
      database: { included: true, bytes: 500, fileCount: 1 },
      attachments: { included: true, bytes: 200, fileCount: 4 },
      managedWorkspaces: { included: true, bytes: 80, fileCount: 6 },
      plugins: { included: true, bytes: 100, fileCount: 5 },
      bots: { included: true, bytes: 50, fileCount: 2 },
      credentials: { included: true, bytes: 20, fileCount: 2 },
    },
    repositories: [],
    files: [],
  },
  currentDatabaseMigrationHead: 110,
  compatible: true,
  requiresPassphrase: true,
  passphraseValid: false,
  counts: {
    projects: 1,
    threads: 2,
    bots: 1,
    skills: 1,
    plugins: 0,
    mcpConnectors: 1,
    scheduledTasks: 1,
  },
  conflicts: [],
  missingRepositories: [
    {
      projectId: ProjectId.make("proj-1"),
      title: "App",
      sourceWorkspaceRoot: "/old/code/app",
      canonicalKey: "github.com/org/app",
      suggestedLocalPath: "/new/code/app",
    },
  ],
  estimatedDiskBytesNeeded: 1000,
  availableDiskBytes: 50_000,
  hasEnoughDiskSpace: true,
};

describe("DataMigrationSection.logic", () => {
  it("computes export totals dynamically from optional sections", () => {
    expect(
      computeEstimatedExportBytes(sampleEstimate, {
        includeAttachments: false,
        includeManagedWorkspaces: false,
        includeCredentials: false,
      }),
    ).toBe(700);
    expect(
      computeEstimatedExportBytes(sampleEstimate, {
        includeAttachments: true,
        includeManagedWorkspaces: true,
        includeCredentials: true,
      }),
    ).toBe(1000);
  });

  it("prefills suggested local paths and omits unchanged or empty mappings", () => {
    const draft = initialPathMappingsDraft(basePreflight.missingRepositories);
    expect(draft).toEqual({ "/old/code/app": "/new/code/app" });
    expect(buildPathMappings(basePreflight.missingRepositories, draft)).toEqual([
      { from: "/old/code/app", to: "/new/code/app" },
    ]);
    expect(buildPathMappings(basePreflight.missingRepositories, { "/old/code/app": "  " })).toEqual(
      [],
    );
    expect(
      buildPathMappings(basePreflight.missingRepositories, { "/old/code/app": "/old/code/app" }),
    ).toEqual([]);
  });

  it("gates execution on compatibility, disk space, passphrase unlock, permissions, and selected categories", () => {
    expect(countSelectedMergeCategories(DEFAULT_MIGRATION_MERGE_CATEGORIES)).toBe(8);

    // Locked credentials block execution when includeCredentials is true, but allow when false.
    expect(
      canExecutePreparedImport({
        preflight: basePreflight,
        includeCredentials: true,
        categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
        hasPermission: true,
      }),
    ).toBe(false);
    expect(
      canExecutePreparedImport({
        preflight: basePreflight,
        includeCredentials: false,
        categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
        hasPermission: true,
      }),
    ).toBe(true);
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true },
        includeCredentials: true,
        categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
        hasPermission: true,
      }),
    ).toBe(true);

    // Empty category selection blocks import, while selecting only projectsAndThreads or scheduledTasks enables it.
    const emptyCategories = {
      projectsAndThreads: false,
      scheduledTasks: false,
      settings: false,
      keybindings: false,
      themes: false,
      skillsAndPlugins: false,
      mcpConnectors: false,
      bots: false,
    };
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true },
        includeCredentials: false,
        categories: emptyCategories,
        hasPermission: true,
      }),
    ).toBe(false);
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true },
        includeCredentials: false,
        categories: { ...emptyCategories, projectsAndThreads: true },
        hasPermission: true,
      }),
    ).toBe(true);
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true },
        includeCredentials: false,
        categories: { ...emptyCategories, scheduledTasks: true },
        hasPermission: true,
      }),
    ).toBe(true);

    // Missing permission, incompatible version, or insufficient disk space blocks import.
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true },
        includeCredentials: false,
        categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
        hasPermission: false,
      }),
    ).toBe(false);
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true, compatible: false },
        includeCredentials: false,
        categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
        hasPermission: true,
      }),
    ).toBe(false);
    expect(
      canExecutePreparedImport({
        preflight: { ...basePreflight, passphraseValid: true, hasEnoughDiskSpace: false },
        includeCredentials: false,
        categories: DEFAULT_MIGRATION_MERGE_CATEGORIES,
        hasPermission: true,
      }),
    ).toBe(false);
  });
});
