import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import {
  DOCX_OUTLINE_DRAWER_WIDTH,
  DOCX_OUTLINE_TAB_WIDTH,
  type DocxOutlineHeading,
} from "./docxOutline.logic";

const DOCUMENT_CHANGE_REFRESH_DEBOUNCE_MS = 300;
const IDLE_PREFETCH_FALLBACK_MS = 120;

const DOCUMENT_KEY_IDS = new WeakMap<object, number>();
let nextDocumentKeyId = 1;

function resolveOutlineInstanceKey(documentKey: unknown): string {
  if (
    documentKey !== null &&
    (typeof documentKey === "object" || typeof documentKey === "function")
  ) {
    let id = DOCUMENT_KEY_IDS.get(documentKey);
    if (id === undefined) {
      id = nextDocumentKeyId;
      nextDocumentKeyId += 1;
      DOCUMENT_KEY_IDS.set(documentKey, id);
    }
    return `obj:${id}`;
  }
  return `prim:${String(documentKey)}`;
}

export interface DocxOutlinePanelProps {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly documentKey: unknown;
  readonly readHeadings: () => Promise<ReadonlyArray<DocxOutlineHeading> | null>;
  readonly onSelectHeading: (paraId: string) => void;
  readonly subscribeDocumentChange?: (listener: () => void) => () => void;
}

function stopSurfaceEvent(event: MouseEvent | PointerEvent | KeyboardEvent | SyntheticEvent): void {
  event.stopPropagation();
}

function headingsEqual(
  left: ReadonlyArray<DocxOutlineHeading>,
  right: ReadonlyArray<DocxOutlineHeading>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.paraId !== b.paraId ||
      a.text !== b.text ||
      a.level !== b.level ||
      a.displayDepth !== b.displayDepth
    ) {
      return false;
    }
  }
  return true;
}

function measureViewportTopOffset(host: HTMLElement): number {
  const viewport = host.querySelector<HTMLElement>(".docx-editor__viewport");
  if (!viewport) return 0;
  const hostRect = host.getBoundingClientRect();
  const viewportRect = viewport.getBoundingClientRect();
  return Math.max(0, Math.round(viewportRect.top - hostRect.top));
}

function isDocxCanvasReady(host: HTMLElement): boolean {
  return host.querySelector("[data-docx-pages-host]") !== null;
}

function DocxOutlinePanelInner(props: Omit<DocxOutlinePanelProps, "documentKey">) {
  const gt = useGT();

  const [open, setOpen] = useState(false);
  const [surfaceReady, setSurfaceReady] = useState(false);
  const [topOffset, setTopOffset] = useState(0);
  const [status, setStatus] = useState<"idle" | "loading" | "ready">("idle");
  const [headings, setHeadings] = useState<ReadonlyArray<DocxOutlineHeading>>([]);
  const [activeParaId, setActiveParaId] = useState<string | null>(null);

  const dirtyRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const requestSeqRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOpen = useStableCallback(() => open);
  const getStatus = useStableCallback(() => status);
  const readHeadings = useStableCallback(props.readHeadings);
  const onSelectHeading = useStableCallback(props.onSelectHeading);

  const loadHeadings = useStableCallback(async (options?: { readonly showSpinner?: boolean }) => {
    if (!dirtyRef.current && getStatus() === "ready") return;
    if (inFlightRef.current) {
      await inFlightRef.current;
      return;
    }

    const seq = ++requestSeqRef.current;
    if (options?.showSpinner && getStatus() !== "ready") {
      setStatus("loading");
    }

    const task = (async () => {
      const next = await readHeadings();
      if (seq !== requestSeqRef.current) return;
      if (next === null) {
        if (getStatus() === "loading") {
          setStatus("idle");
        }
        return;
      }
      dirtyRef.current = false;
      setHeadings((prev) => (headingsEqual(prev, next) ? prev : next));
      setStatus("ready");
    })().finally(() => {
      if (inFlightRef.current === task) {
        inFlightRef.current = null;
      }
    });

    inFlightRef.current = task;
    await task;
  });

  // Track when BetterOffice's canvas viewport mounts and align our overlay strictly below the toolbar.
  // Runs in useEffect (not useLayoutEffect) because parent `hostRef` attaches after child layout effects.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure BetterOffice's viewport offset and canvas readiness from host DOM geometry.
  useEffect(() => {
    const host = props.hostRef.current;
    if (!host) return;

    let observedViewport: HTMLElement | null = null;
    let stopViewportResize: (() => void) | null = null;
    let frameId: number | null = null;

    const syncGeometry = () => {
      const ready = isDocxCanvasReady(host);
      setSurfaceReady((prev) => (prev === ready ? prev : ready));

      const nextViewport = host.querySelector<HTMLElement>(".docx-editor__viewport");
      if (nextViewport !== observedViewport) {
        stopViewportResize?.();
        stopViewportResize = null;
        observedViewport = nextViewport;
        if (observedViewport) {
          stopViewportResize = observeResize(observedViewport, scheduleSync);
        }
      }

      const nextTop = measureViewportTopOffset(host);
      setTopOffset((prev) => (prev === nextTop ? prev : nextTop));
    };

    const scheduleSync = () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        syncGeometry();
      });
    };

    const stopHostResize = observeResize(host, scheduleSync);
    const mutationObserver =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            if (isDocxCanvasReady(host)) {
              syncGeometry();
              mutationObserver?.disconnect();
            }
          })
        : null;

    syncGeometry();
    if (!isDocxCanvasReady(host)) {
      mutationObserver?.observe(host, { childList: true, subtree: true });
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      stopHostResize();
      stopViewportResize?.();
      mutationObserver?.disconnect();
    };
  }, [props.hostRef]);

  // Prefetch headings during browser idle time once the document canvas is ready so opening the
  // outline panel renders cached headings immediately on click with zero worker round-trip.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Schedule idle worker prefetch of document headings once the canvas is ready.
  useEffect(() => {
    if (!surfaceReady) return;

    let cancelled = false;
    const run = () => {
      if (!cancelled) {
        void loadHeadings();
      }
    };

    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      const idleId = window.requestIdleCallback(run, { timeout: 600 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(idleId);
      };
    }

    const timerId = setTimeout(run, IDLE_PREFETCH_FALLBACK_MS);
    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [surfaceReady, loadHeadings]);

  // Refresh headings lazily when the user edits the document.
  const subscribeDocumentChange = props.subscribeDocumentChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to imperative document-change notifications without re-rendering WordDocument.
  useEffect(() => {
    if (!subscribeDocumentChange) return;
    return subscribeDocumentChange(() => {
      dirtyRef.current = true;
      if (!isOpen()) return;
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        if (isOpen()) {
          void loadHeadings();
        }
      }, DOCUMENT_CHANGE_REFRESH_DEBOUNCE_MS);
    });
  }, [subscribeDocumentChange, isOpen, loadHeadings]);

  // Clean up pending debounce timers and in-flight requests on unmount.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear pending debounced refresh timer on unmount.
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, []);

  // Dismiss the outline drawer on Escape unless focus is in another surface outside the Word host.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bind Escape key dismissal while the outline drawer is open.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      const host = props.hostRef.current;
      const active = document.activeElement instanceof Node ? document.activeElement : null;
      const focusedOutsideHost =
        host !== null &&
        active !== null &&
        active !== document.body &&
        active !== document.documentElement &&
        !host.contains(active);
      if (focusedOutsideHost) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, props.hostRef]);

  if (!surfaceReady) return null;

  const outlineShortLabel = gt("Outline", {
    $context: "short label on the left-edge tab and header for the Word document outline",
  });
  const documentOutlineLabel = gt("Document outline");
  const closeOutlineLabel = gt("Close outline");

  const handleToggle = () => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen && (dirtyRef.current || status !== "ready")) {
      void loadHeadings({ showSpinner: true });
    }
  };

  const handleClose = () => {
    setOpen(false);
  };

  const handleHeadingClick = (paraId: string) => {
    setActiveParaId(paraId);
    onSelectHeading(paraId);
  };

  return (
    <div
      data-testid="docx-outline-surface"
      data-open={open ? "true" : "false"}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 overflow-hidden font-sans"
      style={{ top: topOffset }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="docx-outline-trigger"
              aria-label={documentOutlineLabel}
              aria-expanded={open}
              aria-hidden={open}
              tabIndex={open ? -1 : 0}
              onPointerDown={stopSurfaceEvent}
              onPointerUp={stopSurfaceEvent}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.stopPropagation();
                handleToggle();
              }}
              className={cn(
                "absolute top-1/2 left-0 flex min-h-12 -translate-y-1/2 cursor-pointer items-center justify-center rounded-r-md border border-l-0 border-border bg-popover py-2.5 text-muted-foreground shadow-xs transition-[opacity,background-color,color] duration-150 select-none hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none motion-reduce:transition-none",
                open ? "pointer-events-none opacity-0" : "pointer-events-auto opacity-100",
              )}
              style={{ width: DOCX_OUTLINE_TAB_WIDTH }}
            >
              <span className="text-2xs leading-none font-medium tracking-widest [writing-mode:vertical-rl]">
                {outlineShortLabel}
              </span>
            </button>
          }
        />
        <TooltipPopup side="right">{documentOutlineLabel}</TooltipPopup>
      </Tooltip>

      <nav
        data-testid="docx-outline-panel"
        data-open={open ? "true" : "false"}
        role="navigation"
        aria-label={documentOutlineLabel}
        aria-hidden={!open}
        inert={!open}
        onPointerDown={stopSurfaceEvent}
        onPointerUp={stopSurfaceEvent}
        onMouseDown={stopSurfaceEvent}
        onClick={stopSurfaceEvent}
        onKeyDown={stopSurfaceEvent}
        className={cn(
          "absolute inset-y-0 left-0 flex flex-col border-r border-border bg-popover text-popover-foreground shadow-lg transition-[transform,visibility] duration-150 ease-drawer will-change-transform motion-reduce:transition-none [contain:layout_style_paint]",
          open ? "pointer-events-auto visible" : "pointer-events-none invisible",
        )}
        style={{
          width: `min(${DOCX_OUTLINE_DRAWER_WIDTH}px, calc(100% - 16px))`,
          transform: open ? "translate3d(0, 0, 0)" : "translate3d(-100%, 0, 0)",
        }}
      >
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 pr-1.5 pl-3">
          <span className="truncate text-xs font-medium text-foreground">{outlineShortLabel}</span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={closeOutlineLabel}
            data-testid="docx-outline-close"
            onClick={handleClose}
          >
            <XIcon />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-1.5">
          {status === "loading" && headings.length === 0 ? (
            <div
              data-testid="docx-outline-loading"
              className="flex items-center justify-center py-6 text-muted-foreground"
            >
              <Spinner className="size-3.5" />
            </div>
          ) : headings.length === 0 ? (
            <p
              data-testid="docx-outline-empty"
              className="px-2 py-3 text-xs leading-relaxed text-muted-foreground"
            >
              {gt("No headings found in this document.")}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {headings.map((heading) => {
                const isActive = heading.paraId === activeParaId;
                return (
                  <li key={heading.paraId}>
                    <button
                      type="button"
                      data-testid="docx-outline-heading"
                      data-active={isActive ? "true" : "false"}
                      onClick={() => handleHeadingClick(heading.paraId)}
                      className={cn(
                        "block w-full cursor-pointer truncate rounded-sm py-1.5 pr-2 text-left text-xs leading-4 transition-colors focus-visible:ring-1 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none",
                        isActive
                          ? "bg-accent font-medium text-foreground"
                          : heading.displayDepth === 0
                            ? "font-medium text-foreground/90 hover:bg-accent/60 hover:text-foreground"
                            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                      style={{ paddingLeft: 8 + heading.displayDepth * 12 }}
                    >
                      {heading.text}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>
    </div>
  );
}

/**
 * Flush left-edge rectangular outline tab and GPU-composited slide-out outline drawer for Word
 * previews. Lives outside BetterOffice's `.oox-root` so toggling never re-renders `DocxEditor`.
 */
export function DocxOutlinePanel(props: DocxOutlinePanelProps) {
  return (
    <DocxOutlinePanelInner
      key={resolveOutlineInstanceKey(props.documentKey)}
      hostRef={props.hostRef}
      readHeadings={props.readHeadings}
      onSelectHeading={props.onSelectHeading}
      {...(props.subscribeDocumentChange
        ? { subscribeDocumentChange: props.subscribeDocumentChange }
        : {})}
    />
  );
}
