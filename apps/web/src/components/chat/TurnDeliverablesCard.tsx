import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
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
import { Group, GroupSeparator } from "../ui/group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  copyDeliverableLocation,
  deliverableHostLabel,
  deliverableIconPath,
  deliverableParentDirectory,
  formatDeliverableSubtitle,
  openInHostAppLabel,
  revealInFolderLabel,
} from "./deliverablePresentation";
import { PierreEntryIcon } from "./PierreEntryIcon";

function DeliverableRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: RunDeliverableItem;
  readonly resolvedTheme: "light" | "dark";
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
  const iconPath = deliverableIconPath({
    path: workspaceRelativePath ?? localPath,
    title: displayTitle,
    hostKind: item.hostKind,
  });
  const sizeLabel =
    item.sizeBytes && item.sizeBytes > 0 ? formatAttachmentSize(item.sizeBytes, messages) : null;
  const subtitle = formatDeliverableSubtitle({
    source: item.source,
    hostLabel: hostName,
    description: item.description,
    parentDirectory: deliverableParentDirectory(workspaceRelativePath ?? localPath),
    sizeLabel,
    trackChangesLabel: item.trackChangesApplied ? gt("Track Changes") : null,
    editCountLabel:
      item.source === "office"
        ? gt("{count, plural, one {{count} edit} other {{count} edits}}", {
            count: item.editCount ?? 1,
          })
        : null,
  });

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
  const primaryLabel = canDirectOpen ? <T>Open</T> : <T>View changes</T>;

  return (
    <div
      data-deliverable-key={item.key}
      className="group/deliverable flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-accent/45 dark:hover:bg-accent/30"
    >
      <button
        type="button"
        onClick={handlePrimaryOpen}
        disabled={!canDirectOpen && !canOpenHistory}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/45 bg-secondary/70 transition-colors group-hover/deliverable:bg-background/80 dark:border-border/50 dark:bg-muted/45 dark:group-hover/deliverable:bg-muted/70">
          <PierreEntryIcon
            pathValue={iconPath}
            kind="file"
            theme={props.resolvedTheme}
            className="size-4.5"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block min-w-0 text-sm font-medium leading-snug text-foreground">
            <MiddleTruncate value={displayTitle} showTitle variant="cap-aligned" />
          </span>
          <span className="mt-0.5 block truncate text-xs leading-snug text-muted-foreground">
            {subtitle}
          </span>
        </span>
      </button>

      {canDirectOpen || canOpenHistory ? (
        hasSecondaryActions ? (
          <Group aria-label={displayTitle} className="shrink-0">
            <Button type="button" size="compact" variant="outline" onClick={handlePrimaryOpen}>
              {primaryLabel}
            </Button>
            <GroupSeparator />
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-compact"
                    variant="outline"
                    aria-label={gt("More actions for {title}", { title: displayTitle })}
                  >
                    <ChevronDownIcon aria-hidden />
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
          </Group>
        ) : (
          <Button type="button" size="compact" variant="outline" onClick={handlePrimaryOpen}>
            {primaryLabel}
          </Button>
        )
      ) : null}
    </div>
  );
}

export const TurnDeliverablesCard = memo(function TurnDeliverablesCard(props: {
  readonly environmentId: EnvironmentId;
  readonly resolvedTheme?: "light" | "dark" | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly deliverables: ReadonlyArray<RunDeliverableItem>;
  readonly className?: string | undefined;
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
    <div
      data-turn-deliverables="true"
      className={cn(
        "mt-3 divide-y divide-border/55 overflow-hidden rounded-xl border border-border/70 bg-card shadow-xs/5",
        props.className,
      )}
    >
      {props.deliverables.map((item) => (
        <DeliverableRow
          key={item.key}
          environmentId={props.environmentId}
          item={item}
          resolvedTheme={props.resolvedTheme ?? "light"}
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
