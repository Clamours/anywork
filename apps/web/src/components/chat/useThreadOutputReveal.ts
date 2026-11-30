import type { LegendListRef } from "@legendapp/list/react";
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";

import type { TimelineEntry } from "../../session-logic";
import { useUiStateStore } from "../../uiStateStore";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  resolveThreadOutputRevealMatch,
  type ThreadOutputRevealMatch,
} from "./threadOutputReveal.logic";
import {
  clearThreadOutputReveal,
  useThreadOutputRevealStore,
  type ThreadOutputRevealRequest,
} from "./threadOutputRevealStore";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";

const MAX_REVEAL_HISTORY_PAGES = 12;
const OUTPUT_REVEAL_VIEW_MARGIN = 112;
const OUTPUT_REVEAL_HIGHLIGHT_MS = 1_800;

const REVEAL_CANCEL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "Escape",
]);

function locateRevealDomElement(
  viewport: HTMLElement,
  match: ThreadOutputRevealMatch,
): HTMLElement | null {
  const rowEl = viewport.querySelector<HTMLElement>(
    `[data-timeline-row-id="${CSS.escape(match.rowId)}"]`,
  );
  if (!rowEl) return null;
  if (match.deliverableKey) {
    const deliverableEl = rowEl.querySelector<HTMLElement>(
      `[data-deliverable-key="${CSS.escape(match.deliverableKey)}"]`,
    );
    if (deliverableEl) return deliverableEl;
  }
  if (match.changedFilePath) {
    const changedFileEl = rowEl.querySelector<HTMLElement>(
      `[data-changed-file-row="${CSS.escape(match.changedFilePath)}"]`,
    );
    if (changedFileEl) return changedFileEl;
    const changedFilesCard = rowEl.querySelector<HTMLElement>("[data-changed-files-state]");
    if (changedFilesCard) return changedFilesCard;
  }
  return rowEl;
}

function pulseOutputRevealElement(element: HTMLElement): void {
  if (typeof element.animate !== "function") return;
  const reducedMotion =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const highlightShadow = "0 0 0 2px color-mix(in srgb, var(--primary) 45%, transparent)";
  const highlightBg = "color-mix(in srgb, var(--primary) 10%, transparent)";
  const keyframes = reducedMotion
    ? [
        { boxShadow: highlightShadow, backgroundColor: highlightBg, offset: 0 },
        { boxShadow: highlightShadow, backgroundColor: highlightBg, offset: 0.78 },
        { boxShadow: "0 0 0 0 transparent", backgroundColor: "transparent", offset: 1 },
      ]
    : [
        { boxShadow: "0 0 0 0 transparent", backgroundColor: "transparent", offset: 0 },
        { boxShadow: highlightShadow, backgroundColor: highlightBg, offset: 0.16 },
        { boxShadow: highlightShadow, backgroundColor: highlightBg, offset: 0.72 },
        { boxShadow: "0 0 0 0 transparent", backgroundColor: "transparent", offset: 1 },
      ];
  element.animate(keyframes, {
    duration: OUTPUT_REVEAL_HIGHLIGHT_MS,
    easing: "ease-out",
  });
}

export function useThreadOutputReveal(input: {
  readonly request: ThreadOutputRevealRequest | null;
  readonly routeThreadKey: string;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly workspaceRoot: string | undefined;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly viewport: HTMLElement | null;
  readonly listReady: boolean;
  readonly syncing: boolean;
  readonly contentInsetEndAdjustment: number;
  readonly onManualNavigation: () => void;
  readonly historyControls?:
    | {
        readonly hasMoreHistory: boolean;
        readonly loading: boolean;
        readonly error: string | null;
        readonly onLoadEarlier: (throughEntryId?: string) => void;
      }
    | undefined;
}) {
  const {
    request,
    routeThreadKey,
    rows,
    timelineEntries,
    workspaceRoot,
    listRef,
    viewport,
    listReady,
    syncing,
    contentInsetEndAdjustment,
    onManualNavigation,
    historyControls,
  } = input;

  const pendingStoreRequestId = useThreadOutputRevealStore(
    (state) => state.pending?.requestId ?? null,
  );
  const activeRequest =
    request !== null && pendingStoreRequestId === request.requestId ? request : null;

  const hasMoreHistory = historyControls?.hasMoreHistory ?? false;
  const historyLoading = historyControls?.loading ?? false;
  const historyError = historyControls?.error ?? null;

  const resolution =
    activeRequest !== null
      ? resolveThreadOutputRevealMatch({
          target: activeRequest.target,
          rows,
          timelineEntries,
          workspaceRoot,
          hasMoreHistory,
        })
      : null;

  const match = resolution?._tag === "matched" ? resolution.match : null;
  const matchRowId = match?.rowId ?? null;
  const matchDeliverableKey = match?.deliverableKey ?? null;
  const matchChangedFilePath = match?.changedFilePath ?? null;
  const matchChangedFilesRunId = match?.changedFilesRunId ?? null;
  const matchRowIndex = matchRowId !== null ? rows.findIndex((row) => row.id === matchRowId) : -1;

  const pagedStateRef = useRef<{ requestId: number | null; cursors: Set<string>; pages: number }>({
    requestId: null,
    cursors: new Set(),
    pages: 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pages earlier thread history when an output's turn is outside the initial tail page
  useEffect(() => {
    if (!activeRequest) return;
    if (pagedStateRef.current.requestId !== activeRequest.requestId) {
      pagedStateRef.current = {
        requestId: activeRequest.requestId,
        cursors: new Set(),
        pages: 0,
      };
    }
    if (resolution === null || resolution._tag === "matched") return;
    if (resolution._tag === "not-found") {
      // Wait for initial thread sync to settle before giving up on an empty/loading thread.
      if (syncing || (timelineEntries.length === 0 && !listReady)) return;
      clearThreadOutputReveal(activeRequest.requestId);
      return;
    }
    if (!historyControls || !hasMoreHistory || historyLoading || historyError) {
      if (historyError !== null) {
        clearThreadOutputReveal(activeRequest.requestId);
      }
      return;
    }
    if (pagedStateRef.current.pages >= MAX_REVEAL_HISTORY_PAGES) {
      clearThreadOutputReveal(activeRequest.requestId);
      return;
    }
    const cursor = timelineEntries[0]?.id ?? "first";
    if (pagedStateRef.current.cursors.has(cursor)) return;
    pagedStateRef.current.cursors.add(cursor);
    pagedStateRef.current.pages += 1;
    historyControls.onLoadEarlier(activeRequest.target.entryId ?? undefined);
  }, [
    activeRequest,
    hasMoreHistory,
    historyControls,
    historyError,
    historyLoading,
    listReady,
    resolution,
    syncing,
    timelineEntries,
  ]);

  const releaseFollow = useEffectEvent(() => onManualNavigation());
  const readMatchRowIndex = useEffectEvent(() => matchRowIndex);
  const readContentInsetEndAdjustment = useEffectEvent(() => contentInsetEndAdjustment);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList to the matched output row/card, settles layout, and pulses a subtle highlight
  useEffect(() => {
    if (!activeRequest || matchRowId === null || !listReady) return;
    const list = listRef.current;
    if (!list) return;
    const initialIndex = list.getState?.()?.indexByKey(matchRowId) ?? readMatchRowIndex();
    if (initialIndex < 0) return;

    const resolvedMatch: ThreadOutputRevealMatch = {
      rowId: matchRowId,
      ...(matchDeliverableKey ? { deliverableKey: matchDeliverableKey } : {}),
      ...(matchChangedFilePath ? { changedFilePath: matchChangedFilePath } : {}),
      ...(matchChangedFilesRunId ? { changedFilesRunId: matchChangedFilesRunId } : {}),
    };
    const requestId = activeRequest.requestId;
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      clearThreadOutputReveal(requestId);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        REVEAL_CANCEL_KEYS.has(event.key) &&
        (event.key === "Escape" ||
          (event.target instanceof Node && viewport?.contains(event.target)))
      ) {
        cancel();
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0) cancel();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && viewport?.contains(event.target)) {
        cancel();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    viewport?.addEventListener("wheel", onWheel, { passive: true });
    viewport?.addEventListener("touchmove", cancel, { passive: true });
    viewport?.addEventListener("pointerdown", onPointerDown, true);

    // If the file lives inside a nested folder of ChangedFilesCard, expand that card's tree
    // so the exact file row is visible and highlighted.
    if (matchChangedFilesRunId && matchChangedFilePath?.includes("/")) {
      useUiStateStore
        .getState()
        .setThreadChangedFilesExpanded(routeThreadKey, matchChangedFilesRunId, true);
    }

    releaseFollow();

    const computeOffset = (scrollNode: HTMLElement): number | undefined => {
      const targetEl = locateRevealDomElement(scrollNode, resolvedMatch);
      if (!targetEl) return undefined;
      const targetRect = targetEl.getBoundingClientRect();
      if (targetRect.height <= 0 || scrollNode.clientHeight <= 0) return undefined;
      const scrollRect = scrollNode.getBoundingClientRect();
      const usableHeight = Math.max(0, scrollRect.height - readContentInsetEndAdjustment());
      const margin = Math.min(
        OUTPUT_REVEAL_VIEW_MARGIN,
        Math.max(24, (usableHeight - targetRect.height) / 3),
      );
      return Math.max(
        0,
        Math.min(
          measuredEndOffset(scrollNode),
          scrollNode.scrollTop + targetRect.top - scrollRect.top - margin,
        ),
      );
    };

    void list
      .scrollToIndex({
        index: initialIndex,
        animated: false,
        viewPosition: 0.35,
      })
      .then(async () => {
        if (cancelled) return;
        await settleListScroll(list, computeOffset, () => cancelled);
        if (cancelled) return;
        const scrollNode = list.getScrollableNode();
        const highlightedEl = scrollNode ? locateRevealDomElement(scrollNode, resolvedMatch) : null;
        if (highlightedEl) {
          pulseOutputRevealElement(highlightedEl);
        }
        clearThreadOutputReveal(requestId);
      });

    return () => {
      cancelled = true;
      document.removeEventListener("keydown", onKeyDown);
      viewport?.removeEventListener("wheel", onWheel);
      viewport?.removeEventListener("touchmove", cancel);
      viewport?.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [
    activeRequest,
    listReady,
    listRef,
    matchChangedFilePath,
    matchChangedFilesRunId,
    matchDeliverableKey,
    matchRowId,
    routeThreadKey,
    viewport,
  ]);

  const positioning = activeRequest !== null;

  return {
    positioning,
    alwaysRenderKeys: positioning && matchRowId !== null ? [matchRowId] : undefined,
    dataVersionKey: activeRequest ? `output-reveal:${activeRequest.requestId}` : null,
  };
}
