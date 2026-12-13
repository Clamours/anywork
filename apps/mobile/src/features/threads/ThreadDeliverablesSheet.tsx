import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  EnvironmentId,
  OrchestrationV2ThreadContentChangeEntry,
  ThreadId,
  ThreadOfficeDocument,
} from "@t3tools/contracts";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import {
  formatOfficeOperationStep,
  formatOfficeTargetLabel,
} from "@t3tools/client-runtime/work-log/office-step-format";
import {
  deliverableFileNameOf,
  deriveRunDeliverables,
  type PresentedDeliverableFile,
  type RunDeliverableItem,
} from "@t3tools/shared/deliverables";
import {
  isHttpDocumentUrl,
  normalizeLocalDocumentPath,
  resolveWorkspaceRelativePathFromLocalPath,
  type RunOfficeDocumentChange,
  type RunOfficeDocumentOperation,
} from "@t3tools/shared/officeToolSummary";

import { DeliverableFileBadge } from "../../components/DeliverableFileBadge";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import type { ThreadFeedEntry } from "../../lib/threadActivity";
import { fileRoutePathSegments } from "../files/filePath";

export interface ThreadChangedFileRow {
  readonly key: string;
  readonly path: string;
  readonly title: string;
  readonly scope: "workspace" | "external";
  readonly additions: number;
  readonly deletions: number;
}

export interface ThreadDeliverablesSummary {
  readonly deliverables: ReadonlyArray<RunDeliverableItem>;
  readonly changedFiles: ReadonlyArray<ThreadChangedFileRow>;
  readonly totalCount: number;
}

function parentDirectoryOf(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const normalized = filePath.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash <= 0) return null;
  return normalized.slice(0, slash);
}

function hostKindLabel(
  hostKind: RunDeliverableItem["hostKind"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (hostKind) {
    case "word":
      return gt("Word");
    case "excel":
      return gt("Excel");
    case "powerpoint":
      return gt("PowerPoint");
    case "pdf":
      return gt("PDF");
    case "office":
      return gt("Office");
    case "document":
    default:
      return gt("Document");
  }
}

export function deriveThreadDeliverablesSummary(input: {
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly threadContentChanges: ReadonlyArray<OrchestrationV2ThreadContentChangeEntry>;
  readonly officeDocuments?: ReadonlyArray<ThreadOfficeDocument> | undefined;
  readonly workspaceRoot?: string | null | undefined;
}): ThreadDeliverablesSummary {
  const presentedFiles: PresentedDeliverableFile[] = [];
  const officeByKey = new Map<string, RunOfficeDocumentChange>();

  // Walk feed newest-first for presented files so the latest metadata wins on duplicate paths,
  // while keeping office edits merged chronologically.
  for (let index = input.feed.length - 1; index >= 0; index -= 1) {
    const entry = input.feed[index]!;
    if (entry.type !== "message") continue;
    if (entry.message.presentedFiles) {
      for (const file of entry.message.presentedFiles) {
        presentedFiles.push(file);
      }
    }
  }

  for (const entry of input.feed) {
    if (entry.type !== "message" || !entry.message.officeChanges) continue;
    for (const change of entry.message.officeChanges) {
      const existing = officeByKey.get(change.key);
      if (!existing) {
        officeByKey.set(change.key, change);
      } else {
        officeByKey.set(change.key, {
          ...existing,
          documentTitle: change.documentTitle || existing.documentTitle,
          documentUrl: change.documentUrl ?? existing.documentUrl,
          workspaceRelativePath: change.workspaceRelativePath ?? existing.workspaceRelativePath,
          editCount: existing.editCount + change.editCount,
          trackChangesApplied: existing.trackChangesApplied || change.trackChangesApplied,
          formulaErrorCount: existing.formulaErrorCount + change.formulaErrorCount,
          layoutWarningCount: existing.layoutWarningCount + change.layoutWarningCount,
          operations: [...existing.operations, ...change.operations],
        });
      }
    }
  }

  if (input.officeDocuments) {
    for (const doc of input.officeDocuments) {
      const key = `${doc.hostApp}:${(doc.documentUrl ?? doc.documentTitle).toLowerCase()}`;
      const alreadyTracked = [...officeByKey.values()].some(
        (existing) =>
          existing.hostApp === doc.hostApp &&
          ((doc.documentUrl && existing.documentUrl === doc.documentUrl) ||
            existing.documentTitle.toLowerCase() === doc.documentTitle.toLowerCase()),
      );
      if (alreadyTracked) continue;
      officeByKey.set(key, {
        key,
        hostApp: doc.hostApp,
        documentTitle: doc.documentTitle,
        ...(doc.documentUrl ? { documentUrl: doc.documentUrl } : {}),
        editCount: 0,
        trackChangesApplied: false,
        formulaErrorCount: 0,
        layoutWarningCount: 0,
        operations: [],
      });
    }
  }

  const changeByPath = new Map<string, OrchestrationV2ThreadContentChangeEntry>();
  const rawFiles: Array<{ readonly path: string }> = [];
  for (const change of input.threadContentChanges) {
    if (change.source === "checkpoint") continue;
    const filePath =
      change.scope === "workspace"
        ? (change.workspaceRelativePath ?? change.localPath)
        : (change.localPath ?? change.workspaceRelativePath);
    if (!filePath) continue;
    if (!changeByPath.has(filePath)) {
      changeByPath.set(filePath, change);
      rawFiles.push({ path: filePath });
    }
  }

  const { deliverables, remainingFiles } = deriveRunDeliverables({
    officeChanges: [...officeByKey.values()],
    presentedFiles,
    files: rawFiles,
    workspaceRoot: input.workspaceRoot ?? undefined,
  });

  const changedFiles: ThreadChangedFileRow[] = remainingFiles.map((file) => {
    const record = changeByPath.get(file.path);
    return {
      key: `${record?.scope ?? "workspace"}:${file.path}`,
      path: file.path,
      title: deliverableFileNameOf(file.path),
      scope: record?.scope ?? "workspace",
      additions: record?.additions ?? 0,
      deletions: record?.deletions ?? 0,
    };
  });

  return {
    deliverables,
    changedFiles,
    totalCount: deliverables.length + changedFiles.length,
  };
}

function SheetOfficeSteps(props: {
  readonly operations: ReadonlyArray<RunOfficeDocumentOperation>;
}) {
  const messages = useMessages();
  const seenKeys = new Map<string, number>();

  return (
    <View className="mt-2 gap-1 border-t border-border-subtle pt-2 pl-2">
      {props.operations.flatMap((op) =>
        (op.steps ?? []).map((step) => {
          const baseKey = `${op.id}:${step.op}:${step.targetLabel ?? ""}:${step.summary}`;
          const count = (seenKeys.get(baseKey) ?? 0) + 1;
          seenKeys.set(baseKey, count);
          const target = step.targetLabel
            ? formatOfficeTargetLabel(step.targetLabel, messages)
            : null;
          return (
            <Text
              key={`${baseKey}#${count}`}
              className="font-t3-regular text-xs leading-4 text-foreground-secondary"
            >
              {`• ${formatOfficeOperationStep(step, messages)}${target ? ` (${target})` : ""}`}
            </Text>
          );
        }),
      )}
    </View>
  );
}

export function ThreadDeliverablesSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly summary: ThreadDeliverablesSummary;
  readonly onOpenFilesInspector?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [expandedKeys, setExpandedKeys] = useState<Readonly<Record<string, boolean>>>({});

  const openPath = (targetPath: string) => {
    void Haptics.selectionAsync();
    props.onClose();
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(targetPath),
    });
  };

  const openHttpUrl = (url: string) => {
    void Haptics.selectionAsync();
    props.onClose();
    void tryOpenExternalUrl(url, "file-preview");
  };

  const { deliverables, changedFiles } = props.summary;

  return (
    <Sheet title={gt("Deliverables")} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(insets.bottom, 20) + 16,
          gap: 18,
          flexGrow: 1,
        }}
        className="flex-1 bg-sheet"
      >
        {deliverables.length === 0 && changedFiles.length === 0 ? (
          <View className="flex-1 justify-center py-8">
            <EmptyState
              title={gt("No deliverables yet")}
              detail={gt(
                "Documents, decks, spreadsheets, and changed files from this chat will appear here.",
              )}
              actionLabel={props.onOpenFilesInspector ? gt("Browse workspace files") : undefined}
              onAction={
                props.onOpenFilesInspector
                  ? () => {
                      props.onClose();
                      props.onOpenFilesInspector?.();
                    }
                  : undefined
              }
            />
          </View>
        ) : null}

        {deliverables.length > 0 ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between px-1">
              <Text className="font-t3-medium text-xs uppercase tracking-wider text-foreground-muted">
                <T>Deliverables</T>
              </Text>
              <Text className="font-t3-medium text-xs tabular-nums text-foreground-muted">
                {deliverables.length}
              </Text>
            </View>

            <View className="overflow-hidden rounded-2xl border border-border bg-card">
              {deliverables.map((item, index) => {
                const localPath = normalizeLocalDocumentPath(item.documentUrl);
                const workspaceRelPath =
                  item.workspaceRelativePath ??
                  resolveWorkspaceRelativePathFromLocalPath(
                    localPath,
                    props.workspaceRoot ?? undefined,
                  );
                const openablePath = workspaceRelPath ?? localPath ?? null;
                const httpUrl =
                  openablePath === null && item.documentUrl && isHttpDocumentUrl(item.documentUrl)
                    ? item.documentUrl
                    : null;
                const canOpen = openablePath !== null || httpUrl !== null;
                const copyTarget = openablePath ?? httpUrl;
                const operations = item.officeChange?.operations ?? [];
                const hasSteps = operations.some((op) => (op.steps?.length ?? 0) > 0);
                const expanded = expandedKeys[item.key] === true;
                const sizeLabel =
                  item.sizeBytes && item.sizeBytes > 0
                    ? formatAttachmentSize(item.sizeBytes, messages)
                    : null;
                const subtitle =
                  item.source === "office" && (item.editCount ?? 0) > 0
                    ? [
                        hostKindLabel(item.hostKind, gt),
                        item.trackChangesApplied ? gt("Track Changes") : null,
                        gt("{count, plural, one {{count} edit} other {{count} edits}}", {
                          count: item.editCount ?? 1,
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : [
                        hostKindLabel(item.hostKind, gt),
                        item.description?.trim() || parentDirectoryOf(openablePath),
                        sizeLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ");

                const toggleExpanded = () =>
                  setExpandedKeys((current) => ({
                    ...current,
                    [item.key]: !current[item.key],
                  }));

                const menuActions = [
                  ...(canOpen ? [{ id: "open", title: gt("Open"), image: "arrow.up.right" }] : []),
                  ...(copyTarget
                    ? [
                        {
                          id: "copy-path",
                          title: httpUrl ? gt("Copy link") : gt("Copy path"),
                          image: "doc.on.doc",
                        },
                      ]
                    : []),
                  ...(hasSteps
                    ? [
                        {
                          id: "toggle-history",
                          title: expanded ? gt("Hide edit history") : gt("View edit history"),
                          image: "clock.arrow.circlepath",
                        },
                      ]
                    : []),
                ];

                return (
                  <View
                    key={item.key}
                    className={
                      index > 0 ? "border-t border-border-subtle px-3.5 py-3" : "px-3.5 py-3"
                    }
                  >
                    <View className="flex-row items-center gap-2.5">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          canOpen
                            ? gt("Open {title}", { title: item.title })
                            : `${item.title} · ${subtitle}`
                        }
                        onPress={() => {
                          if (openablePath) {
                            openPath(openablePath);
                          } else if (httpUrl) {
                            openHttpUrl(httpUrl);
                          } else if (hasSteps) {
                            toggleExpanded();
                          }
                        }}
                        className="min-h-10 flex-1 flex-row items-center gap-3 active:opacity-75"
                      >
                        <DeliverableFileBadge
                          hostKind={item.hostKind}
                          path={openablePath ?? item.title}
                          size="md"
                        />
                        <View className="min-w-0 flex-1">
                          <Text
                            numberOfLines={1}
                            className="font-t3-medium text-sm text-foreground"
                          >
                            {item.title}
                          </Text>
                          <Text
                            numberOfLines={1}
                            className="font-t3-regular text-xs text-foreground-secondary"
                          >
                            {subtitle}
                          </Text>
                        </View>
                      </Pressable>

                      {hasSteps ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                          accessibilityLabel={gt("Toggle edit history for {title}", {
                            title: item.title,
                          })}
                          onPress={toggleExpanded}
                          className="min-h-8 min-w-8 items-center justify-center rounded-lg bg-subtle active:opacity-70"
                        >
                          <SymbolView
                            name={expanded ? "chevron.down" : "chevron.right"}
                            size={11}
                            tintColorClassName="accent-foreground-muted"
                          />
                        </Pressable>
                      ) : null}

                      {menuActions.length > 0 ? (
                        <Menu
                          actions={menuActions}
                          onPressAction={({ nativeEvent }) => {
                            if (nativeEvent.event === "open") {
                              if (openablePath) openPath(openablePath);
                              else if (httpUrl) openHttpUrl(httpUrl);
                            } else if (nativeEvent.event === "copy-path" && copyTarget) {
                              void copyTextWithHaptic(copyTarget);
                            } else if (nativeEvent.event === "toggle-history") {
                              toggleExpanded();
                            }
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt("More actions for {title}", {
                              title: item.title,
                            })}
                            hitSlop={6}
                            className="min-h-8 min-w-8 items-center justify-center rounded-lg active:opacity-70"
                          >
                            <SymbolView
                              name="ellipsis"
                              size={14}
                              tintColorClassName="accent-foreground-muted"
                            />
                          </Pressable>
                        </Menu>
                      ) : null}
                    </View>

                    {expanded && hasSteps ? <SheetOfficeSteps operations={operations} /> : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {changedFiles.length > 0 ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between px-1">
              <Text className="font-t3-medium text-xs uppercase tracking-wider text-foreground-muted">
                <T>Changed files</T>
              </Text>
              <Text className="font-t3-medium text-xs tabular-nums text-foreground-muted">
                {changedFiles.length}
              </Text>
            </View>

            <View className="overflow-hidden rounded-2xl border border-border bg-card">
              {changedFiles.map((file, index) => {
                const parent = parentDirectoryOf(file.path);
                return (
                  <View
                    key={file.key}
                    className={
                      index > 0 ? "border-t border-border-subtle px-3.5 py-2.5" : "px-3.5 py-2.5"
                    }
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt("Open {title}", { title: file.title })}
                      onPress={() => openPath(file.path)}
                      className="flex-row items-center gap-3 active:opacity-75"
                    >
                      <DeliverableFileBadge path={file.path} size="sm" />
                      <View className="min-w-0 flex-1">
                        <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
                          {file.title}
                        </Text>
                        {parent ? (
                          <Text
                            numberOfLines={1}
                            className="font-t3-regular text-xs text-foreground-secondary"
                          >
                            {parent}
                          </Text>
                        ) : null}
                      </View>
                      {file.additions > 0 || file.deletions > 0 ? (
                        <View className="flex-row items-center gap-1.5">
                          {file.additions > 0 ? (
                            <Text className="font-t3-medium text-xs tabular-nums text-adaptive-emerald-600-400">
                              {`+${file.additions}`}
                            </Text>
                          ) : null}
                          {file.deletions > 0 ? (
                            <Text className="font-t3-medium text-xs tabular-nums text-adaptive-rose-600-400">
                              {`-${file.deletions}`}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                      <SymbolView
                        name="chevron.right"
                        size={11}
                        tintColorClassName="accent-foreground-muted"
                      />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {props.onOpenFilesInspector && (deliverables.length > 0 || changedFiles.length > 0) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              props.onClose();
              props.onOpenFilesInspector?.();
            }}
            className="flex-row items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-3 active:opacity-75"
          >
            <SymbolView name="folder" size={15} tintColorClassName="accent-foreground-secondary" />
            <Text className="font-t3-medium text-sm text-foreground">
              <T>Browse all workspace files</T>
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
