import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OfficeHostApp,
  type ThreadId,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import { officePreviewKind } from "@t3tools/shared/filePreview";
import {
  isHttpDocumentUrl,
  normalizeLocalDocumentPath,
  officeDocumentsMatch,
  officeHostBadgeLabel,
} from "@t3tools/shared/officeToolSummary";
import { T, useGT, useMessages } from "gt-react";
import {
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FileTextIcon,
  FolderOpenIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { useRemoteOpenState } from "~/remoteOpen";
import { officeEnvironment } from "~/state/office";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  copyDeliverableLocation,
  deliverableHostIcon,
  deliverableHostLabel,
  openInHostAppLabel,
  revealInFolderLabel,
} from "./deliverablePresentation";

interface LiveOfficeDocumentEntry {
  readonly key: string;
  readonly hostApp: OfficeHostApp;
  readonly documentTitle: string;
  readonly documentUrl: string | null;
  readonly workspaceRelativePath: string | null;
}

export function ThreadOfficeDocumentMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly officeDocuments: ReadonlyArray<ThreadOfficeDocument>;
  readonly onOpenFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenChanges?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const hostsQuery = useEnvironmentQuery(
    officeEnvironment.hosts({ environmentId: props.environmentId, input: {} }),
    messages,
  );
  const openInEditorMutation = useAtomCommand(shellEnvironment.openInEditor, "open in editor");
  const remote = useRemoteOpenState(props.environmentId);
  const canOperateHost = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canRevealLocal = remote.mode === "local-exec" && canOperateHost;

  const connectedHosts = (hostsQuery.data?.hosts ?? []).filter(
    (host) => host.boundThreadId === props.threadId,
  );
  if (connectedHosts.length === 0) return null;

  const entries: Array<LiveOfficeDocumentEntry> = connectedHosts.map((host) => {
    const hostTitle = host.documentTitle?.trim() || deliverableHostLabel(host.hostApp, gt);
    const matchedDoc = props.officeDocuments.find((doc) =>
      officeDocumentsMatch(doc, {
        hostApp: host.hostApp,
        documentTitle: hostTitle,
        documentUrl: host.documentUrl ?? null,
      }),
    );
    return {
      key: `live:${host.clientId}`,
      hostApp: host.hostApp,
      documentTitle: hostTitle,
      documentUrl: host.documentUrl ?? matchedDoc?.documentUrl ?? null,
      workspaceRelativePath: matchedDoc?.workspaceRelativePath ?? null,
    };
  });

  const primary = entries[0]!;
  const primaryIcon = deliverableHostIcon(primary.hostApp);
  const PrimaryIcon = primaryIcon.Icon;
  const revealLabel = revealInFolderLabel(gt);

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
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="secondary"
            aria-label={gt("Live Office session: {title}", { title: primary.documentTitle })}
          >
            <span className="relative inline-flex shrink-0 items-center">
              <PrimaryIcon className={cn("size-3.5", primaryIcon.className)} aria-hidden />
              <span
                aria-hidden
                className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-success ring-1 ring-background"
              />
            </span>
            <span className="max-w-36 min-w-0 sm:max-w-44">
              <MiddleTruncate
                value={primary.documentTitle}
                showTitle={false}
                variant="cap-aligned"
              />
            </span>
            {entries.length > 1 ? (
              <span className="rounded-full bg-background/70 px-1.5 py-0.25 text-3xs tabular-nums">
                {entries.length}
              </span>
            ) : null}
          </Button>
        }
      />
      <MenuPopup align="end">
        {entries.map((entry, index) => {
          const { Icon, className } = deliverableHostIcon(entry.hostApp);
          const localPath = normalizeLocalDocumentPath(entry.documentUrl);
          const studioPath =
            entry.workspaceRelativePath ??
            (localPath && officePreviewKind({ name: localPath }) !== null ? localPath : null);
          const httpUrl = isHttpDocumentUrl(entry.documentUrl) ? entry.documentUrl : null;
          const copyValue = localPath ?? entry.documentUrl ?? entry.workspaceRelativePath;
          const subtitleParts = [
            gt("Connected in {app}", { app: deliverableHostLabel(entry.hostApp, gt) }),
            entry.workspaceRelativePath ? gt("In workspace") : null,
          ].filter(Boolean);

          return (
            <div key={entry.key}>
              {index > 0 ? <MenuSeparator /> : null}
              <MenuGroup>
                <MenuGroupLabel>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon className={cn("size-3.5 shrink-0", className)} aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {entry.documentTitle}
                    </span>
                    <span className="rounded-xs bg-muted px-1 py-0.5 text-3xs font-medium text-muted-foreground">
                      {officeHostBadgeLabel(entry.hostApp, entry.documentTitle)}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate font-normal text-3xs text-muted-foreground">
                    {subtitleParts.join(" · ")}
                  </span>
                </MenuGroupLabel>

                {studioPath && props.onOpenFile ? (
                  <MenuItem onClick={() => props.onOpenFile?.(studioPath)}>
                    <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <T>Open in document studio</T>
                  </MenuItem>
                ) : null}

                {localPath && canRevealLocal ? (
                  <MenuItem onClick={() => handleOpenInApp(localPath)}>
                    <ExternalLinkIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    {openInHostAppLabel(entry.hostApp, gt)}
                  </MenuItem>
                ) : null}

                {localPath && canRevealLocal ? (
                  <MenuItem onClick={() => handleRevealLocal(localPath)}>
                    <FolderOpenIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    {revealLabel}
                  </MenuItem>
                ) : null}

                {httpUrl ? (
                  <MenuItem
                    onClick={() => {
                      window.open(httpUrl, "_blank", "noopener,noreferrer");
                    }}
                  >
                    <ExternalLinkIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <T>Open link</T>
                  </MenuItem>
                ) : null}

                {copyValue ? (
                  <MenuItem onClick={() => handleCopyLocation(copyValue, httpUrl !== null)}>
                    <CopyIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    {httpUrl ? <T>Copy link</T> : <T>Copy path</T>}
                  </MenuItem>
                ) : null}

                {props.onOpenChanges ? (
                  <MenuItem onClick={() => props.onOpenChanges?.()}>
                    <FileDiffIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <T>View changes</T>
                  </MenuItem>
                ) : null}
              </MenuGroup>
            </div>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}
