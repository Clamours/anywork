import type { OfficeHostApp, ProjectId } from "@t3tools/contracts";
import {
  ChevronDownIcon,
  FolderIcon,
  HistoryIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
} from "lucide-react";

import type { OfficeProjectOption } from "../hosts/officeBridge.ts";
import type { AddinStrings } from "../lib/i18n.ts";
import { OfficeTooltip } from "./OfficeTooltip.tsx";
import { TaskPaneMenu, type TaskPaneMenuItem } from "./TaskPaneMenu.tsx";

export type BridgeConnectionStatus = "connecting" | "connected" | "disconnected" | "error";

const HEADER_ICON_BUTTON_CLASS =
  "inline-flex size-[28px] cursor-pointer items-center justify-center rounded-[var(--control-radius)] outline-none transition-all active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]";

export function ConnectionBar({
  hostApp,
  documentTitle,
  isLiveHost,
  status,
  environmentLabel,
  projects,
  boundProjectId,
  settingsOpen,
  historyOpen,
  hasMessages,
  strings,
  onSelectProject,
  onToggleSettings,
  onToggleHistory,
  onNewThread,
}: {
  readonly hostApp: OfficeHostApp;
  readonly documentTitle?: string;
  readonly isLiveHost: boolean;
  readonly status: BridgeConnectionStatus;
  readonly environmentLabel: string;
  readonly projects: ReadonlyArray<OfficeProjectOption>;
  readonly boundProjectId: ProjectId | null;
  readonly settingsOpen: boolean;
  readonly historyOpen: boolean;
  readonly hasMessages: boolean;
  readonly strings: AddinStrings;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onToggleSettings: () => void;
  readonly onToggleHistory: () => void;
  readonly onNewThread: () => void;
}) {
  const dotClass =
    status === "connected"
      ? "bg-[var(--success)]"
      : status === "connecting"
        ? "bg-[var(--warning)] office-live-pulse"
        : "bg-[var(--destructive)]";

  const statusLabel =
    status === "connected"
      ? environmentLabel
      : status === "connecting"
        ? strings.statusConnecting
        : status === "error"
          ? strings.statusError
          : strings.statusDisconnected;

  const activeProject = projects.find((project) => project.id === boundProjectId) ?? null;
  const projectMenuItems: Array<TaskPaneMenuItem> = projects.map((project) => ({
    id: project.id,
    label: project.title,
    icon: <FolderIcon aria-hidden="true" className="size-3.5" />,
  }));

  const resolvedTitle = documentTitle ?? strings.untitledDoc[hostApp];

  return (
    <header className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--background)] px-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <OfficeTooltip label={statusLabel} side="bottom" className="inline-flex shrink-0">
          <span
            role="status"
            aria-label={statusLabel}
            className="inline-flex size-4 items-center justify-center"
          >
            <span className={`size-1.5 rounded-full ${dotClass}`} />
          </span>
        </OfficeTooltip>

        <span className="min-w-0 shrink truncate text-[13px] font-medium tracking-[-0.01em] text-[var(--foreground)]">
          {resolvedTitle}
        </span>

        {!isLiveHost && (
          <span className="shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
            {strings.previewBadge}
          </span>
        )}

        {projects.length > 0 && (
          <TaskPaneMenu
            items={projectMenuItems}
            selectedId={boundProjectId}
            side="bottom"
            align="end"
            minWidthClass="min-w-[200px]"
            searchable
            searchPlaceholder={strings.searchProjectsPlaceholder}
            emptyLabel={strings.noMatchingProjects}
            ariaLabel={strings.spaceLabel}
            triggerClassName="group inline-flex h-[26px] max-w-[124px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--control-radius)] px-2 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
            triggerOpenClassName="bg-[var(--accent)] text-[var(--foreground)]"
            triggerClosedClassName="bg-[var(--muted)]/75 text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            triggerContent={
              <>
                <FolderIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                <span className="truncate">{activeProject?.title ?? strings.noSpace}</span>
                {projects.length > 1 && (
                  <ChevronDownIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 opacity-65 transition-transform duration-150 group-data-[popup-open=true]:rotate-180"
                  />
                )}
              </>
            }
            onSelect={(id) => {
              const next = projects.find((project) => project.id === id);
              if (next) onSelectProject(next.id);
            }}
          />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {status === "connected" && hasMessages && (
          <OfficeTooltip label={strings.newThread} side="bottom">
            <button
              type="button"
              onClick={onNewThread}
              aria-label={strings.newThread}
              className={`${HEADER_ICON_BUTTON_CLASS} text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]`}
            >
              <SquarePenIcon aria-hidden="true" className="size-3.5" />
            </button>
          </OfficeTooltip>
        )}
        {status === "connected" && (
          <OfficeTooltip label={strings.history} side="bottom">
            <button
              type="button"
              onClick={onToggleHistory}
              aria-label={strings.history}
              aria-pressed={historyOpen}
              className={`${HEADER_ICON_BUTTON_CLASS} ${
                historyOpen
                  ? "bg-[var(--accent)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              }`}
            >
              <HistoryIcon aria-hidden="true" className="size-3.5" />
            </button>
          </OfficeTooltip>
        )}
        <OfficeTooltip label={strings.connectionSettings} side="bottom">
          <button
            type="button"
            onClick={onToggleSettings}
            aria-label={strings.connectionSettings}
            aria-pressed={settingsOpen}
            className={`${HEADER_ICON_BUTTON_CLASS} ${
              settingsOpen
                ? "bg-[var(--accent)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <SlidersHorizontalIcon aria-hidden="true" className="size-3.5" />
          </button>
        </OfficeTooltip>
      </div>
    </header>
  );
}
