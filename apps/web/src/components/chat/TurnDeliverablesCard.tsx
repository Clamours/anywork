import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import type { RunDeliverableItem } from "@t3tools/shared/deliverables";
import { filePreviewKind, officePreviewKind } from "@t3tools/shared/filePreview";
import {
  isGenericOfficeDocumentTitle,
  isHttpDocumentUrl,
  joinWorkspaceLocalPath,
  matchWorkspaceEntryForOfficeDocument,
  normalizeLocalDocumentPath,
  officeWorkspaceLookupQuery,
  resolveWorkspaceRelativePathFromLocalPath,
} from "@t3tools/shared/officeToolSummary";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon,
  HistoryIcon,
} from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { useRemoteOpenState } from "~/remoteOpen";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  copyDeliverableLocation,
  deliverableHostIcon,
  deliverableHostLabel,
  openInHostAppLabel,
  revealInFolderLabel,
} from "./deliverablePresentation";

function parentDirectoryOf(relativePath: string | null): string | null {
  if (!relativePath) return null;
  const normalized = relativePath.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash <= 0) return null;
  return normalized.slice(0, slash);
}

function DeliverableRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: RunDeliverableItem;
  readonly workspaceRoot?: string | undefined;
  readonly canReadFiles: boolean;
  readonly canOperateLocal: boolean;
  readonly onOpenChanges?: ((focusKey: string) => void) | undefined;
  readonly onOpenWorkspaceFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenInApp: (localPath: string) => void;
  readonly onRevealLocal: (localPath: string) => void;
  readonly onCopyLocation: (value: string, isUrl: boolean) => void;
}) {
  const { item } = props;
  const gt = useGT();
  const messages = useMessages();
  const { Icon, className: iconClassName } = deliverableHostIcon(item.hostKind);
  const directLocalPath = normalizeLocalDocumentPath(item.documentUrl);
  const directWorkspaceRelativePath =
    item.workspaceRelativePath ??
    resolveWorkspaceRelativePathFromLocalPath(directLocalPath, props.workspaceRoot);

  const lookupQuery =
    item.source === "office" &&
    directWorkspaceRelativePath === null &&
    directLocalPath === null &&
    props.workspaceRoot &&
    props.canReadFiles
      ? officeWorkspaceLookupQuery({ title: item.title, hostApp: item.hostApp })
      : null;
  const workspaceLookup = useEnvironmentQuery(
    lookupQuery && props.workspaceRoot
      ? projectEnvironment.searchEntries({
          environmentId: props.environmentId,
          input: {
            cwd: props.workspaceRoot,
            query: lookupQuery,
            limit: 20,
            kind: "file",
          },
        })
      : null,
    messages,
  );
  const matchedWorkspacePath =
    item.source === "office" && directWorkspaceRelativePath === null && workspaceLookup.data
      ? matchWorkspaceEntryForOfficeDocument(workspaceLookup.data.entries, {
          title: item.title,
          hostApp: item.hostApp,
          truncated: workspaceLookup.data.truncated,
        })
      : null;

  const workspaceRelativePath = directWorkspaceRelativePath ?? matchedWorkspacePath;
  const localPath =
    directLocalPath ??
    (workspaceRelativePath && props.workspaceRoot
      ? joinWorkspaceLocalPath(props.workspaceRoot, workspaceRelativePath)
      : null);
  const studioPath =
    workspaceRelativePath ??
    (localPath &&
    (officePreviewKind({ name: localPath }) !== null ||
      (props.canReadFiles && filePreviewKind({ name: localPath }) !== null))
      ? localPath
      : null);
  const displayTitle =
    item.source === "office" && isGenericOfficeDocumentTitle(item.title) && workspaceRelativePath
      ? (workspaceRelativePath.split("/").at(-1) ?? item.title)
      : item.title;
  const httpUrl = isHttpDocumentUrl(item.documentUrl) ? item.documentUrl : null;
  const copyValue = localPath ?? item.documentUrl ?? workspaceRelativePath;

  const canOpenStudio = Boolean(studioPath && props.onOpenWorkspaceFile);
  const canOpenLocal = Boolean(localPath && props.canOperateLocal);
  const canOpenHistory = item.source === "office" && props.onOpenChanges !== undefined;
  const canDirectOpen = canOpenStudio || canOpenLocal || httpUrl !== null;

  const hostName = deliverableHostLabel(item.hostKind, gt);
  const openInAppText = openInHostAppLabel(item.hostKind, gt);
  const revealLabel = revealInFolderLabel(gt);
  const subtitle =
    item.source === "office"
      ? [
          hostName,
          item.trackChangesApplied ? gt("Track Changes") : null,
          gt("{count, plural, one {{count} edit} other {{count} edits}}", {
            count: item.editCount ?? 1,
          }),
        ]
          .filter(Boolean)
          .join(" · ")
      : [hostName, parentDirectoryOf(workspaceRelativePath ?? localPath) ?? gt("In workspace")]
          .filter(Boolean)
          .join(" · ");

  const handlePrimaryOpen = () => {
    if (canOpenStudio && studioPath) {
      props.onOpenWorkspaceFile?.(studioPath);
      return;
    }
    if (canOpenLocal && localPath) {
      props.onOpenInApp(localPath);
      return;
    }
    if (httpUrl) {
      window.open(httpUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (canOpenHistory) {
      props.onOpenChanges?.(item.key);
    }
  };

  const hasSecondaryActions =
    canOpenStudio || canOpenLocal || httpUrl !== null || canOpenHistory || copyValue !== null;

  return (
    <div
      data-deliverable-key={item.key}
      className="flex min-w-0 items-center gap-2.5 rounded-xl border border-border/75 bg-card/60 px-3 py-2"
    >
      <button
        type="button"
        onClick={handlePrimaryOpen}
        disabled={!canDirectOpen && !canOpenHistory}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70">
          <Icon className={cn("size-4", iconClassName)} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block min-w-0 text-sm font-medium text-foreground">
            <MiddleTruncate value={displayTitle} showTitle={false} variant="cap-aligned" />
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{subtitle}</span>
        </span>
      </button>

      {canDirectOpen || canOpenHistory ? (
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" size="xs" variant="outline" onClick={handlePrimaryOpen}>
            {canDirectOpen ? <T>Open</T> : <T>View changes</T>}
          </Button>
          {hasSecondaryActions ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="outline"
                    aria-label={gt("More actions for {title}", { title: displayTitle })}
                  >
                    <ChevronDownIcon className="size-3.5" aria-hidden />
                  </Button>
                }
              />
              <MenuPopup align="end">
                {canOpenStudio && studioPath ? (
                  <MenuItem onClick={() => props.onOpenWorkspaceFile?.(studioPath)}>
                    <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <T>Open in document studio</T>
                  </MenuItem>
                ) : null}
                {canOpenLocal && localPath ? (
                  <MenuItem onClick={() => props.onOpenInApp(localPath)}>
                    <ExternalLinkIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    {openInAppText}
                  </MenuItem>
                ) : null}
                {canOpenLocal && localPath ? (
                  <MenuItem onClick={() => props.onRevealLocal(localPath)}>
                    <FolderOpenIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    {revealLabel}
                  </MenuItem>
                ) : null}
                {httpUrl ? (
                  <MenuItem onClick={() => window.open(httpUrl, "_blank", "noopener,noreferrer")}>
                    <ExternalLinkIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <T>Open link</T>
                  </MenuItem>
                ) : null}
                {canOpenHistory ? (
                  <>
                    {canOpenStudio || canOpenLocal || httpUrl ? <MenuSeparator /> : null}
                    <MenuItem onClick={() => props.onOpenChanges?.(item.key)}>
                      <HistoryIcon
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <T>View edit history</T>
                    </MenuItem>
                  </>
                ) : null}
                {copyValue ? (
                  <>
                    {canOpenStudio || canOpenLocal || httpUrl || canOpenHistory ? (
                      <MenuSeparator />
                    ) : null}
                    <MenuItem onClick={() => props.onCopyLocation(copyValue, httpUrl !== null)}>
                      <CopyIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      {httpUrl ? <T>Copy link</T> : <T>Copy path</T>}
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const TurnDeliverablesCard = memo(function TurnDeliverablesCard(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | undefined;
  readonly deliverables: ReadonlyArray<RunDeliverableItem>;
  readonly onOpenChanges?: ((focusKey: string) => void) | undefined;
  readonly onOpenWorkspaceFile?: ((relativePath: string) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const openInEditorMutation = useAtomCommand(shellEnvironment.openInEditor, "open in editor");
  const access = useFilesystemReadAccess(props.environmentId, messages);
  const remote = useRemoteOpenState(props.environmentId);
  const canOperateHost = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canOperateLocal = remote.mode === "local-exec" && canOperateHost;

  if (props.deliverables.length === 0) return null;

  const handleOpenInApp = (localPath: string) => {
    void openInEditorMutation({
      environmentId: props.environmentId,
      input: {
        cwd: localPath,
        editor: "file-manager",
        reveal: false,
      },
    });
  };

  const handleRevealLocal = (localPath: string) => {
    void openInEditorMutation({
      environmentId: props.environmentId,
      input: {
        cwd: localPath,
        editor: "file-manager",
        reveal: true,
      },
    });
  };

  const handleCopyLocation = (value: string, isUrl: boolean) => {
    copyDeliverableLocation(value, isUrl, gt);
  };

  return (
    <div className="mt-2.5 flex flex-col gap-1.5">
      {props.deliverables.map((item) => (
        <DeliverableRow
          key={item.key}
          environmentId={props.environmentId}
          item={item}
          workspaceRoot={props.workspaceRoot}
          canReadFiles={access.canReadFiles}
          canOperateLocal={canOperateLocal}
          onOpenChanges={props.onOpenChanges}
          onOpenWorkspaceFile={props.onOpenWorkspaceFile}
          onOpenInApp={handleOpenInApp}
          onRevealLocal={handleRevealLocal}
          onCopyLocation={handleCopyLocation}
        />
      ))}
    </div>
  );
});
