import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  StorageCleanAction,
  StorageUsageCategory,
  StorageUsageCategoryId,
  StorageUsageItem,
  StorageUsageSnapshot,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, ChevronRightIcon, HardDriveIcon, Trash2Icon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { m, type MessageResolver } from "../../i18n/messages";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { MiddleTruncate } from "../ui/middle-truncate";
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import {
  buildStorageUsageBarSegments,
  requiresCleanConfirmation,
  selectNewestStorageSnapshot,
  sortStorageUsageCategories,
  STORAGE_CATEGORY_COLOR_CLASS,
} from "./StorageUsageSection.logic";

function categoryTitle(id: StorageUsageCategoryId, resolve: MessageResolver = m): string {
  switch (id) {
    case "obsolete-tools":
      return resolve(msg("Old tool versions"));
    case "worktrees":
      return resolve(msg("Worktrees"));
    case "tools-and-runtimes":
      return resolve(msg("Tools and runtimes"));
    case "chat-data":
      return resolve(msg("Chat data"));
    case "caches":
      return resolve(msg("Caches"));
    case "artifacts-and-logs":
      return resolve(msg("Browser artifacts and logs"));
    case "other":
      return resolve(msg("Other app data"));
  }
}

function categoryDescription(category: StorageUsageCategory, resolve: MessageResolver = m): string {
  switch (category.id) {
    case "obsolete-tools":
      return resolve(msg("Previous versions of managed agents and CLI runtimes safe to remove."));
    case "worktrees":
      return resolve(msg("Managed Git worktrees across projects."));
    case "tools-and-runtimes":
      return resolve(
        msg("Active managed agent binaries, browser shell, Office and speech runtimes."),
      );
    case "chat-data":
      return category.reclaimableBytes > 0 && category.cleanAction === null
        ? resolve(
            msg(
              "Conversation history, attachments, and thread files ({size} reclaimable via database compaction).",
              { size: formatBytes(category.reclaimableBytes) },
            ),
          )
        : resolve(msg("Conversation history, uploaded attachments, and no-project thread files."));
    case "caches":
      return resolve(msg("Rebuildable caches (registry indexes and receipts are preserved)."));
    case "artifacts-and-logs":
      return resolve(msg("Saved browser captures, archived logs, and active log files."));
    case "other":
      return resolve(msg("Settings, credentials, themes, and local metadata."));
  }
}

function categoryActionLabel(action: StorageCleanAction, resolve: MessageResolver = m): string {
  switch (action.kind) {
    case "prune-obsolete-tools":
      return resolve(msg("Clean up"));
    case "clear-caches":
      return resolve(msg("Clear caches"));
    case "clear-rotated-logs":
      return resolve(msg("Clear archived logs"));
    case "clear-browser-artifacts":
    case "clear-computer-artifacts":
      return resolve(msg("Clear captures"));
    case "clear-stale-attachments":
      return resolve(msg("Clear expired"));
    case "remove-worktree":
      return resolve(msg("Delete"));
  }
}

function localizedItemLabel(item: StorageUsageItem, resolve: MessageResolver = m): string {
  switch (item.id) {
    case "database:main":
      return resolve(msg("Main database ({file})", { file: item.label }));
    case "database:legacy":
      return resolve(msg("Legacy pre-0.1.0 database"));
    case "artifacts:browser":
      return resolve(msg("Browser captures"));
    case "artifacts:computer":
      return resolve(msg("Computer Use captures"));
    case "logs:rotated":
      return resolve(msg("Archived logs"));
    case "logs:current":
      return resolve(msg("Current logs"));
    case "attachments:active":
      return item.fileCount !== null && item.fileCount > 0
        ? resolve(
            msg(
              "{count, plural, one {Uploaded attachments ({formatted} file)} other {Uploaded attachments ({formatted} files)}}",
              { count: item.fileCount, formatted: item.fileCount.toLocaleString() },
            ),
          )
        : resolve(msg("Uploaded attachments"));
    case "attachments:stale-pending":
      return resolve(msg("Expired pending uploads"));
    case "other:app-data":
      return resolve(msg("Settings, secrets, themes, and metadata"));
    case "runtime:office":
      return resolve(msg("Office Runtime"));
    case "runtime:cua-driver":
      return resolve(msg("Computer Use driver"));
    case "runtime:speech-models":
      return resolve(msg("Local speech models"));
    case "cache:worktree-checkouts":
      return resolve(msg("Worktree checkout cache"));
    case "cache:pull-requests":
      return resolve(msg("Pull request cache"));
    case "cache:native-app-icons":
      return resolve(msg("Application icons cache"));
    case "cache:mcp-registry":
      return resolve(msg("MCP registry cache"));
    case "cache:acp-registry":
      return resolve(msg("ACP registry cache"));
    case "cache:acp-registry-metadata":
      return resolve(msg("ACP registry index and receipts"));
    case "cache:pi-status-probe":
      return resolve(msg("Pi status probe cache"));
    default:
      return item.label;
  }
}

function localizedItemDetail(item: StorageUsageItem, resolve: MessageResolver = m): string | null {
  switch (item.id) {
    case "logs:rotated":
      return resolve(msg("Older log files no longer being written to"));
    case "logs:current":
      return resolve(msg("Active server, provider, and terminal logs"));
    case "attachments:stale-pending":
      return resolve(msg("Incomplete uploads older than retention window"));
    case "database:legacy":
      return resolve(msg("Legacy rollback database · remove via anywork doctor"));
    default:
      return item.detail;
  }
}

function localizedProtectedReason(reason: string, resolve: MessageResolver = m): string {
  switch (reason) {
    case "Active session":
      return resolve(msg("Active session"));
    case "Installation in progress":
      return resolve(msg("Installation in progress"));
    case "Open terminal":
      return resolve(msg("Open terminal"));
    case "Thread files":
      return resolve(msg("Thread files"));
    case "Archived thread":
      return resolve(msg("Archived thread"));
    case "Orphaned thread folder":
      return resolve(msg("Orphaned thread folder"));
    case "Scratch folder":
      return resolve(msg("Scratch folder"));
    case "Not a linked Git worktree":
      return resolve(msg("Not a linked Git worktree"));
    case "Active log files":
      return resolve(msg("Active log files"));
    case "Rollback backup":
      return resolve(msg("Rollback backup"));
    case "Required by installed ACP agents":
      return resolve(msg("Required by installed agents"));
    case "Application data":
      return resolve(msg("App data"));
    default:
      return reason;
  }
}

function ScannedAtLabel({ scannedAt }: { readonly scannedAt: string | null }) {
  const gt = useGT();
  const relative = useRelativeTimeState(scannedAt);
  if (relative.status !== "relative") return null;
  return <span>{gt("Updated {when}", { when: relative.label })}</span>;
}

interface PendingConfirmation {
  readonly label: string;
  readonly bytes: number;
  readonly action: StorageCleanAction;
}

function CategoryRow({
  environmentId,
  category,
  canClean,
  busyKey,
  onTriggerClean,
}: {
  readonly environmentId: EnvironmentId;
  readonly category: StorageUsageCategory;
  readonly canClean: boolean;
  readonly busyKey: string | null;
  readonly onTriggerClean: (input: {
    readonly key: string;
    readonly label: string;
    readonly bytes: number;
    readonly action: StorageCleanAction;
  }) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(category.id === "obsolete-tools");
  const title = categoryTitle(category.id, messages);
  const description = categoryDescription(category, messages);
  const categoryKey = `category:${category.id}`;
  const isCategoryBusy = busyKey === categoryKey;
  const anyBusy = busyKey !== null;
  const expandable = category.items.length > 0 || category.omittedCount > 0;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-4">
        <CollapsibleTrigger
          disabled={!expandable}
          className={cn(
            "flex min-w-0 flex-1 basis-52 items-start gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            expandable ? "cursor-pointer" : "cursor-default",
          )}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90",
              !expandable && "opacity-0",
            )}
          />
          <span
            aria-hidden
            className={cn(
              "mt-1.5 size-2 shrink-0 rounded-full",
              STORAGE_CATEGORY_COLOR_CLASS[category.id],
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-medium text-foreground">{title}</span>
              {category.reclaimableBytes > 0 && category.id !== "obsolete-tools" ? (
                <span className="text-2xs font-medium text-warning-foreground">
                  {gt("{size} reclaimable", { size: formatBytes(category.reclaimableBytes) })}
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
          </span>
        </CollapsibleTrigger>

        <div className="ms-auto flex shrink-0 items-center gap-2.5 pl-6 sm:pl-0">
          <span className="font-mono text-sm font-medium tabular-nums text-foreground">
            {formatBytes(category.bytes)}
          </span>
          {category.cleanAction ? (
            <Button
              variant="outline"
              size="xs"
              disabled={!canClean || anyBusy}
              onClick={() =>
                onTriggerClean({
                  key: categoryKey,
                  label: title,
                  bytes: category.reclaimableBytes || category.bytes,
                  action: category.cleanAction!,
                })
              }
            >
              {isCategoryBusy
                ? gt("Cleaning…")
                : categoryActionLabel(category.cleanAction, messages)}
            </Button>
          ) : null}
        </div>
      </div>

      {expandable ? (
        <CollapsiblePanel>
          <div className="border-t border-border/50 bg-muted/20">
            {category.items.map((item) => {
              const itemKey = `item:${item.id}`;
              const isItemBusy = busyKey === itemKey;
              const itemLabel = localizedItemLabel(item, messages);
              const itemDetail = localizedItemDetail(item, messages);
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-border/40 px-4 py-2.5 first:border-t-0 sm:pl-12 sm:pr-4"
                >
                  <div className="min-w-0 flex-1 basis-48">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="min-w-0 truncate text-xs font-medium text-foreground">
                        {itemLabel}
                      </span>
                      {item.protectedReason ? (
                        <span className="rounded-sm bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                          {localizedProtectedReason(item.protectedReason, messages)}
                        </span>
                      ) : null}
                    </div>
                    {itemDetail ? (
                      <div className="mt-0.5 text-2xs text-muted-foreground">
                        <MiddleTruncate value={itemDetail} />
                      </div>
                    ) : null}
                  </div>
                  <div className="ms-auto flex shrink-0 items-center gap-2">
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {formatBytes(item.bytes)}
                    </span>
                    {item.cleanAction ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={!canClean || anyBusy}
                        aria-label={gt("Remove {label}", { label: itemLabel })}
                        onClick={() =>
                          onTriggerClean({
                            key: itemKey,
                            label: itemLabel,
                            bytes: item.bytes,
                            action: item.cleanAction!,
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                        <span>{isItemBusy ? gt("Removing…") : gt("Delete")}</span>
                      </Button>
                    ) : item.threadId !== undefined ? (
                      <Button
                        render={
                          <Link
                            to="/$environmentId/$threadId"
                            params={buildThreadRouteParams({
                              environmentId,
                              threadId: item.threadId,
                            })}
                          />
                        }
                        variant="ghost"
                        size="xs"
                        aria-label={gt("Open {label}", { label: itemLabel })}
                      >
                        <ArrowUpRightIcon className="size-3.5" />
                        <span>{gt("Open thread")}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {category.omittedCount > 0 ? (
              <div className="border-t border-border/40 px-4 py-2 text-2xs text-muted-foreground sm:pl-12">
                {gt(
                  "{count, plural, one {{formatted} more item ({size})} other {{formatted} more items ({size})}}",
                  {
                    count: category.omittedCount,
                    formatted: category.omittedCount.toLocaleString(),
                    size: formatBytes(category.omittedBytes),
                  },
                )}
              </div>
            ) : null}
            {category.id === "tools-and-runtimes" ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-border/40 px-4 py-2 sm:pl-12">
                <Button render={<Link to="/settings/providers" />} variant="ghost" size="xs">
                  <T>Providers</T>
                </Button>
                <Button render={<Link to="/settings/voice" />} variant="ghost" size="xs">
                  <T>Voice models</T>
                </Button>
                <Button render={<Link to="/settings/office" />} variant="ghost" size="xs">
                  <T>Office runtime</T>
                </Button>
              </div>
            ) : null}
          </div>
        </CollapsiblePanel>
      ) : null}
    </Collapsible>
  );
}

function StorageUsageEnvironmentView({
  environmentId,
  environmentSelector,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentSelector: React.ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.storageUsage({ environmentId, input: {} }),
    messages,
  );
  const canClean = useAtomValue(serverEnvironment.cleanStorage.permissionAtom(environmentId));
  const refreshCommand = useAtomCommand(serverEnvironment.refreshStorageUsage);
  const cleanCommand = useAtomCommand(serverEnvironment.cleanStorage);

  const [snapshotOverride, setSnapshotOverride] = useState<{
    readonly environmentId: EnvironmentId;
    readonly snapshot: StorageUsageSnapshot;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);

  const snapshot = selectNewestStorageSnapshot(environmentId, query.data, snapshotOverride);
  const isInitialLoading = snapshot === null && (query.isPending || refreshing);

  const handleRefresh = async () => {
    if (refreshing || busyKey !== null) return;
    setRefreshing(true);
    const result = await refreshCommand({ environmentId, input: { refresh: true } });
    setRefreshing(false);
    if (result._tag === "Success") {
      setSnapshotOverride({ environmentId, snapshot: result.value });
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not refresh storage usage"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt("The storage scan failed."),
      });
    }
  };

  const executeClean = async (key: string, label: string, action: StorageCleanAction) => {
    if (busyKey !== null) return;
    setBusyKey(key);
    const result = await cleanCommand({ environmentId, input: { action } });
    setBusyKey(null);
    if (result._tag === "Success") {
      setSnapshotOverride({ environmentId, snapshot: result.value.snapshot });
      const { bytesFreed, removedCount, skipped } = result.value;
      if (skipped.length > 0 && removedCount === 0) {
        toastManager.add({
          type: "warning",
          title: gt("Could not remove {label}", { label }),
          description: skipped[0]!.reason,
        });
      } else if (skipped.length > 0) {
        toastManager.add({
          type: "warning",
          title: gt("Freed {size}, some items kept", { size: formatBytes(bytesFreed) }),
          description: skipped[0]!.reason,
        });
      } else if (removedCount > 0) {
        toastManager.add({
          type: "success",
          title: gt("Freed {size}", { size: formatBytes(bytesFreed) }),
          description: gt("Cleaned {label}.", { label }),
        });
      } else {
        toastManager.add({
          type: "info",
          title: gt("Nothing to clean"),
          description: gt("{label} is already clean.", { label }),
        });
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Storage cleanup failed"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt("Could not remove the selected files."),
      });
    }
  };

  const handleTriggerClean = (input: {
    readonly key: string;
    readonly label: string;
    readonly bytes: number;
    readonly action: StorageCleanAction;
  }) => {
    if (requiresCleanConfirmation(input.action)) {
      setPendingConfirm({ label: input.label, bytes: input.bytes, action: input.action });
      return;
    }
    void executeClean(input.key, input.label, input.action);
  };

  const segments = snapshot
    ? buildStorageUsageBarSegments(snapshot.categories, snapshot.totalBytes)
    : [];
  const visibleCategories = snapshot
    ? sortStorageUsageCategories(snapshot.categories).filter(
        (category) => category.bytes > 0 || category.itemCount > 0,
      )
    : [];

  return (
    <>
      <SettingsSection
        id="storage-usage"
        title={gt("Disk usage")}
        variant="plain"
        headerAction={environmentSelector}
      >
        <SettingsGroup divided={false}>
          <div className="space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                {isInitialLoading ? (
                  <>
                    <Skeleton className="h-7 w-28" />
                    <Skeleton className="h-4 w-56" />
                  </>
                ) : snapshot ? (
                  <>
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
                        {formatBytes(snapshot.totalBytes)}
                      </span>
                      {snapshot.reclaimableBytes > 0 ? (
                        <span className="rounded-md bg-warning/12 px-1.5 py-0.5 text-xs font-medium text-warning-foreground">
                          {gt("{size} reclaimable", {
                            size: formatBytes(snapshot.reclaimableBytes),
                          })}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      {snapshot.volumeAvailableBytes !== null &&
                      snapshot.volumeTotalBytes !== null ? (
                        <span>
                          {gt("{available} available of {total}", {
                            available: formatBytes(snapshot.volumeAvailableBytes),
                            total: formatBytes(snapshot.volumeTotalBytes),
                          })}
                        </span>
                      ) : (
                        <span>
                          <T>Space used by AnyWork on this machine</T>
                        </span>
                      )}
                      <span>·</span>
                      <ScannedAtLabel scannedAt={snapshot.scannedAt} />
                    </div>
                  </>
                ) : (
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">
                      <T>Could not measure storage usage</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {query.error ?? gt("Try refreshing to inspect this environment again.")}
                    </p>
                  </div>
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                disabled={refreshing || query.isPending || busyKey !== null}
                onClick={() => void handleRefresh()}
              >
                <RefreshIcon refreshing={refreshing || query.isPending} size="sm" />
                <span>{refreshing || query.isPending ? gt("Scanning…") : gt("Refresh")}</span>
              </Button>
            </div>

            {isInitialLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-2.5 w-full" />
                <div className="flex flex-wrap gap-3">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-3.5 w-20" />
                </div>
              </div>
            ) : snapshot ? (
              <div className="space-y-3">
                <div
                  role="img"
                  aria-label={gt("AnyWork storage usage breakdown")}
                  className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
                >
                  {segments.map((segment) => {
                    const title = categoryTitle(segment.id, messages);
                    return (
                      <Tooltip key={segment.id}>
                        <TooltipTrigger
                          render={
                            <div
                              style={{ width: `${segment.widthPercent}%` }}
                              className={cn(
                                "h-full transition-[width] duration-200",
                                segment.colorClass,
                              )}
                            />
                          }
                        />
                        <TooltipPopup side="top">
                          {gt("{category}: {size} ({percent}%)", {
                            category: title,
                            size: formatBytes(segment.bytes),
                            percent:
                              segment.exactPercent < 1
                                ? "<1"
                                : String(Math.round(segment.exactPercent)),
                          })}
                        </TooltipPopup>
                      </Tooltip>
                    );
                  })}
                </div>

                {segments.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                    {segments.map((segment) => (
                      <span key={segment.id} className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden
                          className={cn("size-2 shrink-0 rounded-full", segment.colorClass)}
                        />
                        <span>{categoryTitle(segment.id, messages)}</span>
                        <span className="font-mono tabular-nums text-foreground/80">
                          {formatBytes(segment.bytes)}
                        </span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <T>No significant disk usage detected in this AnyWork home.</T>
                  </p>
                )}

                {snapshot.partial ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Some large directories reached the scan limit, so totals are a lower-bound
                      estimate.
                    </T>
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </SettingsGroup>
      </SettingsSection>

      {snapshot && visibleCategories.length > 0 ? (
        <SettingsSection id="storage-obsolete-tools" title={gt("Breakdown")} variant="plain">
          <SettingsGroup>
            {visibleCategories.map((category) => (
              <CategoryRow
                key={category.id}
                environmentId={environmentId}
                category={category}
                canClean={canClean}
                busyKey={busyKey}
                onTriggerClean={handleTriggerClean}
              />
            ))}
          </SettingsGroup>
        </SettingsSection>
      ) : null}

      <AlertDialog
        open={pendingConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setPendingConfirm(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingConfirm?.action.kind === "remove-worktree"
                ? gt("Delete worktree?")
                : gt("Clear browser captures?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingConfirm?.action.kind === "remove-worktree"
                ? gt(
                    "Remove {label} ({size}) from disk. AnyWork refuses if uncommitted changes, open terminals, or active sessions are detected. The thread keeps its branch and can recreate the checkout later.",
                    {
                      label: pendingConfirm.label,
                      size: formatBytes(pendingConfirm.bytes),
                    },
                  )
                : gt(
                    "Delete all saved browser captures ({size}). Older capture links in threads will no longer open.",
                    {
                      size: formatBytes(pendingConfirm?.bytes ?? 0),
                    },
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (!pendingConfirm) return;
                const current = pendingConfirm;
                setPendingConfirm(null);
                void executeClean(`confirm:${current.label}`, current.label, current.action);
              }}
            >
              {pendingConfirm?.action.kind === "remove-worktree" ? (
                <T>Delete worktree</T>
              ) : (
                <T>Clear captures</T>
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

export function StorageUsageSection() {
  const gt = useGT();
  const { scope, connectedEnvironments } = useSettingsScope();
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);

  if (scope.kind === "project" || scope.kind === "checkout") return null;

  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.storageUsage === true,
  );
  if (connectedEnvironments.length === 0) return null;
  if (supported.length === 0) {
    return (
      <SettingsSection id="storage-usage" title={gt("Disk usage")}>
        <SettingsRow
          title={gt("Storage breakdown unavailable")}
          description={gt(
            "Update the connected server to inspect disk usage and clean old tool versions.",
          )}
          control={<HardDriveIcon className="size-4 text-muted-foreground" />}
        />
      </SettingsSection>
    );
  }

  const activeEnvironment =
    supported.find((entry) => entry.environmentId === selectedEnvironmentId) ?? supported[0]!;

  const selector =
    supported.length > 1 ? (
      <Select
        value={activeEnvironment.environmentId}
        onValueChange={(value) => {
          if (value) setSelectedEnvironmentId(value as EnvironmentId);
        }}
      >
        <SelectTrigger size="sm" className="w-auto min-w-36" aria-label={gt("Environment")}>
          <SelectValue>
            {settingsScopeEnvironmentLabel(activeEnvironment, connectedEnvironments)}
          </SelectValue>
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
    <StorageUsageEnvironmentView
      key={activeEnvironment.environmentId}
      environmentId={activeEnvironment.environmentId}
      environmentSelector={selector}
    />
  );
}
