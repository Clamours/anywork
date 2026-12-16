import type {
  MigrationEstimateResult,
  MigrationMergeCategories,
  MigrationMissingRepository,
  MigrationPathMapping,
  MigrationPreflightReport,
} from "@t3tools/contracts";

export interface MigrationExportSelection {
  readonly includeAttachments: boolean;
  readonly includeManagedWorkspaces: boolean;
  readonly includeCredentials: boolean;
}

export function computeEstimatedExportBytes(
  estimate: MigrationEstimateResult,
  selection: MigrationExportSelection,
): number {
  return (
    estimate.database.bytes +
    estimate.config.bytes +
    estimate.plugins.bytes +
    estimate.bots.bytes +
    (selection.includeAttachments ? estimate.attachments.bytes : 0) +
    (selection.includeManagedWorkspaces ? estimate.managedWorkspaces.bytes : 0) +
    (selection.includeCredentials ? estimate.credentials.bytes : 0)
  );
}

export function initialPathMappingsDraft(
  missingRepositories: ReadonlyArray<MigrationMissingRepository>,
): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const repo of missingRepositories) {
    if (repo.suggestedLocalPath) {
      draft[repo.sourceWorkspaceRoot] = repo.suggestedLocalPath;
    }
  }
  return draft;
}

export function buildPathMappings(
  missingRepositories: ReadonlyArray<MigrationMissingRepository>,
  draft: Readonly<Record<string, string>>,
): ReadonlyArray<MigrationPathMapping> {
  const mappings: MigrationPathMapping[] = [];
  const seen = new Set<string>();
  for (const repo of missingRepositories) {
    const from = repo.sourceWorkspaceRoot.trim();
    const to = (draft[repo.sourceWorkspaceRoot] ?? "").trim();
    if (!from || !to || from === to || seen.has(from)) continue;
    seen.add(from);
    mappings.push({ from, to });
  }
  return mappings;
}

export function countSelectedMergeCategories(categories: MigrationMergeCategories): number {
  let count = 0;
  if (categories.projectsAndThreads === true) count += 1;
  if (categories.scheduledTasks === true) count += 1;
  if (categories.settings) count += 1;
  if (categories.keybindings) count += 1;
  if (categories.themes) count += 1;
  if (categories.skillsAndPlugins) count += 1;
  if (categories.mcpConnectors) count += 1;
  if (categories.bots) count += 1;
  return count;
}

export function canExecutePreparedImport(input: {
  readonly preflight: MigrationPreflightReport;
  readonly includeCredentials: boolean;
  readonly categories: MigrationMergeCategories;
  readonly hasPermission: boolean;
}): boolean {
  if (!input.hasPermission) return false;
  if (!input.preflight.compatible || !input.preflight.hasEnoughDiskSpace) return false;
  if (
    input.includeCredentials &&
    input.preflight.requiresPassphrase &&
    input.preflight.passphraseValid !== true
  ) {
    return false;
  }
  return countSelectedMergeCategories(input.categories) > 0;
}
