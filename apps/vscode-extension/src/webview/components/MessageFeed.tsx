import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BotIcon,
  BrainIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  FileDiffIcon,
  FileTextIcon,
  GlobeIcon,
  Loader2Icon,
  SearchIcon,
  SplitSquareHorizontalIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type {
  ChatMessageView,
  PaneKind,
  ThreadViewState,
  TurnActivityItem,
} from "../../shared/protocol.ts";
import { formatWorkspaceDisplayText, summarizeActivityGroup } from "../composer.logic.ts";
import { formatRelativeTimestamp, type VscodeStrings } from "../i18n.ts";
import type { FileRefTarget } from "../markdownParser.logic.ts";
import { MarkdownContent } from "./MarkdownContent.tsx";
import { PlanProgressCard } from "./PlanProgressCard.tsx";
import { AnyWorkLogo } from "./ProviderIcon.tsx";
import { Tooltip } from "./Tooltip.tsx";

function stripEditorContextXml(raw: string): {
  readonly displayText: string;
  readonly contextBadges: ReadonlyArray<string>;
} {
  const badges: Array<string> = [];
  let text = raw;

  text = text.replace(
    /<vscode_selection\s+file="([^"]+)"[^>]*>[\s\S]*?<\/vscode_selection>\s*/g,
    (_m, file: string) => {
      badges.push(file);
      return "";
    },
  );
  text = text.replace(/<vscode_active_file\s+path="([^"]+)"\s*\/>\s*/g, (_m, file: string) => {
    badges.push(file);
    return "";
  });
  text = text.replace(
    /<vscode_referenced_files>\s*([\s\S]*?)\s*<\/vscode_referenced_files>\s*/g,
    (_m, body: string) => {
      for (const line of body.split("\n")) {
        const cleaned = line.replace(/^\s*-\s*/, "").trim();
        if (cleaned) badges.push(cleaned);
      }
      return "";
    },
  );

  const hadContextTags = badges.length > 0;
  return { displayText: hadContextTags ? text.trim() : text.trim() || raw, contextBadges: badges };
}

function ActivityStatusIcon({ item }: { readonly item: TurnActivityItem }) {
  if (item.status === "running" || item.status === "pending" || item.status === "waiting") {
    return (
      <Loader2Icon
        aria-hidden="true"
        className="size-3 shrink-0 animate-spin text-[var(--muted-foreground)]"
      />
    );
  }
  if (item.status === "failed") {
    return (
      <AlertCircleIcon aria-hidden="true" className="size-3 shrink-0 text-[var(--destructive)]" />
    );
  }
  switch (item.type) {
    case "reasoning":
      return (
        <BrainIcon aria-hidden="true" className="size-3 shrink-0 text-[var(--muted-foreground)]" />
      );
    case "command":
      return (
        <TerminalIcon
          aria-hidden="true"
          className="size-3 shrink-0 text-[var(--muted-foreground)]"
        />
      );
    case "file_change":
      return (
        <FileDiffIcon
          aria-hidden="true"
          className="size-3 shrink-0 text-[var(--muted-foreground)]"
        />
      );
    case "file_search":
      return (
        <SearchIcon aria-hidden="true" className="size-3 shrink-0 text-[var(--muted-foreground)]" />
      );
    case "web_search":
      return (
        <GlobeIcon aria-hidden="true" className="size-3 shrink-0 text-[var(--muted-foreground)]" />
      );
    case "subagent":
      return (
        <BotIcon aria-hidden="true" className="size-3 shrink-0 text-[var(--muted-foreground)]" />
      );
    case "checkpoint":
      return (
        <CheckCircle2Icon aria-hidden="true" className="size-3 shrink-0 text-[var(--success)]" />
      );
    default:
      return (
        <WrenchIcon aria-hidden="true" className="size-3 shrink-0 text-[var(--muted-foreground)]" />
      );
  }
}

function ActivityRow({
  item,
  workspaceRoot,
  strings,
  onOpenFile,
  onLoadOutput,
}: {
  readonly item: TurnActivityItem;
  readonly workspaceRoot: string | null;
  readonly strings: VscodeStrings;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onLoadOutput: (itemId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const hasBody = Boolean(
    item.command || item.output || item.outputOmitted || item.detail || item.diffStr,
  );
  const displayFilePath = item.filePath
    ? formatWorkspaceDisplayText(item.filePath, workspaceRoot)
    : undefined;
  const displayTitle = formatWorkspaceDisplayText(item.title, workspaceRoot);

  return (
    <div className="group/row text-[12px]">
      <div className="flex min-h-[24px] items-center gap-1.5 rounded-[6px] px-1 py-0.5 transition-colors hover:bg-[var(--accent)]/60">
        <span className="inline-flex size-4 shrink-0 items-center justify-center opacity-75">
          <ActivityStatusIcon item={item} />
        </span>
        {item.type === "file_change" && item.filePath ? (
          <button
            type="button"
            onClick={() => onOpenFile({ filePath: item.filePath! })}
            className="min-w-0 flex-1 cursor-pointer truncate text-left font-mono text-[11.5px] text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] hover:underline hover:underline-offset-2"
          >
            {displayFilePath}
          </button>
        ) : (
          <button
            type="button"
            disabled={!hasBody}
            onClick={() => hasBody && setExpanded((prev) => !prev)}
            className={`min-w-0 flex-1 truncate text-left transition-colors ${
              hasBody ? "cursor-pointer hover:text-[var(--foreground)]" : "cursor-default"
            } text-[var(--muted-foreground)]`}
          >
            {displayTitle}
          </button>
        )}

        {(item.additions !== undefined || item.deletions !== undefined) && (
          <span className="flex shrink-0 items-center gap-1 font-mono text-[10.5px] tabular-nums">
            {item.additions !== undefined && item.additions > 0 && (
              <span className="text-[var(--success)]">+{item.additions}</span>
            )}
            {item.deletions !== undefined && item.deletions > 0 && (
              <span className="text-[var(--destructive)]">-{item.deletions}</span>
            )}
          </span>
        )}

        {hasBody && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={strings.toggleDetails}
            aria-expanded={expanded}
            className={`inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--muted-foreground)] transition-opacity hover:text-[var(--foreground)] ${
              expanded
                ? "opacity-80"
                : "opacity-0 focus-visible:opacity-100 group-hover/row:opacity-75"
            }`}
          >
            <ChevronRightIcon
              aria-hidden="true"
              className={`size-3 transition-transform ${expanded ? "rotate-90" : ""}`}
            />
          </button>
        )}
      </div>

      {expanded && hasBody && (
        <div className="mt-0.5 mb-1.5 ml-3 space-y-1.5 border-l border-[var(--border)] pl-3">
          {item.command && (
            <pre className="m-0 overflow-x-auto rounded-[6px] bg-[var(--code-background)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--foreground)]">
              <code>$ {item.command}</code>
            </pre>
          )}
          {item.detail && item.type === "reasoning" && (
            <div className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--muted-foreground)]">
              {item.detail}
            </div>
          )}
          {item.detail && item.type !== "reasoning" && (
            <div className="whitespace-pre-wrap break-words text-[11.5px] text-[var(--muted-foreground)]">
              {item.detail}
            </div>
          )}
          {item.diffStr && (
            <pre className="m-0 max-h-[200px] overflow-auto rounded-[6px] bg-[var(--code-background)] px-2.5 py-1.5 font-mono text-[11px] leading-[1.45]">
              <code>{item.diffStr}</code>
            </pre>
          )}
          {item.output && (
            <pre className="m-0 max-h-[220px] overflow-auto rounded-[6px] bg-[var(--code-background)] px-2.5 py-1.5 font-mono text-[11px] leading-[1.45] text-[var(--foreground)]/90">
              <code>{item.output}</code>
            </pre>
          )}
          {item.outputOmitted && (
            <button
              type="button"
              onClick={() => onLoadOutput(item.id)}
              className="cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              {strings.loadFullOutput}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ActivityWorkLog({
  items,
  collapsibleGroup,
  workspaceRoot,
  strings,
  onOpenFile,
  onLoadOutput,
}: {
  readonly items: ReadonlyArray<TurnActivityItem>;
  readonly collapsibleGroup: boolean;
  readonly workspaceRoot: string | null;
  readonly strings: VscodeStrings;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onLoadOutput: (itemId: string) => void;
}) {
  const [groupExpanded, setGroupExpanded] = useState(false);

  if (items.length === 0) return null;

  const hasActiveOrFailed = items.some(
    (item) =>
      item.status === "running" ||
      item.status === "pending" ||
      item.status === "waiting" ||
      item.status === "failed",
  );
  const shouldGroup = collapsibleGroup && items.length >= 2 && !hasActiveOrFailed;

  if (!shouldGroup) {
    return (
      <div className="flex flex-col gap-0.5">
        {items.map((act) => (
          <ActivityRow
            key={act.id}
            item={act}
            workspaceRoot={workspaceRoot}
            strings={strings}
            onOpenFile={onOpenFile}
            onLoadOutput={onLoadOutput}
          />
        ))}
      </div>
    );
  }

  const summaryLabel = summarizeActivityGroup(items, {
    workedSteps: strings.workedSteps,
    editedFiles: strings.editedFiles,
    ranCommands: strings.ranCommands,
    exploredItems: strings.exploredItems,
  });

  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => setGroupExpanded((prev) => !prev)}
        aria-expanded={groupExpanded}
        className="group/grp inline-flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-1 py-0.5 text-left text-[12px] text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
      >
        <span className="truncate">{summaryLabel}</span>
        <ChevronRightIcon
          aria-hidden="true"
          className={`size-3 shrink-0 opacity-60 transition-transform ${
            groupExpanded ? "rotate-90" : ""
          }`}
        />
      </button>

      {groupExpanded && (
        <div className="mt-0.5 ml-2 flex flex-col gap-0.5 border-l border-[var(--border-subtle)] pl-2">
          {items.map((act) => (
            <ActivityRow
              key={act.id}
              item={act}
              workspaceRoot={workspaceRoot}
              strings={strings}
              onOpenFile={onOpenFile}
              onLoadOutput={onLoadOutput}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function MessageItem({
  message,
  isLastAssistant,
  workspaceRoot,
  strings,
  onCopy,
  onInsertCode,
  onOpenFile,
  onOpenExternal,
  onLoadOutput,
  onForkSideQuestion,
}: {
  readonly message: ChatMessageView;
  readonly isLastAssistant: boolean;
  readonly workspaceRoot: string | null;
  readonly strings: VscodeStrings;
  readonly onCopy: (text: string) => void;
  readonly onInsertCode: (code: string) => void;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onOpenExternal: (url: string) => void;
  readonly onLoadOutput: (itemId: string) => void;
  readonly onForkSideQuestion: () => void;
}) {
  const [copied, setCopied] = useState(false);

  if (message.role === "user") {
    const { displayText, contextBadges } = stripEditorContextXml(message.text);
    return (
      <div className="flex flex-col items-end gap-1">
        {(contextBadges.length > 0 || message.attachments.length > 0) && (
          <div className="flex max-w-[92%] flex-wrap justify-end gap-1">
            {contextBadges.map((badge) => (
              <button
                key={badge}
                type="button"
                onClick={() => onOpenFile({ filePath: badge })}
                className="inline-flex max-w-[220px] cursor-pointer items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <FileTextIcon aria-hidden="true" className="size-2.5 shrink-0 opacity-75" />
                <span className="truncate">{badge}</span>
              </button>
            ))}
            {message.attachments.map((att) => (
              <span
                key={att.id}
                className="inline-flex max-w-[180px] items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--muted-foreground)]"
              >
                <span className="truncate">{att.name}</span>
              </span>
            ))}
          </div>
        )}
        {displayText.length > 0 && (
          <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-[16px] bg-[var(--message-surface)] px-3.5 py-2 text-[13px] leading-[1.55] text-[var(--foreground)]">
            {displayText}
          </div>
        )}
      </div>
    );
  }

  const handleCopy = () => {
    onCopy(message.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const relativeTime = formatRelativeTimestamp(message.updatedAt || message.createdAt, strings);

  return (
    <div className="group/msg space-y-2">
      {message.activities.length > 0 && (
        <ActivityWorkLog
          items={message.activities}
          collapsibleGroup={!message.streaming}
          workspaceRoot={workspaceRoot}
          strings={strings}
          onOpenFile={onOpenFile}
          onLoadOutput={onLoadOutput}
        />
      )}

      {message.text.trim().length > 0 && (
        <MarkdownContent
          text={message.text}
          strings={strings}
          onCopy={onCopy}
          onInsertCode={onInsertCode}
          onOpenFile={onOpenFile}
          onOpenExternal={onOpenExternal}
        />
      )}

      {!message.streaming && message.text.trim().length > 0 && (
        <div
          className={`flex items-center gap-0.5 pt-0.5 text-[11px] text-[var(--muted-foreground)] transition-opacity ${
            isLastAssistant || copied
              ? "opacity-65 hover:opacity-100"
              : "opacity-0 focus-within:opacity-100 group-hover/msg:opacity-100"
          }`}
        >
          <Tooltip label={copied ? strings.copied : strings.copy} align="start">
            <button
              type="button"
              onClick={handleCopy}
              aria-label={strings.copy}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              {copied ? (
                <CheckIcon aria-hidden="true" className="size-3 text-[var(--success)]" />
              ) : (
                <CopyIcon aria-hidden="true" className="size-3" />
              )}
            </button>
          </Tooltip>
          <Tooltip label={strings.forkSideQuestion} align="start">
            <button
              type="button"
              onClick={onForkSideQuestion}
              aria-label={strings.forkSideQuestion}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              <SplitSquareHorizontalIcon aria-hidden="true" className="size-3" />
            </button>
          </Tooltip>
          {relativeTime && <span className="ml-1 text-[10.5px] opacity-75">{relativeTime}</span>}
        </div>
      )}
    </div>
  );
}

export function MessageFeed({
  paneKind,
  workspaceRoot,
  thread,
  strings,
  onQuickPrompt,
  onApprovePlan,
  onCopy,
  onInsertCode,
  onOpenFile,
  onOpenExternal,
  onLoadOutput,
  onForkSideQuestion,
}: {
  readonly paneKind: PaneKind;
  readonly workspaceRoot: string | null;
  readonly thread: ThreadViewState;
  readonly strings: VscodeStrings;
  readonly onQuickPrompt: (prompt: string) => void;
  readonly onApprovePlan: () => void;
  readonly onCopy: (text: string) => void;
  readonly onInsertCode: (code: string) => void;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onOpenExternal: (url: string) => void;
  readonly onLoadOutput: (itemId: string) => void;
  readonly onForkSideQuestion: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [liveActivityExpanded, setLiveActivityExpanded] = useState(false);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom < 48;
    pinnedToBottomRef.current = atBottom;
    setShowScrollBottom(!atBottom);
    setShowScrollTop(el.scrollTop > 180);
  };

  const scrollToTop = (behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: 0, behavior });
  };

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedToBottomRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  };

  const lastMessage = thread.messages[thread.messages.length - 1];
  const scrollSignal = `${thread.messages.length}:${lastMessage?.text.length ?? 0}:${thread.trailingActivities.length}:${thread.activePlan?.todoList?.steps.length ?? 0}:${thread.liveActivity?.label ?? ""}`;

  useEffect(() => {
    if (pinnedToBottomRef.current && scrollSignal.length > 0) {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [scrollSignal]);

  const isEmpty =
    thread.messages.length === 0 &&
    thread.trailingActivities.length === 0 &&
    !thread.activePlan &&
    !thread.isRunning;

  let lastAssistantMessageId: string | null = null;
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const candidate = thread.messages[i];
    if (candidate?.role === "assistant" && candidate.text.trim().length > 0) {
      lastAssistantMessageId = candidate.id;
      break;
    }
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="scrollbar-gutter-both flex-1 overflow-y-auto px-4 pt-4 pb-6"
      >
        {isEmpty ? (
          <div className="mx-auto flex h-full max-w-[320px] flex-col items-center justify-center text-center">
            <AnyWorkLogo className="mb-3 size-7 text-[var(--foreground)]/80" />
            <div className="text-[15px] font-medium tracking-[-0.015em] text-[var(--foreground)]">
              {paneKind === "side_question" ? strings.sideQuestion : strings.emptyWelcomeTitle}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-foreground)]">
              {paneKind === "side_question"
                ? strings.emptySideQuestionHint
                : strings.emptyWelcomeHint}
            </p>
            {paneKind !== "side_question" && (
              <div className="mt-5 flex flex-wrap justify-center gap-1.5">
                {[
                  strings.quickExplain,
                  strings.quickReview,
                  strings.quickFix,
                  strings.quickTests,
                ].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => onQuickPrompt(prompt)}
                    className="cursor-pointer rounded-full bg-[var(--surface-subtle)] px-3 py-1.5 text-[11.5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 pb-3">
            {thread.messages.map((message) => (
              <MessageItem
                key={message.id}
                message={message}
                isLastAssistant={message.id === lastAssistantMessageId}
                workspaceRoot={workspaceRoot}
                strings={strings}
                onCopy={onCopy}
                onInsertCode={onInsertCode}
                onOpenFile={onOpenFile}
                onOpenExternal={onOpenExternal}
                onLoadOutput={onLoadOutput}
                onForkSideQuestion={onForkSideQuestion}
              />
            ))}

            {(!thread.isRunning || liveActivityExpanded) &&
              thread.trailingActivities.length > 0 && (
                <ActivityWorkLog
                  items={thread.trailingActivities}
                  collapsibleGroup={!thread.isRunning}
                  workspaceRoot={workspaceRoot}
                  strings={strings}
                  onOpenFile={onOpenFile}
                  onLoadOutput={onLoadOutput}
                />
              )}

            <PlanProgressCard
              activePlan={thread.activePlan}
              liveActivity={thread.liveActivity}
              isRunning={thread.isRunning}
              strings={strings}
              hasExpandableActivity={thread.trailingActivities.length > 0}
              activityExpanded={liveActivityExpanded}
              onToggleActivity={() => setLiveActivityExpanded((prev) => !prev)}
              onApprovePlan={onApprovePlan}
              onCopy={onCopy}
              onInsertCode={onInsertCode}
              onOpenFile={onOpenFile}
              onOpenExternal={onOpenExternal}
            />
          </div>
        )}
      </div>

      {(showScrollTop || showScrollBottom) && (
        <div className="pointer-events-none absolute right-3 bottom-3 z-20 flex flex-col items-center gap-1.5">
          {showScrollTop && (
            <Tooltip label={strings.scrollToTop} side="top" align="end">
              <button
                type="button"
                onClick={() => scrollToTop("smooth")}
                aria-label={strings.scrollToTop}
                className="anywork-popover pointer-events-auto inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-[var(--foreground)] opacity-85 transition-all hover:scale-105 hover:opacity-100"
              >
                <ArrowUpIcon aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>
          )}

          {showScrollBottom && (
            <Tooltip label={strings.scrollToBottom} side="top" align="end">
              <button
                type="button"
                onClick={() => scrollToBottom("smooth")}
                aria-label={strings.scrollToBottom}
                className="anywork-popover pointer-events-auto inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-[var(--foreground)] opacity-85 transition-all hover:scale-105 hover:opacity-100"
              >
                <ArrowDownIcon aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );
}
