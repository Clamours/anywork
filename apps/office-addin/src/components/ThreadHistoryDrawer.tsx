import { useEffect, useMemo, useRef, useState } from "react";
import {
  FileSpreadsheetIcon,
  FileTextIcon,
  MessageSquareIcon,
  PlusIcon,
  PresentationIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import type { OfficeHostApp, ThreadId } from "@t3tools/contracts";

import type { OfficeThreadSummary } from "../hosts/officeBridge.ts";
import { threadMatchesOfficeDocument } from "../hosts/officeThreadSync.logic.ts";
import type { AddinStrings } from "../lib/i18n.ts";
import { OfficeTooltip } from "./OfficeTooltip.tsx";

function OfficeDocIcon({ hostApp }: { readonly hostApp: OfficeHostApp }) {
  switch (hostApp) {
    case "excel":
      return (
        <FileSpreadsheetIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-[var(--host-excel)]"
        />
      );
    case "word":
      return (
        <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0 text-[var(--host-word)]" />
      );
    case "powerpoint":
      return (
        <PresentationIcon aria-hidden="true" className="size-3.5 shrink-0 text-[var(--host-ppt)]" />
      );
  }
}

function formatCompactThreadTime(isoDate: string): string {
  const timestamp = Date.parse(isoDate);
  if (!Number.isFinite(timestamp)) return "";
  const deltaSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (deltaSeconds < 60) return "1m";
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

export function ThreadHistoryDrawer({
  threads,
  activeThreadId,
  hostApp,
  documentTitle,
  documentUrl,
  strings,
  onSelectThread,
  onNewThread,
  onClose,
}: {
  readonly threads: ReadonlyArray<OfficeThreadSummary>;
  readonly activeThreadId: ThreadId | null;
  readonly hostApp: OfficeHostApp;
  readonly documentTitle?: string;
  readonly documentUrl?: string;
  readonly strings: AddinStrings;
  readonly onSelectThread: (threadId: ThreadId) => void;
  readonly onNewThread: () => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (threads.length === 0) return;
    const frame = window.requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [threads.length]);

  const filteredThreads = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return threads;
    return threads.filter((thread) => {
      if (thread.title.toLowerCase().includes(trimmed)) return true;
      return (
        thread.officeDocuments?.some((doc) => doc.documentTitle.toLowerCase().includes(trimmed)) ??
        false
      );
    });
  }, [threads, query]);

  const docTarget = {
    hostApp,
    ...(documentTitle ? { documentTitle } : {}),
    ...(documentUrl ? { documentUrl } : {}),
  };
  const currentDocThreads = filteredThreads.filter((thread) =>
    threadMatchesOfficeDocument(thread, docTarget),
  );
  const currentDocIds = new Set(currentDocThreads.map((thread) => thread.id));
  const otherThreads = filteredThreads.filter((thread) => !currentDocIds.has(thread.id));

  const renderRow = (thread: OfficeThreadSummary, showDocTag: boolean) => {
    const isActive = thread.id === activeThreadId;
    const primaryDoc = thread.officeDocuments?.[0];
    const timeLabel = formatCompactThreadTime(thread.updatedAt);
    return (
      <button
        key={thread.id}
        type="button"
        onClick={() => {
          onSelectThread(thread.id);
          onClose();
        }}
        className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-[var(--control-radius)] px-2.5 py-2 text-left text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] ${
          isActive
            ? "bg-[var(--accent)] font-medium text-[var(--foreground)]"
            : "text-[var(--foreground)]/85 hover:bg-[var(--accent)]/70 hover:text-[var(--foreground)]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {primaryDoc ? (
            <OfficeDocIcon hostApp={primaryDoc.hostApp} />
          ) : (
            <MessageSquareIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
            />
          )}
          <span className="min-w-0 flex-1 truncate">{thread.title}</span>
          {timeLabel && (
            <span className="shrink-0 tabular-nums text-[10.5px] font-normal text-[var(--muted-foreground)]/80">
              {timeLabel}
            </span>
          )}
        </div>
        {showDocTag && primaryDoc && (
          <span className="truncate pl-5.5 text-[11px] font-normal text-[var(--muted-foreground)]">
            {primaryDoc.documentTitle}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-label={strings.historyTitle}
      className="absolute inset-0 z-30 flex flex-col bg-[var(--background)]"
    >
      <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <span className="text-[13px] font-medium text-[var(--foreground)]">
          {strings.historyTitle}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onNewThread();
              onClose();
            }}
            className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border border-[var(--input)] bg-[var(--popover)] px-2.5 text-[11.5px] font-medium text-[var(--foreground)] outline-none transition-all hover:bg-[var(--accent)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
            <span>{strings.newThread}</span>
          </button>
          <OfficeTooltip label={strings.close} side="bottom">
            <button
              type="button"
              onClick={onClose}
              aria-label={strings.close}
              className="inline-flex size-[28px] cursor-pointer items-center justify-center rounded-[var(--control-radius)] text-[var(--muted-foreground)] outline-none transition-all hover:bg-[var(--accent)] hover:text-[var(--foreground)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </button>
          </OfficeTooltip>
        </div>
      </div>

      {threads.length > 0 && (
        <div className="shrink-0 px-3 pt-2.5">
          <div className="flex h-[32px] items-center gap-2 border-b border-[var(--border)] pb-1.5 transition-colors focus-within:border-[var(--ring)]">
            <SearchIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
            />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={strings.searchThreadsPlaceholder}
              aria-label={strings.searchThreadsPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--foreground)] placeholder:text-[var(--placeholder)] focus:outline-none"
            />
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={strings.close}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <XIcon aria-hidden="true" className="size-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-2.5">
        {threads.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12.5px] text-[var(--muted-foreground)]">
            {strings.historyEmpty}
          </div>
        ) : filteredThreads.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12.5px] text-[var(--muted-foreground)]">
            {strings.noMatchingThreads}
          </div>
        ) : (
          <>
            {currentDocThreads.length > 0 && (
              <div className="flex flex-col gap-0.5">
                <span className="px-2.5 pb-1 text-[11px] font-medium text-[var(--muted-foreground)]">
                  {strings.historyCurrentDoc}
                </span>
                {currentDocThreads.map((thread) => renderRow(thread, false))}
              </div>
            )}
            {otherThreads.length > 0 && (
              <div className="flex flex-col gap-0.5">
                {currentDocThreads.length > 0 && (
                  <span className="px-2.5 pb-1 text-[11px] font-medium text-[var(--muted-foreground)]">
                    {strings.historyOtherChats}
                  </span>
                )}
                {otherThreads.map((thread) => renderRow(thread, true))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
