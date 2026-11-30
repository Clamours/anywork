import type {
  OfficeAutomationConnectedHostSummary,
  OfficeHostApp,
  OrchestrationV2ThreadContentChangeEntry,
  ThreadOfficeDocument,
} from "@t3tools/contracts";
import {
  deriveThreadOfficeChanges,
  extractDocumentTitleFromUrl,
  isGenericOfficeDocumentTitle,
  joinWorkspaceLocalPath,
  matchWorkspaceEntryForOfficeDocument,
  normalizeDocumentIdentityKey,
  normalizeLocalDocumentPath,
  officeDocumentsMatch,
  resolveWorkspaceRelativePathFromLocalPath,
  type OfficeToolChangeItemInput,
  type RunOfficeDocumentChange,
  type RunOfficeDocumentOperation,
} from "@t3tools/shared/officeToolSummary";
import { fileBasename } from "@t3tools/shared/path";

import { groupExternalFilePaths, type ExternalDirectoryGroup } from "~/lib/externalFileGroups";
import type { TurnDiffSummary } from "~/types";
import { entryName } from "../projectHome/projectHomeModel";

export interface UnifiedContentChangeItem {
  readonly key: string;
  readonly kind: "office" | "workspace";
  readonly scope: "workspace" | "external";
  readonly title: string;
  readonly hostApp?: OfficeHostApp | "office";
  readonly documentUrl: string | null;
  readonly localPath: string | null;
  readonly workspaceRelativePath: string | null;
  readonly isConnected: boolean;
  readonly editCount: number;
  readonly trackChangesApplied: boolean;
  readonly formulaErrorCount: number;
  readonly layoutWarningCount: number;
  readonly operations: ReadonlyArray<RunOfficeDocumentOperation>;
  readonly additions: number;
  readonly deletions: number;
}

export interface ExternalContentChangeGroupEntry {
  readonly item: UnifiedContentChangeItem;
  readonly relativePath: string;
  readonly displayLabel: string;
}

export interface ExternalContentChangeGroup {
  readonly key: string;
  readonly directoryPath: string;
  readonly name: string;
  readonly items: ReadonlyArray<ExternalContentChangeGroupEntry>;
}

function hasOfficeFileExtension(name: string | null | undefined): boolean {
  if (!name) return false;
  return /\.(?:docx?|xlsx?|xlsm|csv|pptx?|pptm)$/i.test(name.trim());
}

function normalizeLocalPathKey(localPath: string): string {
  const normalized = localPath.normalize("NFC").replace(/\\/g, "/");
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

function extractTitleFromOfficeThreadTitle(
  threadTitle: string | null | undefined,
  hostApp: OfficeHostApp | "office",
): string | null {
  if (!threadTitle) return null;
  const trimmed = threadTitle.trim();
  const prefixes =
    hostApp === "word"
      ? ["word:"]
      : hostApp === "excel"
        ? ["excel:"]
        : hostApp === "powerpoint"
          ? ["powerpoint:", "ppt:"]
          : ["word:", "excel:", "powerpoint:", "ppt:"];
  const lower = trimmed.toLowerCase();
  for (const prefix of prefixes) {
    if (lower.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).trim();
      if (rest.length > 0 && !isGenericOfficeDocumentTitle(rest)) {
        return rest;
      }
    }
  }
  return null;
}

function defaultHostTitle(
  hostApp: OfficeHostApp,
  labels?: Partial<Record<OfficeHostApp, string>>,
): string {
  return labels?.[hostApp] ?? hostApp;
}

export function buildUnifiedContentChanges(input: {
  readonly cwd?: string | null | undefined;
  readonly threadTitle?: string | null | undefined;
  readonly officeToolItems: ReadonlyArray<OfficeToolChangeItemInput>;
  readonly officeDocuments: ReadonlyArray<ThreadOfficeDocument>;
  readonly connectedHosts: ReadonlyArray<OfficeAutomationConnectedHostSummary>;
  readonly turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  readonly threadContentChanges: ReadonlyArray<OrchestrationV2ThreadContentChangeEntry>;
  readonly hostLabels?: Partial<Record<OfficeHostApp, string>>;
}): ReadonlyArray<UnifiedContentChangeItem> {
  const workspaceDiffByPath = new Map<
    string,
    { additions: number; deletions: number; order: number }
  >();
  let diffOrder = 0;
  for (const summary of input.turnDiffSummaries) {
    for (const file of summary.files) {
      diffOrder += 1;
      const existing = workspaceDiffByPath.get(file.path);
      if (existing) {
        existing.additions += file.additions;
        existing.deletions += file.deletions;
        existing.order = diffOrder;
      } else {
        workspaceDiffByPath.set(file.path, {
          additions: file.additions,
          deletions: file.deletions,
          order: diffOrder,
        });
      }
    }
  }

  const workspaceChangeByPath = new Map<string, OrchestrationV2ThreadContentChangeEntry>();
  for (const change of input.threadContentChanges) {
    if (change.scope === "workspace" && change.workspaceRelativePath) {
      workspaceChangeByPath.set(change.workspaceRelativePath, change);
    }
  }

  const allWorkspacePaths = new Set<string>([
    ...workspaceChangeByPath.keys(),
    ...workspaceDiffByPath.keys(),
  ]);

  const consumedWorkspacePaths = new Set<string>();
  const consumedLocalPaths = new Set<string>();
  const items: Array<UnifiedContentChangeItem> = [];

  const officeChanges: ReadonlyArray<RunOfficeDocumentChange> = deriveThreadOfficeChanges(
    input.officeToolItems,
    input.officeDocuments,
  );

  const findLiveHost = (candidate: {
    readonly hostApp: OfficeHostApp | "office";
    readonly documentTitle: string;
    readonly documentUrl?: string | null | undefined;
  }): OfficeAutomationConnectedHostSummary | undefined =>
    input.connectedHosts.find((host) => {
      if (candidate.hostApp !== "office" && host.hostApp !== candidate.hostApp) return false;
      return officeDocumentsMatch(
        {
          hostApp: host.hostApp,
          documentTitle: candidate.documentTitle,
          documentUrl: candidate.documentUrl ?? null,
        },
        {
          hostApp: host.hostApp,
          documentTitle:
            host.documentTitle?.trim() || defaultHostTitle(host.hostApp, input.hostLabels),
          documentUrl: host.documentUrl ?? null,
        },
      );
    });

  const workspaceEntries = [...allWorkspacePaths].map((path) => ({
    path,
    kind: "file" as const,
  }));

  const inferWorkspaceRelativePath = (params: {
    readonly existingRelativePath: string | null | undefined;
    readonly documentUrl: string | null;
    readonly title: string;
    readonly hostApp: OfficeHostApp | "office";
  }): string | null => {
    if (params.existingRelativePath) return params.existingRelativePath;
    const directLocal = normalizeLocalDocumentPath(params.documentUrl);
    const derivedFromPath = resolveWorkspaceRelativePathFromLocalPath(directLocal, input.cwd);
    if (derivedFromPath) return derivedFromPath;

    if (!isGenericOfficeDocumentTitle(params.title) && workspaceEntries.length > 0) {
      return matchWorkspaceEntryForOfficeDocument(workspaceEntries, {
        title: params.title,
        hostApp: params.hostApp,
        truncated: false,
      });
    }
    return null;
  };

  const resolveLocalPath = (
    documentUrl: string | null,
    workspaceRelativePath: string | null,
  ): string | null => {
    const fromUrl = normalizeLocalDocumentPath(documentUrl);
    if (fromUrl) return fromUrl;
    if (workspaceRelativePath && input.cwd) {
      return joinWorkspaceLocalPath(input.cwd, workspaceRelativePath);
    }
    return null;
  };

  const consumeWorkspaceMeta = (
    relativePath: string | null,
    fallback?: { readonly additions: number; readonly deletions: number },
  ) => {
    if (!relativePath) {
      return { additions: fallback?.additions ?? 0, deletions: fallback?.deletions ?? 0 };
    }
    consumedWorkspacePaths.add(relativePath);
    const diff = workspaceDiffByPath.get(relativePath);
    if (diff && (diff.additions > 0 || diff.deletions > 0 || !fallback)) {
      return {
        additions: diff.additions,
        deletions: diff.deletions,
      };
    }
    const serverChange = workspaceChangeByPath.get(relativePath);
    return {
      additions: fallback?.additions ?? serverChange?.additions ?? 0,
      deletions: fallback?.deletions ?? serverChange?.deletions ?? 0,
    };
  };

  for (const change of officeChanges) {
    const liveHost = findLiveHost(change);
    const documentUrl = liveHost?.documentUrl ?? change.documentUrl ?? null;
    const urlTitle = extractDocumentTitleFromUrl(documentUrl);
    const rawTitle =
      urlTitle && hasOfficeFileExtension(urlTitle)
        ? urlTitle
        : liveHost?.documentTitle?.trim() || change.documentTitle;
    const workspaceRelativePath = inferWorkspaceRelativePath({
      existingRelativePath: change.workspaceRelativePath ?? null,
      documentUrl,
      title: rawTitle,
      hostApp: change.hostApp,
    });
    const resolvedTitle = !isGenericOfficeDocumentTitle(rawTitle)
      ? rawTitle
      : (urlTitle ??
        (workspaceRelativePath ? entryName(workspaceRelativePath) : null) ??
        extractTitleFromOfficeThreadTitle(input.threadTitle, change.hostApp) ??
        rawTitle);
    const localPath = resolveLocalPath(documentUrl, workspaceRelativePath);
    if (localPath) consumedLocalPaths.add(normalizeLocalPathKey(localPath));
    const workspaceMeta = consumeWorkspaceMeta(workspaceRelativePath);
    items.push({
      key: change.key,
      kind: "office",
      scope: workspaceRelativePath ? "workspace" : "external",
      title: resolvedTitle,
      hostApp: change.hostApp,
      documentUrl,
      localPath,
      workspaceRelativePath,
      isConnected: liveHost !== undefined,
      editCount: change.editCount,
      trackChangesApplied: change.trackChangesApplied,
      formulaErrorCount: change.formulaErrorCount,
      layoutWarningCount: change.layoutWarningCount,
      operations: change.operations,
      ...workspaceMeta,
    });
  }

  const matchesExistingOfficeItem = (candidate: {
    readonly hostApp: OfficeHostApp;
    readonly documentTitle: string;
    readonly documentUrl?: string | null;
  }): boolean =>
    items.some(
      (item) =>
        item.kind === "office" &&
        (item.hostApp === "office" || item.hostApp === candidate.hostApp) &&
        officeDocumentsMatch(
          {
            hostApp: candidate.hostApp,
            documentTitle: item.title,
            documentUrl: item.documentUrl,
          },
          candidate,
        ),
    );

  // Include bound Office documents (including live sessions with zero edits so far).
  for (const doc of input.officeDocuments) {
    if (
      matchesExistingOfficeItem({
        hostApp: doc.hostApp,
        documentTitle: doc.documentTitle,
        documentUrl: doc.documentUrl ?? null,
      })
    ) {
      continue;
    }
    const liveHost = findLiveHost(doc);
    const documentUrl = liveHost?.documentUrl ?? doc.documentUrl ?? null;
    const urlTitle = extractDocumentTitleFromUrl(documentUrl);
    const title =
      (urlTitle && hasOfficeFileExtension(urlTitle) ? urlTitle : null) ||
      liveHost?.documentTitle?.trim() ||
      urlTitle ||
      doc.documentTitle;
    const workspaceRelativePath = inferWorkspaceRelativePath({
      existingRelativePath: doc.workspaceRelativePath ?? null,
      documentUrl,
      title,
      hostApp: doc.hostApp,
    });
    const localPath = resolveLocalPath(documentUrl, workspaceRelativePath);
    if (localPath) consumedLocalPaths.add(normalizeLocalPathKey(localPath));
    const workspaceMeta = consumeWorkspaceMeta(workspaceRelativePath);
    items.push({
      key: normalizeDocumentIdentityKey({
        hostApp: doc.hostApp,
        documentTitle: title,
        documentUrl,
      }),
      kind: "office",
      scope: workspaceRelativePath ? "workspace" : "external",
      title,
      hostApp: doc.hostApp,
      documentUrl,
      localPath,
      workspaceRelativePath,
      isConnected: liveHost !== undefined,
      editCount: 0,
      trackChangesApplied: false,
      formulaErrorCount: 0,
      layoutWarningCount: 0,
      operations: [],
      ...workspaceMeta,
    });
  }

  // Include live connected hosts that are not yet persisted in officeDocuments or officeChanges.
  for (const host of input.connectedHosts) {
    const documentUrl = host.documentUrl ?? null;
    const urlTitle = extractDocumentTitleFromUrl(documentUrl);
    const title =
      (urlTitle && hasOfficeFileExtension(urlTitle) ? urlTitle : null) ||
      host.documentTitle?.trim() ||
      urlTitle ||
      defaultHostTitle(host.hostApp, input.hostLabels);
    if (
      matchesExistingOfficeItem({
        hostApp: host.hostApp,
        documentTitle: title,
        documentUrl,
      })
    ) {
      continue;
    }
    const workspaceRelativePath = inferWorkspaceRelativePath({
      existingRelativePath: null,
      documentUrl,
      title,
      hostApp: host.hostApp,
    });
    const localPath = resolveLocalPath(documentUrl, workspaceRelativePath);
    if (localPath) consumedLocalPaths.add(normalizeLocalPathKey(localPath));
    const workspaceMeta = consumeWorkspaceMeta(workspaceRelativePath);
    items.unshift({
      key: normalizeDocumentIdentityKey({
        hostApp: host.hostApp,
        documentTitle: title,
        documentUrl,
      }),
      kind: "office",
      scope: workspaceRelativePath ? "workspace" : "external",
      title,
      hostApp: host.hostApp,
      documentUrl,
      localPath,
      workspaceRelativePath,
      isConnected: true,
      editCount: 0,
      trackChangesApplied: false,
      formulaErrorCount: 0,
      layoutWarningCount: 0,
      operations: [],
      ...workspaceMeta,
    });
  }

  // Include thread-level workspace and external file changes resolved by ThreadContentChangesService.
  for (const entry of input.threadContentChanges) {
    if (entry.scope === "external" || entry.workspaceRelativePath === null) {
      const localPath = normalizeLocalDocumentPath(entry.localPath) ?? entry.localPath;
      if (!localPath) continue;
      const localKey = normalizeLocalPathKey(localPath);
      if (consumedLocalPaths.has(localKey)) continue;
      consumedLocalPaths.add(localKey);
      items.push({
        key: `ext-file:${localPath}`,
        kind: "workspace",
        scope: "external",
        title: entry.title.trim() || fileBasename(localPath) || localPath,
        documentUrl: null,
        localPath,
        workspaceRelativePath: null,
        isConnected: false,
        editCount: 0,
        trackChangesApplied: false,
        formulaErrorCount: 0,
        layoutWarningCount: 0,
        operations: [],
        additions: entry.additions,
        deletions: entry.deletions,
      });
      continue;
    }

    const relPath = entry.workspaceRelativePath;
    if (consumedWorkspacePaths.has(relPath)) continue;
    const localPath =
      normalizeLocalDocumentPath(entry.localPath) ?? resolveLocalPath(null, relPath);
    if (localPath) {
      const localKey = normalizeLocalPathKey(localPath);
      if (consumedLocalPaths.has(localKey)) continue;
      consumedLocalPaths.add(localKey);
    }
    const workspaceMeta = consumeWorkspaceMeta(relPath, {
      additions: entry.additions,
      deletions: entry.deletions,
    });
    items.push({
      key: `file:${relPath}`,
      kind: "workspace",
      scope: "workspace",
      title: entry.title.trim() || entryName(relPath) || relPath,
      documentUrl: null,
      localPath,
      workspaceRelativePath: relPath,
      isConnected: false,
      editCount: 0,
      trackChangesApplied: false,
      formulaErrorCount: 0,
      layoutWarningCount: 0,
      operations: [],
      ...workspaceMeta,
    });
  }

  // Include remaining live checkpoint-diffed workspace files not yet returned by the server query.
  const remainingDiffEntries = [...workspaceDiffByPath.entries()]
    .filter(([path]) => !consumedWorkspacePaths.has(path))
    .sort((a, b) => b[1].order - a[1].order);

  for (const [path, diff] of remainingDiffEntries) {
    items.push({
      key: `file:${path}`,
      kind: "workspace",
      scope: "workspace",
      title: entryName(path) || path,
      documentUrl: null,
      localPath: resolveLocalPath(null, path),
      workspaceRelativePath: path,
      isConnected: false,
      editCount: 0,
      trackChangesApplied: false,
      formulaErrorCount: 0,
      layoutWarningCount: 0,
      operations: [],
      additions: diff.additions,
      deletions: diff.deletions,
    });
  }

  return items;
}

export function partitionContentChanges(items: ReadonlyArray<UnifiedContentChangeItem>): {
  readonly primaryItems: ReadonlyArray<UnifiedContentChangeItem>;
  readonly externalGroups: ReadonlyArray<ExternalContentChangeGroup>;
} {
  const primaryItems: Array<UnifiedContentChangeItem> = [];
  const externalFiles: Array<UnifiedContentChangeItem & { readonly localPath: string }> = [];

  for (const item of items) {
    if (item.kind === "workspace" && item.scope === "external" && item.localPath !== null) {
      externalFiles.push(item as UnifiedContentChangeItem & { readonly localPath: string });
    } else {
      primaryItems.push(item);
    }
  }

  const rawGroups: ReadonlyArray<
    ExternalDirectoryGroup<UnifiedContentChangeItem & { readonly localPath: string }>
  > = groupExternalFilePaths(externalFiles);

  const externalGroups: Array<ExternalContentChangeGroup> = rawGroups.map((group) => {
    const titleCounts = new Map<string, number>();
    for (const entry of group.items) {
      const lower = entry.item.title.toLowerCase();
      titleCounts.set(lower, (titleCounts.get(lower) ?? 0) + 1);
    }
    return {
      key: group.key,
      directoryPath: group.directoryPath,
      name: group.name,
      items: group.items.map((entry) => ({
        item: entry.item,
        relativePath: entry.relativePath,
        displayLabel:
          (titleCounts.get(entry.item.title.toLowerCase()) ?? 0) > 1
            ? entry.relativePath
            : entry.item.title,
      })),
    };
  });

  return { primaryItems, externalGroups };
}
