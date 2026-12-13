import { useGT } from "gt-react";
import type {
  EditorId,
  EnvironmentId,
  IssueTrackerKind,
  PreviewAnnotationPayload,
  ProjectId,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { officePreviewKind } from "@t3tools/shared/filePreview";
import { isHostPath } from "@t3tools/shared/path";
import { lazy, Suspense, useState } from "react";
import SideChatPane from "./SideChatPane";
import type { ComposerImageAttachment, DraftId } from "../../composerDraftStore";
import type { ShortcutMatchContext } from "../../keybindings";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import {
  PersistentThreadTerminalPanel,
  type PersistentThreadTerminalPanelProps,
} from "../PersistentThreadTerminals";
import { IssueDetailPanel } from "../issue/IssueDetailPanel";
import { pullRequestPanelContext } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestDetailPanel } from "../pullRequest/PullRequestDetailPanel";
import { PullRequestDetailGhost } from "../pullRequest/PullRequestGhosts";
import { PullRequestsUnavailableState } from "../pullRequest/PullRequestsUnavailableState";
import { ThreadPullRequestsPanel } from "../pullRequest/ThreadPullRequestsPanel";
import type { OfficeSelectionPayload } from "../files/office/officeEditBridge";

const PreviewPanel = lazy(() =>
  import("../preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const DiffPanel = lazy(() => import("../DiffPanel"));
const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));

type RightPanelTerminalProps = Omit<
  PersistentThreadTerminalPanelProps,
  "visible" | "threadRef" | "surface"
>;

interface RightPanelPullRequestProps {
  readonly capabilityKnown: boolean;
  readonly supported: boolean;
  readonly projectId: ProjectId | null;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  readonly linkedPullRequest: ThreadLinkedPullRequest | null;
  readonly branchPullRequest: ThreadLinkedPullRequest | null | undefined;
  readonly onBack: (() => void) | undefined;
}

interface RightPanelFileProps {
  readonly projectId?: ProjectId | undefined;
  readonly projectName: string | null;
  readonly workspaceRoot: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly pendingSurfaceIds: ReadonlySet<string>;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onPendingChange: (relativePath: string, pending: boolean) => void;
}

export function RightPanelSurfaceContent(props: {
  readonly surface: RightPanelSurface | null;
  readonly surfaces?: ReadonlyArray<RightPanelSurface> | undefined;
  readonly activeSurfaceId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly configuredPreviewUrls: ReadonlyArray<string>;
  readonly workspaceMutationId: string | null;
  readonly getShortcutContext: () => ShortcutMatchContext;
  readonly onSendAnnotation: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  readonly onSendOfficeSelection?: ((payload: OfficeSelectionPayload) => void) | undefined;
  readonly terminal: RightPanelTerminalProps;
  readonly pullRequest: RightPanelPullRequestProps;
  readonly issuesSupported: boolean;
  readonly files: RightPanelFileProps;
  readonly sideChatParentPanel: SideChatParentPanel;
}) {
  const { surface, threadRef, visible, files } = props;
  const gt = useGT();

  const openWorkspaceFilePaths = (() => {
    if (props.surfaces === undefined) return undefined;
    const paths = new Set<string>();
    for (const candidate of props.surfaces) {
      if (candidate.kind === "file" && !candidate.attachment) {
        paths.add(candidate.relativePath);
      }
    }
    return paths;
  })();

  const hasOpenWorkspaceOfficeTab = (() => {
    if (!openWorkspaceFilePaths) return false;
    for (const path of openWorkspaceFilePaths) {
      const kind = officePreviewKind({ name: path });
      if (kind === "docx" || kind === "xlsx" || kind === "pptx") return true;
    }
    return false;
  })();

  const activeWorkspaceFileSurface = (() => {
    if (surface === null) return null;
    if (surface.kind === "file" && surface.attachment) return null;
    if (surface.kind !== "files" && surface.kind !== "file") return null;
    const isHostSurface = surface.kind === "file" && isHostPath(surface.relativePath);
    if (!isHostSurface && (files.projectName === null || !files.workspaceRoot)) {
      return null;
    }
    return surface;
  })();

  const workspaceScopeKey = `${props.environmentId}:${files.workspaceRoot ?? "host"}`;
  const [retainedWorkspaceFiles, setRetainedWorkspaceFiles] = useState<{
    readonly scopeKey: string;
    readonly surface: Extract<RightPanelSurface, { kind: "files" | "file" }>;
  } | null>(null);

  let nextRetainedWorkspaceFiles = retainedWorkspaceFiles;
  if (activeWorkspaceFileSurface !== null) {
    if (
      retainedWorkspaceFiles?.scopeKey !== workspaceScopeKey ||
      retainedWorkspaceFiles.surface !== activeWorkspaceFileSurface
    ) {
      nextRetainedWorkspaceFiles = {
        scopeKey: workspaceScopeKey,
        surface: activeWorkspaceFileSurface,
      };
    }
  } else if (
    retainedWorkspaceFiles !== null &&
    (!hasOpenWorkspaceOfficeTab || retainedWorkspaceFiles.scopeKey !== workspaceScopeKey)
  ) {
    nextRetainedWorkspaceFiles = null;
  }
  if (nextRetainedWorkspaceFiles !== retainedWorkspaceFiles) {
    setRetainedWorkspaceFiles(nextRetainedWorkspaceFiles);
  }

  const isWorkspaceFileActive = activeWorkspaceFileSurface !== null;
  const renderedWorkspaceFileSurface = nextRetainedWorkspaceFiles?.surface ?? null;
  const retainedRelativePath =
    renderedWorkspaceFileSurface?.kind === "file" &&
    (isWorkspaceFileActive ||
      openWorkspaceFilePaths === undefined ||
      openWorkspaceFilePaths.has(renderedWorkspaceFileSurface.relativePath))
      ? renderedWorkspaceFileSurface.relativePath
      : null;

  const workspaceFileNode = renderedWorkspaceFileSurface ? (
    <div
      key={workspaceScopeKey}
      className={isWorkspaceFileActive ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}
      aria-hidden={!isWorkspaceFileActive || undefined}
    >
      <Suspense fallback={null}>
        <FilePreviewPanel
          key={workspaceScopeKey}
          environmentId={props.environmentId}
          cwd={files.workspaceRoot ?? ""}
          projectName={files.projectName ?? ""}
          projectId={files.projectId}
          threadRef={threadRef}
          composerDraftTarget={props.composerDraftTarget}
          keybindings={props.keybindings}
          availableEditors={files.availableEditors}
          openInShortcutEnabled={visible && isWorkspaceFileActive}
          surfaceActive={visible && isWorkspaceFileActive}
          openFilePaths={openWorkspaceFilePaths}
          relativePath={retainedRelativePath}
          revealLine={
            renderedWorkspaceFileSurface.kind === "file"
              ? (renderedWorkspaceFileSurface.revealLine ?? null)
              : null
          }
          revealRequestId={
            renderedWorkspaceFileSurface.kind === "file"
              ? renderedWorkspaceFileSurface.revealRequestId
              : 0
          }
          onOpenFile={files.onOpenFile}
          onNavigateFolder={(relativePath, folderTrail, keepSource) =>
            useRightPanelStore
              .getState()
              .navigateFolder(
                threadRef,
                renderedWorkspaceFileSurface.id,
                relativePath,
                folderTrail,
                keepSource,
              )
          }
          folderTrail={renderedWorkspaceFileSurface.folderTrail}
          onPendingChange={files.onPendingChange}
          selectedFilePending={
            renderedWorkspaceFileSurface.kind === "file" &&
            files.pendingSurfaceIds.has(renderedWorkspaceFileSurface.id)
          }
          workspaceMutationId={props.workspaceMutationId}
          onSendOfficeSelection={props.onSendOfficeSelection}
        />
      </Suspense>
    </div>
  ) : null;

  const activeNonWorkspaceNode = (() => {
    if (surface === null || isWorkspaceFileActive) return null;
    switch (surface.kind) {
      case "preview":
        return (
          <Suspense fallback={null}>
            <PreviewPanel
              mode="embedded"
              threadRef={threadRef}
              tabId={surface.resourceId}
              configuredUrls={props.configuredPreviewUrls}
              visible={visible}
              onSendAnnotation={props.onSendAnnotation}
            />
          </Suspense>
        );
      case "terminal":
        return (
          <PersistentThreadTerminalPanel
            {...props.terminal}
            visible={visible}
            threadRef={threadRef}
            surface={surface}
          />
        );
      case "diff":
        return (
          <Suspense fallback={null}>
            <DiffPanel
              key={scopedThreadKey(threadRef)}
              mode="embedded"
              composerDraftTarget={props.composerDraftTarget}
              workspaceMutationId={props.workspaceMutationId}
              visible={visible}
            />
          </Suspense>
        );
      case "pull-request": {
        const pullRequest = props.pullRequest;
        if (!pullRequest.capabilityKnown) return <PullRequestDetailGhost />;
        if (!pullRequest.supported) {
          return (
            <PullRequestsUnavailableState
              title={gt("Pull requests unavailable")}
              error={gt("Update this environment's AnyWork server to browse pull requests.")}
            />
          );
        }
        return (
          <PullRequestDetailPanel
            getShortcutContext={props.getShortcutContext}
            shortcutsEnabled={visible && props.activeSurfaceId === surface.id}
            key={`${scopedThreadKey(threadRef)}:${surface.id}`}
            environmentId={props.environmentId}
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(threadRef, {
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
            threadRef={threadRef}
            reference={{
              projectId: surface.projectId as ProjectId,
              ...(surface.host ? { host: surface.host } : {}),
              repository: surface.repository,
              number: surface.number,
            }}
            initialTab={surface.detailTab ?? "summary"}
            revealUrl={surface.revealUrl}
            onRevealSettled={(revealUrl) => {
              useRightPanelStore
                .getState()
                .settlePullRequestReveal(threadRef, surface.id, revealUrl);
            }}
            onTabChange={(tab) => {
              useRightPanelStore.getState().setPullRequestDetailTab(threadRef, surface.id, tab);
            }}
            context={pullRequestPanelContext(
              {
                projectId: pullRequest.projectId,
                pullRequests: pullRequest.pullRequests,
                linkedPullRequest: pullRequest.linkedPullRequest,
                branchPullRequest: pullRequest.branchPullRequest,
              },
              surface,
            )}
            composerDraftTarget={props.composerDraftTarget}
            onBack={pullRequest.onBack}
          />
        );
      }
      case "issue":
        if (!props.pullRequest.capabilityKnown) return <PullRequestDetailGhost />;
        if (!props.issuesSupported) {
          return (
            <PullRequestsUnavailableState
              title={gt("Issues unavailable")}
              error={gt("Update this environment's AnyWork server to browse issues.")}
            />
          );
        }
        return (
          <IssueDetailPanel
            key={`${surface.environmentId ?? props.environmentId}:${surface.id}`}
            environmentId={
              (surface.environmentId as EnvironmentId | undefined) ?? props.environmentId
            }
            reference={{
              projectId: surface.projectId as ProjectId,
              tracker: surface.tracker as IssueTrackerKind,
              ...(surface.host ? { host: surface.host } : {}),
              scope: surface.scope,
              key: surface.key,
            }}
            threadRef={threadRef}
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(threadRef, {
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
          />
        );
      case "pull-requests":
        return <ThreadPullRequestsPanel threadRef={threadRef} />;
      case "side-chat":
        // Not lazy: revealing a suspended tiptap editor tears down its view and crashes the composer.
        return (
          <SideChatPane
            key={surface.id}
            parentRef={threadRef}
            threadId={surface.threadId}
            parentPanel={props.sideChatParentPanel}
          />
        );
      case "device":
        return null;
      case "files":
        return null;
      case "file": {
        const attachment = surface.attachment;
        if (!attachment) return null;
        return (
          <Suspense fallback={null}>
            <FilePreviewPanel
              key={`${props.environmentId}:attachment:${attachment.id}`}
              environmentId={props.environmentId}
              cwd={files.workspaceRoot ?? ""}
              projectName={files.projectName ?? ""}
              projectId={files.projectId}
              threadRef={threadRef}
              composerDraftTarget={props.composerDraftTarget}
              keybindings={props.keybindings}
              availableEditors={files.availableEditors}
              openInShortcutEnabled={visible}
              relativePath={surface.relativePath}
              attachment={attachment}
              revealLine={surface.revealLine ?? null}
              revealRequestId={surface.revealRequestId}
              onOpenFile={files.onOpenFile}
              onNavigateFolder={(relativePath, folderTrail, keepSource) =>
                useRightPanelStore
                  .getState()
                  .navigateFolder(threadRef, surface.id, relativePath, folderTrail, keepSource)
              }
              folderTrail={surface.folderTrail}
              onPendingChange={files.onPendingChange}
              selectedFilePending={files.pendingSurfaceIds.has(surface.id)}
              workspaceMutationId={props.workspaceMutationId}
              onSendOfficeSelection={props.onSendOfficeSelection}
            />
          </Suspense>
        );
      }
    }
  })();

  if (workspaceFileNode === null && activeNonWorkspaceNode === null) return null;
  return (
    <>
      {workspaceFileNode}
      {activeNonWorkspaceNode}
    </>
  );
}
