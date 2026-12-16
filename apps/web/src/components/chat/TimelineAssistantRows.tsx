import { deriveRunDeliverables } from "@t3tools/shared/deliverables";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/markdownPipeline";
import { isHostPath } from "@t3tools/shared/path";
import { MessageId, type RunId, type TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useState } from "react";
import { type ChatMessage, type TurnDiffSummary } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import {
  BrainIcon,
  CalendarClockIcon,
  CornerDownLeftIcon,
  EyeIcon,
  FileTextIcon,
  GitForkIcon,
  ReplyIcon,
} from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { APP_BASE_NAME } from "~/branding";
import { useRightPanelStore } from "~/rightPanelStore";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { ConnectorProposalCard } from "./ConnectorProposalCard";
import { ScheduledTaskProposalCard } from "./ScheduledTaskProposalCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { checkpointFileTotals } from "@t3tools/client-runtime/state/thread-checkpoints";
import { ChangedFilesCard } from "./ChangedFilesTree";
import { TurnDeliverablesCard } from "./TurnDeliverablesCard";
import { useFileContextMenuHandler } from "../../fileContextMenu";
import {
  readResponseSubagents,
  useAssistantMessageText,
  useProject,
  useQuietThreadShell,
} from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { BotAvatar } from "../work/BotAvatar";
import type { BotActionBadgeKind } from "./botTimelineDecorations";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { vcsEnvironment } from "../../state/vcs";

const NO_VCS_STATUS = Atom.make(AsyncResult.initial());

function deriveRemainingTurnSummary(
  turnSummary: TurnDiffSummary | undefined,
  remainingFiles: ReadonlyArray<TurnDiffSummary["files"][number]>,
): TurnDiffSummary | undefined {
  if (!turnSummary) return undefined;
  if (remainingFiles.length === turnSummary.files.length) return turnSummary;
  if (remainingFiles.length === 0) return undefined;
  const remainingSet = new Set(remainingFiles);
  let promotedCount = 0;
  let promotedAdditions = 0;
  let promotedDeletions = 0;
  for (const file of turnSummary.files) {
    if (remainingSet.has(file)) continue;
    promotedCount += 1;
    promotedAdditions += file.additions;
    promotedDeletions += file.deletions;
  }
  const baseTotals = checkpointFileTotals(turnSummary);
  return {
    ...turnSummary,
    files: remainingFiles,
    ...(turnSummary.filesTotal !== undefined
      ? {
          filesTotal: {
            count: Math.max(remainingFiles.length, baseTotals.count - promotedCount),
            additions: Math.max(0, baseTotals.additions - promotedAdditions),
            deletions: Math.max(0, baseTotals.deletions - promotedDeletions),
          },
        }
      : {}),
  };
}

const BOT_BUBBLE_MARKDOWN_CLASS =
  "[&_h1]:mt-1 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h1]:leading-snug [&_h2]:mt-3 [&_h2]:mb-1.5 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:leading-snug [&_h3]:mt-2.5 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-medium";

function BotActionBadgesStrip({ badges }: { readonly badges: ReadonlyArray<BotActionBadgeKind> }) {
  const gt = useGT();
  if (badges.length === 0) return null;
  return (
    <div data-bot-action-badges="true" className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {badges.map((badge) => {
        const meta = (() => {
          switch (badge) {
            case "memory_updated":
              return { icon: BrainIcon, label: gt("Memory updated") };
            case "soul_updated":
              return { icon: FileTextIcon, label: gt("Instructions updated") };
            case "routine_created":
              return { icon: CalendarClockIcon, label: gt("Routine scheduled") };
            case "routine_updated":
              return { icon: CalendarClockIcon, label: gt("Routine updated") };
            case "routine_deleted":
              return { icon: CalendarClockIcon, label: gt("Routine removed") };
            case "thread_watched":
              return { icon: EyeIcon, label: gt("Watching thread") };
          }
        })();
        const Icon = meta.icon;
        return (
          <span
            key={badge}
            className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-2xs text-muted-foreground"
          >
            <Icon className="size-3 shrink-0" aria-hidden />
            <span>{meta.label}</span>
          </span>
        );
      })}
    </div>
  );
}

function BotChangedFilePills({
  turnSummary,
}: {
  readonly turnSummary: TurnDiffSummary | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  if (!turnSummary || turnSummary.files.length === 0 || !ctx.threadRef) return null;
  const threadRef = ctx.threadRef;
  return (
    <div data-bot-file-pills="true" className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {turnSummary.files.slice(0, 6).map((file) => {
        const display = file.displayPath ?? file.path;
        const label = display.split("/").pop() || display;
        return (
          <Tooltip key={file.path}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => useRightPanelStore.getState().openFile(threadRef, file.path)}
                  className="inline-flex max-w-64 cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-muted/35 px-2.5 py-0.5 text-2xs text-foreground/85 transition-colors hover:bg-muted/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              <FileTextIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{label}</span>
            </TooltipTrigger>
            <TooltipPopup side="top">{display}</TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const messageText =
    text || (row.message.streaming || row.suppressEmptyResponse ? "" : gt("(empty response)"));

  const { deliverables, remainingFiles } = deriveRunDeliverables({
    officeChanges: row.assistantOfficeChanges,
    presentedFiles: row.assistantPresentedFiles,
    files: row.assistantTurnDiffSummary?.files,
    workspaceRoot: ctx.workspaceRoot,
  });
  const remainingTurnSummary = deriveRemainingTurnSummary(
    row.assistantTurnDiffSummary,
    remainingFiles,
  );

  const botPresentation = ctx.botPresentation;
  if (botPresentation !== undefined) {
    const decoration = ctx.botDecorations?.get(row.id);
    const bubbleCornerClass =
      decoration?.groupedWithPreviousBot && decoration?.groupedWithNextBot
        ? "rounded-l-md"
        : decoration?.groupedWithPreviousBot
          ? "rounded-tl-md"
          : decoration?.groupedWithNextBot
            ? "rounded-tl-md rounded-bl-md"
            : "rounded-tl-md";

    return (
      <div className="relative flex min-w-0 items-start gap-2.5 px-0.5 py-0.5">
        <MessageAuthorHeading>{botPresentation.name}</MessageAuthorHeading>
        <div className="w-6 shrink-0 pt-0.5">
          {decoration?.showBotAvatar ? (
            <BotAvatar avatar={botPresentation.avatar} size="xs" />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          {messageText.length > 0 ? (
            <div
              data-bot-message-bubble="true"
              data-thread-find-text="true"
              className={cn(
                "w-fit max-w-[min(88%,44rem)] rounded-2xl border border-border/60 bg-card px-3.5 py-2.5",
                bubbleCornerClass,
                BOT_BUBBLE_MARKDOWN_CLASS,
              )}
            >
              <AssistantCitationSource
                messageId={row.message.id}
                {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
                itemKey={row.id}
                request={ctx.citationRequest}
                listRef={ctx.listRef}
              >
                <ChatMarkdown
                  text={messageText}
                  renderInsights
                  cwd={ctx.markdownCwd}
                  agentDirectories={() =>
                    ctx.threadRef && row.projectedItem
                      ? agentWorkingDirectories(
                          readThreadTurnItems(ctx.threadRef),
                          row.projectedItem,
                        )
                      : []
                  }
                  threadRef={ctx.threadRef ?? undefined}
                  isStreaming={Boolean(row.message.streaming)}
                  lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                  skills={ctx.skills}
                  headingLevelOffset={MESSAGE_HEADING_LEVEL}
                  onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                  onRunShellCommand={ctx.onRunShellCommand}
                  onImageExpand={ctx.onImageExpand}
                />
              </AssistantCitationSource>
            </div>
          ) : null}
          {decoration?.actionBadges && decoration.actionBadges.length > 0 ? (
            <BotActionBadgesStrip badges={decoration.actionBadges} />
          ) : null}
          {deliverables.length > 0 ? (
            <TurnDeliverablesCard
              className="mt-1.5 max-w-[min(88%,44rem)]"
              environmentId={ctx.activeThreadEnvironmentId}
              resolvedTheme={ctx.resolvedTheme}
              workspaceRoot={ctx.workspaceRoot}
              deliverables={deliverables}
              onOpenChanges={ctx.onOpenThreadChanges}
              onOpenWorkspaceFile={
                ctx.threadRef
                  ? (relativePath) =>
                      useRightPanelStore.getState().openFile(ctx.threadRef!, relativePath)
                  : undefined
              }
            />
          ) : null}
          <BotChangedFilePills turnSummary={remainingTurnSummary} />
          {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
            <div className="mt-1.5 flex">
              <AssistantStatusBadge status="interrupted" />
            </div>
          ) : null}
          {row.showAssistantMeta ? (
            <AssistantMessageMeta
              className="mt-1"
              projectedItem={row.projectedItem}
              message={row.message}
              showCopyButton={row.showAssistantCopyButton}
              copyStreaming={row.assistantCopyStreaming}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
        <div data-thread-find-text="true">
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <ChatMarkdown
              text={messageText}
              renderInsights
              cwd={ctx.markdownCwd}
              agentDirectories={() =>
                ctx.threadRef && row.projectedItem
                  ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                  : []
              }
              threadRef={ctx.threadRef ?? undefined}
              isStreaming={Boolean(row.message.streaming)}
              lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
            />
          </AssistantCitationSource>
        </div>
        {deliverables.length > 0 ? (
          <TurnDeliverablesCard
            environmentId={ctx.activeThreadEnvironmentId}
            resolvedTheme={ctx.resolvedTheme}
            workspaceRoot={ctx.workspaceRoot}
            deliverables={deliverables}
            onOpenChanges={ctx.onOpenThreadChanges}
            onOpenWorkspaceFile={
              ctx.threadRef
                ? (relativePath) =>
                    useRightPanelStore.getState().openFile(ctx.threadRef!, relativePath)
                : undefined
            }
          />
        ) : null}
        {ctx.onOpenTurnDiff ? (
          <AssistantChangedFilesSection
            turnSummary={remainingTurnSummary}
            routeThreadKey={ctx.routeThreadKey}
            resolvedTheme={ctx.resolvedTheme}
            className={deliverables.length > 0 ? "mt-2.5" : undefined}
            onOpenTurnDiff={ctx.onOpenTurnDiff}
          />
        ) : null}
        {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const botPresentation = ctx.botPresentation;

  if (botPresentation !== undefined) {
    const decoration = ctx.botDecorations?.get(row.id);
    const bubbleCornerClass =
      decoration?.groupedWithPreviousBot && decoration?.groupedWithNextBot
        ? "rounded-l-md"
        : decoration?.groupedWithPreviousBot
          ? "rounded-tl-md"
          : decoration?.groupedWithNextBot
            ? "rounded-tl-md rounded-bl-md"
            : "rounded-tl-md";

    return (
      <div className="flex min-w-0 items-start gap-2.5 px-0.5 py-0.5">
        <MessageAuthorHeading>{botPresentation.name}</MessageAuthorHeading>
        <div className="w-6 shrink-0 pt-0.5">
          {decoration?.showBotAvatar ? (
            <BotAvatar avatar={botPresentation.avatar} size="xs" />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <div
            data-bot-message-bubble="true"
            className={cn(
              "w-fit max-w-[min(88%,44rem)] rounded-2xl border border-border/60 bg-card px-3.5 py-2.5",
              bubbleCornerClass,
              BOT_BUBBLE_MARKDOWN_CLASS,
            )}
          >
            <AssistantCitationSource
              messageId={MessageId.make(row.id)}
              {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
              itemKey={row.id}
              request={ctx.citationRequest}
              listRef={ctx.listRef}
            >
              <ChatMarkdown
                text={row.text}
                cwd={ctx.markdownCwd}
                threadRef={ctx.threadRef ?? undefined}
                lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
                skills={ctx.skills}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onRunShellCommand={ctx.onRunShellCommand}
                onImageExpand={ctx.onImageExpand}
              />
            </AssistantCitationSource>
          </div>
          {decoration?.actionBadges && decoration.actionBadges.length > 0 ? (
            <BotActionBadgesStrip badges={decoration.actionBadges} />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
                () => setBusy(false),
              );
            }}
            aria-label={gt("Fork from this response")}
          />
        }
      >
        <GitForkIcon className={cn("size-3", busy && "animate-pulse")} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Fork from this response</T>
      </TooltipPopup>
    </Tooltip>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <div className={ctx.botPresentation !== undefined ? "ps-9" : "px-1"}>
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  const showMetaRow = alwaysVisible || (!message.streaming && ctx.onAddToMainChat !== undefined);

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        showMetaRow
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {!message.streaming ? <AssistantAddToMainChatButton message={message} /> : null}
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!message.streaming && (
        <Tooltip>
          <TooltipTrigger render={<p className="text-muted-foreground text-xs tabular-nums" />}>
            {formatDayAwareTimestamp(
              message.updatedAt,
              ctx.timestampFormat,
              undefined,
              undefined,
              m,
            )}
          </TooltipTrigger>
          <TooltipPopup>
            {formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
          </TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}

function AssistantAddToMainChatButton({ message }: { message: ChatMessage }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { onAddToMainChat } = ctx;
  if (!onAddToMainChat || !message.text.trim()) return null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={onAddToMainChat}
            aria-label={gt("Add to chat")}
          />
        }
      >
        <CornerDownLeftIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Add to chat</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = () => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={reply}
            aria-label={gt("Reply to this response")}
          />
        }
      >
        <ReplyIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Reply to this response</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
      />
    </div>
  );
}

export function ScheduledTaskProposalTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "scheduled-task-proposal" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const botPresentation = ctx.botPresentation;

  if (botPresentation !== undefined) {
    const decoration = ctx.botDecorations?.get(row.id);
    return (
      <div className="flex min-w-0 items-start gap-2.5 px-0.5 py-0.5">
        <MessageAuthorHeading>{botPresentation.name}</MessageAuthorHeading>
        <div className="w-6 shrink-0 pt-0.5">
          {decoration?.showBotAvatar ? (
            <BotAvatar avatar={botPresentation.avatar} size="xs" />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <ScheduledTaskProposalCard
            proposal={row.proposal}
            environmentId={ctx.activeThreadEnvironmentId}
            className="max-w-[min(88%,44rem)]"
          />
          {decoration?.actionBadges && decoration.actionBadges.length > 0 ? (
            <BotActionBadgesStrip badges={decoration.actionBadges} />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ScheduledTaskProposalCard
        proposal={row.proposal}
        environmentId={ctx.activeThreadEnvironmentId}
      />
    </div>
  );
}

export function ConnectorProposalTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "connector-proposal" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const botPresentation = ctx.botPresentation;

  if (botPresentation !== undefined) {
    const decoration = ctx.botDecorations?.get(row.id);
    return (
      <div className="flex min-w-0 items-start gap-2.5 px-0.5 py-0.5">
        <MessageAuthorHeading>{botPresentation.name}</MessageAuthorHeading>
        <div className="w-6 shrink-0 pt-0.5">
          {decoration?.showBotAvatar ? (
            <BotAvatar avatar={botPresentation.avatar} size="xs" />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <ConnectorProposalCard
            proposal={row.proposal}
            environmentId={ctx.activeThreadEnvironmentId}
            threadId={ctx.threadRef?.threadId ?? null}
            className="max-w-[min(88%,44rem)]"
          />
          {decoration?.actionBadges && decoration.actionBadges.length > 0 ? (
            <BotActionBadgesStrip badges={decoration.actionBadges} />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ConnectorProposalCard
        proposal={row.proposal}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={ctx.threadRef?.threadId ?? null}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onSendMessage={ctx.onSendAppMessage}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}

/** Subscribes directly to the UI state store for expand/collapse state,
 *  so toggling re-renders only this component — not the entire list. */
const AssistantChangedFilesSection = memo(function AssistantChangedFilesSection({
  turnSummary,
  routeThreadKey,
  resolvedTheme,
  className,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary | undefined;
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  className?: string | undefined;
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  if (!turnSummary) return null;
  const checkpointFiles = turnSummary.files;
  if (checkpointFiles.length === 0) return null;

  return (
    <AssistantChangedFilesSectionInner
      turnSummary={turnSummary}
      checkpointFiles={checkpointFiles}
      routeThreadKey={routeThreadKey}
      resolvedTheme={resolvedTheme}
      className={className}
      onOpenTurnDiff={onOpenTurnDiff}
    />
  );
});

function AssistantChangedFilesSectionInner({
  turnSummary,
  checkpointFiles,
  routeThreadKey,
  resolvedTheme,
  className,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary;
  checkpointFiles: TurnDiffSummary["files"];
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  className?: string | undefined;
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  const ctx = use(TimelineRowCtx);
  const persistedExpanded = useUiStateStore(
    (store) => store.threadChangedFilesExpandedById[routeThreadKey]?.[turnSummary.runId],
  );
  const setExpanded = useUiStateStore((store) => store.setThreadChangedFilesExpanded);
  const allDirectoriesExpanded = persistedExpanded ?? false;

  const thread = useQuietThreadShell(ctx.threadRef);
  const activeProject = useProject(
    thread && thread.projectId
      ? { environmentId: thread.environmentId, projectId: thread.projectId }
      : null,
  );
  const onFileContextMenu = useFileContextMenuHandler(ctx.activeThreadEnvironmentId);
  const repositoryRoot = useAtomValue(
    ctx.workspaceRoot
      ? vcsEnvironment.status({
          environmentId: ctx.activeThreadEnvironmentId,
          input: { cwd: ctx.workspaceRoot },
        })
      : NO_VCS_STATUS,
    (status) => AsyncResult.getOrElse(status, () => null)?.workingTree.rootPath,
  );

  const handleOpenDeliverable = (filePath: string) => {
    if (ctx.threadRef) {
      useRightPanelStore.getState().openFile(ctx.threadRef, filePath);
      return;
    }
    onOpenTurnDiff(turnSummary.runId, filePath);
  };

  return (
    <ChangedFilesCard
      runId={turnSummary.runId}
      files={checkpointFiles}
      totals={checkpointFileTotals(turnSummary)}
      allDirectoriesExpanded={allDirectoriesExpanded}
      resolvedTheme={resolvedTheme}
      className={className}
      onToggleAllDirectories={() =>
        setExpanded(routeThreadKey, turnSummary.runId, !allDirectoriesExpanded)
      }
      onOpenTurnDiff={onOpenTurnDiff}
      onOpenDeliverable={handleOpenDeliverable}
      onFileContextMenu={(filePath, event) =>
        onFileContextMenu(
          {
            environmentId: ctx.activeThreadEnvironmentId,
            filePath,
            workspaceRoot: ctx.workspaceRoot,
            allowHostPath: isHostPath(filePath),
            repositoryRoot:
              repositoryRoot ??
              (thread?.worktreePath == null
                ? activeProject?.repositoryIdentity?.rootPath
                : undefined),
          },
          event,
        )
      }
    />
  );
}
