import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DATA_MIGRATION_FILE_EXTENSION,
  DATA_MIGRATION_UPLOAD_CHUNK_BYTES,
  DEFAULT_MIGRATION_MERGE_CATEGORIES,
  type EnvironmentId,
  type MigrationConflictStrategy,
  type MigrationCreateExportResult,
  type MigrationEstimateResult,
  type MigrationExecuteImportResult,
  type MigrationMergeCategories,
  type MigrationPreflightReport,
} from "@t3tools/contracts";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CopyIcon,
  DownloadIcon,
  FileArchiveIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  UploadIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { type DragEvent, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { m, type MessageResolver } from "../../i18n/messages";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { readPreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";
import {
  buildPathMappings,
  canExecutePreparedImport,
  computeEstimatedExportBytes,
  initialPathMappingsDraft,
} from "./DataMigrationSection.logic";

const CHUNK_UPLOAD_TIMEOUT_MS = 120_000;

function triggerBrowserDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function uploadArchiveChunk(input: {
  readonly url: string;
  readonly chunk: Blob;
  readonly signal: AbortSignal;
  readonly onProgress: (loadedBytes: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    if (input.signal.aborted) {
      reject(new Error(m(msg("Upload cancelled."))));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", input.url, true);
    xhr.timeout = CHUNK_UPLOAD_TIMEOUT_MS;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        input.onProgress(event.loaded);
      }
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        input.onProgress(input.chunk.size);
        resolve();
      } else {
        const serverDetail = xhr.responseText?.trim();
        reject(
          new Error(
            serverDetail && serverDetail.length > 0
              ? serverDetail
              : m(msg("Chunk upload failed ({status}).", { status: xhr.status })),
          ),
        );
      }
    });
    xhr.addEventListener("error", () =>
      reject(new Error(m(msg("Network error while uploading backup chunk.")))),
    );
    xhr.addEventListener("timeout", () =>
      reject(new Error(m(msg("Backup chunk upload timed out.")))),
    );
    xhr.addEventListener("abort", () => reject(new Error(m(msg("Upload cancelled.")))));
    input.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(input.chunk);
  });
}

function formatError(error: unknown, resolve: MessageResolver = m): string {
  if (error instanceof Error) {
    return thrownErrorMessage(error, resolve) ?? error.message;
  }
  return resolve(msg("An unexpected error occurred."));
}

function localizedMergeCategoryLabel(category: string, resolve: MessageResolver = m): string {
  switch (category) {
    case "projects":
      return resolve(msg("Projects"));
    case "threads":
      return resolve(msg("Threads"));
    case "projectsAndThreads":
      return resolve(msg("Projects, threads & workspaces"));
    case "scheduledTasks":
      return resolve(msg("Scheduled tasks"));
    case "settings":
      return resolve(msg("Settings"));
    case "keybindings":
      return resolve(msg("Keybindings"));
    case "themes":
      return resolve(msg("Themes"));
    case "skillsAndPlugins":
    case "skills":
    case "plugins":
      return resolve(msg("Skills & plugins"));
    case "mcpConnectors":
      return resolve(msg("MCP connectors"));
    case "bots":
      return resolve(msg("Bots"));
    case "credentials":
      return resolve(msg("Credentials"));
    default:
      return category;
  }
}

interface UploadProgressState {
  readonly fileName: string;
  readonly totalBytes: number;
  readonly uploadedBytes: number;
  readonly chunkIndex: number;
  readonly totalChunks: number;
}

async function uploadAllArchiveChunks(input: {
  readonly file: File;
  readonly httpBaseUrl: string;
  readonly uploadBaseRelativeUrl: string;
  readonly chunkBytes: number;
  readonly totalChunks: number;
  readonly signal: AbortSignal;
  readonly missingChunkUrlMessage: string;
  readonly onProgress: (progress: UploadProgressState) => void;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> {
  try {
    for (let chunkIndex = 0; chunkIndex < input.totalChunks; chunkIndex += 1) {
      const start = chunkIndex * input.chunkBytes;
      const end = Math.min(input.file.size, start + input.chunkBytes);
      const chunk = input.file.slice(start, end);
      const chunkUrl = resolveAssetUrl(
        input.httpBaseUrl,
        `${input.uploadBaseRelativeUrl}/${chunkIndex}`,
      );
      if (!chunkUrl) {
        throw new Error(input.missingChunkUrlMessage);
      }
      await uploadArchiveChunk({
        url: chunkUrl,
        chunk,
        signal: input.signal,
        onProgress: (loaded) => {
          input.onProgress({
            fileName: input.file.name,
            totalBytes: input.file.size,
            uploadedBytes: Math.min(input.file.size, start + loaded),
            chunkIndex: chunkIndex + 1,
            totalChunks: input.totalChunks,
          });
        },
      });
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

function DataMigrationEnvironmentView({
  environmentId,
  environmentLabel,
  environmentSelector,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly environmentSelector: React.ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "migration-command",
      unavailableMessage: msg("Clipboard API is unavailable."),
      failureMessage: msg("Failed to copy to clipboard."),
    },
  });

  // Permissions
  const canExportPlain = useAtomValue(
    serverEnvironment.migrationCreateExport.permissionAtom(environmentId, {
      includeAttachments: true,
      includeManagedWorkspaces: true,
      includeCredentials: false,
    }),
  );
  const canExportCredentials = useAtomValue(
    serverEnvironment.migrationCreateExport.permissionAtom(environmentId, {
      includeAttachments: true,
      includeManagedWorkspaces: true,
      includeCredentials: true,
    }),
  );
  const canInitUpload = useAtomValue(
    serverEnvironment.migrationInitUpload.permissionAtom(environmentId),
  );
  const canPreflightImport = useAtomValue(
    serverEnvironment.migrationPreflightImport.permissionAtom(environmentId),
  );
  const canImportPlain = useAtomValue(
    serverEnvironment.migrationExecuteImport.permissionAtom(environmentId, {
      uploadId: "_",
      includeCredentials: false,
    }),
  );
  const canImportCredentials = useAtomValue(
    serverEnvironment.migrationExecuteImport.permissionAtom(environmentId, {
      uploadId: "_",
      includeCredentials: true,
    }),
  );

  // RPC commands
  const estimateCommand = useAtomCommand(serverEnvironment.migrationEstimate);
  const createExportCommand = useAtomCommand(serverEnvironment.migrationCreateExport);
  const initUploadCommand = useAtomCommand(serverEnvironment.migrationInitUpload);
  const preflightImportCommand = useAtomCommand(serverEnvironment.migrationPreflightImport);
  const executeImportCommand = useAtomCommand(serverEnvironment.migrationExecuteImport);

  // Export dialog state
  const [exportOpen, setExportOpen] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [estimate, setEstimate] = useState<MigrationEstimateResult | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [includeManagedWorkspaces, setIncludeManagedWorkspaces] = useState(true);
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<MigrationCreateExportResult | null>(null);
  const [exportDownloadUrl, setExportDownloadUrl] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Import dialog state
  const [importOpen, setImportOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [preflighting, setPreflighting] = useState(false);
  const [preflight, setPreflight] = useState<MigrationPreflightReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importIncludeCredentials, setImportIncludeCredentials] = useState(false);
  const [importPassphrase, setImportPassphrase] = useState("");
  const [verifyingPassphrase, setVerifyingPassphrase] = useState(false);
  const [conflictStrategy, setConflictStrategy] = useState<MigrationConflictStrategy>("skip");
  const [mergeCategories, setMergeCategories] = useState<MigrationMergeCategories>(
    DEFAULT_MIGRATION_MERGE_CATEGORIES,
  );
  const [keepTasksAndChannelsEnabled, setKeepTasksAndChannelsEnabled] = useState(false);
  const [pathMappingsDraft, setPathMappingsDraft] = useState<Record<string, string>>({});
  const [executingImport, setExecutingImport] = useState(false);
  const [importResult, setImportResult] = useState<MigrationExecuteImportResult | null>(null);

  const canImportEntry = canInitUpload && canPreflightImport && canImportPlain;

  // Derived export values
  const effectiveIncludeCredentials = includeCredentials && canExportCredentials;
  const estimatedTotalBytes = estimate
    ? computeEstimatedExportBytes(estimate, {
        includeAttachments,
        includeManagedWorkspaces,
        includeCredentials: effectiveIncludeCredentials,
      })
    : null;
  const passphraseMismatch =
    effectiveIncludeCredentials &&
    exportPassphraseConfirm.length > 0 &&
    exportPassphrase !== exportPassphraseConfirm;
  const canStartExport =
    !exporting &&
    canExportPlain &&
    (!effectiveIncludeCredentials ||
      (canExportCredentials &&
        exportPassphrase.length > 0 &&
        exportPassphrase === exportPassphraseConfirm));

  // Derived import values
  const effectiveImportCredentials =
    preflight?.requiresPassphrase === true && importIncludeCredentials && canImportCredentials;
  const hasPermissionForImportSelection = effectiveImportCredentials
    ? canImportCredentials
    : canImportPlain;
  const canSubmitImport =
    preflight !== null &&
    !executingImport &&
    canExecutePreparedImport({
      preflight,
      includeCredentials: effectiveImportCredentials,
      categories: mergeCategories,
      hasPermission: hasPermissionForImportSelection,
    });

  const loadEstimate = async () => {
    setEstimating(true);
    setEstimateError(null);
    const result = await estimateCommand({
      environmentId,
      input: {
        includeAttachments: true,
        includeManagedWorkspaces: true,
        includeCredentials: true,
      },
    });
    setEstimating(false);
    if (result._tag === "Success") {
      setEstimate(result.value);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setEstimateError(formatError(squashAtomCommandFailure(result), messages));
    }
  };

  const handleOpenExportDialog = () => {
    setExportError(null);
    setExportResult(null);
    setExportDownloadUrl(null);
    setExportPassphrase("");
    setExportPassphraseConfirm("");
    setExportOpen(true);
    void loadEstimate();
  };

  const handleCreateExport = async () => {
    if (!canStartExport) return;
    setExporting(true);
    setExportError(null);
    const result = await createExportCommand({
      environmentId,
      input: {
        includeAttachments,
        includeManagedWorkspaces,
        includeCredentials: effectiveIncludeCredentials,
        ...(effectiveIncludeCredentials ? { passphrase: exportPassphrase } : {}),
      },
    });
    setExporting(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const message = formatError(squashAtomCommandFailure(result), messages);
        setExportError(message);
        toastManager.add({
          type: "error",
          title: gt("Backup export failed"),
          description: message,
        });
      }
      return;
    }

    setExportResult(result.value);
    const connection = readPreparedConnection(environmentId);
    const downloadUrl =
      result.value.downloadRelativeUrl && connection
        ? resolveAssetUrl(connection.httpBaseUrl, result.value.downloadRelativeUrl)
        : null;
    setExportDownloadUrl(downloadUrl);
    if (downloadUrl) {
      triggerBrowserDownload(downloadUrl, result.value.fileName);
    }
    toastManager.add({
      type: "success",
      title: gt("Backup archive ready"),
      description: gt("{file} ({size})", {
        file: result.value.fileName,
        size: formatBytes(result.value.bytes),
      }),
    });
  };

  const resetImportFlow = () => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setUploadProgress(null);
    setPreflighting(false);
    setPreflight(null);
    setImportError(null);
    setImportPassphrase("");
    setImportIncludeCredentials(false);
    setConflictStrategy("skip");
    setMergeCategories(DEFAULT_MIGRATION_MERGE_CATEGORIES);
    setKeepTasksAndChannelsEnabled(false);
    setPathMappingsDraft({});
    setImportResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleOpenImportDialog = () => {
    resetImportFlow();
    setImportOpen(true);
  };

  const handleCloseImportDialog = (open: boolean) => {
    if (!open) {
      if (executingImport) return;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
      setUploadProgress(null);
    }
    setImportOpen(open);
  };

  const handleFileSelected = async (file: File) => {
    if (!canImportEntry || file.size === 0) return;
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    setImportError(null);
    setPreflight(null);
    setImportResult(null);
    setImportPassphrase("");
    setUploadProgress({
      fileName: file.name,
      totalBytes: file.size,
      uploadedBytes: 0,
      chunkIndex: 1,
      totalChunks: Math.max(1, Math.ceil(file.size / DATA_MIGRATION_UPLOAD_CHUNK_BYTES)),
    });

    const initResult = await initUploadCommand({
      environmentId,
      input: {
        fileName: file.name,
        totalBytes: file.size,
        chunkBytes: DATA_MIGRATION_UPLOAD_CHUNK_BYTES,
      },
    });
    if (controller.signal.aborted) return;
    if (initResult._tag !== "Success") {
      setUploadProgress(null);
      if (!isAtomCommandInterrupted(initResult)) {
        setImportError(formatError(squashAtomCommandFailure(initResult), messages));
      }
      return;
    }

    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      setUploadProgress(null);
      setImportError(gt("Could not resolve HTTP endpoint for this environment."));
      return;
    }

    const { uploadId, chunkBytes, totalChunks, uploadBaseRelativeUrl } = initResult.value;
    const uploadResult = await uploadAllArchiveChunks({
      file,
      httpBaseUrl: connection.httpBaseUrl,
      uploadBaseRelativeUrl,
      chunkBytes,
      totalChunks,
      signal: controller.signal,
      missingChunkUrlMessage: gt("Could not resolve chunk upload URL for this environment."),
      onProgress: setUploadProgress,
    });
    if (uploadAbortRef.current === controller) {
      uploadAbortRef.current = null;
    }
    if (!uploadResult.ok) {
      setUploadProgress(null);
      if (!controller.signal.aborted) {
        setImportError(formatError(uploadResult.error, messages));
      }
      return;
    }

    setUploadProgress(null);
    setPreflighting(true);
    const preflightResult = await preflightImportCommand({
      environmentId,
      input: { uploadId },
    });
    setPreflighting(false);
    if (preflightResult._tag !== "Success") {
      if (!isAtomCommandInterrupted(preflightResult)) {
        setImportError(formatError(squashAtomCommandFailure(preflightResult), messages));
      }
      return;
    }

    const report = preflightResult.value;
    setPreflight(report);
    setPathMappingsDraft(initialPathMappingsDraft(report.missingRepositories));
    setImportIncludeCredentials(report.requiresPassphrase && canImportCredentials);
  };

  const handleVerifyPassphrase = async () => {
    if (!preflight || !importPassphrase || verifyingPassphrase) return;
    setVerifyingPassphrase(true);
    setImportError(null);
    const result = await preflightImportCommand({
      environmentId,
      input: {
        uploadId: preflight.uploadId,
        passphrase: importPassphrase,
      },
    });
    setVerifyingPassphrase(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        setImportError(formatError(squashAtomCommandFailure(result), messages));
      }
      return;
    }
    setPreflight(result.value);
    if (result.value.passphraseValid !== true) {
      setImportError(gt("Incorrect passphrase. Encrypted credentials could not be unlocked."));
    }
  };

  const runExecuteImport = async () => {
    if (!preflight || !canSubmitImport) return;
    setExecutingImport(true);
    setImportError(null);
    const pathMappings =
      mergeCategories.projectsAndThreads === true
        ? buildPathMappings(preflight.missingRepositories, pathMappingsDraft)
        : [];
    const result = await executeImportCommand({
      environmentId,
      input: {
        uploadId: preflight.uploadId,
        includeCredentials: effectiveImportCredentials,
        ...(effectiveImportCredentials && importPassphrase ? { passphrase: importPassphrase } : {}),
        conflictStrategy,
        categories: mergeCategories,
        ...(pathMappings.length > 0 ? { pathMappings } : {}),
        keepTasksAndChannelsEnabled,
      },
    });
    setExecutingImport(false);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const message = formatError(squashAtomCommandFailure(result), messages);
        setImportError(message);
        toastManager.add({
          type: "error",
          title: gt("Backup import failed"),
          description: message,
        });
      }
      return;
    }

    setImportResult(result.value);
    toastManager.add({
      type: "success",
      title: gt("Backup imported into {environment}", { environment: environmentLabel }),
      description: gt("Selected data was imported and a rollback backup was saved."),
    });
  };

  const handleDropFile = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDraggingFile(false);
    const file = event.dataTransfer.files[0];
    if (file) {
      void handleFileSelected(file);
    }
  };

  const toggleMergeCategory = (key: keyof MigrationMergeCategories, checked: boolean) => {
    setMergeCategories((current) => ({ ...current, [key]: checked }));
  };

  const uploadPercent =
    uploadProgress && uploadProgress.totalBytes > 0
      ? Math.min(100, Math.round((uploadProgress.uploadedBytes / uploadProgress.totalBytes) * 100))
      : 0;

  return (
    <>
      <SettingsSection
        id="storage-migration"
        title={gt("Backup & migration")}
        variant="plain"
        headerAction={environmentSelector}
      >
        <SettingsGroup>
          <SettingsRow
            {...setting("storage-migration-export")}
            title={gt("Export backup")}
            description={gt(
              "Package database history, settings, themes, skills, plugins, MCP connectors, and bots into a portable .anywork-backup archive.",
            )}
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={!canExportPlain}
                onClick={handleOpenExportDialog}
              >
                <DownloadIcon className="size-3.5" />
                <span>{gt("Export…")}</span>
              </Button>
            }
          />

          <SettingsRow
            {...setting("storage-migration-import")}
            title={gt("Import backup")}
            description={gt(
              "Import projects, threads, workspaces, scheduled tasks, settings, themes, skills, plugins, MCP connectors, and bots from an .anywork-backup archive.",
            )}
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={!canImportEntry}
                onClick={handleOpenImportDialog}
              >
                <UploadIcon className="size-3.5" />
                <span>{gt("Import…")}</span>
              </Button>
            }
          />
        </SettingsGroup>
      </SettingsSection>

      {/* Export Dialog */}
      <Dialog open={exportOpen} onOpenChange={(open) => !exporting && setExportOpen(open)}>
        <DialogPopup className="max-w-xl" showCloseButton={!exporting}>
          <DialogHeader>
            <DialogTitle>
              <T>
                Export data from <Var>{environmentLabel}</Var>
              </T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Create a portable archive to move your workspace history, settings, skills, and bots
                to another machine.
              </T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="rounded-lg border border-border/60 bg-muted/20 p-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-medium text-muted-foreground">
                    <T>Estimated archive contents</T>
                  </div>
                  {estimating && !estimate ? (
                    <Skeleton className="h-6 w-28" />
                  ) : estimatedTotalBytes !== null ? (
                    <div className="font-mono text-lg font-semibold tabular-nums text-foreground">
                      {formatBytes(estimatedTotalBytes)}
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      {estimateError ?? gt("Size estimate unavailable.")}
                    </div>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={estimating || exporting}
                  onClick={() => void loadEstimate()}
                >
                  <RefreshCwIcon className={cn("size-3.5", estimating && "animate-spin")} />
                  <span>{gt("Refresh")}</span>
                </Button>
              </div>
              {estimate ? (
                <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-muted-foreground">
                  <span>
                    {gt("Database: {size}", { size: formatBytes(estimate.database.bytes) })}
                  </span>
                  <span>
                    {gt("Config & themes: {size}", { size: formatBytes(estimate.config.bytes) })}
                  </span>
                  <span>
                    {gt("Plugins & skills: {size}", { size: formatBytes(estimate.plugins.bytes) })}
                  </span>
                  <span>{gt("Bots: {size}", { size: formatBytes(estimate.bots.bytes) })}</span>
                </div>
              ) : null}
            </div>

            <div className="divide-y divide-border/50 rounded-lg border border-border/60">
              <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    <T>Include attachments</T>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {estimate
                      ? gt("Thread images, uploaded files, and MCP snapshots ({size}).", {
                          size: formatBytes(estimate.attachments.bytes),
                        })
                      : gt("Thread images, uploaded files, and MCP snapshots.")}
                  </div>
                </div>
                <Switch
                  aria-label={gt("Include attachments")}
                  checked={includeAttachments}
                  disabled={exporting}
                  onCheckedChange={setIncludeAttachments}
                />
              </div>

              <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    <T>Include managed workspaces</T>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {estimate
                      ? gt("Managed projects, scratch folders, and bot workspaces ({size}).", {
                          size: formatBytes(estimate.managedWorkspaces.bytes),
                        })
                      : gt("Managed projects, scratch folders, and bot workspaces.")}
                  </div>
                </div>
                <Switch
                  aria-label={gt("Include managed workspaces")}
                  checked={includeManagedWorkspaces}
                  disabled={exporting}
                  onCheckedChange={setIncludeManagedWorkspaces}
                />
              </div>

              <div className="space-y-3 px-3.5 py-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      <KeyRoundIcon className="size-3.5 text-muted-foreground" />
                      <span>
                        <T>Include encrypted credentials</T>
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {!canExportCredentials
                        ? gt("Requires provider management permission on this environment.")
                        : effectiveIncludeCredentials
                          ? gt(
                              "Encrypts portable API keys, OAuth tokens, and webhook secrets with AES-256-GCM. Machine signing and cloud tunnel keys are never exported.",
                            )
                          : gt(
                              "Redacted secret slots are cleared from exported settings so no credentials leave this machine.",
                            )}
                    </div>
                  </div>
                  <Switch
                    aria-label={gt("Include encrypted credentials")}
                    checked={effectiveIncludeCredentials}
                    disabled={exporting || !canExportCredentials}
                    onCheckedChange={(checked) => {
                      setIncludeCredentials(checked);
                      if (!checked) {
                        setExportPassphrase("");
                        setExportPassphraseConfirm("");
                      }
                    }}
                  />
                </div>

                {effectiveIncludeCredentials ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground" htmlFor="export-pass">
                        <T>Encryption passphrase</T>
                      </label>
                      <Input
                        id="export-pass"
                        type="password"
                        size="sm"
                        autoComplete="new-password"
                        placeholder={gt("Enter passphrase")}
                        value={exportPassphrase}
                        disabled={exporting}
                        onChange={(event) => setExportPassphrase(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        className="text-xs font-medium text-foreground"
                        htmlFor="export-pass-confirm"
                      >
                        <T>Confirm passphrase</T>
                      </label>
                      <Input
                        id="export-pass-confirm"
                        type="password"
                        size="sm"
                        autoComplete="new-password"
                        placeholder={gt("Re-enter passphrase")}
                        value={exportPassphraseConfirm}
                        disabled={exporting}
                        aria-invalid={passphraseMismatch}
                        onChange={(event) => setExportPassphraseConfirm(event.target.value)}
                      />
                    </div>
                    {passphraseMismatch ? (
                      <p className="text-xs text-destructive-foreground sm:col-span-2">
                        <T>Passphrases do not match.</T>
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            {exportError ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-xs text-destructive-foreground">
                {exportError}
              </div>
            ) : null}

            {exportResult ? (
              <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
                    <span className="truncate text-sm font-medium text-foreground">
                      {exportResult.fileName}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                    {formatBytes(exportResult.bytes)}
                  </span>
                </div>

                <div className="space-y-1 text-2xs text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 font-medium text-foreground/80">
                      {gt("SHA-256:")}
                    </span>
                    <code className="min-w-0 truncate select-all font-mono">
                      {exportResult.sha256}
                    </code>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 font-medium text-foreground/80">
                      {gt("CLI command:")}
                    </span>
                    <code className="min-w-0 truncate select-all font-mono">
                      {exportResult.importCommandHint}
                    </code>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {exportDownloadUrl ? (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        triggerBrowserDownload(exportDownloadUrl, exportResult.fileName)
                      }
                    >
                      <DownloadIcon className="size-3.5" />
                      <span>{gt("Download again")}</span>
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => copyToClipboard(exportResult.importCommandHint, undefined)}
                  >
                    <CopyIcon className="size-3.5" />
                    <span>{gt("Copy import command")}</span>
                  </Button>
                </div>
              </div>
            ) : null}
          </DialogPanel>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" disabled={exporting} />}>
              {exportResult ? <T>Done</T> : <T>Cancel</T>}
            </DialogClose>
            <Button size="sm" disabled={!canStartExport} onClick={() => void handleCreateExport()}>
              {exporting ? gt("Creating archive…") : gt("Create & download")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Import Dialog */}
      <Dialog open={importOpen} onOpenChange={handleCloseImportDialog}>
        <DialogPopup className="max-w-2xl" showCloseButton={!executingImport}>
          <DialogHeader>
            <DialogTitle>
              <T>
                Import backup into <Var>{environmentLabel}</Var>
              </T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Upload an .anywork-backup archive to preview its contents, remap any moved
                repository paths, and import into this environment.
              </T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            {/* Hidden file input */}
            <input
              ref={fileInputRef}
              type="file"
              accept={`${DATA_MIGRATION_FILE_EXTENSION},.zip`}
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  void handleFileSelected(file);
                }
              }}
            />

            {/* Step 1: Select / upload */}
            {!preflight && !uploadProgress && !preflighting && !importResult ? (
              <div
                onDragOver={(event) => {
                  event.preventDefault();
                  setDraggingFile(true);
                }}
                onDragLeave={() => setDraggingFile(false)}
                onDrop={handleDropFile}
                className={cn(
                  "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center transition-colors",
                  draggingFile ? "border-primary bg-muted/40" : "border-border bg-muted/15",
                )}
              >
                <FileArchiveIcon className="size-8 text-muted-foreground" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    <T>Choose an .anywork-backup file</T>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Large backups are uploaded in 16 MiB chunks and verified before anything is
                      modified.
                    </T>
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                  <UploadIcon className="size-3.5" />
                  <span>{gt("Select archive…")}</span>
                </Button>
              </div>
            ) : null}

            {/* Upload progress */}
            {uploadProgress ? (
              <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-4">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {uploadProgress.fileName}
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                    {uploadPercent}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-[width] duration-150"
                    style={{ width: `${uploadPercent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {gt("{uploaded} / {total} · Chunk {chunk} of {chunks}", {
                      uploaded: formatBytes(uploadProgress.uploadedBytes),
                      total: formatBytes(uploadProgress.totalBytes),
                      chunk: uploadProgress.chunkIndex,
                      chunks: uploadProgress.totalChunks,
                    })}
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      uploadAbortRef.current?.abort();
                      setUploadProgress(null);
                    }}
                  >
                    <T>Cancel upload</T>
                  </Button>
                </div>
              </div>
            ) : null}

            {preflighting ? (
              <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-4">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3.5 w-72" />
              </div>
            ) : null}

            {importError ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-xs text-destructive-foreground">
                {importError}
              </div>
            ) : null}

            {/* Merge / Import Result Summary */}
            {importResult ? (
              <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-4">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <CheckCircle2Icon className="size-4 text-success-foreground" />
                  <span>
                    <T>Import completed</T>
                  </span>
                </div>
                {importResult.mergeSummary && importResult.mergeSummary.length > 0 ? (
                  <div className="divide-y divide-border/50 rounded-md border border-border/50 bg-background">
                    {importResult.mergeSummary.map((item) => (
                      <div
                        key={item.category}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-foreground">
                          {localizedMergeCategoryLabel(item.category, messages)}
                        </span>
                        <span className="text-muted-foreground">
                          {gt("{imported} imported · {overwritten} updated · {skipped} skipped", {
                            imported: item.imported,
                            overwritten: item.overwritten,
                            skipped: item.skipped,
                          })}
                        </span>
                        {item.skippedByPolicy.length > 0 ? (
                          <div className="w-full text-2xs text-warning-foreground">
                            {gt("Locked by managed policy: {paths}", {
                              paths: item.skippedByPolicy.join(", "),
                            })}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                {importResult.backupDir ? (
                  <div className="text-2xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">{gt("Rollback backup:")}</span>{" "}
                    <code className="select-all font-mono">{importResult.backupDir}</code>
                  </div>
                ) : null}
                {importResult.warnings.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-4 text-xs text-warning-foreground">
                    {importResult.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {/* Step 2: Preflight inspection & options */}
            {preflight && !importResult ? (
              <div className="space-y-4">
                {/* Archive summary */}
                <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-medium text-foreground">
                      {gt("Backup from {platform} ({arch}) · v{version}", {
                        platform: preflight.manifest.source.platform,
                        arch: preflight.manifest.source.arch,
                        version: preflight.manifest.appVersion,
                      })}
                    </div>
                    <Button variant="ghost" size="xs" onClick={resetImportFlow}>
                      <T>Choose another file</T>
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="outline">
                      {gt("{count} projects", { count: preflight.counts.projects })}
                    </Badge>
                    <Badge variant="outline">
                      {gt("{count} threads", { count: preflight.counts.threads })}
                    </Badge>
                    <Badge variant="outline">
                      {gt("{count} bots", { count: preflight.counts.bots })}
                    </Badge>
                    <Badge variant="outline">
                      {gt("{count} skills", { count: preflight.counts.skills })}
                    </Badge>
                    <Badge variant="outline">
                      {gt("{count} plugins", { count: preflight.counts.plugins })}
                    </Badge>
                    <Badge variant="outline">
                      {gt("{count} MCP", { count: preflight.counts.mcpConnectors })}
                    </Badge>
                    <Badge variant="outline">
                      {gt("{count} tasks", { count: preflight.counts.scheduledTasks })}
                    </Badge>
                  </div>
                </div>

                {/* Compatibility / Disk / Policy warnings */}
                {!preflight.compatible ? (
                  <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-xs text-destructive-foreground">
                    <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                    <span>
                      {preflight.incompatibilityReason ??
                        gt("This archive requires a newer version of AnyWork.")}
                    </span>
                  </div>
                ) : null}

                {!preflight.hasEnoughDiskSpace ? (
                  <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-xs text-destructive-foreground">
                    <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                    <span>
                      {gt(
                        "Insufficient disk space: needs approximately {needed}, available {available}.",
                        {
                          needed: formatBytes(preflight.estimatedDiskBytesNeeded),
                          available:
                            preflight.availableDiskBytes !== null
                              ? formatBytes(preflight.availableDiskBytes)
                              : gt("unknown"),
                        },
                      )}
                    </span>
                  </div>
                ) : null}

                {preflight.maxRuntimeModeWarning ? (
                  <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/8 p-3 text-xs text-warning-foreground">
                    <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                    <span>{preflight.maxRuntimeModeWarning}</span>
                  </div>
                ) : null}

                {/* Encrypted credentials section */}
                {preflight.requiresPassphrase ? (
                  <div className="space-y-2.5 rounded-lg border border-border/60 p-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                          <KeyRoundIcon className="size-3.5 text-muted-foreground" />
                          <span>
                            <T>Import encrypted credentials</T>
                          </span>
                          {preflight.passphraseValid === true ? (
                            <Badge variant="success" size="sm">
                              <T>Unlocked</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {canImportCredentials
                            ? gt(
                                "This archive includes an encrypted credentials bundle. Enter its passphrase to restore credentials, or turn this off to import without them.",
                              )
                            : gt(
                                "Your connection lacks provider management permission to import credentials. Turn this off to import non-secret data.",
                              )}
                        </p>
                      </div>
                      <Switch
                        aria-label={gt("Import encrypted credentials")}
                        checked={effectiveImportCredentials}
                        disabled={!canImportCredentials || executingImport}
                        onCheckedChange={setImportIncludeCredentials}
                      />
                    </div>
                    {effectiveImportCredentials && preflight.passphraseValid !== true ? (
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <Input
                            type="password"
                            size="sm"
                            placeholder={gt("Archive passphrase")}
                            value={importPassphrase}
                            disabled={verifyingPassphrase || executingImport}
                            onChange={(event) => setImportPassphrase(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                void handleVerifyPassphrase();
                              }
                            }}
                          />
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!importPassphrase || verifyingPassphrase}
                          onClick={() => void handleVerifyPassphrase()}
                        >
                          {verifyingPassphrase ? gt("Verifying…") : gt("Unlock")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Import configuration */}
                <div className="space-y-3 rounded-lg border border-border/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      <T>Categories to import</T>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        <T>Conflicts:</T>
                      </span>
                      <Select
                        value={conflictStrategy}
                        onValueChange={(value) => {
                          if (value === "skip" || value === "overwrite") {
                            setConflictStrategy(value);
                          }
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt("Conflict strategy")}>
                          <SelectValue>
                            {conflictStrategy === "skip"
                              ? gt("Keep existing (skip)")
                              : gt("Overwrite with backup")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="skip">{gt("Keep existing (skip)")}</SelectItem>
                          <SelectItem value="overwrite">{gt("Overwrite with backup")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        ["projectsAndThreads", gt("Projects, threads & workspaces")],
                        ["scheduledTasks", gt("Scheduled tasks")],
                        ["settings", gt("Settings & providers")],
                        ["keybindings", gt("Keybindings")],
                        ["themes", gt("Custom themes")],
                        ["skillsAndPlugins", gt("Skills & plugins")],
                        ["mcpConnectors", gt("MCP connectors")],
                        ["bots", gt("Bots, persona & memory")],
                      ] as const
                    ).map(([key, label]) => (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2 rounded-md border border-border/50 px-2.5 py-2 text-xs text-foreground"
                      >
                        <Checkbox
                          checked={mergeCategories[key] === true}
                          disabled={executingImport}
                          onCheckedChange={(checked) => toggleMergeCategory(key, checked === true)}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>

                  {preflight.conflicts.length > 0 ? (
                    <div className="space-y-1 rounded-md bg-muted/25 p-2.5 text-2xs text-muted-foreground">
                      <div className="font-medium text-foreground/90">
                        {gt("{count} potential conflicts detected", {
                          count: preflight.conflicts.length,
                        })}
                      </div>
                      <ul className="max-h-28 space-y-0.5 overflow-y-auto">
                        {preflight.conflicts.slice(0, 20).map((conflict) => (
                          <li
                            key={`${conflict.category}:${conflict.key}:${conflict.reason}:${conflict.label}`}
                          >
                            <span className="font-medium text-foreground/80">
                              {localizedMergeCategoryLabel(conflict.category, messages)}:
                            </span>{" "}
                            {conflict.label}{" "}
                            <span className="text-muted-foreground">
                              (
                              {conflict.reason === "managed_policy_locked"
                                ? gt("locked by managed policy")
                                : conflict.reason === "disallowed_driver"
                                  ? gt("disallowed by policy")
                                  : gt("already exists")}
                              )
                            </span>
                          </li>
                        ))}
                      </ul>
                      {preflight.conflicts.length > 20 ? (
                        <div className="text-muted-foreground">
                          {gt("+{count} more", { count: preflight.conflicts.length - 20 })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {mergeCategories.projectsAndThreads === true &&
                  preflight.missingRepositories.length > 0 ? (
                    <div className="space-y-2 border-t border-border/50 pt-3">
                      <div className="text-xs font-medium text-foreground">
                        {gt("Remap external repository paths ({count})", {
                          count: preflight.missingRepositories.length,
                        })}
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        <T>
                          These project folders were not found at their original paths on this
                          machine. Provide local paths to rewrite references automatically.
                        </T>
                      </p>
                      <div className="max-h-40 space-y-2 overflow-y-auto pr-1">
                        {preflight.missingRepositories.map((repo) => (
                          <div key={repo.projectId} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-2xs">
                              <span className="font-medium text-foreground">{repo.title}</span>
                              <span className="min-w-0 max-w-64 text-muted-foreground">
                                <MiddleTruncate value={repo.sourceWorkspaceRoot} />
                              </span>
                            </div>
                            <Input
                              size="sm"
                              font="mono"
                              placeholder={
                                repo.suggestedLocalPath ??
                                gt("Local path on {environment} (optional)", {
                                  environment: environmentLabel,
                                })
                              }
                              value={pathMappingsDraft[repo.sourceWorkspaceRoot] ?? ""}
                              disabled={executingImport}
                              onChange={(event) => {
                                const nextValue = event.target.value;
                                setPathMappingsDraft((current) => ({
                                  ...current,
                                  [repo.sourceWorkspaceRoot]: nextValue,
                                }));
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {mergeCategories.scheduledTasks === true || mergeCategories.bots ? (
                    <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-2.5">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          <T>Keep scheduled tasks and bot channels enabled</T>
                        </div>
                        <div className="text-2xs text-muted-foreground">
                          <T>
                            Paused by default after import so old and new machines do not run
                            duplicate schedules or channels.
                          </T>
                        </div>
                      </div>
                      <Switch
                        aria-label={gt("Keep scheduled tasks and bot channels enabled")}
                        checked={keepTasksAndChannelsEnabled}
                        disabled={executingImport}
                        onCheckedChange={setKeepTasksAndChannelsEnabled}
                      />
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </DialogPanel>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" disabled={executingImport} />}>
              {importResult ? <T>Done</T> : <T>Cancel</T>}
            </DialogClose>
            {preflight && !importResult ? (
              <Button size="sm" disabled={!canSubmitImport} onClick={() => void runExecuteImport()}>
                {executingImport ? gt("Importing…") : gt("Import selected")}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function DataMigrationSection() {
  const gt = useGT();
  const { scope, connectedEnvironments } = useSettingsScope();
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);

  if (scope.kind === "project" || scope.kind === "checkout") return null;

  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.dataMigration === true,
  );
  if (supported.length === 0) return null;

  const activeEnvironment =
    supported.find((entry) => entry.environmentId === selectedEnvironmentId) ?? supported[0]!;
  const activeLabel = settingsScopeEnvironmentLabel(activeEnvironment, connectedEnvironments);

  const selector =
    supported.length > 1 ? (
      <Select
        value={activeEnvironment.environmentId}
        onValueChange={(value) => {
          if (value) setSelectedEnvironmentId(value as EnvironmentId);
        }}
      >
        <SelectTrigger size="sm" className="w-auto min-w-36" aria-label={gt("Environment")}>
          <SelectValue>{activeLabel}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {supported.map((entry) => (
            <SelectItem key={entry.environmentId} value={entry.environmentId}>
              {settingsScopeEnvironmentLabel(entry, connectedEnvironments)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    ) : null;

  return (
    <DataMigrationEnvironmentView
      key={activeEnvironment.environmentId}
      environmentId={activeEnvironment.environmentId}
      environmentLabel={activeLabel}
      environmentSelector={selector}
    />
  );
}
