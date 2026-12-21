import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AssetResource,
  EnvironmentId,
  OfficeHostApp,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  CheckIcon,
  DownloadIcon,
  LockIcon,
  RefreshCwIcon,
  SaveIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { isMacPlatform } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { officeEnvironment } from "~/state/office";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";

import { FileSurfaceAction, FileSurfaceFailure, FileSurfaceLoading } from "../fileSurfaceChrome";
import {
  findMatchingLiveOfficeHost,
  liveOfficeHostSupportsSave,
  OFFICE_AUTO_SAVE_DEBOUNCE_MS,
  resolveOfficeDocumentMode,
} from "./officeDocumentMode.logic";
import {
  bytesToBase64,
  downloadOfficeBytes,
  isInOfficeEditorSurface,
  OFFICE_MIME_BY_KIND,
  sendOfficeSelectionToComposer,
  type OfficeEditorHandle,
  type OfficeLoadedMeta,
  type OfficeSelectionPayload,
} from "./officeEditBridge";
import {
  acceptOfficeExternalUpdate,
  beginOfficeLocalSave,
  dismissOfficeExternalUpdate,
  finishOfficeLocalSave,
  INITIAL_OFFICE_HOT_RELOAD_STATE,
  reconcileOfficeDiskRevision,
} from "./officeHotReload.logic";
import {
  INITIAL_OFFICE_SAVE_SNAPSHOT,
  OfficeSaveController,
  type OfficeSaveSnapshot,
} from "./officeSaveController";

const OfficeFilePreview = lazy(() =>
  import("../OfficeFilePreview").then((module) => ({ default: module.OfficeFilePreview })),
);

async function fetchOfficeDocumentBytes(
  targetUrl: string | null,
  missingUrlMessage: string,
  loadFailedMessage: string,
): Promise<Uint8Array> {
  if (!targetUrl) {
    throw new Error(missingUrlMessage);
  }
  const response = await fetch(targetUrl, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(loadFailedMessage);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function officeHostDisplayName(hostApp: OfficeHostApp, gt: ReturnType<typeof useGT>): string {
  switch (hostApp) {
    case "word":
      return gt("Microsoft Word");
    case "excel":
      return gt("Microsoft Excel");
    case "powerpoint":
      return gt("Microsoft PowerPoint");
  }
}

function officeHostShortName(hostApp: OfficeHostApp, gt: ReturnType<typeof useGT>): string {
  switch (hostApp) {
    case "word":
      return gt("Word");
    case "excel":
      return gt("Excel");
    case "powerpoint":
      return gt("PowerPoint");
  }
}

export interface WorkspaceOfficeDocumentProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly draft: boolean;
  readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly workspaceRoot: string;
  readonly isHostFile: boolean;
  readonly name: string;
  readonly canWriteFiles: boolean;
  readonly workspaceMutationId: string | null;
  readonly refreshRevision: number;
  readonly headerSlot: HTMLDivElement | null;
  readonly active?: boolean | undefined;
  readonly onPendingChange?: ((relativePath: string, pending: boolean) => void) | undefined;
  readonly onSendOfficeSelection?: ((payload: OfficeSelectionPayload) => void) | undefined;
}

export function WorkspaceOfficeDocument(props: WorkspaceOfficeDocumentProps) {
  const active = props.active ?? true;
  const gt = useGT();
  const messages = useMessages();
  const containerRef = useRef<HTMLDivElement>(null);
  const editorHandleRef = useRef<OfficeEditorHandle | null>(null);
  const saveShortcutLabel = isMacPlatform(
    typeof navigator === "undefined" ? "" : navigator.platform,
  )
    ? "⌘S"
    : "Ctrl+S";

  const resource: Extract<AssetResource, { _tag: "media-file" | "draft-workspace-file" }> =
    props.draft || props.threadRef === null
      ? {
          _tag: "draft-workspace-file",
          cwd: props.workspaceRoot,
          path: props.absolutePath,
        }
      : {
          _tag: "media-file",
          threadId: props.threadRef.threadId,
          path: props.absolutePath,
        };

  const assetUrl = useAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const triggerAssetRefresh = useStableCallback(() => {
    void refreshAssetUrl().catch(() => undefined);
  });

  const hostsQuery = useEnvironmentQuery(
    officeEnvironment.hosts({ environmentId: props.environmentId, input: {} }),
    messages,
  );
  const canOperateOffice = useAtomValue(officeEnvironment.save.permissionAtom(props.environmentId));
  const liveOfficeHost = findMatchingLiveOfficeHost(
    hostsQuery.data?.hosts ?? [],
    props.absolutePath,
  );

  const [loadedMeta, setLoadedMeta] = useState<OfficeLoadedMeta | null>(null);
  const [saveSnapshot, setSaveSnapshot] = useState<OfficeSaveSnapshot>(
    INITIAL_OFFICE_SAVE_SNAPSHOT,
  );
  const [savingLiveHost, setSavingLiveHost] = useState(false);
  const [downloadingCopy, setDownloadingCopy] = useState(false);
  const [hotReload, setHotReload] = useState(INITIAL_OFFICE_HOT_RELOAD_STATE);
  const [activeSrcState, setActiveSrcState] = useState<{
    readonly loadKey: string;
    readonly src: string;
  } | null>(null);

  const mode = resolveOfficeDocumentMode({
    canWriteFiles: props.canWriteFiles,
    isTruncated: loadedMeta?.truncated ?? false,
    isPreviewOnly: false,
    byteLength: loadedMeta?.byteLength ?? null,
    liveOfficeHost,
  });
  const isEditable = mode.kind === "editable";
  const autoSaveEnabled = mode.kind === "editable" && mode.autoSave;

  const canSaveNow = useStableCallback(() => isEditable);
  const isAutoSaveNow = useStableCallback(() => autoSaveEnabled);
  const exportEditorBytes = useStableCallback(async () => {
    const handle = editorHandleRef.current;
    if (!handle) return null;
    return await handle.exportBytes();
  });

  const persistOfficeBytes = useStableCallback(
    async (bytes: Uint8Array): Promise<{ readonly fileRevision?: string | undefined }> => {
      setHotReload(beginOfficeLocalSave);
      const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
        environmentId: props.environmentId,
        input: {
          cwd: props.workspaceRoot,
          relativePath: props.relativePath,
          contents: bytesToBase64(bytes),
          encoding: "base64",
          ...(props.isHostFile ? { allowHostPath: true } : {}),
        },
      });
      if (result._tag !== "Success") {
        setHotReload((state) => finishOfficeLocalSave(state, false));
        const cause = squashAtomCommandFailure(result);
        throw new Error(thrownErrorMessage(cause, m) ?? gt("Could not save changes."));
      }
      setHotReload((state) => finishOfficeLocalSave(state, true, result.value.fileRevision));
      void refreshAssetUrl().catch(() => undefined);
      return { fileRevision: result.value.fileRevision };
    },
  );

  const handleSaveSuccess = useStableCallback(
    (info: { readonly fileRevision?: string | undefined; readonly manual: boolean }) => {
      if (info.manual) {
        toastManager.add({
          type: "success",
          title: gt("Saved {name}", { name: props.name }),
        });
      }
    },
  );

  const handleSaveFailure = useStableCallback((message: string) => {
    toastManager.add({
      type: "error",
      title: gt("Could not save changes"),
      description: message,
    });
  });

  const [controller] = useState(
    () =>
      new OfficeSaveController({
        debounceMs: OFFICE_AUTO_SAVE_DEBOUNCE_MS,
        isAutoSaveEnabled: () => isAutoSaveNow(),
        canSave: () => canSaveNow(),
        exportBytes: () => exportEditorBytes(),
        persistBytes: persistOfficeBytes,
        onStateChange: setSaveSnapshot,
        onSaved: handleSaveSuccess,
        onError: handleSaveFailure,
      }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize autosave policy whenever mode changes.
  useEffect(() => {
    controller.syncPolicy(isEditable, autoSaveEnabled);
  }, [controller, isEditable, autoSaveEnabled]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Activate on mount and flush/dispose pending auto-saves on unmount (React StrictMode safe).
  useEffect(() => {
    controller.activate();
    return () => {
      void controller.flushAndDispose();
    };
  }, [controller]);

  const wasActiveRef = useRef(active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Flush debounced edits when a kept-alive tab hides and re-check disk revision when revealed.
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = active;
    if (wasActive && !active) {
      if (isEditable && autoSaveEnabled && controller.isDirty) {
        void controller.saveNow({ manual: false });
      }
      return;
    }
    if (!wasActive && active) {
      triggerAssetRefresh();
    }
  }, [active, isEditable, autoSaveEnabled, controller, triggerAssetRefresh]);

  // Reconcile disk fileRevision for live hot-reload.
  const resolvedDiskRevision =
    assetUrl._tag === "Success"
      ? (assetUrl.fileRevision ?? props.workspaceMutationId)
      : assetUrl._tag === "Failure"
        ? `failure:${props.workspaceMutationId ?? "err"}`
        : undefined;
  const reconciledHotReload = reconcileOfficeDiskRevision(
    hotReload,
    resolvedDiskRevision,
    saveSnapshot.dirty,
  );
  if (reconciledHotReload !== hotReload) {
    setHotReload(reconciledHotReload);
  }

  // Only advance activeSrc when viewerRevision advances (and after any in-flight refresh settles),
  // so focus checks never trigger redundant reloads and atomic version restores never fetch a stale
  // pre-restore inode-signed URL before refreshAssetUrl returns the fresh URL.
  const loadKey = reconciledHotReload.viewerRevision ?? props.workspaceMutationId ?? "0";
  if (assetUrl._tag === "Failure" && activeSrcState !== null) {
    setActiveSrcState(null);
  } else if (
    assetUrl._tag === "Success" &&
    (activeSrcState === null || (!assetUrl.waiting && activeSrcState.loadKey !== loadKey))
  ) {
    const separator = assetUrl.url.includes("?") ? "&" : "?";
    setActiveSrcState({
      loadKey,
      src: `${assetUrl.url}${separator}file-revision=${encodeURIComponent(loadKey)}`,
    });
  }

  // Refresh metadata on explicit version restore / manual refresh, or when a live Office host
  // disconnects (e.g. user saved and closed Microsoft Word/Excel/PowerPoint).
  const hasLiveOfficeHost = liveOfficeHost !== null;
  const lastRefreshRevisionRef = useRef(props.refreshRevision);
  const hadLiveOfficeHostRef = useRef(hasLiveOfficeHost);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear dirty state on explicit refresh and re-sync disk revision after a live Office host closes.
  useEffect(() => {
    const refreshChanged = lastRefreshRevisionRef.current !== props.refreshRevision;
    const hostDisconnected = hadLiveOfficeHostRef.current && !hasLiveOfficeHost;
    lastRefreshRevisionRef.current = props.refreshRevision;
    hadLiveOfficeHostRef.current = hasLiveOfficeHost;
    if (refreshChanged) {
      controller.resetClean();
    }
    if (refreshChanged || hostDisconnected) {
      triggerAssetRefresh();
    }
  }, [controller, props.refreshRevision, hasLiveOfficeHost, triggerAssetRefresh]);

  // Surface pending/unsaved status on the Right Panel tab bar and guard window close/reload.
  const pending = isEditable && (saveSnapshot.dirty || saveSnapshot.saving);
  const notifyPendingChange = useStableCallback((nextPending: boolean) => {
    props.onPendingChange?.(props.relativePath, nextPending);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync unsaved tab indicator and browser beforeunload guard for dirty Office edits.
  useEffect(() => {
    notifyPendingChange(pending);
    if (!pending) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      notifyPendingChange(false);
    };
  }, [pending, notifyPendingChange]);

  // Toast whenever an external/AI disk update is hot-reloaded into a clean viewer.
  const lastToastedSyncRef = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Notify the user when an external/AI disk update hot-reloads in place.
  useEffect(() => {
    if (hotReload.syncCount > lastToastedSyncRef.current) {
      lastToastedSyncRef.current = hotReload.syncCount;
      toastManager.add({
        type: "info",
        title: gt("Updated {name}", { name: props.name }),
      });
    }
  }, [hotReload.syncCount, props.name, gt]);

  const handleSaveNow = useStableCallback(() => {
    if (!isEditable) return;
    void controller.saveNow({ manual: true });
  });

  const handleSaveInLiveOffice = useStableCallback(async () => {
    if (mode.kind !== "readonly-live-office" || !liveOfficeHostSupportsSave(mode.host)) return;
    if (!canOperateOffice || savingLiveHost) return;
    setSavingLiveHost(true);
    const result = await runAtomCommand(appAtomRegistry, officeEnvironment.save, {
      environmentId: props.environmentId,
      input: { clientId: mode.host.clientId },
    });
    setSavingLiveHost(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not save in {app}", {
            app: officeHostShortName(mode.host.hostApp, gt),
          }),
          description:
            thrownErrorMessage(cause, m) ?? gt("Please save directly in the Office app."),
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Saved in {app}", { app: officeHostShortName(mode.host.hostApp, gt) }),
    });
    triggerAssetRefresh();
  });

  const handleManualRefresh = useStableCallback(() => {
    triggerAssetRefresh();
  });

  const handleKeyDownShortcut = useStableCallback((event: KeyboardEvent) => {
    if (
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "s"
    ) {
      return;
    }
    const root = containerRef.current;
    if (!root) return;
    const targetNode = event.target instanceof Node ? event.target : null;
    const activeNode = document.activeElement instanceof Node ? document.activeElement : null;
    const insideThisSurface =
      (targetNode !== null && root.contains(targetNode)) ||
      (activeNode !== null && root.contains(activeNode));
    if (!insideThisSurface || !isInOfficeEditorSurface(event.target)) return;

    event.preventDefault();
    event.stopPropagation();
    if (canSaveNow()) {
      handleSaveNow();
    } else if (
      mode.kind === "readonly-live-office" &&
      liveOfficeHostSupportsSave(mode.host) &&
      canOperateOffice
    ) {
      void handleSaveInLiveOffice();
    }
  });

  // Re-check disk revision on window return (AI/workspace edits arrive via workspaceMutationId)
  // and capture Mod+S inside this Office surface before browser Save Page fires.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe window/document focus, visibility, and capture-phase Mod+S listeners only while this Office surface is active.
  useEffect(() => {
    if (!active) return;
    const checkDiskRevision = () => {
      if (document.visibilityState !== "visible") return;
      triggerAssetRefresh();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") checkDiskRevision();
    };
    window.addEventListener("focus", checkDiskRevision);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("keydown", handleKeyDownShortcut, true);
    return () => {
      window.removeEventListener("focus", checkDiskRevision);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("keydown", handleKeyDownShortcut, true);
    };
  }, [active, triggerAssetRefresh, handleKeyDownShortcut]);

  const handleDocumentChange = useStableCallback(() => {
    controller.markDirty();
  });

  const handleEditorSaveCallback = useStableCallback(async (bytes: Uint8Array) => {
    await controller.handleEditorSaveCallback(bytes);
  });

  const handleEditorHandleChange = useStableCallback((handle: OfficeEditorHandle | null) => {
    editorHandleRef.current = handle;
  });

  const handleLoadedMeta = useStableCallback((meta: OfficeLoadedMeta) => {
    setLoadedMeta(meta);
  });

  const handleAcceptExternalUpdate = useStableCallback(() => {
    controller.resetClean();
    setHotReload(acceptOfficeExternalUpdate);
  });

  const handleDownloadCopy = useStableCallback(async () => {
    if (downloadingCopy) return;
    setDownloadingCopy(true);
    try {
      const handle = editorHandleRef.current;
      const dirtyBytes = handle && saveSnapshot.dirty ? await handle.exportBytes() : null;
      if (dirtyBytes) {
        downloadOfficeBytes(dirtyBytes, props.name, OFFICE_MIME_BY_KIND[props.kind]);
        toastManager.add({
          type: "success",
          title: gt("Downloaded copy"),
          description: props.name,
        });
      } else {
        const targetUrl =
          (assetUrl._tag === "Success" ? assetUrl.url : null) ?? (await refreshAssetUrl());
        const bytes = await fetchOfficeDocumentBytes(
          targetUrl,
          gt("Reconnect to the environment and try again."),
          gt("The file could not be loaded. Try again."),
        );
        downloadOfficeBytes(bytes, props.name, OFFICE_MIME_BY_KIND[props.kind]);
        toastManager.add({
          type: "success",
          title: gt("Downloaded copy"),
          description: props.name,
        });
      }
    } catch (cause: unknown) {
      toastManager.add({
        type: "error",
        title: gt("Could not download copy"),
        description: thrownErrorMessage(cause, m) ?? gt("Try again."),
      });
    }
    setDownloadingCopy(false);
  });

  const activeSrc = activeSrcState?.src ?? null;

  const saveTooltip =
    saveSnapshot.phase === "error"
      ? (saveSnapshot.errorMessage ?? gt("Could not save changes. Click to retry."))
      : saveSnapshot.saving
        ? gt("Saving changes…")
        : !autoSaveEnabled
          ? gt("Save changes ({shortcut}) · Manual save for files over 15 MB", {
              shortcut: saveShortcutLabel,
            })
          : saveSnapshot.dirty
            ? gt("Save now ({shortcut}) · Auto-save active", { shortcut: saveShortcutLabel })
            : gt("All changes saved ({shortcut})", { shortcut: saveShortcutLabel });

  const headerControls = (
    <>
      {isEditable ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="sm"
                variant={
                  saveSnapshot.phase === "error"
                    ? "destructive-outline"
                    : saveSnapshot.dirty
                      ? "default"
                      : "ghost-muted"
                }
                disabled={saveSnapshot.saving}
                onClick={handleSaveNow}
                data-testid="office-save-button"
              >
                {saveSnapshot.saving ? (
                  <>
                    <Spinner className="size-4" />
                    <span>
                      <T>Saving…</T>
                    </span>
                  </>
                ) : saveSnapshot.phase === "error" ? (
                  <>
                    <AlertCircleIcon className="size-4" />
                    <span>
                      <T>Retry save</T>
                    </span>
                  </>
                ) : saveSnapshot.dirty ? (
                  <>
                    <SaveIcon className="size-4" />
                    <span>
                      <T>Save</T>
                    </span>
                  </>
                ) : saveSnapshot.phase === "saved" ? (
                  <>
                    <CheckIcon className="size-4 text-success" />
                    <span>
                      <T>Saved</T>
                    </span>
                  </>
                ) : (
                  <>
                    <SaveIcon className="size-4" />
                    <span>
                      <T>Save</T>
                    </span>
                  </>
                )}
              </Button>
            }
          />
          <TooltipPopup side="bottom">{saveTooltip}</TooltipPopup>
        </Tooltip>
      ) : null}
      <FileSurfaceAction
        label={downloadingCopy ? gt("Preparing copy…") : gt("Download copy")}
        disabled={downloadingCopy || activeSrc === null}
        onPress={() => void handleDownloadCopy()}
      >
        <DownloadIcon className="size-4" />
      </FileSurfaceAction>
    </>
  );

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      data-office-editor-surface="true"
      data-office-mode={mode.kind}
      data-office-dirty={saveSnapshot.dirty ? "true" : "false"}
      className="flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
    >
      {props.headerSlot ? createPortal(headerControls, props.headerSlot) : null}

      {mode.kind === "readonly-live-office" ? (
        <div
          role="status"
          data-testid="office-live-host-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-info/20 bg-info/8 px-3 py-1.5 text-2xs text-foreground"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <LockIcon className="size-3.5 shrink-0 text-info-foreground" />
            <span className="truncate">
              {liveOfficeHostSupportsSave(mode.host)
                ? gt("Open in {app}. Edit there to avoid conflicts, then save to sync preview.", {
                    app: officeHostDisplayName(mode.host.hostApp, gt),
                  })
                : gt("Open in {app}. Edit in PowerPoint and press {shortcut} to sync preview.", {
                    app: officeHostDisplayName(mode.host.hostApp, gt),
                    shortcut: saveShortcutLabel,
                  })}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {liveOfficeHostSupportsSave(mode.host) && canOperateOffice ? (
              <Button
                size="xs"
                variant="default"
                disabled={savingLiveHost}
                onClick={() => void handleSaveInLiveOffice()}
                data-testid="office-save-live-host-button"
              >
                {savingLiveHost ? <Spinner /> : <SaveIcon />}
                <span>
                  {gt("Save in {app}", { app: officeHostShortName(mode.host.hostApp, gt) })}
                </span>
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={handleManualRefresh}>
              <RefreshCwIcon />
              <span>
                <T>Refresh</T>
              </span>
            </Button>
          </span>
        </div>
      ) : mode.kind === "readonly-permission" ? (
        <div role="status" className="shrink-0 border-b px-3 py-1.5 text-2xs text-muted-foreground">
          <T>Read-only connection. Inline editing is disabled.</T>
        </div>
      ) : null}

      {hotReload.pendingExternalRevision !== null ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground"
        >
          <span className="flex items-center gap-1.5">
            <RefreshCwIcon className="size-3.5 shrink-0 text-warning-foreground" />
            <span>
              <T>This document was updated on disk. Reload the latest version?</T>
            </span>
          </span>
          <span className="flex items-center gap-1.5">
            <Button size="xs" variant="default" onClick={handleAcceptExternalUpdate}>
              <T>Reload latest</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setHotReload(dismissOfficeExternalUpdate)}
            >
              <T>Keep my edits</T>
            </Button>
          </span>
        </div>
      ) : null}

      {activeSrc === null ? (
        assetUrl._tag === "Failure" ? (
          <FileSurfaceFailure
            message={
              assetUrl.reason === "missing-file-access"
                ? gt("This connection cannot read host files.")
                : gt("Unable to load this Office document.")
            }
            onRetry={handleManualRefresh}
          />
        ) : (
          <FileSurfaceLoading />
        )
      ) : (
        <Suspense fallback={<FileSurfaceLoading />}>
          <OfficeFilePreview
            environmentId={props.environmentId}
            src={activeSrc}
            name={props.name}
            filePath={props.relativePath}
            kind={props.kind}
            documentKey={`${props.environmentId}:${props.absolutePath}`}
            active={active}
            readOnly={!isEditable}
            onSaveBytes={isEditable ? handleEditorSaveCallback : undefined}
            onDocumentChange={isEditable ? handleDocumentChange : undefined}
            onEditorHandleChange={handleEditorHandleChange}
            onLoadedMeta={handleLoadedMeta}
            onSendSelectionToChat={
              props.onSendOfficeSelection ??
              (props.threadRef
                ? (payload: OfficeSelectionPayload) =>
                    sendOfficeSelectionToComposer(props.threadRef!, payload)
                : undefined)
            }
          />
        </Suspense>
      )}
    </div>
  );
}
