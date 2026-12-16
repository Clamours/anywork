import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RepositoryIdentity } from "./environment.ts";

const NonNegativeBytes = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

export const DATA_MIGRATION_SCHEMA_VERSION = 1;
export const DATA_MIGRATION_FILE_EXTENSION = ".anywork-backup";
export const DATA_MIGRATION_UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;
export const DATA_MIGRATION_DOWNLOAD_ROUTE_PREFIX = "/api/migration/download";
export const DATA_MIGRATION_UPLOAD_ROUTE_PREFIX = "/api/migration/upload";

export const MigrationConflictStrategy = Schema.Literals(["skip", "overwrite"]);
export type MigrationConflictStrategy = typeof MigrationConflictStrategy.Type;

export const MigrationMergeCategories = Schema.Struct({
  projectsAndThreads: Schema.optional(Schema.Boolean),
  scheduledTasks: Schema.optional(Schema.Boolean),
  settings: Schema.Boolean,
  keybindings: Schema.Boolean,
  themes: Schema.Boolean,
  skillsAndPlugins: Schema.Boolean,
  mcpConnectors: Schema.Boolean,
  bots: Schema.Boolean,
});
export type MigrationMergeCategories = typeof MigrationMergeCategories.Type;

export const DEFAULT_MIGRATION_MERGE_CATEGORIES: MigrationMergeCategories = {
  projectsAndThreads: true,
  scheduledTasks: true,
  settings: true,
  keybindings: true,
  themes: true,
  skillsAndPlugins: true,
  mcpConnectors: true,
  bots: true,
};

export const MigrationEstimateInput = Schema.Struct({
  includeAttachments: Schema.optional(Schema.Boolean),
  includeManagedWorkspaces: Schema.optional(Schema.Boolean),
  includeCredentials: Schema.optional(Schema.Boolean),
});
export type MigrationEstimateInput = typeof MigrationEstimateInput.Type;

export const MigrationCategoryEstimate = Schema.Struct({
  bytes: NonNegativeBytes,
  itemCount: NonNegativeInt,
});
export type MigrationCategoryEstimate = typeof MigrationCategoryEstimate.Type;

export const MigrationEstimateResult = Schema.Struct({
  totalBytes: NonNegativeBytes,
  database: MigrationCategoryEstimate,
  config: MigrationCategoryEstimate,
  plugins: MigrationCategoryEstimate,
  bots: MigrationCategoryEstimate,
  attachments: MigrationCategoryEstimate,
  managedWorkspaces: MigrationCategoryEstimate,
  credentials: MigrationCategoryEstimate,
});
export type MigrationEstimateResult = typeof MigrationEstimateResult.Type;

export const MigrationManifestSource = Schema.Struct({
  platform: Schema.String,
  arch: Schema.String,
  baseDir: Schema.String,
  stateDir: Schema.String,
  environmentId: Schema.String,
});
export type MigrationManifestSource = typeof MigrationManifestSource.Type;

export const MigrationManifestSectionStats = Schema.Struct({
  included: Schema.Boolean,
  bytes: NonNegativeBytes,
  fileCount: NonNegativeInt,
});
export type MigrationManifestSectionStats = typeof MigrationManifestSectionStats.Type;

export const MigrationManifestContents = Schema.Struct({
  database: MigrationManifestSectionStats,
  attachments: MigrationManifestSectionStats,
  managedWorkspaces: MigrationManifestSectionStats,
  plugins: MigrationManifestSectionStats,
  bots: MigrationManifestSectionStats,
  credentials: MigrationManifestSectionStats,
});
export type MigrationManifestContents = typeof MigrationManifestContents.Type;

export const MigrationManifestRepository = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  repositoryIdentity: Schema.NullOr(RepositoryIdentity),
});
export type MigrationManifestRepository = typeof MigrationManifestRepository.Type;

export const MigrationManifestFileEntry = Schema.Struct({
  path: TrimmedNonEmptyString,
  bytes: NonNegativeBytes,
  sha256: TrimmedNonEmptyString,
});
export type MigrationManifestFileEntry = typeof MigrationManifestFileEntry.Type;

export const MigrationManifest = Schema.Struct({
  schemaVersion: Schema.Literal(DATA_MIGRATION_SCHEMA_VERSION),
  createdAt: Schema.String,
  appVersion: Schema.String,
  databaseMigrationHead: NonNegativeInt,
  source: MigrationManifestSource,
  contents: MigrationManifestContents,
  repositories: Schema.Array(MigrationManifestRepository),
  files: Schema.Array(MigrationManifestFileEntry),
});
export type MigrationManifest = typeof MigrationManifest.Type;

export const MigrationCreateExportInput = Schema.Struct({
  includeAttachments: Schema.Boolean,
  includeManagedWorkspaces: Schema.Boolean,
  includeCredentials: Schema.Boolean,
  passphrase: Schema.optional(Schema.String),
  /** Save backup directly in host backups directory (used by mobile remote backup). */
  hostOnly: Schema.optional(Schema.Boolean),
});
export type MigrationCreateExportInput = typeof MigrationCreateExportInput.Type;

export const MigrationCreateExportResult = Schema.Struct({
  exportId: TrimmedNonEmptyString,
  fileName: TrimmedNonEmptyString,
  bytes: NonNegativeBytes,
  sha256: TrimmedNonEmptyString,
  downloadRelativeUrl: Schema.optional(Schema.String),
  hostPath: Schema.optional(Schema.String),
  importCommandHint: Schema.String,
  expiresAt: Schema.optional(Schema.Number),
  manifest: MigrationManifest,
});
export type MigrationCreateExportResult = typeof MigrationCreateExportResult.Type;

export const MigrationInitUploadInput = Schema.Struct({
  fileName: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  totalBytes: PositiveInt,
  chunkBytes: Schema.optional(PositiveInt),
});
export type MigrationInitUploadInput = typeof MigrationInitUploadInput.Type;

export const MigrationInitUploadResult = Schema.Struct({
  uploadId: TrimmedNonEmptyString,
  chunkBytes: PositiveInt,
  totalChunks: PositiveInt,
  uploadBaseRelativeUrl: TrimmedNonEmptyString,
  expiresAt: Schema.Number,
});
export type MigrationInitUploadResult = typeof MigrationInitUploadResult.Type;

export const MigrationPreflightInput = Schema.Struct({
  uploadId: TrimmedNonEmptyString,
  passphrase: Schema.optional(Schema.String),
});
export type MigrationPreflightInput = typeof MigrationPreflightInput.Type;

export const MigrationConflictCategory = Schema.Literals([
  "projects",
  "threads",
  "scheduledTasks",
  "settings",
  "keybindings",
  "themes",
  "skills",
  "plugins",
  "mcpConnectors",
  "bots",
]);
export type MigrationConflictCategory = typeof MigrationConflictCategory.Type;

export const MigrationConflictItem = Schema.Struct({
  category: MigrationConflictCategory,
  key: Schema.String,
  label: Schema.String,
  reason: Schema.Literals(["exists", "managed_policy_locked", "disallowed_driver"]),
});
export type MigrationConflictItem = typeof MigrationConflictItem.Type;

export const MigrationMissingRepository = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  sourceWorkspaceRoot: Schema.String,
  canonicalKey: Schema.NullOr(Schema.String),
  suggestedLocalPath: Schema.NullOr(Schema.String),
});
export type MigrationMissingRepository = typeof MigrationMissingRepository.Type;

export const MigrationPreflightCounts = Schema.Struct({
  projects: NonNegativeInt,
  threads: NonNegativeInt,
  bots: NonNegativeInt,
  skills: NonNegativeInt,
  plugins: NonNegativeInt,
  mcpConnectors: NonNegativeInt,
  scheduledTasks: NonNegativeInt,
});
export type MigrationPreflightCounts = typeof MigrationPreflightCounts.Type;

export const MigrationPreflightReport = Schema.Struct({
  uploadId: Schema.String,
  manifest: MigrationManifest,
  currentDatabaseMigrationHead: NonNegativeInt,
  compatible: Schema.Boolean,
  incompatibilityReason: Schema.optional(Schema.String),
  requiresPassphrase: Schema.Boolean,
  passphraseValid: Schema.optional(Schema.Boolean),
  counts: MigrationPreflightCounts,
  conflicts: Schema.Array(MigrationConflictItem),
  missingRepositories: Schema.Array(MigrationMissingRepository),
  estimatedDiskBytesNeeded: NonNegativeBytes,
  availableDiskBytes: Schema.NullOr(NonNegativeBytes),
  hasEnoughDiskSpace: Schema.Boolean,
  maxRuntimeModeWarning: Schema.optional(Schema.String),
});
export type MigrationPreflightReport = typeof MigrationPreflightReport.Type;

export const MigrationPathMapping = Schema.Struct({
  from: TrimmedNonEmptyString,
  to: TrimmedNonEmptyString,
});
export type MigrationPathMapping = typeof MigrationPathMapping.Type;

export const MigrationExecuteImportInput = Schema.Struct({
  uploadId: TrimmedNonEmptyString,
  passphrase: Schema.optional(Schema.String),
  includeCredentials: Schema.optional(Schema.Boolean),
  conflictStrategy: Schema.optional(MigrationConflictStrategy),
  categories: Schema.optional(MigrationMergeCategories),
  pathMappings: Schema.optional(Schema.Array(MigrationPathMapping)),
  keepTasksAndChannelsEnabled: Schema.optional(Schema.Boolean),
});
export type MigrationExecuteImportInput = typeof MigrationExecuteImportInput.Type;

export const MigrationMergeSummaryItem = Schema.Struct({
  category: Schema.String,
  imported: NonNegativeInt,
  overwritten: NonNegativeInt,
  skipped: NonNegativeInt,
  skippedByPolicy: Schema.Array(Schema.String),
});
export type MigrationMergeSummaryItem = typeof MigrationMergeSummaryItem.Type;

export const MigrationExecuteImportResult = Schema.Struct({
  backupDir: Schema.optional(Schema.String),
  mergeSummary: Schema.Array(MigrationMergeSummaryItem),
  warnings: Schema.Array(Schema.String),
});
export type MigrationExecuteImportResult = typeof MigrationExecuteImportResult.Type;

export const MigrationErrorCode = Schema.Literals([
  "invalid_input",
  "invalid_archive",
  "incompatible_version",
  "passphrase_required",
  "invalid_passphrase",
  "insufficient_space",
  "upload_incomplete",
  "not_found",
  "internal_error",
]);
export type MigrationErrorCode = typeof MigrationErrorCode.Type;

export class MigrationError extends Schema.TaggedError<MigrationError>()("MigrationError", {
  code: MigrationErrorCode,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
