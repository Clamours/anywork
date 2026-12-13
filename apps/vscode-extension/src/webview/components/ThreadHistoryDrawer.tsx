import type { ProjectId, ThreadId } from "@t3tools/contracts";
import {
  ExternalLinkIcon,
  FolderPlusIcon,
  Loader2Icon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  SplitSquareHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import {
  isActiveThreadStatus,
  type ProjectSummary,
  type ThreadListItem,
} from "../../shared/protocol.ts";
import { formatRelativeTimestamp, type VscodeStrings } from "../i18n.ts";
import { Tooltip } from "./Tooltip.tsx";

function bucketThreadsByTime(
  threads: ReadonlyArray<ThreadListItem>,
  strings: VscodeStrings,
): ReadonlyArray<{ readonly label: string; readonly items: ReadonlyArray<ThreadListItem> }> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  const today: Array<ThreadListItem> = [];
  const yesterday: Array<ThreadListItem> = [];
  const earlier: Array<ThreadListItem> = [];

  for (const thread of threads) {
    const ts = Date.parse(thread.updatedAt);
    if (Number.isFinite(ts) && ts >= startOfToday) {
      today.push(thread);
    } else if (Number.isFinite(ts) && ts >= startOfYesterday) {
      yesterday.push(thread);
    } else {
      earlier.push(thread);
    }
  }

  const groups: Array<{ readonly label: string; readonly items: ReadonlyArray<ThreadListItem> }> =
    [];
  if (today.length > 0) groups.push({ label: strings.today, items: today });
  if (yesterday.length > 0) groups.push({ label: strings.yesterday, items: yesterday });
  if (earlier.length > 0) groups.push({ label: strings.earlier, items: earlier });
  return groups;
}

export function ThreadHistoryDrawer({
  projects,
  boundProjectId,
  workspaceName,
  threads,
  activeThreadId,
  autoFocusSearch,
  strings,
  onSelectProject,
  onCreateWorkspaceProject,
  onSelectThread,
  onOpenThreadInEditor,
  onNewThread,
  onClose,
}: {
  readonly projects: ReadonlyArray<ProjectSummary>;
  readonly boundProjectId: ProjectId | null;
  readonly workspaceName: string | null;
  readonly threads: ReadonlyArray<ThreadListItem>;
  readonly activeThreadId: ThreadId | null;
  readonly autoFocusSearch: boolean;
  readonly strings: VscodeStrings;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onCreateWorkspaceProject: () => void;
  readonly onSelectThread: (threadId: ThreadId) => void;
  readonly onOpenThreadInEditor: (threadId: ThreadId) => void;
  readonly onNewThread: () => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();

  const visibleThreads = threads.filter((thread) => {
    if (!normalizedQuery) return true;
    return (
      thread.title.toLowerCase().includes(normalizedQuery) ||
      thread.model.toLowerCase().includes(normalizedQuery)
    );
  });

  const groups = bucketThreadsByTime(visibleThreads, strings);

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-[var(--background)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <span className="text-[12px] font-medium text-[var(--foreground)]">{strings.history}</span>
        <div className="flex items-center gap-1">
          <Tooltip label={strings.newThread} side="bottom" align="end">
            <button
              type="button"
              onClick={() => {
                onNewThread();
                onClose();
              }}
              aria-label={strings.newThread}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              <PlusIcon aria-hidden="true" className="size-3.5" />
            </button>
          </Tooltip>
          <button
            type="button"
            onClick={onClose}
            aria-label={strings.close}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <XIcon aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <select
            value={boundProjectId ?? ""}
            onChange={(event) => {
              if (event.target.value) {
                onSelectProject(event.target.value as ProjectId);
              }
            }}
            aria-label={strings.projectLabel}
            className="min-w-0 flex-1 rounded-[8px] border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[12px] text-[var(--foreground)] outline-none focus:border-[var(--ring)]"
          >
            {projects.length === 0 && <option value="">{strings.noProjectBound}</option>}
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.title}
              </option>
            ))}
          </select>
          {workspaceName && (
            <Tooltip
              label={`${strings.createWorkspaceProject}: ${workspaceName}`}
              side="bottom"
              align="end"
            >
              <button
                type="button"
                onClick={onCreateWorkspaceProject}
                aria-label={strings.createWorkspaceProject}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <FolderPlusIcon aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>
          )}
        </div>

        <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1">
          <SearchIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
          />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={strings.searchThreads}
            autoFocus={autoFocusSearch}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2">
        {groups.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12px] text-[var(--muted-foreground)]">
            {strings.noThreadsYet}
          </div>
        ) : (
          <div className="space-y-3">
            {groups.map((group) => (
              <div key={group.label}>
                <div className="px-2 pb-1 text-[10.5px] font-semibold tracking-wide text-[var(--muted-foreground)] uppercase">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((thread) => {
                    const active = thread.id === activeThreadId;
                    const running = isActiveThreadStatus(thread.status);
                    return (
                      <div
                        key={thread.id}
                        className={`group flex items-center gap-1 rounded-[7px] transition-colors ${
                          active
                            ? "bg-[var(--secondary)] text-[var(--foreground)]"
                            : "hover:bg-[var(--accent)]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectThread(thread.id);
                            onClose();
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left"
                        >
                          {running ? (
                            <Loader2Icon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 animate-spin text-[var(--foreground)]"
                            />
                          ) : thread.isSideChat ? (
                            <SplitSquareHorizontalIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
                            />
                          ) : (
                            <MessageSquareIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12.5px] font-medium leading-snug">
                              {thread.title}
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                              <span className="truncate">{thread.model}</span>
                              <span>·</span>
                              <span className="shrink-0">
                                {formatRelativeTimestamp(thread.updatedAt, strings)}
                              </span>
                            </div>
                          </div>
                          {thread.hasPendingRequest && (
                            <span
                              aria-label={strings.approvalRequired}
                              className="size-2 shrink-0 rounded-full bg-[var(--warning)]"
                            />
                          )}
                        </button>
                        <Tooltip label={strings.openInEditor} side="top" align="end">
                          <button
                            type="button"
                            onClick={() => {
                              onOpenThreadInEditor(thread.id);
                              onClose();
                            }}
                            aria-label={strings.openInEditor}
                            className="mr-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] opacity-0 transition-opacity hover:bg-[var(--secondary)] hover:text-[var(--foreground)] group-hover:opacity-100"
                          >
                            <ExternalLinkIcon aria-hidden="true" className="size-3" />
                          </button>
                        </Tooltip>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
