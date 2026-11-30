import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import {
  formatOfficeOperationStep,
  formatOfficeTargetLabel,
} from "@t3tools/client-runtime/work-log/office-step-format";
import {
  AuthOrchestrationOperateScope,
  ThreadId,
  TurnItemId,
  type EnvironmentId,
  type OrchestrationV2ThreadContentChangeEntry,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import { classifyDeliverableCategory } from "@t3tools/shared/deliverables";
import { officePreviewKind } from "@t3tools/shared/filePreview";
import {
  extractAllOfficeOperationSteps,
  isGenericOfficeDocumentTitle,
  isHttpDocumentUrl,
  joinWorkspaceLocalPath,
  matchWorkspaceEntryForOfficeDocument,
  officeOperationFromToolName,
  officeWorkspaceLookupQuery,
  type OfficeToolChangeItemInput,
  type RunOfficeDocumentOperation,
} from "@t3tools/shared/officeToolSummary";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderClosedIcon,
  FolderIcon,
  FolderOpenIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useRemoteOpenState } from "~/remoteOpen";
import { useRightPanelStore } from "~/rightPanelStore";
import { useTimelineVisibleTurnItems } from "~/state/entities";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { officeEnvironment } from "~/state/office";
import { orchestrationEnvironment } from "~/state/orchestration";
import { projectEnvironment } from "~/state/projects";
import { useTurnItemDetail } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { revisionedQuery } from "~/state/revisionedQuery";
import { useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import type { TurnDiffSummary } from "~/types";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  copyDeliverableLocation,
  deliverableCategoryIcon,
  deliverableHostIcon,
  deliverableHostLabel,
  openInHostAppLabel,
  revealInFolderLabel,
} from "./deliverablePresentation";
import {
  buildUnifiedContentChanges,
  partitionContentChanges,
  type ExternalContentChangeGroup,
  type UnifiedContentChangeItem,
} from "./ThreadContentChangesSection.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
} from "./threadDetailsPanelStyles";

const INITIAL_EXTERNAL_GROUP_VISIBLE = 30;
const EMPTY_THREAD_CONTENT_CHANGES: ReadonlyArray<OrchestrationV2ThreadContentChangeEntry> = [];

function itemIcon(item: UnifiedContentChangeItem) {
  if (item.kind === "office") {
    return deliverableHostIcon(item.hostApp);
  }
  const path = item.workspaceRelativePath ?? item.localPath ?? item.title;
  const category = classifyDeliverableCategory(path);
  return category
    ? deliverableCategoryIcon(category)
    : { Icon: FileTextIcon, className: "text-muted-foreground" };
}

function operationFallbackLabel(
  operation: RunOfficeDocumentOperation["operation"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (operation) {
    case "word_edit":
      return gt("Edited Word document");
    case "word_review":
      return gt("Reviewed Word document");
    case "word_execute_script":
      return gt("Ran Word automation");
    case "excel_edit":
      return gt("Edited Excel workbook");
    case "excel_review":
      return gt("Reviewed Excel workbook");
    case "excel_execute_script":
      return gt("Ran Excel automation");
    case "ppt_edit":
      return gt("Edited PowerPoint deck");
    case "ppt_execute_script":
      return gt("Ran PowerPoint automation");
    default:
      return gt("Updated Office document");
  }
}

function SidebarOfficeOperationSteps(props: {
  readonly environmentId: EnvironmentId;
  readonly op: RunOfficeDocumentOperation;
}) {
  const { environmentId, op } = props;
  const gt = useGT();
  const m = useMessages();
  const [showAllSteps, setShowAllSteps] = useState(false);

  const canFetchFull = Boolean(op.sourceThreadId && op.sourceItemId);
  const detail = useTurnItemDetail(
    showAllSteps && op.sourceThreadId && op.sourceItemId
      ? {
          environmentId,
          threadId: ThreadId.make(op.sourceThreadId),
          itemId: TurnItemId.make(op.sourceItemId),
          revision: op.revision ?? "0",
        }
      : null,
  );
  const fetchedItem = detail.data?.item;
  const extracted =
    showAllSteps && fetchedItem?.type === "dynamic_tool"
      ? extractAllOfficeOperationSteps({
          toolName: fetchedItem.toolName ?? op.toolName,
          input: fetchedItem.input,
          output: fetchedItem.output,
        })
      : null;

  const baseSteps = op.steps ?? [];
  const steps =
    showAllSteps && extracted && extracted.steps.length > 0 ? extracted.steps : baseSteps;
  const totalSteps = Math.max(op.totalSteps ?? baseSteps.length, steps.length);
  const hiddenSteps = Math.max(0, totalSteps - steps.length);
  const canCollapse = showAllSteps && steps.length > baseSteps.length;

  if (steps.length > 0) {
    const seenStepKeys = new Map<string, number>();
    return (
      <ul className="space-y-1 text-2xs text-foreground/85">
        {steps.map((step) => {
          const baseKey = `${op.id}:${step.op}:${step.targetLabel ?? ""}:${step.summary}`;
          const occurrence = (seenStepKeys.get(baseKey) ?? 0) + 1;
          seenStepKeys.set(baseKey, occurrence);
          const stepTarget = step.targetLabel ? formatOfficeTargetLabel(step.targetLabel, m) : null;
          return (
            <li key={`${baseKey}#${occurrence}`} className="flex items-start gap-1.5 leading-snug">
              <span className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden>
                {step.applied === false ? (
                  <XIcon className="size-3 text-destructive" />
                ) : (
                  <CheckIcon className="size-3" />
                )}
              </span>
              <span className="min-w-0 flex-1 break-words">
                {formatOfficeOperationStep(step, m)}
              </span>
              {stepTarget ? (
                <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                  {stepTarget}
                </span>
              ) : null}
            </li>
          );
        })}
        {showAllSteps && detail.isPending ? (
          <li className="ps-4.5 text-3xs italic text-muted-foreground">
            <T>Loading operations…</T>
          </li>
        ) : hiddenSteps > 0 ? (
          <li className="ps-3.5">
            {canFetchFull ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                onClick={() => setShowAllSteps(true)}
              >
                {gt("Show all {count} operations", { count: totalSteps })}
              </Button>
            ) : (
              <span className="ps-1 text-3xs text-muted-foreground">
                {gt("+{count} more operations", { count: hiddenSteps })}
              </span>
            )}
          </li>
        ) : canCollapse ? (
          <li className="ps-3.5">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => setShowAllSteps(false)}
            >
              <T>Show fewer</T>
            </Button>
          </li>
        ) : null}
      </ul>
    );
  }

  const targetLabel = op.targetLabel ? formatOfficeTargetLabel(op.targetLabel, m) : null;
  return (
    <div className="flex items-center justify-between gap-2 text-2xs text-foreground/85">
      <span className="min-w-0 truncate">
        {[operationFallbackLabel(op.operation, gt), targetLabel].filter(Boolean).join(" · ")}
      </span>
      {op.detail ? (
        <span className="shrink-0 text-3xs text-muted-foreground">{op.detail}</span>
      ) : null}
    </div>
  );
}

function ContentChangeItemRow(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly canReadFiles: boolean;
  readonly item: UnifiedContentChangeItem;
  readonly displayTitleOverride?: string | undefined;
  readonly expanded: boolean;
  readonly canOperateLocal: boolean;
  readonly onToggleExpand: () => void;
  readonly onOpenWorkspaceFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenInApp: (localPath: string) => void;
  readonly onRevealLocal: (localPath: string) => void;
  readonly onCopyLocation: (value: string, isUrl: boolean) => void;
}) {
  const { item } = props;
  const gt = useGT();
  const messages = useMessages();
  const { Icon, className: iconClassName } = itemIcon(item);

  const lookupQuery =
    item.kind === "office" &&
    item.workspaceRelativePath === null &&
    item.localPath === null &&
    props.cwd &&
    props.canReadFiles
      ? officeWorkspaceLookupQuery({ title: item.title, hostApp: item.hostApp })
      : null;
  const workspaceLookup = useEnvironmentQuery(
    lookupQuery && props.cwd
      ? projectEnvironment.searchEntries({
          environmentId: props.environmentId,
          input: {
            cwd: props.cwd,
            query: lookupQuery,
            limit: 20,
            kind: "file",
          },
        })
      : null,
    messages,
  );
  const matchedWorkspacePath =
    item.kind === "office" && item.workspaceRelativePath === null && workspaceLookup.data
      ? matchWorkspaceEntryForOfficeDocument(workspaceLookup.data.entries, {
          title: item.title,
          hostApp: item.hostApp,
          truncated: workspaceLookup.data.truncated,
        })
      : null;

  const workspaceRelativePath = item.workspaceRelativePath ?? matchedWorkspacePath;
  const localPath =
    item.localPath ??
    (workspaceRelativePath && props.cwd
      ? joinWorkspaceLocalPath(props.cwd, workspaceRelativePath)
      : null);
  const studioPath =
    workspaceRelativePath ??
    (localPath &&
    ((item.kind === "workspace" && props.canReadFiles) ||
      officePreviewKind({ name: localPath }) !== null)
      ? localPath
      : null);
  const displayTitle =
    props.displayTitleOverride ??
    (item.kind === "office" && isGenericOfficeDocumentTitle(item.title) && workspaceRelativePath
      ? (workspaceRelativePath.split("/").at(-1) ?? item.title)
      : item.title);
  const httpUrl = isHttpDocumentUrl(item.documentUrl) ? item.documentUrl : null;
  const copyValue = localPath ?? item.documentUrl ?? workspaceRelativePath;
  const canOpenStudio = Boolean(studioPath && props.onOpenWorkspaceFile);
  const canOpenLocal = Boolean(localPath && props.canOperateLocal);
  const revealLabel = revealInFolderLabel(gt);
  const openInAppLabel =
    item.kind === "office" ? openInHostAppLabel(item.hostApp, gt) : gt("Open in default app");

  const handlePrimaryActivate = () => {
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
    if (item.kind === "office") {
      props.onToggleExpand();
    }
  };

  const primaryDisabled = !canOpenStudio && !canOpenLocal && !httpUrl && item.kind !== "office";
  const hasAnyMenuAction =
    canOpenStudio ||
    canOpenLocal ||
    httpUrl !== null ||
    copyValue !== null ||
    (item.kind === "office" && item.operations.length > 0);
  const warningCount = item.formulaErrorCount + item.layoutWarningCount;

  return (
    <li>
      <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
        <ThreadDetailsControl
          part="primary"
          panel
          disabled={primaryDisabled}
          onClick={handlePrimaryActivate}
          title={localPath ?? workspaceRelativePath ?? undefined}
          aria-label={
            canOpenStudio || canOpenLocal || httpUrl
              ? gt("Open {title}", { title: displayTitle })
              : displayTitle
          }
        >
          <span className="relative inline-flex shrink-0 items-center">
            <Icon className={cn("size-4 shrink-0", iconClassName)} aria-hidden />
            {item.isConnected ? (
              <span
                aria-hidden
                className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-success ring-1 ring-background"
              />
            ) : null}
          </span>
          <span className={cn("min-w-0 flex-1", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            <MiddleTruncate value={displayTitle} showTitle={false} variant="cap-aligned" />
          </span>
        </ThreadDetailsControl>

        <div className="flex shrink-0 items-center gap-0.5 pe-1">
          {item.kind === "office" && item.editCount > 0 ? (
            <ThreadDetailsControl
              part="meta"
              panel
              aria-expanded={props.expanded}
              aria-label={gt("Toggle edit history for {title}", { title: displayTitle })}
              onClick={props.onToggleExpand}
            >
              <span className="tabular-nums">
                {gt("{count, plural, one {{count} edit} other {{count} edits}}", {
                  count: item.editCount,
                })}
              </span>
              <ChevronRightIcon
                className={cn(
                  "size-3 shrink-0 transition-transform duration-150",
                  props.expanded && "rotate-90",
                )}
                aria-hidden
              />
            </ThreadDetailsControl>
          ) : item.kind === "office" && item.isConnected ? (
            <span className="px-1 text-3xs font-medium text-success">
              <T>Live</T>
            </span>
          ) : item.kind === "workspace" && (item.additions > 0 || item.deletions > 0) ? (
            <span className="flex shrink-0 items-center gap-1 px-1 text-2xs tabular-nums text-muted-foreground">
              {item.additions > 0 ? (
                <span className="text-success">{`+${item.additions}`}</span>
              ) : null}
              {item.deletions > 0 ? (
                <span className="text-destructive">{`-${item.deletions}`}</span>
              ) : null}
            </span>
          ) : null}

          {hasAnyMenuAction ? (
            <Menu>
              <MenuTrigger
                render={
                  <ThreadDetailsControl
                    part="icon"
                    panel
                    tone="muted"
                    aria-label={gt("More actions for {title}", { title: displayTitle })}
                  >
                    <MoreHorizontalIcon className="size-3.5" aria-hidden />
                  </ThreadDetailsControl>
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
                    {openInAppLabel}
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
                {item.kind === "office" && item.operations.length > 0 ? (
                  <>
                    {canOpenStudio || canOpenLocal || httpUrl ? <MenuSeparator /> : null}
                    <MenuItem onClick={props.onToggleExpand}>
                      <HistoryIcon
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      {props.expanded ? <T>Hide edit history</T> : <T>View edit history</T>}
                    </MenuItem>
                  </>
                ) : null}
                {copyValue ? (
                  <>
                    {canOpenStudio ||
                    canOpenLocal ||
                    httpUrl ||
                    (item.kind === "office" && item.operations.length > 0) ? (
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
      </div>

      {item.kind === "office" && props.expanded ? (
        <div className="mx-1.5 mt-0.5 mb-1.5 space-y-2 rounded-lg border border-border/60 bg-background/50 px-2.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-3xs text-muted-foreground">
              {[
                item.isConnected
                  ? gt("Connected in {app}", { app: deliverableHostLabel(item.hostApp, gt) })
                  : deliverableHostLabel(item.hostApp, gt),
                item.trackChangesApplied ? gt("Track Changes") : null,
                workspaceRelativePath ? gt("In workspace") : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {warningCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-3xs font-medium text-warning">
                <AlertTriangleIcon className="size-3" aria-hidden />
                {gt("{count, plural, one {{count} warning} other {{count} warnings}}", {
                  count: warningCount,
                })}
              </span>
            ) : null}
          </div>

          {item.operations.length > 0 ? (
            <div className="space-y-2 border-t border-border/50 pt-2">
              {item.operations.map((op) => (
                <SidebarOfficeOperationSteps
                  key={op.id}
                  environmentId={props.environmentId}
                  op={op}
                />
              ))}
            </div>
          ) : (
            <p className="text-3xs text-muted-foreground">
              <T>No edits recorded in this thread yet.</T>
            </p>
          )}
        </div>
      ) : null}
    </li>
  );
}

function ExternalDirectoryGroupRow(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly canReadFiles: boolean;
  readonly canOperateLocal: boolean;
  readonly group: ExternalContentChangeGroup;
  readonly defaultExpanded: boolean;
  readonly isItemExpanded: (key: string) => boolean;
  readonly onToggleItemExpanded: (key: string) => void;
  readonly onOpenWorkspaceFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenInApp: (localPath: string) => void;
  readonly onRevealLocal: (localPath: string) => void;
  readonly onCopyLocation: (value: string, isUrl: boolean) => void;
}) {
  const { group } = props;
  const gt = useGT();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const [showAll, setShowAll] = useState(false);

  const expanded = expandedOverride ?? props.defaultExpanded;
  const visibleEntries = showAll
    ? group.items
    : group.items.slice(0, INITIAL_EXTERNAL_GROUP_VISIBLE);
  const hasMore = group.items.length > INITIAL_EXTERNAL_GROUP_VISIBLE;

  return (
    <li data-external-content-group={group.directoryPath}>
      <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
        <ThreadDetailsControl
          part="primary"
          panel
          aria-expanded={expanded}
          title={group.directoryPath}
          onClick={() => setExpandedOverride(!expanded)}
        >
          <ChevronRightIcon
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150",
              expanded && "rotate-90",
            )}
            aria-hidden
          />
          {expanded ? (
            <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <FolderClosedIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className={cn("min-w-0 flex-1", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            <MiddleTruncate value={group.name} showTitle={false} variant="cap-aligned" />
          </span>
        </ThreadDetailsControl>

        <div className="flex shrink-0 items-center gap-0.5 pe-1">
          <span className="px-1 text-2xs tabular-nums text-muted-foreground">
            {group.items.length.toLocaleString()}
          </span>
          {props.canOperateLocal ? (
            <ThreadDetailsControl
              part="icon"
              panel
              tone="muted"
              title={group.directoryPath}
              aria-label={gt("Open folder")}
              onClick={() => props.onOpenInApp(group.directoryPath)}
            >
              <FolderOpenIcon className="size-3.5" aria-hidden />
            </ThreadDetailsControl>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <ul className="m-0 list-none p-0 ps-3.5">
          {visibleEntries.map((entry) => (
            <ContentChangeItemRow
              key={entry.item.key}
              environmentId={props.environmentId}
              cwd={props.cwd}
              canReadFiles={props.canReadFiles}
              item={entry.item}
              displayTitleOverride={entry.displayLabel}
              expanded={props.isItemExpanded(entry.item.key)}
              canOperateLocal={props.canOperateLocal}
              onToggleExpand={() => props.onToggleItemExpanded(entry.item.key)}
              onOpenWorkspaceFile={props.onOpenWorkspaceFile}
              onOpenInApp={props.onOpenInApp}
              onRevealLocal={props.onRevealLocal}
              onCopyLocation={props.onCopyLocation}
            />
          ))}
          {hasMore ? (
            <li className="px-2 py-1">
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                onClick={() => setShowAll((current) => !current)}
              >
                {showAll ? (
                  <T>Show fewer</T>
                ) : (
                  gt("Show all {count} files", {
                    count: group.items.length.toLocaleString(),
                  })
                )}
              </Button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

export function ThreadContentChangesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle?: string | null | undefined;
  readonly cwd: string | null;
  readonly workspaceMutationId: string | null;
  readonly turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  readonly officeDocuments: ReadonlyArray<ThreadOfficeDocument>;
  readonly threadContentChanges?:
    | ReadonlyArray<OrchestrationV2ThreadContentChangeEntry>
    | undefined;
  readonly threadContentChangesTruncated?: boolean | undefined;
  readonly onOpenWorkspaceFile?: ((relativePath: string) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const threadKey = scopedThreadKey(threadRef);

  const visibleTurnItems = useTimelineVisibleTurnItems(threadRef);
  const hostsQuery = useEnvironmentQuery(
    officeEnvironment.hosts({ environmentId: props.environmentId, input: {} }),
    messages,
  );
  const access = useFilesystemReadAccess(props.environmentId, messages);
  const shouldFetchLocally = props.threadContentChanges === undefined && access.canReadFiles;
  const fallbackContentChangesQuery = useEnvironmentQuery(
    shouldFetchLocally
      ? revisionedQuery(
          orchestrationEnvironment.threadContentChanges({
            environmentId: props.environmentId,
            input: { threadId: props.threadId },
          }),
          props.workspaceMutationId,
        )
      : null,
    messages,
  );

  const threadContentChanges =
    props.threadContentChanges ??
    fallbackContentChangesQuery.data?.files ??
    EMPTY_THREAD_CONTENT_CHANGES;
  const truncated =
    props.threadContentChangesTruncated ?? fallbackContentChangesQuery.data?.truncated ?? false;

  const openInEditorMutation = useAtomCommand(shellEnvironment.openInEditor, "open in editor");
  const remote = useRemoteOpenState(props.environmentId);
  const canOperateHost = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canOperateLocal = remote.mode === "local-exec" && canOperateHost;

  const focusedChange = useRightPanelStore(
    (state) => state.focusedChangeByThreadKey[threadKey] ?? null,
  );
  const [toggleState, setToggleState] = useState<
    Readonly<Record<string, { readonly revision: number; readonly expanded: boolean }>>
  >({});

  const officeToolItems: Array<OfficeToolChangeItemInput> = [];
  for (const projected of visibleTurnItems) {
    const item = projected.item;
    if (
      item.type !== "dynamic_tool" ||
      !item.toolName ||
      officeOperationFromToolName(item.toolName) === null
    ) {
      continue;
    }
    officeToolItems.push({
      id: item.id,
      runId: item.runId,
      toolName: item.toolName,
      origin: item.origin,
      officeRequestId: item.officeRequestId,
      sourceThreadId: projected.sourceThreadId,
      sourceItemId: projected.sourceItemId,
      ...(item.updatedAt ? { revision: turnItemDetailRevision(item) } : {}),
      input: item.input,
      output: item.output,
      status: item.status,
    });
  }

  const connectedHosts = (hostsQuery.data?.hosts ?? []).filter(
    (host) => host.boundThreadId === props.threadId,
  );

  const items = buildUnifiedContentChanges({
    cwd: props.cwd,
    threadTitle: props.threadTitle,
    officeToolItems,
    officeDocuments: props.officeDocuments,
    connectedHosts,
    turnDiffSummaries: props.turnDiffSummaries,
    threadContentChanges,
    hostLabels: {
      word: gt("Word"),
      excel: gt("Excel"),
      powerpoint: gt("PowerPoint"),
    },
  });

  if (items.length === 0) return null;

  const { primaryItems, externalGroups } = partitionContentChanges(items);
  const currentFocusRevision = focusedChange?.revision ?? -1;

  const isExpanded = (itemKey: string): boolean => {
    const entry = toggleState[itemKey];
    if (entry && entry.revision === currentFocusRevision) {
      return entry.expanded;
    }
    return focusedChange?.key === itemKey;
  };

  const toggleExpanded = (itemKey: string) => {
    const nextExpanded = !isExpanded(itemKey);
    setToggleState((current) => ({
      ...current,
      [itemKey]: { revision: currentFocusRevision, expanded: nextExpanded },
    }));
  };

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
    <ThreadDetailsSection
      headingId="thread-details-content-changes-heading"
      title={gt("Content changes")}
      actions={
        <span className="text-2xs tabular-nums text-muted-foreground">
          {truncated ? `${items.length.toLocaleString()}+` : items.length.toLocaleString()}
        </span>
      }
      separated
    >
      <ul
        data-thread-content-changes
        aria-label={gt("Content changes")}
        className="m-0 max-h-[min(22rem,45dvh)] list-none overflow-y-auto p-0"
      >
        {primaryItems.map((item) => (
          <ContentChangeItemRow
            key={item.key}
            environmentId={props.environmentId}
            cwd={props.cwd}
            canReadFiles={access.canReadFiles}
            item={item}
            expanded={isExpanded(item.key)}
            canOperateLocal={canOperateLocal}
            onToggleExpand={() => toggleExpanded(item.key)}
            onOpenWorkspaceFile={props.onOpenWorkspaceFile}
            onOpenInApp={handleOpenInApp}
            onRevealLocal={handleRevealLocal}
            onCopyLocation={handleCopyLocation}
          />
        ))}
        {externalGroups.map((group, groupIndex) => (
          <ExternalDirectoryGroupRow
            key={group.key}
            environmentId={props.environmentId}
            cwd={props.cwd}
            canReadFiles={access.canReadFiles}
            canOperateLocal={canOperateLocal}
            group={group}
            defaultExpanded={groupIndex === 0 || externalGroups.length <= 2}
            isItemExpanded={isExpanded}
            onToggleItemExpanded={toggleExpanded}
            onOpenWorkspaceFile={props.onOpenWorkspaceFile}
            onOpenInApp={handleOpenInApp}
            onRevealLocal={handleRevealLocal}
            onCopyLocation={handleCopyLocation}
          />
        ))}
      </ul>
      {truncated ? (
        <p className="px-2 pt-1 text-3xs text-muted-foreground">
          {gt("Showing first {count} files", { count: items.length.toLocaleString() })}
        </p>
      ) : null}
    </ThreadDetailsSection>
  );
}
