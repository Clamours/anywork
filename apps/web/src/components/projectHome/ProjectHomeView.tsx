import { useAtomValue } from "@effect/atom-react";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { deliverableFileNameOf } from "@t3tools/shared/deliverables";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  FolderOpenIcon,
  Maximize2Icon,
  MessageSquareIcon,
  Minimize2Icon,
  MoreHorizontalIcon,
  PinIcon,
  RefreshCwIcon,
  SettingsIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useProjectPin } from "../../hooks/useProjectGroupUpdate";
import { announce } from "../../lib/announce";
import { cn, getLocalFileManagerName, isMacPlatform, isWindowsPlatform } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { useRemoteOpenState } from "../../remoteOpen";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { useThreadShellsForProjectRefs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { revisionedQuery } from "../../state/revisionedQuery";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { FileExplorerIcon, FinderIcon } from "../Icons";
import { ProjectFavicon } from "../ProjectFavicon";
import { RightPanelSheet } from "../RightPanelSheet";
import { PreviewPanelShell } from "../preview/PreviewPanelShell";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProjectFilePreviewPane } from "./ProjectFilePreviewPane";
import { ProjectHomeSettingsTab } from "./ProjectHomeSettingsTab";
import { canOpenProjectInFileManager, type ProjectHomeEntry } from "./projectHomeModel";
import { SpaceOverviewTab } from "./SpaceOverviewTab";
import { SpaceTrashDialog } from "./SpaceTrashDrawer";
import { useProjectDirectory } from "./useProjectDirectory";
import type { ProjectHomeTarget } from "./useProjectHomeTarget";
import { useProjectImport } from "./useProjectImport";

export interface ProjectHomeSearch {
  readonly tab?: "overview" | "settings" | undefined;
  readonly file?: string | undefined;
  readonly machine?: string | undefined;
  readonly checkout?: string | undefined;
}

function DropOverlay({ importing }: { readonly importing: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary/60 bg-background/70">
      <p className="rounded-xl bg-card px-4 py-2 text-sm font-medium shadow">
        {importing ? <T>Importing…</T> : <T>Drop files to import them here</T>}
      </p>
    </div>
  );
}

export function ProjectHomeView(props: {
  readonly target: ProjectHomeTarget;
  readonly search: ProjectHomeSearch;
  readonly filePath: string | null;
  readonly onNavigateSearch: (update: (previous: ProjectHomeSearch) => ProjectHomeSearch) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const startNewThread = useNewThreadHandler();
  const { target } = props;
  const setSearch = props.onNavigateSearch;
  const [mutationNonce, setMutationNonce] = useState(0);

  const activeTab: "overview" | "settings" =
    props.search.tab === "settings" ? "settings" : "overview";

  const spaceThreads = useThreadShellsForProjectRefs(target.group.memberProjectRefs);
  let latestSettledThreadUpdatedAt = "";
  for (const thread of spaceThreads) {
    if (thread.deletedAt != null) continue;
    // Skip actively streaming turns so every streamed token does not refetch tracked outputs.
    const status = thread.runtime?.status;
    if (status === "preparing" || status === "starting" || status === "running") {
      continue;
    }
    if (thread.updatedAt > latestSettledThreadUpdatedAt) {
      latestSettledThreadUpdatedAt = thread.updatedAt;
    }
  }
  const spaceMutationRevision = `${mutationNonce}:${latestSettledThreadUpdatedAt}`;

  const directory = useProjectDirectory({
    environmentId: target.environmentId,
    cwd: target.workspaceRoot,
  });
  const trackedOutputsQuery = useEnvironmentQuery(
    directory.canReadFiles
      ? revisionedQuery(
          projectEnvironment.listTrackedOutputs({
            environmentId: target.environmentId,
            input: { cwd: target.workspaceRoot },
          }),
          spaceMutationRevision,
        )
      : null,
    messages,
  );
  const workspaceDeliverableEntriesQuery = useEnvironmentQuery(
    directory.canReadFiles
      ? revisionedQuery(
          projectEnvironment.searchEntries({
            environmentId: target.environmentId,
            input: { cwd: target.workspaceRoot, query: "", limit: 160 },
          }),
          spaceMutationRevision,
        )
      : null,
    messages,
  );
  const trashQuery = useEnvironmentQuery(
    directory.canReadFiles
      ? projectEnvironment.listTrash({
          environmentId: target.environmentId,
          input: { cwd: target.workspaceRoot },
        })
      : null,
    messages,
  );

  const [dragDepth, setDragDepth] = useState(0);
  const [trashOpen, setTrashOpen] = useState(false);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const prefersStudioSheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();

  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, "open in file manager");
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(target.environmentId));
  const remoteOpenState = useRemoteOpenState(target.environmentId);
  const canOpenInEditor = useAtomValue(
    shellEnvironment.openInEditor.permissionAtom(target.environmentId),
  );
  const canOpenInFileManager = canOpenProjectInFileManager({
    remoteOpenMode: remoteOpenState.mode,
    canOpenInEditor,
    availableEditors: serverConfig?.availableEditors ?? [],
  });

  const canWriteFiles = useAtomValue(
    projectEnvironment.writeFile.permissionAtom(target.environmentId),
  );
  const canManageFiles = useAtomValue(
    projectEnvironment.manageFile.permissionAtom(target.environmentId),
  );
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const canPinSpace = canPinProjectGroup(target.group);

  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  const fileManagerName = getLocalFileManagerName(platform, messages);
  const openInFileManagerLabel = gt("Open in {fileManager}", {
    fileManager: fileManagerName,
  });
  const FileManagerIcon = isMacPlatform(platform)
    ? FinderIcon
    : isWindowsPlatform(platform)
      ? FileExplorerIcon
      : FolderOpenIcon;
  const isBrandFileManagerIcon = isMacPlatform(platform) || isWindowsPlatform(platform);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears stuck drag overlay when drags leave the window or end externally
  useEffect(() => {
    if (dragDepth === 0) return;
    const resetDrag = () => setDragDepth(0);
    window.addEventListener("blur", resetDrag);
    window.addEventListener("dragend", resetDrag);
    return () => {
      window.removeEventListener("blur", resetDrag);
      window.removeEventListener("dragend", resetDrag);
    };
  }, [dragDepth]);

  const trackedOutputs = trackedOutputsQuery.data?.outputs ?? [];
  const trashEntries = trashQuery.data?.entries ?? [];

  const refreshAll = () => {
    setMutationNonce((value) => value + 1);
    directory.refresh();
    trashQuery.refresh();
  };

  const handleOpenInFileManager = async () => {
    if (!canOpenInFileManager) return;
    const result = await openInEditor({
      environmentId: target.environmentId,
      input: {
        cwd: target.workspaceRoot,
        editor: "file-manager",
      },
    });
    if (result._tag === "Success") {
      announce(gt("Opened in {editor}", { editor: fileManagerName }));
    }
  };

  const handleStartChat = (prompt?: string) => {
    void startNewThread(
      target.projectRef,
      prompt !== undefined && prompt.length > 0 ? { prompt } : undefined,
    );
  };

  const handleOpenThread = (threadRef: ScopedThreadRef) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const openFile = (relativePath: string) =>
    setSearch((prev) => ({
      ...prev,
      tab: "overview",
      file: relativePath,
      machine: undefined,
      checkout: undefined,
    }));

  const closePreview = () => {
    setPreviewExpanded(false);
    setSearch((prev) => ({ ...prev, file: undefined }));
  };

  const previewEntry: ProjectHomeEntry | null =
    activeTab === "overview" && props.filePath !== null
      ? {
          path: props.filePath,
          name: deliverableFileNameOf(props.filePath),
          kind: "file",
          previewKind: filePreviewKind({ name: props.filePath }),
          ignored: false,
        }
      : null;
  const studioOpen = previewEntry !== null;
  const inlineStudioOpen = studioOpen && !prefersStudioSheet;
  const hideListForStudio = inlineStudioOpen && previewExpanded;
  const ownsStudioTitleBar = isElectron && inlineStudioOpen;
  const expandPreviewLabel = previewExpanded
    ? gt("Use compact preview width")
    : gt("Expand preview width");
  const closePreviewLabel = gt("Close preview");

  const fileImport = useProjectImport({
    environmentId: target.environmentId,
    cwd: target.workspaceRoot,
    directoryPath: "",
    onImported: () => refreshAll(),
  });
  const canDropFiles = activeTab === "overview" && fileImport.canImport;

  const studioPanelContent =
    previewEntry !== null ? (
      <>
        <div
          className={cn(
            "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 bg-background px-3",
            ownsStudioTitleBar && "drag-region wco:pr-(--workspace-native-controls-inset)",
            hideListForStudio && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
          data-project-studio-header
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {hideListForStudio ? (
              <Button size="xs" variant="ghost" onClick={() => setPreviewExpanded(false)}>
                <ArrowLeftIcon className="size-3.5" aria-hidden />
                <T>Overview</T>
              </Button>
            ) : null}
            <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
              <T>Document studio</T>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                handleStartChat(
                  gt("Help me review and improve @{path}", { path: previewEntry.path }),
                )
              }
            >
              <MessageSquareIcon className="size-3.5" aria-hidden />
              <T>Ask AI</T>
            </Button>
            {!prefersStudioSheet ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={expandPreviewLabel}
                      onClick={() => setPreviewExpanded((expanded) => !expanded)}
                    >
                      {previewExpanded ? (
                        <Minimize2Icon className="size-4" aria-hidden />
                      ) : (
                        <Maximize2Icon className="size-4" aria-hidden />
                      )}
                    </Button>
                  }
                />
                <TooltipPopup side="bottom">{expandPreviewLabel}</TooltipPopup>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={closePreviewLabel}
                    onClick={closePreview}
                  >
                    <XIcon className="size-4" aria-hidden />
                  </Button>
                }
              />
              <TooltipPopup side="bottom">{closePreviewLabel}</TooltipPopup>
            </Tooltip>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ProjectFilePreviewPane
            environmentId={target.environmentId}
            projectId={target.projectRef.projectId}
            projectName={target.displayName}
            cwd={target.workspaceRoot}
            entry={previewEntry}
            workspaceMutationId={spaceMutationRevision}
            onOpenFile={openFile}
          />
        </div>
      </>
    ) : null;

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, target.displayName)}
      role="main"
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
    >
      <div
        className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
        onDragEnter={(event) => {
          if (!canDropFiles || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDragDepth((depth) => depth + 1);
        }}
        onDragOver={(event) => {
          if (!canDropFiles || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
        }}
        onDragLeave={() => {
          if (!canDropFiles) return;
          setDragDepth((depth) => Math.max(0, depth - 1));
        }}
        onDrop={(event) => {
          if (!canDropFiles) return;
          event.preventDefault();
          setDragDepth(0);
          void fileImport.importFileList(event.dataTransfer.files);
        }}
      >
        {dragDepth > 0 || fileImport.importing ? (
          <DropOverlay importing={fileImport.importing} />
        ) : null}

        <div
          inert={hideListForStudio}
          className={cn(
            "@container/project-home flex min-h-0 min-w-0 flex-col overflow-hidden bg-background",
            hideListForStudio ? "w-0 flex-none" : "flex-1",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={isElectron && !inlineStudioOpen}
            className="justify-between bg-background"
          >
            <div className="flex min-w-0 items-center gap-3">
              <WorkspaceBreadcrumb ariaLabel={gt("Project navigation")}>
                <WorkspaceBreadcrumbItem>
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/spaces" })}
                    className="cursor-pointer rounded-md px-1 py-0.5 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <T>Projects</T>
                  </button>
                </WorkspaceBreadcrumbItem>
                <WorkspaceBreadcrumbSeparator />
                <WorkspaceBreadcrumbItem current>
                  {activeTab !== "overview" || previewEntry !== null ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewExpanded(false);
                        setSearch((prev) => ({
                          ...prev,
                          tab: "overview",
                          file: undefined,
                          machine: undefined,
                          checkout: undefined,
                        }));
                      }}
                      className="flex min-w-0 max-w-52 cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <ProjectFavicon project={target.group} className="size-4 shrink-0" />
                      <WorkspaceBreadcrumbText>{target.displayName}</WorkspaceBreadcrumbText>
                    </button>
                  ) : (
                    <span className="flex min-w-0 max-w-52 items-center gap-1.5 px-1 py-0.5">
                      <ProjectFavicon project={target.group} className="size-4 shrink-0" />
                      <WorkspaceBreadcrumbText>{target.displayName}</WorkspaceBreadcrumbText>
                    </span>
                  )}
                </WorkspaceBreadcrumbItem>
              </WorkspaceBreadcrumb>

              {target.group.archived ? (
                <Badge variant="secondary" size="sm">
                  <T context="project state">Archived</T>
                </Badge>
              ) : null}

              <div className="shrink-0">
                <ToggleGroup
                  variant="pill"
                  aria-label={gt("Project view")}
                  value={[activeTab]}
                  onValueChange={(next) => {
                    const first = next[0];
                    if (first === "overview") {
                      setSearch((prev) => ({
                        ...prev,
                        tab: "overview",
                        machine: undefined,
                        checkout: undefined,
                      }));
                    } else if (first === "settings") {
                      setPreviewExpanded(false);
                      setSearch((prev) => ({
                        ...prev,
                        tab: "settings",
                        file: undefined,
                      }));
                    }
                  }}
                >
                  <Toggle value="overview">
                    <T>Overview</T>
                  </Toggle>
                  <Toggle value="settings">
                    <T>Settings</T>
                  </Toggle>
                </ToggleGroup>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {activeTab === "overview" && canOpenInFileManager ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={openInFileManagerLabel}
                        onClick={() => void handleOpenInFileManager()}
                      >
                        <FileManagerIcon
                          aria-hidden
                          className={cn(
                            "size-3.5",
                            isBrandFileManagerIcon
                              ? "text-foreground opacity-100"
                              : "text-muted-foreground",
                          )}
                        />
                        <span className="hidden @xl/project-home:inline">
                          {openInFileManagerLabel}
                        </span>
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom">{target.workspaceRoot}</TooltipPopup>
                </Tooltip>
              ) : null}
              {canPinSpace ? (
                <Button
                  size="icon-sm"
                  variant={target.group.pinned ? "secondary" : "ghost-muted"}
                  aria-label={target.group.pinned ? gt("Unpin project") : gt("Pin project")}
                  aria-pressed={target.group.pinned}
                  onClick={() => toggleProjectGroupPin(target.group)}
                >
                  <PinIcon
                    className={cn(
                      "size-3.5",
                      target.group.pinned && "fill-current text-foreground",
                    )}
                    aria-hidden
                  />
                </Button>
              ) : null}
              {activeTab === "overview" ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt("Project actions")}
                      >
                        <MoreHorizontalIcon className="size-4" aria-hidden />
                      </Button>
                    }
                  />
                  <MenuPopup align="end">
                    {fileImport.canImport ? (
                      <MenuItem onClick={() => fileImport.pickFiles()}>
                        <UploadIcon className="size-3.5" aria-hidden />
                        <T>Import files…</T>
                      </MenuItem>
                    ) : null}
                    {canManageFiles || trashEntries.length > 0 ? (
                      <MenuItem onClick={() => setTrashOpen(true)}>
                        <Trash2Icon className="size-3.5" aria-hidden />
                        <span className="flex-1">
                          <T>Trash</T>
                        </span>
                        {trashEntries.length > 0 ? (
                          <span className="ml-2 text-2xs tabular-nums text-muted-foreground">
                            {trashEntries.length}
                          </span>
                        ) : null}
                      </MenuItem>
                    ) : null}
                    <MenuItem onClick={refreshAll}>
                      <RefreshCwIcon className="size-3.5" aria-hidden />
                      <T>Refresh</T>
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
                      onClick={() => {
                        setPreviewExpanded(false);
                        setSearch((prev) => ({
                          ...prev,
                          tab: "settings",
                          file: undefined,
                        }));
                      }}
                    >
                      <SettingsIcon className="size-3.5" aria-hidden />
                      <T>Project settings</T>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </WorkspacePageHeader>

          {activeTab === "settings" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <ProjectHomeSettingsTab
                projectKey={target.group.projectKey}
                machine={props.search.machine}
                checkout={props.search.checkout}
                onScopeChange={(next) =>
                  setSearch((prev) => ({
                    ...prev,
                    tab: "settings",
                    machine: next.machine,
                    checkout: next.checkout,
                  }))
                }
                onOpenInstructionsFile={() => openFile("AGENTS.md")}
              />
            </div>
          ) : (
            <div className="@container topbar-scroll-fade scrollbar-gutter-both min-w-0 flex-1 overflow-y-auto px-4 pt-2 pb-4 sm:px-6">
              <SpaceOverviewTab
                target={target}
                trackedOutputs={trackedOutputs}
                workspaceEntries={
                  workspaceDeliverableEntriesQuery.data?.entries ?? directory.entries
                }
                refreshRevision={spaceMutationRevision}
                canWrite={canWriteFiles}
                canManageFiles={canManageFiles}
                onOpenFile={openFile}
                onOpenThread={handleOpenThread}
                onRefreshOutputs={refreshAll}
              />
            </div>
          )}
        </div>

        {previewEntry !== null ? (
          prefersStudioSheet ? (
            <RightPanelSheet
              animationDurationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
              open
              onClose={closePreview}
            >
              <PreviewPanelShell mode="sheet">{studioPanelContent}</PreviewPanelShell>
            </RightPanelSheet>
          ) : (
            <PreviewPanelShell
              workspaceArea
              workspaceFocusKey={`project-studio:${target.environmentId}:${previewEntry.path}`}
              workspaceLabel={gt("Document studio")}
              mode="inline"
              maximized={hideListForStudio}
              widthStorageKey="t3code:project-studio-panel-width"
            >
              {studioPanelContent}
            </PreviewPanelShell>
          )
        ) : null}
      </div>

      {/* Reversible Trash Dialog */}
      <SpaceTrashDialog
        open={trashOpen}
        onOpenChange={setTrashOpen}
        environmentId={target.environmentId}
        cwd={target.workspaceRoot}
        entries={trashEntries}
        isPending={trashQuery.isPending}
        canWrite={canManageFiles}
        onMutated={refreshAll}
      />
    </SidebarInset>
  );
}
