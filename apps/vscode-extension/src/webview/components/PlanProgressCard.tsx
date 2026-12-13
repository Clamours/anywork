import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  ListTodoIcon,
  Loader2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import type { ActivePlanView, LiveActivityView } from "../../shared/protocol.ts";
import type { VscodeStrings } from "../i18n.ts";
import type { FileRefTarget } from "../markdownParser.logic.ts";
import { MarkdownContent } from "./MarkdownContent.tsx";

function formatElapsedSeconds(startedAt: string, nowMs: number): string {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "";
  const secs = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

export function PlanProgressCard({
  activePlan,
  liveActivity,
  isRunning,
  strings,
  hasExpandableActivity = false,
  activityExpanded = false,
  onToggleActivity,
  onApprovePlan,
  onCopy,
  onInsertCode,
  onOpenFile,
  onOpenExternal,
}: {
  readonly activePlan: ActivePlanView | null;
  readonly liveActivity: LiveActivityView | null;
  readonly isRunning: boolean;
  readonly strings: VscodeStrings;
  readonly hasExpandableActivity?: boolean;
  readonly activityExpanded?: boolean;
  readonly onToggleActivity?: () => void;
  readonly onApprovePlan: () => void;
  readonly onCopy: (text: string) => void;
  readonly onInsertCode: (code: string) => void;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onOpenExternal: (url: string) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [planExpanded, setPlanExpanded] = useState(true);

  useEffect(() => {
    if (!isRunning || !liveActivity?.startedAt) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning, liveActivity?.startedAt]);

  const todoList = activePlan?.todoList;
  const proposedPlan = activePlan?.proposedPlan;

  if (!todoList && !proposedPlan && !liveActivity) return null;

  const elapsed = liveActivity?.startedAt
    ? formatElapsedSeconds(liveActivity.startedAt, nowMs)
    : "";

  return (
    <div className="space-y-2.5">
      {todoList && todoList.steps.length > 0 && (
        <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2.5">
          {todoList.explanation && (
            <div className="mb-2 text-[11.5px] font-medium text-[var(--muted-foreground)]">
              {todoList.explanation}
            </div>
          )}
          <ul className="m-0 list-none space-y-1.5 p-0">
            {todoList.steps.map((step) => (
              <li key={step.id} className="flex items-start gap-2 text-[12px] leading-[1.45]">
                <span className="mt-[2px] shrink-0">
                  {step.status === "completed" ? (
                    <CheckCircle2Icon
                      aria-hidden="true"
                      className="size-3.5 text-[var(--success)]/85"
                    />
                  ) : step.status === "running" ? (
                    <Loader2Icon
                      aria-hidden="true"
                      className="size-3.5 animate-spin text-[var(--foreground)]"
                    />
                  ) : (
                    <CircleIcon
                      aria-hidden="true"
                      className="size-3.5 text-[var(--muted-foreground)]/55"
                    />
                  )}
                </span>
                <span
                  className={
                    step.status === "completed"
                      ? "text-[var(--muted-foreground)]/75 line-through decoration-[var(--muted-foreground)]/35"
                      : step.status === "running"
                        ? "font-medium text-[var(--foreground)]"
                        : "text-[var(--foreground)]/80"
                  }
                >
                  {step.text}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {proposedPlan && (
        <div className="overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--card)]">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2">
            <button
              type="button"
              onClick={() => setPlanExpanded((prev) => !prev)}
              className="flex cursor-pointer items-center gap-1.5 text-[12px] font-semibold text-[var(--foreground)]"
            >
              <ListTodoIcon
                aria-hidden="true"
                className="size-3.5 text-[var(--muted-foreground)]"
              />
              <span>{strings.proposedPlan}</span>
              <ChevronRightIcon
                aria-hidden="true"
                className={`size-3.5 text-[var(--muted-foreground)] transition-transform ${
                  planExpanded ? "rotate-90" : ""
                }`}
              />
            </button>
            {!proposedPlan.streaming && !isRunning && (
              <button
                type="button"
                onClick={onApprovePlan}
                className="cursor-pointer rounded-[6px] bg-[var(--primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
              >
                {strings.approvePlan}
              </button>
            )}
          </div>
          {planExpanded && (
            <div className="max-h-[320px] overflow-y-auto px-3.5 py-2.5">
              <MarkdownContent
                text={proposedPlan.markdown}
                strings={strings}
                onCopy={onCopy}
                onInsertCode={onInsertCode}
                onOpenFile={onOpenFile}
                onOpenExternal={onOpenExternal}
              />
            </div>
          )}
        </div>
      )}

      {isRunning && liveActivity && (
        <button
          type="button"
          disabled={!hasExpandableActivity || !onToggleActivity}
          onClick={() => onToggleActivity?.()}
          aria-expanded={hasExpandableActivity ? activityExpanded : undefined}
          className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-1 py-0.5 text-left text-[12px] text-[var(--muted-foreground)] transition-colors ${
            hasExpandableActivity && onToggleActivity
              ? "cursor-pointer hover:text-[var(--foreground)]"
              : "cursor-default"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="anywork-pulse-dot size-1.5 shrink-0 rounded-full bg-[var(--foreground)]/65" />
            <span className="anywork-shimmer-text truncate">{liveActivity.label}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums opacity-75">
            {elapsed && <span>{elapsed}</span>}
            {hasExpandableActivity && (
              <ChevronRightIcon
                aria-hidden="true"
                className={`size-3 opacity-60 transition-transform ${
                  activityExpanded ? "rotate-90" : ""
                }`}
              />
            )}
          </div>
        </button>
      )}
    </div>
  );
}
