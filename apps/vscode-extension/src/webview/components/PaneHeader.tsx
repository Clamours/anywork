import type { ThreadId } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CornerUpLeftIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SplitSquareHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ConnectionStatus, PaneKind, ThreadViewState } from "../../shared/protocol.ts";
import type { VscodeStrings } from "../i18n.ts";
import { AnyWorkLogo } from "./ProviderIcon.tsx";
import { Tooltip } from "./Tooltip.tsx";

function ConnectionDot({ status }: { readonly status: ConnectionStatus }) {
  const color =
    status === "connected"
      ? "bg-[var(--success)]"
      : status === "connecting"
        ? "bg-[var(--warning)] anywork-pulse-dot"
        : "bg-[var(--destructive)]";
  return (
    <span aria-hidden="true" className={`inline-block size-1.5 shrink-0 rounded-full ${color}`} />
  );
}

export function PaneHeader({
  paneKind,
  connectionStatus,
  environmentLabel,
  thread,
  historyOpen,
  strings,
  onToggleHistory,
  onOpenSearch,
  onNewThread,
  onOpenSideQuestion,
  onSwitchSideChat,
  onOpenParentThread,
  onOpenInEditor,
  onMergeSideChat,
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  onToggleConnection,
  onReconnect,
}: {
  readonly paneKind: PaneKind;
  readonly connectionStatus: ConnectionStatus;
  readonly environmentLabel: string;
  readonly thread: ThreadViewState;
  readonly historyOpen: boolean;
  readonly strings: VscodeStrings;
  readonly onToggleHistory: () => void;
  readonly onOpenSearch: () => void;
  readonly onNewThread: () => void;
  readonly onOpenSideQuestion: () => void;
  readonly onSwitchSideChat: (threadId: ThreadId) => void;
  readonly onOpenParentThread: (threadId: ThreadId) => void;
  readonly onOpenInEditor: () => void;
  readonly onMergeSideChat: (threadId: ThreadId) => void;
  readonly onRenameThread: (threadId: ThreadId) => void;
  readonly onArchiveThread: (threadId: ThreadId) => void;
  readonly onDeleteThread: (threadId: ThreadId) => void;
  readonly onToggleConnection: () => void;
  readonly onReconnect: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [menuOpen]);

  const isDedicatedSidePane = paneKind === "side_question";

  if (isDedicatedSidePane) {
    return (
      <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--background)]">
        {thread.sideChats.length > 0 && (
          <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-2 py-1">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {thread.sideChats.map((chat) => {
                const active = chat.id === thread.threadId;
                return (
                  <button
                    key={chat.id}
                    type="button"
                    onClick={() => onSwitchSideChat(chat.id)}
                    className={`flex max-w-[160px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11.5px] transition-colors ${
                      active
                        ? "bg-[var(--secondary)] font-medium text-[var(--foreground)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                    }`}
                  >
                    <span className="truncate">{chat.title}</span>
                  </button>
                );
              })}
            </div>
            <Tooltip label={strings.openSideQuestion} side="bottom" align="end">
              <button
                type="button"
                onClick={onOpenSideQuestion}
                aria-label={strings.openSideQuestion}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <PlusIcon aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>
          </div>
        )}

        <div className="flex h-9 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-[12px] font-semibold text-[var(--foreground)]">
              {strings.sideQuestion}:
            </span>
            <span className="truncate text-[12px] text-[var(--muted-foreground)]">
              {thread.title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {thread.threadId && thread.parentThreadId && (
              <Tooltip label={strings.mergeToParent} side="bottom" align="end">
                <button
                  type="button"
                  onClick={() => onMergeSideChat(thread.threadId!)}
                  aria-label={strings.mergeToParent}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                >
                  <CornerUpLeftIcon aria-hidden="true" className="size-3.5" />
                </button>
              </Tooltip>
            )}
            {thread.threadId && (
              <Tooltip label={strings.renameThread} side="bottom" align="end">
                <button
                  type="button"
                  onClick={() => onRenameThread(thread.threadId!)}
                  aria-label={strings.renameThread}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                >
                  <PencilIcon aria-hidden="true" className="size-3.5" />
                </button>
              </Tooltip>
            )}
            {thread.sideChats.length === 0 && (
              <Tooltip label={strings.openSideQuestion} side="bottom" align="end">
                <button
                  type="button"
                  onClick={onOpenSideQuestion}
                  aria-label={strings.openSideQuestion}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                >
                  <PlusIcon aria-hidden="true" className="size-3.5" />
                </button>
              </Tooltip>
            )}
            {thread.threadId && (
              <Tooltip label={strings.deleteThread} side="bottom" align="end">
                <button
                  type="button"
                  onClick={() => onDeleteThread(thread.threadId!)}
                  aria-label={strings.deleteThread}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--destructive-surface)] hover:text-[var(--destructive)]"
                >
                  <Trash2Icon aria-hidden="true" className="size-3.5" />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--background)]">
      <div className="flex h-9 items-center justify-between gap-1.5 px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {paneKind === "editor" && (
            <div className="flex shrink-0 items-center gap-1.5 pr-1">
              <AnyWorkLogo className="size-3.5 text-[var(--foreground)]" />
              <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--foreground)]">
                {strings.appName}
              </span>
            </div>
          )}

          <Tooltip label={strings.history} side="bottom" align="start" disabled={historyOpen}>
            <button
              type="button"
              onClick={onToggleHistory}
              aria-label={strings.history}
              aria-pressed={historyOpen}
              className={`inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] transition-colors ${
                historyOpen
                  ? "bg-[var(--accent)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              }`}
            >
              <PanelLeftIcon aria-hidden="true" className="size-3.5" />
            </button>
          </Tooltip>

          <Tooltip label={strings.searchThreads} side="bottom" align="start" disabled={historyOpen}>
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label={strings.searchThreads}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              <SearchIcon aria-hidden="true" className="size-3.5" />
            </button>
          </Tooltip>

          <span className="min-w-0 flex-1 truncate pl-1 text-[12px] text-[var(--muted-foreground)]">
            {thread.threadId ? thread.title : strings.newThread}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {paneKind === "editor" && (
            <>
              <Tooltip label={strings.openSideQuestion} side="bottom" align="end">
                <button
                  type="button"
                  onClick={onOpenSideQuestion}
                  aria-label={strings.openSideQuestion}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                >
                  <SplitSquareHorizontalIcon aria-hidden="true" className="size-3.5" />
                </button>
              </Tooltip>

              <Tooltip label={strings.newThread} side="bottom" align="end">
                <button
                  type="button"
                  onClick={onNewThread}
                  aria-label={strings.newThread}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                >
                  <PlusIcon aria-hidden="true" className="size-3.5" />
                </button>
              </Tooltip>
            </>
          )}

          <div ref={menuRef} className="relative">
            <Tooltip label={strings.moreActions} side="bottom" align="end" disabled={menuOpen}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-label={strings.moreActions}
                aria-expanded={menuOpen}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <MoreHorizontalIcon aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>

            {menuOpen && (
              <div className="anywork-popover absolute top-full right-0 z-50 mt-1.5 w-[204px] rounded-[12px] p-1">
                <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)]">
                  <ConnectionDot status={connectionStatus} />
                  <span className="truncate">{environmentLabel}</span>
                </div>

                {paneKind === "sidebar" && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenInEditor();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                  >
                    <ExternalLinkIcon
                      aria-hidden="true"
                      className="size-3.5 text-[var(--muted-foreground)]"
                    />
                    <span>{strings.openInEditor}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleConnection();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                >
                  <PlugIcon
                    aria-hidden="true"
                    className="size-3.5 text-[var(--muted-foreground)]"
                  />
                  <span>{strings.connectionSettings}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onReconnect();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                >
                  <RefreshCwIcon
                    aria-hidden="true"
                    className="size-3.5 text-[var(--muted-foreground)]"
                  />
                  <span>{strings.reconnect}</span>
                </button>

                {thread.threadId && (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onRenameThread(thread.threadId!);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                    >
                      <PencilIcon
                        aria-hidden="true"
                        className="size-3.5 text-[var(--muted-foreground)]"
                      />
                      <span>{strings.renameThread}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onArchiveThread(thread.threadId!);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                    >
                      <ArchiveIcon
                        aria-hidden="true"
                        className="size-3.5 text-[var(--muted-foreground)]"
                      />
                      <span>{strings.archiveThread}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onDeleteThread(thread.threadId!);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] text-[var(--destructive)] hover:bg-[var(--destructive-surface)]"
                    >
                      <Trash2Icon aria-hidden="true" className="size-3.5" />
                      <span>{strings.deleteThread}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {thread.isSideChat && (
        <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px]">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 rounded-[4px] bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
              {strings.sideQuestion}
            </span>
            {thread.parentThreadId && (
              <button
                type="button"
                onClick={() => onOpenParentThread(thread.parentThreadId!)}
                className="inline-flex min-w-0 cursor-pointer items-center gap-1 truncate text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                <ArrowLeftIcon aria-hidden="true" className="size-3 shrink-0" />
                <span className="truncate">{thread.parentThreadTitle || strings.backToParent}</span>
              </button>
            )}
          </div>
          {thread.threadId && thread.parentThreadId && (
            <Tooltip label={strings.mergeToParent} side="bottom" align="end">
              <button
                type="button"
                onClick={() => onMergeSideChat(thread.threadId!)}
                aria-label={strings.mergeToParent}
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <CornerUpLeftIcon aria-hidden="true" className="size-3" />
              </button>
            </Tooltip>
          )}
        </div>
      )}
    </header>
  );
}
