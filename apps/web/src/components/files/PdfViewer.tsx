import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { TextLayer, type PDFDocumentProxy } from "pdfjs-dist";
import { msg, useGT } from "gt-react";
import { m } from "~/i18n/messages";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import {
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
  FileSurfaceNotice,
} from "./fileSurfaceChrome";
import type { OfficeSelectionPayload } from "./office/officeEditBridge";
import {
  buildExcerptPreview,
  buildPdfGroundingContext,
  nextOfficeEditRequestId,
  OFFICE_EDIT_SECTION_TITLE,
  type OfficeStagedEditRequest,
} from "./office/officeEditRequest.logic";
import { OfficeEditQueueDock } from "./office/OfficeEditQueueDock";
import type { OfficeOverlayRect } from "./office/officeSelectionAnchor.logic";
import {
  OfficeSelectionEditBar,
  type OfficeSelectionSubmitOptions,
} from "./office/OfficeSelectionEditBar";
import { useOfficeEditQueue } from "./office/useOfficeEditQueue";
import { readBoundedDocument } from "./readBoundedDocument";
import { previewErrorText } from "./previewFailureMessages";
import { openPdf } from "./pdfDocument";
import {
  capturePdfTextSelection,
  computePdfFocusedScrollTop,
  projectPdfFragmentsToViewport,
  type PdfTextSelectionSnapshot,
} from "./pdfSelection.logic";
import {
  currentPdfPage,
  pdfFindIncludes,
  pdfFindMatchRuns,
  pdfPageOffsets,
  pdfPageScrollTop,
  pdfPageText,
  pdfPageWidth,
  pdfRestoredScrollTop,
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  stepPdfZoom,
  visiblePdfPages,
} from "./pdfLayout";
import "./pdfViewer.css";

const MAX_PAGES = 2000;
const MAX_FIND_TEXT = 4 * 1024 * 1024;

const MAX_POSITIONS = 50;
type PdfPosition = PdfViewState & { width: number; ratios: readonly number[] };
// Thread switches unmount the preview; retain only the most recent documents.
const positions = new Map<string, PdfPosition>();

export type PdfViewState = {
  page: number;
  offset: number;
  zoom: number | null;
  left: number;
};

function PdfPage(props: {
  document: PDFDocumentProxy;
  index: number;
  width: number;
  query: string;
  onSize: (index: number, ratio: number) => void;
  onError: (error: string) => void;
}) {
  const gt = useGT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const painted = useRef<PDFDocumentProxy>(null);
  const { document: pdf, index, width, onSize, onError } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Render the PDF page canvas and text layer, cancelling tasks and releasing pdf.js page resources on cleanup.
  useEffect(() => {
    let cancelled = false;
    let paint: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | undefined;
    let layer: TextLayer | undefined;
    let loadedPage: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      // A drag changes the width every frame. CSS scales the painted page until the width settles.
      if (painted.current === pdf)
        await new Promise((resolve) => (timer = setTimeout(resolve, 150)));
      const page = await pdf.getPage(index + 1);
      loadedPage = page;
      if (cancelled || !canvas.current || !text.current) {
        page.cleanup();
        return;
      }
      const natural = page.getViewport({ scale: 1 });
      onSize(index, natural.height / natural.width);
      const viewport = page.getViewport({ scale: width / natural.width });
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt((8 * 1024 * 1024) / (viewport.width * viewport.height)),
      );
      // Resizing a canvas blanks it, so the page paints off screen and replaces the old one whole.
      const buffer = document.createElement("canvas");
      buffer.width = Math.ceil(viewport.width * ratio);
      buffer.height = Math.ceil(viewport.height * ratio);
      paint = page.render({
        canvas: buffer,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        background: "white",
      });
      text.current.replaceChildren();
      text.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      layer = new TextLayer({
        container: text.current,
        viewport,
        textContentSource: page.streamTextContent(),
      });
      const shown = paint.promise.then(() => {
        if (cancelled || !canvas.current) return;
        canvas.current.width = buffer.width;
        canvas.current.height = buffer.height;
        canvas.current.getContext("2d", { alpha: false })?.drawImage(buffer, 0, 0);
        buffer.width = 0;
        painted.current = pdf;
      });
      await Promise.all([shown, layer.render()]);
    })().catch((cause: unknown) => {
      if (!cancelled)
        onError(thrownErrorMessage(cause, m) ?? m(msg("This PDF page could not render.")));
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      paint?.cancel();
      layer?.cancel();
      // Release operator lists when virtual pages leave the viewport.
      void Promise.allSettled([paint?.promise]).then(() => loadedPage?.cleanup());
    };
  }, [pdf, index, width, onSize, onError]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Highlight pdf.js-owned text nodes and observe asynchronous text layer mutations for the current search query.
  useEffect(() => {
    const node = text.current;
    if (!node) return;
    const mark = () => {
      const elements = Array.from(node.querySelectorAll('span[role="presentation"], br'));
      const hits = pdfFindMatchRuns(
        elements.map((element) => (element.tagName === "BR" ? "\n" : (element.textContent ?? ""))),
        props.query,
      );
      elements.forEach((element, index) => element.classList.toggle("pdf-find-match", hits[index]));
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.query]);
  return (
    <>
      <canvas
        ref={canvas}
        aria-label={gt("Page {number}", { number: String(index + 1) })}
        className="block h-full w-full"
      />
      <div ref={text} data-pdf-text-layer />
    </>
  );
}

/** Renders preserved active selection highlight and persistent dashed staged edit markers on a single PDF page. */
function PdfPageSelectionOverlays(props: {
  readonly pageIndex: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly activeFragments: ReadonlyArray<OfficeOverlayRect> | null;
  readonly stagedItems: ReadonlyArray<OfficeStagedEditRequest>;
  readonly activeItemId: string | null;
  readonly onFocusItem: (item: OfficeStagedEditRequest) => void;
}) {
  const hasActive = props.activeFragments !== null && props.activeFragments.length > 0;
  const pageStagedEntries = props.stagedItems.flatMap((item, index) => {
    if (item.anchor.kind !== "pdf") return [];
    const group = item.anchor.pageFragments.find((entry) => entry.pageIndex === props.pageIndex);
    if (!group || group.rects.length === 0) return [];
    const isFirstPageOfItem = item.anchor.pageFragments[0]?.pageIndex === props.pageIndex;
    return [{ item, index, rects: group.rects, isFirstPageOfItem }];
  });

  if (!hasActive && pageStagedEntries.length === 0) return null;

  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      {hasActive
        ? props.activeFragments!.map((frag) => (
            <div
              key={`active:${Math.round(frag.left * 1000)}:${Math.round(frag.top * 1000)}:${Math.round(frag.width * 1000)}:${Math.round(frag.height * 1000)}`}
              aria-hidden="true"
              data-testid="pdf-active-selection-highlight"
              style={{
                position: "absolute",
                left: frag.left * props.pageWidth,
                top: frag.top * props.pageHeight,
                width: frag.width * props.pageWidth,
                height: frag.height * props.pageHeight,
                backgroundColor: "rgba(59, 130, 246, 0.25)",
                borderRadius: 2,
                pointerEvents: "none",
              }}
            />
          ))
        : null}
      {pageStagedEntries.map(({ item, index, rects, isFirstPageOfItem }) => {
        const isActive = item.id === props.activeItemId;
        const first = rects[0]!;
        let badgeRight = (first.left + first.width) * props.pageWidth;
        let badgeTop = first.top * props.pageHeight;
        for (const frag of rects) {
          const top = frag.top * props.pageHeight;
          const right = (frag.left + frag.width) * props.pageWidth;
          if (top < badgeTop + 4 && right > badgeRight) {
            badgeRight = right;
          }
        }
        return (
          <div key={item.id} data-testid="pdf-staged-highlight">
            {rects.map((frag) => (
              <div
                key={`${item.id}:${Math.round(frag.left * 1000)}:${Math.round(frag.top * 1000)}:${Math.round(frag.width * 1000)}:${Math.round(frag.height * 1000)}`}
                style={{
                  position: "absolute",
                  left: frag.left * props.pageWidth,
                  top: frag.top * props.pageHeight,
                  width: frag.width * props.pageWidth,
                  height: frag.height * props.pageHeight,
                  border: isActive
                    ? "1.5px dashed rgba(37, 99, 235, 0.9)"
                    : "1px dashed rgba(37, 99, 235, 0.55)",
                  backgroundColor: isActive
                    ? "rgba(59, 130, 246, 0.12)"
                    : "rgba(59, 130, 246, 0.05)",
                  borderRadius: 2,
                  boxSizing: "border-box",
                  pointerEvents: "none",
                }}
              />
            ))}
            {isFirstPageOfItem ? (
              <button
                type="button"
                data-testid="pdf-staged-badge"
                aria-label={item.instruction}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onFocusItem(item);
                }}
                style={{
                  position: "absolute",
                  left: Math.min(Math.max(0, props.pageWidth - 14), badgeRight + 4),
                  top: Math.max(0, badgeTop - 8),
                  width: 18,
                  height: 18,
                  borderRadius: 9999,
                  border: "1.5px solid #ffffff",
                  backgroundColor: isActive ? "#2563eb" : "#3b82f6",
                  color: "#ffffff",
                  fontSize: 10,
                  fontWeight: 600,
                  lineHeight: "15px",
                  textAlign: "center",
                  padding: 0,
                  cursor: "pointer",
                  pointerEvents: "auto",
                  boxShadow: "0 2px 6px rgba(0, 0, 0, 0.2)",
                }}
              >
                {index + 1}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default function PdfViewer(props: {
  src: string;
  title: string;
  filePath?: string | undefined;
  positionKey?: string;
  initialView?: PdfViewState;
  onViewChange?: (view: PdfViewState) => void;
  actions?: ReactNode;
  onSendSelectionToChat?: ((payload: OfficeSelectionPayload) => void) | undefined;
}) {
  const gt = useGT();
  const hasChatBridge = Boolean(props.onSendSelectionToChat);
  const resolvedFilePath = props.filePath ?? props.title;
  const fileName = resolvedFilePath.split(/[\\/]/).at(-1) || props.title;
  const [savedPosition] = useState(() =>
    props.positionKey === undefined ? undefined : positions.get(props.positionKey),
  );
  const [initialView] = useState<PdfViewState>(
    () => savedPosition ?? props.initialView ?? { page: 0, offset: 0, zoom: null, left: 0 },
  );
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [ratios, setRatios] = useState<readonly number[]>([]);
  const [zoom, setZoom] = useState(initialView.zoom);
  const [pageWidth, setPageWidth] = useState(612);
  const [viewport, setViewport] = useState({ width: 600, height: 800 });
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<number[]>([]);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [match, setMatch] = useState(0);
  const [activeSelectionState, setActiveSelectionState] = useState<{
    readonly pdf: PDFDocumentProxy;
    readonly snapshot: PdfTextSelectionSnapshot;
  } | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isBarExpanded, setIsBarExpanded] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const zoomAnchor = useRef<{ page: number; offset: number; width: number } | null>(null);
  const isDraggingRef = useRef(false);
  const isBarExpandedRef = useRef(false);
  const queue = useOfficeEditQueue(props.onSendSelectionToChat);
  const initialPage = initialView.page;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the PDF fetch, load timeout, and pdf.js document task across source changes, retries, and unmounts.
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let task: ReturnType<typeof openPdf> | undefined;
    const timeout = setTimeout(() => {
      setError(m(msg("This PDF took too long to load. Try again.")));
      controller.abort();
      void task?.destroy();
    }, 30_000);
    void readBoundedDocument(
      props.src,
      controller.signal,
      50 * 1024 * 1024,
      revision > 0 ? "reload" : "default",
    )
      .then(async (bytes) => {
        controller.signal.throwIfAborted();
        task = openPdf(bytes);
        const document = await task.promise;
        if (document.numPages > MAX_PAGES)
          throw new Error(
            m(msg("Preview limited to 2,000 pages. Save this PDF to read it in full.")),
          );
        const first = (await document.getPage(1)).getViewport({ scale: 1 });
        const sizes = await Promise.all(
          Array.from({ length: Math.min(initialPage + 1, document.numPages) }, async (_, index) => {
            const size = (await document.getPage(index + 1)).getViewport({ scale: 1 });
            return size.height / size.width;
          }),
        );
        if (controller.signal.aborted) return;
        setPageWidth(first.width);
        setRatios(
          savedPosition?.ratios.length === document.numPages
            ? savedPosition.ratios
            : Array.from(
                { length: document.numPages },
                (_, index) => sizes[index] ?? first.height / first.width,
              ),
        );
        setPdf(document);
      })
      .catch((cause: unknown) => {
        if (!disposed && !controller.signal.aborted)
          setError(previewErrorText(cause, m(msg("Unable to open PDF."))));
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
      void task?.destroy();
    };
  }, [props.src, revision, initialPage, savedPosition]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the PDF viewport before paint and observe resizes for fit-width sizing and visible-page selection.
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const update = () => setViewport({ width: node.clientWidth, height: node.clientHeight });
    update();
    return observeResize(node, update);
  }, []);
  const { scale, width } = pdfPageWidth(viewport.width, pageWidth, zoom);
  const offsets = pdfPageOffsets(ratios, width);
  const current = currentPdfPage(offsets, ratios.length, scrollTop);
  const visible = visiblePdfPages(ratios, offsets, scrollTop, viewport.height);
  // Stable callbacks let page canvases survive scroll and find updates.
  const [onSize] = useState(
    () => (index: number, ratio: number) =>
      setRatios((old) =>
        old[index] === ratio ? old : old.map((value, i) => (i === index ? ratio : value)),
      ),
  );
  const jumpToPage = useEffectEvent((index: number) => {
    scroll.current?.scrollTo({ top: pdfPageScrollTop(offsets, index) });
  });
  const saveView = (node: HTMLDivElement, notify = true) => {
    const page = currentPdfPage(offsets, ratios.length, node.scrollTop);
    if (!pdf) return;
    const view = {
      page,
      offset: Math.max(0, node.scrollTop - (offsets[page]! - 16)),
      zoom,
      left: node.scrollLeft,
    };
    if (notify) props.onViewChange?.(view);
    if (props.positionKey !== undefined) {
      positions.delete(props.positionKey);
      positions.set(props.positionKey, { ...view, width, ratios });
      const oldest = positions.keys().next();
      if (positions.size > MAX_POSITIONS && !oldest.done) positions.delete(oldest.value);
    }
  };
  const restoreView = useEffectEvent(() => {
    const node = scroll.current;
    if (!pdf || !node) return;
    node.scrollTo({
      top: pdfRestoredScrollTop(ratios, width, initialView, savedPosition?.width),
      left: initialView.left,
    });
    setScrollTop(node.scrollTop);
    setScrollLeft(node.scrollLeft);
    saveView(node);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the saved PDF scroll position after the loaded document's page layout commits.
  useLayoutEffect(() => {
    if (pdf) restoreView();
  }, [pdf]);
  const showPage = (index: number) => {
    scroll.current?.scrollTo({ top: pdfPageScrollTop(offsets, index) });
  };
  const changeZoom = (value: number | null) => {
    zoomAnchor.current = {
      page: current,
      offset: (scroll.current?.scrollTop ?? 0) - (offsets[current]! - 16),
      width,
    };
    setZoom(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the DOM scroll anchor after the new zoom width has committed to page layout.
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const node = scroll.current;
    if (!node || !pdf) return;
    if (anchor && anchor.width !== width) {
      node.scrollTo({
        top: offsets[anchor.page]! - 16 + (anchor.offset * width) / anchor.width,
      });
    }
    saveView(node, anchor !== null);
  });
  const firstMatch = matches[0];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to the first asynchronous search result after its measured page offsets have committed.
  useLayoutEffect(() => {
    if (firstMatch !== undefined) jumpToPage(firstMatch);
  }, [firstMatch]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce pdf.js text extraction and cancel obsolete searches when the query or document changes.
  useEffect(() => {
    if (!pdf || !query.trim()) {
      // oxlint-disable-next-line react/set-state-in-effect -- A blank query cancels the previous search.
      setFinding(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setFinding(true);
      setFindError(null);
      setMatches([]);
      setMatch(0);
      void (async () => {
        const found: number[] = [];
        const sizes: number[] = [];
        let size = 0;
        for (let index = 0; index < pdf.numPages; index++) {
          const page = await pdf.getPage(index + 1);
          const pageSize = page.getViewport({ scale: 1 });
          sizes.push(pageSize.height / pageSize.width);
          const content = await page.getTextContent();
          if (cancelled) return;
          const text = pdfPageText(content.items);
          size += text.length;
          if (size > MAX_FIND_TEXT)
            throw new Error(
              m(msg("This PDF has too much text to search. Save it to search in another app.")),
            );
          if (!pdfFindIncludes(text, query)) continue;
          found.push(index);
          if (found.length > 1) continue;
          // Pages up to the first hit are measured, so its jump lands before the scan finishes.
          setRatios((old) => [...sizes, ...old.slice(sizes.length)]);
          setMatches([index]);
        }
        if (cancelled) return;
        setRatios(sizes);
        setMatches(found);
      })()
        .catch((cause: unknown) => {
          if (!cancelled)
            setFindError(thrownErrorMessage(cause, m) ?? m(msg("Could not search this PDF.")));
        })
        .finally(() => {
          if (!cancelled) setFinding(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, query]);

  const activeSelection =
    pdf !== null && activeSelectionState !== null && activeSelectionState.pdf === pdf
      ? activeSelectionState.snapshot
      : null;

  const clearNativeSelectionInScroll = useStableCallback(() => {
    const scrollEl = scroll.current;
    const selection = window.getSelection();
    if (!scrollEl || !selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (scrollEl.contains(range.startContainer) && scrollEl.contains(range.endContainer)) {
      selection.removeAllRanges();
    }
  });

  const syncNativeSelection = useStableCallback(() => {
    if (!hasChatBridge || !pdf || isBarExpandedRef.current) return;
    const scrollEl = scroll.current;
    if (!scrollEl) return;
    const next = capturePdfTextSelection(scrollEl, window.getSelection());
    if (next === null) {
      setActiveSelectionState(null);
      setDismissedKey(null);
      return;
    }
    setActiveSelectionState((current) =>
      current !== null && current.pdf === pdf && current.snapshot.key === next.key
        ? current
        : { pdf, snapshot: next },
    );
    setDismissedKey((prev) => (prev === next.key ? prev : null));
  });

  // Track pointer drags and native text selections on the PDF pages so the floating edit bar
  // waits until pointer release and stays anchored while the user types in its input.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to pointer drag and document selectionchange listeners for the PDF text layer.
  useEffect(() => {
    if (!hasChatBridge || !pdf) return;
    const scrollEl = scroll.current;
    if (!scrollEl) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('[data-testid="pdf-staged-badge"]') !== null
      ) {
        return;
      }
      isDraggingRef.current = true;
      setIsDragging(true);
    };

    const handlePointerEnd = () => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDragging(false);
      syncNativeSelection();
    };

    const handleSelectionChange = () => {
      if (isDraggingRef.current || isBarExpandedRef.current) return;
      syncNativeSelection();
    };

    scrollEl.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointerup", handlePointerEnd, true);
    window.addEventListener("pointercancel", handlePointerEnd, true);
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      isDraggingRef.current = false;
      scrollEl.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointerup", handlePointerEnd, true);
      window.removeEventListener("pointercancel", handlePointerEnd, true);
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [hasChatBridge, pdf, syncNativeSelection]);

  const handleBarExpandedChange = useStableCallback((next: boolean) => {
    isBarExpandedRef.current = next;
    setIsBarExpanded(next);
  });

  const handleDismissSelectionBar = useStableCallback(() => {
    isBarExpandedRef.current = false;
    setIsBarExpanded(false);
    if (activeSelection) {
      setDismissedKey(activeSelection.key);
    }
    setActiveSelectionState(null);
  });

  const handleFocusStagedItem = useStableCallback(
    (item: OfficeStagedEditRequest, options?: { readonly openList?: boolean }) => {
      queue.setActiveItemId(item.id);
      if (options?.openList) queue.setListOpen(true);
      if (item.anchor.kind !== "pdf") return;
      const node = scroll.current;
      if (!node) return;
      const targetTop = computePdfFocusedScrollTop({
        anchor: item.anchor,
        offsets,
        ratios,
        pageWidth: width,
        viewportHeight: viewport.height,
      });
      node.scrollTo({ top: targetTop });
    },
  );

  const handleBadgeClick = useStableCallback((item: OfficeStagedEditRequest) => {
    handleFocusStagedItem(item, { openList: true });
  });

  const handleSubmitSelectionEdit = useStableCallback(
    async (instruction: string, options: OfficeSelectionSubmitOptions) => {
      const selection = activeSelection;
      if (!selection) return;

      const { rangeLabel, groundingContext } = buildPdfGroundingContext({
        page: selection.startPage,
        endPage: selection.endPage,
        selectedText: selection.selectedText,
        before: selection.before,
        after: selection.after,
      });

      const locationBadge = gt("Page {page}", {
        page:
          selection.endPage > selection.startPage
            ? `${selection.startPage}–${selection.endPage}`
            : String(selection.startPage),
      });

      const stagedItem: OfficeStagedEditRequest = {
        id: nextOfficeEditRequestId("pdf"),
        kind: "pdf",
        filePath: resolvedFilePath,
        fileName,
        sectionTitle: OFFICE_EDIT_SECTION_TITLE.pdf,
        locationBadge,
        rangeLabel,
        excerptPreview: buildExcerptPreview(selection.selectedText, locationBadge),
        instruction,
        groundingContext,
        startIndex: selection.startIndex,
        endIndex: selection.endIndex,
        anchor: {
          kind: "pdf",
          page: selection.startPage,
          ...(selection.endPage > selection.startPage ? { endPage: selection.endPage } : {}),
          pageFragments: selection.pageFragments,
        },
      };

      queue.addItem(stagedItem, { sendImmediately: options.sendImmediately });
      clearNativeSelectionInScroll();
    },
  );

  const showSelectionBar =
    hasChatBridge &&
    activeSelection !== null &&
    activeSelection.key !== dismissedKey &&
    !isDragging;

  const projectedAnchor =
    showSelectionBar && activeSelection
      ? projectPdfFragmentsToViewport({
          pageFragments: activeSelection.pageFragments,
          offsets,
          ratios,
          pageWidth: width,
          viewportWidth: viewport.width,
          viewportHeight: viewport.height,
          scrollTop,
          scrollLeft,
        })
      : null;

  const showPreservedSelectionHighlight = isBarExpanded && activeSelection !== null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="@container flex min-h-10 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 border-b border-border/60 bg-background px-2.5 py-1 text-xs">
        <div className="flex shrink-0 items-center gap-0.5">
          <FileSurfaceAction
            size="xs"
            label={gt("Previous page")}
            disabled={!pdf || current === 0}
            onPress={() => showPage(current - 1)}
          >
            <ChevronUpIcon className="size-3.5" />
          </FileSurfaceAction>
          <span
            className="px-1 text-xs font-medium text-muted-foreground tabular-nums"
            aria-live="polite"
          >
            {pdf
              ? gt(
                  "{count, plural, one {{current} / {count} page} other {{current} / {count} pages}}",
                  {
                    count: pdf.numPages,
                    current: String(current + 1),
                  },
                )
              : "PDF"}
          </span>
          <FileSurfaceAction
            size="xs"
            label={gt("Next page")}
            disabled={!pdf || current + 1 >= pdf.numPages}
            onPress={() => showPage(current + 1)}
          >
            <ChevronDownIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>

        <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-border/60" />

        <div className="flex shrink-0 items-center gap-0.5">
          <FileSurfaceAction
            size="xs"
            label={gt("Zoom out")}
            disabled={scale <= PDF_MIN_ZOOM}
            onPress={() => changeZoom(stepPdfZoom(scale, -1))}
          >
            <MinusIcon className="size-3.5" />
          </FileSurfaceAction>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="compact"
                  aria-label={gt("Fit width")}
                  onClick={() => {
                    changeZoom(null);
                    scroll.current?.scrollTo({ left: 0 });
                    setScrollLeft(0);
                  }}
                >
                  <span className="min-w-11 text-center font-normal text-foreground/90 tabular-nums">
                    {zoom === null ? gt("Fit width") : `${Math.round(scale * 100)}%`}
                  </span>
                </Button>
              }
            />
            <TooltipPopup>{gt("Fit width")}</TooltipPopup>
          </Tooltip>
          <FileSurfaceAction
            size="xs"
            label={gt("Zoom in")}
            disabled={scale >= PDF_MAX_ZOOM}
            onPress={() => changeZoom(stepPdfZoom(scale, 1))}
          >
            <PlusIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>

        <div className="ml-auto flex max-w-full items-center gap-1.5">
          <div className={cn("min-w-0 max-w-full", query ? "w-48" : "w-32 @md:w-48")}>
            <InputGroup className="w-full">
              <InputGroupAddon align="inline-start">
                <SearchIcon className="size-3.5" aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                ref={find}
                size="compact"
                type="search"
                aria-label={gt("Find in PDF")}
                placeholder={gt("Find in PDF")}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setMatches([]);
                  setFindError(null);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter" && matches.length > 0) {
                    event.preventDefault();
                    const delta = event.shiftKey ? -1 : 1;
                    const next = (match + delta + matches.length) % matches.length;
                    setMatch(next);
                    showPage(matches[next]!);
                  } else if (event.key === "Escape" && query) {
                    event.preventDefault();
                    setQuery("");
                    setMatches([]);
                    setFindError(null);
                  }
                }}
              />
              {query ? (
                <InputGroupAddon align="inline-end">
                  {!findError ? (
                    <span
                      role="status"
                      className={cn(
                        "px-1 text-2xs tabular-nums",
                        !finding && matches.length === 0
                          ? "text-destructive"
                          : "text-muted-foreground",
                      )}
                    >
                      {finding
                        ? gt("Searching…")
                        : `${matches.length ? match + 1 : 0}/${matches.length}`}
                    </span>
                  ) : null}
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt("Previous match")}
                          disabled={!matches.length}
                          onClick={() => {
                            const prev = (match - 1 + matches.length) % matches.length;
                            setMatch(prev);
                            showPage(matches[prev]!);
                          }}
                        >
                          <ChevronUpIcon />
                        </Button>
                      }
                    />
                    <TooltipPopup>{gt("Previous match")}</TooltipPopup>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt("Next matching page")}
                          disabled={!matches.length}
                          onClick={() => {
                            const next = (match + 1) % matches.length;
                            setMatch(next);
                            showPage(matches[next]!);
                          }}
                        >
                          <ChevronDownIcon />
                        </Button>
                      }
                    />
                    <TooltipPopup>{gt("Next matching page")}</TooltipPopup>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt("Clear search")}
                          onClick={() => {
                            setQuery("");
                            setMatches([]);
                            setFindError(null);
                            find.current?.focus();
                          }}
                        >
                          <XIcon />
                        </Button>
                      }
                    />
                    <TooltipPopup>{gt("Clear search")}</TooltipPopup>
                  </Tooltip>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
          </div>
          {props.actions}
        </div>
      </div>
      {query && findError ? <FileSurfaceNotice>{findError}</FileSurfaceNotice> : null}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          ref={scroll}
          role="region"
          aria-label={props.title}
          tabIndex={0}
          className="relative h-full min-h-0 min-w-0 w-full flex-1 overflow-auto scrollbar-gutter-stable bg-muted/40"
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop);
            setScrollLeft(event.currentTarget.scrollLeft);
            saveView(event.currentTarget);
          }}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "f") {
              event.preventDefault();
              event.stopPropagation();
              find.current?.focus();
            } else if (event.key === "Escape" && activeSelection && !isBarExpanded) {
              event.preventDefault();
              handleDismissSelectionBar();
            }
          }}
        >
          {error ? (
            <FileSurfaceFailure
              message={error}
              onRetry={() => {
                setError(null);
                setPdf(null);
                setRevision((value) => value + 1);
              }}
            />
          ) : !pdf ? (
            <FileSurfaceLoading />
          ) : (
            <div
              className="relative"
              style={{
                height: `max(${offsets.at(-1) ?? 0}px, calc(100% + ${(offsets.at(-2) ?? 16) - 16}px))`,
                minWidth: width + 32,
              }}
            >
              {visible.map(({ index, ratio }) => {
                const pageHeight = width * ratio;
                const activePageFragments = showPreservedSelectionHighlight
                  ? (activeSelection.pageFragments.find((entry) => entry.pageIndex === index)
                      ?.rects ?? null)
                  : null;
                return (
                  <div
                    key={index}
                    data-pdf-page-index={index}
                    className="absolute bg-white shadow-sm"
                    style={
                      {
                        top: offsets[index],
                        left: Math.max(16, (viewport.width - width) / 2),
                        width,
                        height: pageHeight,
                        "--total-scale-factor": 1,
                      } as CSSProperties
                    }
                  >
                    <div className="relative h-full w-full overflow-hidden">
                      <PdfPage
                        document={pdf}
                        index={index}
                        width={width}
                        query={query}
                        onSize={onSize}
                        onError={setError}
                      />
                    </div>
                    {hasChatBridge ? (
                      <PdfPageSelectionOverlays
                        pageIndex={index}
                        pageWidth={width}
                        pageHeight={pageHeight}
                        activeFragments={activePageFragments}
                        stagedItems={queue.items}
                        activeItemId={queue.activeItemId}
                        onFocusItem={handleBadgeClick}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {showSelectionBar && projectedAnchor && activeSelection ? (
          <OfficeSelectionEditBar
            key={activeSelection.key}
            selectionRect={projectedAnchor.selectionRect}
            viewportRect={projectedAnchor.viewportRect}
            submitMode="stage"
            onExpandedChange={handleBarExpandedChange}
            onSubmit={handleSubmitSelectionEdit}
            onDismiss={handleDismissSelectionBar}
          />
        ) : null}
        {hasChatBridge ? (
          <OfficeEditQueueDock
            items={queue.items}
            activeItemId={queue.activeItemId}
            listOpen={queue.listOpen}
            onListOpenChange={queue.setListOpen}
            onFocusItem={handleFocusStagedItem}
            onUpdateInstruction={queue.updateInstruction}
            onRemoveItem={queue.removeItem}
            onCancelAll={queue.clearAll}
            onSendAll={queue.sendAll}
          />
        ) : null}
      </div>
    </div>
  );
}
