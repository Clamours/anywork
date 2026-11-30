import { useState } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronRightIcon,
  CompassIcon,
  FileTextIcon,
  Loader2Icon,
} from "lucide-react";
import type { OfficeAutomationOperation } from "@t3tools/contracts";
import {
  OFFICE_SUMMARY_MAX_STEPS,
  type CompactOfficeOperationStep,
} from "@t3tools/shared/officeToolSummary";

import type { AddinStrings } from "../lib/i18n.ts";
import type { OfficeCitationTarget } from "./markdownParser.logic.ts";

export interface OfficeOperationRecord {
  readonly id: string;
  readonly operation: OfficeAutomationOperation;
  /** Optional label override for non-Office tools synced from AnyWork App. */
  readonly customLabel?: string;
  readonly status: "running" | "done" | "error";
  /** Exact message (user or assistant) immediately preceding this tool call. */
  readonly anchorMessageId?: string;
  /** User message that initiated the turn (fallback anchor). */
  readonly anchorUserMessageId?: string;
  readonly targetLabel?: string;
  readonly targetNavigate?: OfficeCitationTarget;
  readonly detail?: string;
  readonly documentTitle?: string;
  readonly steps?: ReadonlyArray<CompactOfficeOperationStep>;
  readonly totalSteps?: number;
  readonly errorMessage?: string;
  /** Globally unique OfficeAutomationBroker request ID for exact 1:1 live reconciliation. */
  readonly officeRequestId?: string;
  /** Persisted OrchestrationV2TurnItem id for on-demand full step expansion. */
  readonly turnItemId?: string;
  /** Source thread ID for persisted turn items (supports inherited/forked threads). */
  readonly sourceThreadId?: string;
  /** True once full step details have been fetched on demand via getTurnItem. */
  readonly allStepsLoaded?: boolean;
  /** True while fetching full step details via getTurnItem. */
  readonly loadingSteps?: boolean;
}

export interface GroupedMessageOperations {
  readonly byMessageId: ReadonlyMap<string, ReadonlyArray<OfficeOperationRecord>>;
  readonly unanchored: ReadonlyArray<OfficeOperationRecord>;
}

/**
 * Resolve the exact message anchor for a newly arriving live Office operation so
 * tool calls interleave chronologically between assistant commentary and replies.
 * Empty streaming assistant placeholders are skipped so operations render above
 * text generated after the tool finishes.
 */
export function resolveOperationAnchor(
  messages: ReadonlyArray<{
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly text: string;
  }>,
): {
  readonly anchorMessageId?: string;
  readonly anchorUserMessageId?: string;
} {
  let anchorMessageId: string | undefined;
  let anchorUserMessageId: string | undefined;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (!candidate) continue;
    if (
      anchorMessageId === undefined &&
      (candidate.role === "user" || candidate.text.trim().length > 0)
    ) {
      anchorMessageId = candidate.id;
    }
    if (anchorUserMessageId === undefined && candidate.role === "user") {
      anchorUserMessageId = candidate.id;
    }
    if (anchorMessageId !== undefined && anchorUserMessageId !== undefined) {
      break;
    }
  }

  return {
    ...(anchorMessageId !== undefined ? { anchorMessageId } : {}),
    ...(anchorUserMessageId !== undefined ? { anchorUserMessageId } : {}),
  };
}

/**
 * Partition live Office operations by the exact message (user or assistant) that
 * immediately preceded each call so tool logs render inline in chronological order.
 */
export function groupOperationsByMessage(
  messages: ReadonlyArray<{ readonly id: string; readonly role: "user" | "assistant" }>,
  operations: ReadonlyArray<OfficeOperationRecord>,
): GroupedMessageOperations {
  const messageIds = new Set(messages.map((message) => message.id));
  const userMessageIds = new Set(
    messages.filter((message) => message.role === "user").map((message) => message.id),
  );
  const byMessageId = new Map<string, Array<OfficeOperationRecord>>();
  const unanchored: Array<OfficeOperationRecord> = [];

  const pushTo = (
    map: Map<string, Array<OfficeOperationRecord>>,
    key: string,
    op: OfficeOperationRecord,
  ) => {
    const bucket = map.get(key);
    if (bucket) {
      bucket.push(op);
    } else {
      map.set(key, [op]);
    }
  };

  for (const op of operations) {
    const directAnchor =
      op.anchorMessageId && messageIds.has(op.anchorMessageId)
        ? op.anchorMessageId
        : op.anchorUserMessageId && userMessageIds.has(op.anchorUserMessageId)
          ? op.anchorUserMessageId
          : undefined;

    if (directAnchor) {
      pushTo(byMessageId, directAnchor, op);
    } else {
      unanchored.push(op);
    }
  }

  return { byMessageId, unanchored };
}

export function InlineWorkLog({
  operations,
  strings,
  onNavigate,
  onLoadAllSteps,
}: {
  readonly operations: ReadonlyArray<OfficeOperationRecord>;
  readonly strings: AddinStrings;
  readonly onNavigate: (target: OfficeCitationTarget) => void;
  readonly onLoadAllSteps?: (entry: OfficeOperationRecord) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [expandedStepsByOpId, setExpandedStepsByOpId] = useState<Readonly<Record<string, boolean>>>(
    {},
  );

  if (operations.length === 0) return null;

  const activeRunning = operations.find((op) => op.status === "running");
  const hasError = operations.some((op) => op.status === "error");
  const singleOp = operations.length === 1 ? operations[0] : undefined;
  const singleErrorDetail =
    singleOp?.status === "error" && singleOp.errorMessage
      ? ` · ${singleOp.errorMessage.length > 60 ? `${singleOp.errorMessage.slice(0, 60)}…` : singleOp.errorMessage}`
      : "";

  const opDisplayName = (entry: OfficeOperationRecord) =>
    entry.customLabel ?? strings.operationLabel(entry.operation);

  const formatTarget = (label: string | undefined) =>
    label ? strings.formatTargetLabel(label) : undefined;

  const activeTarget = formatTarget(activeRunning?.targetLabel);
  const singleTarget = formatTarget(singleOp?.targetLabel);

  const summaryLabel = activeRunning
    ? `${opDisplayName(activeRunning)}${activeTarget ? ` · ${activeTarget}` : ""}`
    : singleOp
      ? `${opDisplayName(singleOp)}${singleTarget ? ` · ${singleTarget}` : ""}${singleOp.detail ? ` (${singleOp.detail})` : singleErrorDetail}`
      : strings.activityHeader(operations.length);

  const canExpand =
    operations.length > 1 ||
    Boolean(singleOp?.steps && singleOp.steps.length > 0) ||
    Boolean(singleOp?.targetNavigate) ||
    Boolean(singleOp?.errorMessage);

  return (
    <div className="flex flex-col gap-1 py-0.5">
      <button
        type="button"
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev);
        }}
        className={`group -ml-1 inline-flex w-fit max-w-full select-none items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[12.5px] text-[var(--secondary-label)] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]/70 ${
          canExpand
            ? "cursor-pointer hover:bg-[var(--accent)]/60 hover:text-[var(--foreground)]"
            : ""
        }`}
      >
        <span className="flex size-[18px] shrink-0 items-center justify-center">
          {activeRunning ? (
            <Loader2Icon
              aria-hidden="true"
              className="size-3.5 animate-spin text-[var(--secondary-label)]"
            />
          ) : hasError ? (
            <AlertCircleIcon aria-hidden="true" className="size-3.5 text-[var(--destructive)]" />
          ) : singleOp ? (
            <CheckIcon aria-hidden="true" className="size-3.5 text-[var(--success)]" />
          ) : (
            <FileTextIcon aria-hidden="true" className="size-3.5 text-[var(--secondary-label)]" />
          )}
        </span>
        <span className={`truncate ${activeRunning ? "live-tool-shine" : ""}`}>{summaryLabel}</span>
        {canExpand && (
          <ChevronRightIcon
            aria-hidden="true"
            className={`size-3 shrink-0 opacity-55 transition-transform duration-150 group-hover:opacity-100 ${
              expanded ? "rotate-90" : ""
            }`}
          />
        )}
      </button>

      {expanded && (
        <div className="ml-2 flex flex-col gap-0.5 border-l border-[var(--border)] pl-3">
          {operations.map((entry) => {
            const allSteps = entry.steps ?? [];
            const isStepsExpanded = expandedStepsByOpId[entry.id] === true;
            const visibleSteps =
              entry.allStepsLoaded && !isStepsExpanded && allSteps.length > OFFICE_SUMMARY_MAX_STEPS
                ? allSteps.slice(0, OFFICE_SUMMARY_MAX_STEPS)
                : allSteps;
            const totalSteps = Math.max(entry.totalSteps ?? allSteps.length, allSteps.length);
            const hiddenStepCount = Math.max(0, totalSteps - visibleSteps.length);
            const canFetchFullSteps =
              hiddenStepCount > 0 &&
              (entry.allStepsLoaded === true || Boolean(onLoadAllSteps && entry.turnItemId));
            const canCollapseSteps =
              entry.allStepsLoaded === true &&
              isStepsExpanded &&
              allSteps.length > OFFICE_SUMMARY_MAX_STEPS;
            const entryTarget = formatTarget(entry.targetLabel);
            return (
              <div key={entry.id} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2 rounded-[6px] px-1.5 py-1 text-[12px] text-[var(--secondary-label)] transition-colors hover:bg-[var(--accent)]/55 hover:text-[var(--foreground)]">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {entry.status === "running" ? (
                      <Loader2Icon aria-hidden="true" className="size-3 shrink-0 animate-spin" />
                    ) : entry.status === "done" ? (
                      <CheckIcon
                        aria-hidden="true"
                        className="size-3 shrink-0 text-[var(--success)]"
                      />
                    ) : (
                      <AlertCircleIcon
                        aria-hidden="true"
                        className="size-3 shrink-0 text-[var(--destructive)]"
                      />
                    )}
                    <span
                      className={`truncate ${entry.status === "running" ? "live-tool-shine" : ""}`}
                    >
                      {opDisplayName(entry)}
                    </span>
                    {entryTarget && (
                      <span className="shrink-0 rounded-[5px] bg-[var(--accent)] px-1.5 py-px font-mono tabular-nums text-[10.5px] font-medium text-[var(--foreground)]">
                        {entryTarget}
                      </span>
                    )}
                    {entry.detail && (
                      <span className="truncate text-[11px] opacity-80">{entry.detail}</span>
                    )}
                    {entry.errorMessage && (
                      <span className="truncate text-[11px] text-[var(--destructive)]">
                        {entry.errorMessage}
                      </span>
                    )}
                  </div>

                  {entry.targetNavigate && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => onNavigate(entry.targetNavigate!)}
                        className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                      >
                        <CompassIcon aria-hidden="true" className="size-3" />
                        <span>{strings.jump}</span>
                      </button>
                    </div>
                  )}
                </div>

                {visibleSteps.length > 0 && (
                  <div className="ml-3.5 flex flex-col gap-0.5 border-l border-[var(--border-subtle)] pl-2.5 pb-0.5 text-[11px] text-[var(--muted-foreground)]">
                    {(() => {
                      const seenStepKeys = new Map<string, number>();
                      return visibleSteps.map((step) => {
                        const baseKey = `${entry.id}:${step.op}:${step.targetLabel ?? ""}:${step.summary}`;
                        const occurrence = (seenStepKeys.get(baseKey) ?? 0) + 1;
                        seenStepKeys.set(baseKey, occurrence);
                        const stepTarget = formatTarget(step.targetLabel);
                        return (
                          <div
                            key={`${baseKey}#${occurrence}`}
                            className="flex min-w-0 items-baseline gap-1.5"
                          >
                            {stepTarget && (
                              <span className="shrink-0 font-mono font-medium tabular-nums text-[var(--foreground)]/80">
                                {stepTarget}
                              </span>
                            )}
                            <span className="min-w-0 truncate">
                              {strings.formatOperationStep(step)}
                            </span>
                          </div>
                        );
                      });
                    })()}
                    {entry.loadingSteps ? (
                      <span className="inline-flex items-center gap-1 pt-0.5 text-[10.5px] opacity-80">
                        <Loader2Icon aria-hidden="true" className="size-2.5 animate-spin" />
                        <span>{strings.loadingSteps}</span>
                      </span>
                    ) : canFetchFullSteps ? (
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedStepsByOpId((prev) => ({ ...prev, [entry.id]: true }));
                          if (!entry.allStepsLoaded) {
                            onLoadAllSteps?.(entry);
                          }
                        }}
                        className="w-fit cursor-pointer pt-0.5 text-left text-[10.5px] font-medium text-[var(--foreground)]/75 underline-offset-2 transition-colors hover:text-[var(--foreground)] hover:underline"
                      >
                        {strings.showAllSteps(totalSteps)}
                      </button>
                    ) : hiddenStepCount > 0 ? (
                      <span className="text-[10.5px] opacity-75">
                        {strings.moreSteps(hiddenStepCount)}
                      </span>
                    ) : canCollapseSteps ? (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedStepsByOpId((prev) => ({ ...prev, [entry.id]: false }))
                        }
                        className="w-fit cursor-pointer pt-0.5 text-left text-[10.5px] font-medium text-[var(--muted-foreground)] underline-offset-2 transition-colors hover:text-[var(--foreground)] hover:underline"
                      >
                        {strings.showFewerSteps}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
