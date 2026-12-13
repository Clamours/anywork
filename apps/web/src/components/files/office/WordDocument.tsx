import "@betteroffice/docx-react/styles.css";
import type { BundledFontProvider } from "@betteroffice/docx/layout";
import {
  DocxEditor,
  ToolbarButton,
  ToolbarSeparator,
  type DocxCommandStore,
  type DocxEditorRef,
  type DocxErrorInfo,
  type SelectionState,
} from "@betteroffice/docx-react";
import { useGT } from "gt-react";
import { SendIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { observeResize } from "~/lib/observeResize";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { useDocxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import { observeDocxCommentLayout } from "./docxCommentLayout";
import { DOCX_DEFAULT_LEFT_CLEARANCE } from "./docxCommentLayout.logic";
import { observeDocxFitWidth } from "./docxFitWidth";
import { DocxFormattingToolbar, type DocxZoomMode } from "./DocxFormattingToolbar";
import { extractDocxOutlineHeadings } from "./docxOutline.logic";
import { DocxOutlinePanel } from "./DocxOutlinePanel";
import { DocxSelectionToolbar } from "./DocxSelectionToolbar";
import {
  DOCX_DEFAULT_HIGHLIGHT_VALUE,
  DOCX_DEFAULT_TEXT_COLOR_RGB,
} from "./docxSelectionToolbar.logic";
import { wordFonts } from "./fonts";
import type { OfficeEditorCallbacks, OfficeSelectionPayload } from "./officeEditBridge";
import {
  buildDocxGroundingContext,
  buildExcerptPreview,
  describeDocxStory,
  nextOfficeEditRequestId,
  OFFICE_EDIT_SECTION_TITLE,
  type DocxStoryKind,
  type OfficeStagedEditRequest,
} from "./officeEditRequest.logic";
import { OfficeEditQueueDock } from "./OfficeEditQueueDock";
import {
  computeSelectionAnchorRect,
  formatOfficeEditRequestSnippet,
  type OfficeOverlayRect,
} from "./officeSelectionAnchor.logic";
import type { OfficeSelectionSubmitOptions } from "./OfficeSelectionEditBar";
import type { OfficeSystemFontSource } from "./officeSystemFonts";
import { useOfficeEditQueue } from "./useOfficeEditQueue";

const DEFAULT_DOCX_FONT_PROVIDER = wordFonts();
const DOCX_FONT_PROVIDERS = new WeakMap<OfficeSystemFontSource, BundledFontProvider>();
const MAX_DOCX_VIEW_STATES = 32;

interface DocxViewState {
  readonly scrollTop: number;
  readonly scrollLeft: number;
  readonly zoomMode: DocxZoomMode;
  readonly zoom: number | null;
}

// Retain recent Word reading positions across keep-alive evictions, panel collapses, and thread switches.
const docxViewStates = new Map<string, DocxViewState>();

function readDocxViewState(key: string): DocxViewState | undefined {
  const state = docxViewStates.get(key);
  if (!state) return undefined;
  docxViewStates.delete(key);
  docxViewStates.set(key, state);
  return state;
}

function writeDocxViewState(key: string, state: DocxViewState): void {
  docxViewStates.delete(key);
  docxViewStates.set(key, state);
  if (docxViewStates.size > MAX_DOCX_VIEW_STATES) {
    const oldest = docxViewStates.keys().next().value;
    if (oldest !== undefined) {
      docxViewStates.delete(oldest);
    }
  }
}

interface MeasuredDocxSelection {
  readonly selectionRect: OfficeOverlayRect;
  readonly viewportRect: OfficeOverlayRect;
  readonly signature: string;
  readonly commands: DocxCommandStore | null;
}

function getWordFontProvider(systemFonts?: OfficeSystemFontSource | null): BundledFontProvider {
  if (!systemFonts) return DEFAULT_DOCX_FONT_PROVIDER;
  const cached = DOCX_FONT_PROVIDERS.get(systemFonts);
  if (cached) return cached;
  const provider = wordFonts(systemFonts);
  DOCX_FONT_PROVIDERS.set(systemFonts, provider);
  return provider;
}

function isDocxSelectionHighlightElement(element: HTMLElement): boolean {
  if (element.className) return false;
  if (element.getAttribute("aria-hidden") !== "true") return false;
  if (element.style.position !== "absolute" || element.style.pointerEvents !== "none") {
    return false;
  }
  return element.style.backgroundColor.replaceAll(" ", "") === "rgba(59,130,246,0.25)";
}

function captureDocxUnscaledFragments(host: HTMLElement): OfficeOverlayRect[] {
  const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
  if (!pagesHost) return [];
  const fragments: OfficeOverlayRect[] = [];
  for (const child of pagesHost.children) {
    if (!(child instanceof HTMLElement) || !isDocxSelectionHighlightElement(child)) continue;
    const left = Number.parseFloat(child.style.left);
    const top = Number.parseFloat(child.style.top);
    const width = Number.parseFloat(child.style.width);
    const height = Number.parseFloat(child.style.height);
    if (
      Number.isFinite(left) &&
      Number.isFinite(top) &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      fragments.push({ left, top, width, height });
    }
  }
  return fragments;
}

function buildFragmentsSignature(fragments: ReadonlyArray<OfficeOverlayRect>): string {
  return fragments
    .map(
      (frag) =>
        `${Math.round(frag.left)}:${Math.round(frag.top)}:${Math.round(frag.width)}:${Math.round(frag.height)}`,
    )
    .join("|");
}

function measureDocxSelection(
  host: HTMLElement,
  commands: DocxCommandStore | null,
): MeasuredDocxSelection | null {
  const scrollContainer = host.querySelector<HTMLElement>(".docx-editor__scroll-container");
  const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
  if (!scrollContainer || !pagesHost) return null;

  const hostRect = host.getBoundingClientRect();
  const scrollRect = scrollContainer.getBoundingClientRect();
  const viewportRect: OfficeOverlayRect = {
    left: scrollRect.left - hostRect.left,
    top: scrollRect.top - hostRect.top,
    width: scrollContainer.clientWidth,
    height: scrollContainer.clientHeight,
  };
  if (viewportRect.width <= 0 || viewportRect.height <= 0) return null;

  const fragmentRects: OfficeOverlayRect[] = [];
  const unscaledFragments: OfficeOverlayRect[] = [];
  for (const child of pagesHost.children) {
    if (!(child instanceof HTMLElement) || !isDocxSelectionHighlightElement(child)) continue;
    const rect = child.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    fragmentRects.push({
      left: rect.left - hostRect.left,
      top: rect.top - hostRect.top,
      width: rect.width,
      height: rect.height,
    });
    const left = Number.parseFloat(child.style.left);
    const top = Number.parseFloat(child.style.top);
    const width = Number.parseFloat(child.style.width);
    const height = Number.parseFloat(child.style.height);
    if (
      Number.isFinite(left) &&
      Number.isFinite(top) &&
      Number.isFinite(width) &&
      Number.isFinite(height)
    ) {
      unscaledFragments.push({ left, top, width, height });
    }
  }

  const selectionRect = computeSelectionAnchorRect(fragmentRects);
  if (!selectionRect) return null;
  const signature = buildFragmentsSignature(
    unscaledFragments.length > 0 ? unscaledFragments : fragmentRects,
  );
  return { selectionRect, viewportRect, signature, commands };
}

function sameMeasuredDocxSelection(
  left: MeasuredDocxSelection | null,
  right: MeasuredDocxSelection | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.signature === right.signature &&
    left.commands === right.commands &&
    Math.round(left.selectionRect.left) === Math.round(right.selectionRect.left) &&
    Math.round(left.selectionRect.top) === Math.round(right.selectionRect.top) &&
    Math.round(left.selectionRect.width) === Math.round(right.selectionRect.width) &&
    Math.round(left.selectionRect.height) === Math.round(right.selectionRect.height) &&
    Math.round(left.viewportRect.left) === Math.round(right.viewportRect.left) &&
    Math.round(left.viewportRect.top) === Math.round(right.viewportRect.top) &&
    Math.round(left.viewportRect.width) === Math.round(right.viewportRect.width) &&
    Math.round(left.viewportRect.height) === Math.round(right.viewportRect.height)
  );
}

function localizedDocxStoryLabel(storyCode: DocxStoryKind, gt: ReturnType<typeof useGT>): string {
  switch (storyCode) {
    case "body":
      return gt("Body", { $context: "document body section of a Word page" });
    case "table":
      return gt("Table", { $context: "table cell inside a Word document" });
    case "header":
      return gt("Header", { $context: "page header of a Word document" });
    case "footer":
      return gt("Footer", { $context: "page footer of a Word document" });
    case "footnote":
      return gt("Footnote", { $context: "footnote of a Word document" });
    case "endnote":
      return gt("Endnote", { $context: "endnote of a Word document" });
    case "other":
      return gt("Document");
  }
}

function readEditorZoom(editor: DocxEditorRef | null): number {
  const zoom = editor?.getZoom();
  return typeof zoom === "number" && Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/**
 * Portals dashed highlight boxes and numbered markers directly into the unscaled page-wrapper
 * (`[data-docx-pages-host]`'s parent) only when staged AI edit requests exist. Avoids registering
 * BetterOffice's plugin host, which rebuilds Rust WASM display-list queries on every drag tick.
 */
function DocxStagedHighlightsPortal(props: {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly editorRef: RefObject<DocxEditorRef | null>;
  readonly stagedItems: ReadonlyArray<OfficeStagedEditRequest>;
  readonly activeItemId: string | null;
  readonly onFocusItem: (item: OfficeStagedEditRequest) => void;
}) {
  const [target, setTarget] = useState<{
    readonly container: HTMLElement;
    readonly zoom: number;
  } | null>(null);

  const hasItems = props.stagedItems.length > 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Locate BetterOffice's page wrapper and track zoom only while staged AI edit highlights are active.
  useLayoutEffect(() => {
    if (!hasItems) return;
    const host = props.hostRef.current;
    if (!host) return;

    let unsubscribeCommands: (() => void) | null = null;
    let boundCommands: DocxCommandStore | null = null;

    const sync = () => {
      const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
      const container = pagesHost?.parentElement ?? null;
      const editor = props.editorRef.current;
      const commands = editor?.commands ?? null;
      if (commands !== boundCommands) {
        unsubscribeCommands?.();
        unsubscribeCommands = commands ? commands.subscribe(sync) : null;
        boundCommands = commands;
      }
      if (!container) {
        setTarget((prev) => (prev === null ? prev : null));
        return;
      }
      const zoom = readEditorZoom(editor);
      setTarget((prev) =>
        prev && prev.container === container && Math.abs(prev.zoom - zoom) < 0.0005
          ? prev
          : { container, zoom },
      );
    };

    sync();
    const stopHostResize = observeResize(host, sync);
    const mutationObserver = new MutationObserver(() => {
      const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
      if (pagesHost?.parentElement) {
        sync();
      }
    });
    mutationObserver.observe(host, { childList: true, subtree: true });

    return () => {
      unsubscribeCommands?.();
      stopHostResize();
      mutationObserver.disconnect();
    };
  }, [hasItems, props.hostRef, props.editorRef]);

  if (!hasItems || !target) return null;

  const { container, zoom } = target;

  return createPortal(
    <div
      data-testid="docx-staged-highlights-layer"
      style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 18 }}
    >
      {props.stagedItems.map((item, index) => {
        if (item.anchor.kind !== "docx" || item.anchor.fragmentRects.length === 0) return null;
        const isActive = item.id === props.activeItemId;
        const first = item.anchor.fragmentRects[0]!;
        let badgeRight = (first.left + first.width) * zoom;
        let badgeTop = first.top * zoom;
        for (const frag of item.anchor.fragmentRects) {
          const top = frag.top * zoom;
          const right = (frag.left + frag.width) * zoom;
          if (top < badgeTop + 4 && right > badgeRight) {
            badgeRight = right;
          }
        }
        return (
          <div key={item.id} data-testid="docx-staged-highlight">
            {item.anchor.fragmentRects.map((frag) => (
              <div
                key={`${item.id}:${Math.round(frag.left)}:${Math.round(frag.top)}:${Math.round(frag.width)}:${Math.round(frag.height)}`}
                style={{
                  position: "absolute",
                  left: frag.left * zoom,
                  top: frag.top * zoom,
                  width: frag.width * zoom,
                  height: frag.height * zoom,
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
            <button
              type="button"
              aria-label={item.instruction}
              onMouseDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                props.onFocusItem(item);
              }}
              style={{
                position: "absolute",
                left: badgeRight + 4,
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
          </div>
        );
      })}
    </div>,
    container,
  );
}

/**
 * Isolated overlay layer owning selection tracking, the floating formatting + AI toolbar,
 * staged highlights, and the batch review dock. Lives as a sibling of `DocxEditor` so dragging,
 * selecting, formatting, and staging AI edits never re-render `WordDocument` or `DocxEditor`.
 */
function DocxSelectionOverlay(props: {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly editorRef: RefObject<DocxEditorRef | null>;
  readonly name: string;
  readonly resolvedFilePath: string;
  readonly readOnly: boolean;
  readonly active: boolean;
  readonly onSendSelectionToChat?: ((payload: OfficeSelectionPayload) => void) | undefined;
  readonly subscribeSelectionChange: (
    listener: (state: SelectionState | null) => void,
  ) => () => void;
}) {
  const gt = useGT();
  const hasChatBridge = Boolean(props.onSendSelectionToChat);
  const enabled = props.active && (hasChatBridge || !props.readOnly);

  const [measuredSelection, setMeasuredSelection] = useState<MeasuredDocxSelection | null>(null);
  const [lastHighlightValue, setLastHighlightValue] = useState(DOCX_DEFAULT_HIGHLIGHT_VALUE);
  const [lastTextColorRgb, setLastTextColorRgb] = useState(DOCX_DEFAULT_TEXT_COLOR_RGB);
  const draggingRef = useRef(false);
  const latestSelectionRef = useRef<SelectionState | null>(null);
  const dismissedSignatureRef = useRef<string | null>(null);
  const measureFrameRef = useRef<number | null>(null);
  const retryFrameRef = useRef<number | null>(null);

  const queue = useOfficeEditQueue(props.onSendSelectionToChat);

  const cancelPendingMeasure = useStableCallback(() => {
    if (measureFrameRef.current !== null) {
      cancelAnimationFrame(measureFrameRef.current);
      measureFrameRef.current = null;
    }
    if (retryFrameRef.current !== null) {
      cancelAnimationFrame(retryFrameRef.current);
      retryFrameRef.current = null;
    }
  });

  const { subscribeSelectionChange } = props;

  const measureSelectionOnce = useStableCallback((): boolean => {
    if (!enabled || draggingRef.current) return true;
    const host = props.hostRef.current;
    if (!host) return true;
    const next = measureDocxSelection(host, props.editorRef.current?.commands ?? null);
    if (!next) {
      return false;
    }
    if (dismissedSignatureRef.current === next.signature) {
      return true;
    }
    dismissedSignatureRef.current = null;
    setMeasuredSelection((prev) => (sameMeasuredDocxSelection(prev, next) ? prev : next));
    return true;
  });

  const clearSelectionIfEmpty = useStableCallback(() => {
    dismissedSignatureRef.current = null;
    setMeasuredSelection((prev) => (prev === null ? prev : null));
  });

  const scheduleSelectionMeasure = useStableCallback((allowRetry: boolean) => {
    if (!enabled || draggingRef.current) return;
    if (measureFrameRef.current !== null) return;
    measureFrameRef.current = requestAnimationFrame(() => {
      measureFrameRef.current = null;
      if (measureSelectionOnce()) return;
      // Painted selection highlight divs may commit one frame after `onSelectionChange` or `pointerup`.
      if (allowRetry && latestSelectionRef.current?.hasSelection) {
        retryFrameRef.current = requestAnimationFrame(() => {
          retryFrameRef.current = null;
          if (!measureSelectionOnce()) {
            clearSelectionIfEmpty();
          }
        });
        return;
      }
      clearSelectionIfEmpty();
    });
  });

  // Subscribe to imperative selection changes from DocxEditor without re-rendering WordDocument.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bridge DocxEditor selection callbacks into floating toolbar geometry while suppressing work during pointer drags.
  useEffect(() => {
    if (!enabled) {
      cancelPendingMeasure();
      return;
    }
    return subscribeSelectionChange((selection) => {
      latestSelectionRef.current = selection;
      if (draggingRef.current) {
        // Zero React state updates or DOM reads while the user is actively dragging a selection.
        return;
      }
      if (!selection?.hasSelection) {
        cancelPendingMeasure();
        dismissedSignatureRef.current = null;
        setMeasuredSelection((prev) => (prev === null ? prev : null));
        return;
      }
      scheduleSelectionMeasure(true);
    });
  }, [enabled, subscribeSelectionChange, cancelPendingMeasure, scheduleSelectionMeasure]);

  // Suppress floating toolbar work while the pointer is down dragging across text.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track pointer drags imperatively so drag-selecting incurs zero React re-renders.
  useEffect(() => {
    if (!enabled) return;
    const host = props.hostRef.current;
    if (!host) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest('[data-testid="office-selection-edit-bar"]') !== null ||
          target.closest('[data-testid="office-edit-queue-dock"]') !== null ||
          target.closest('[data-testid="docx-outline-surface"]') !== null ||
          target.closest('[data-testid="editor-toolbar"]') !== null)
      ) {
        return;
      }
      draggingRef.current = true;
      dismissedSignatureRef.current = null;
      cancelPendingMeasure();
      setMeasuredSelection((prev) => (prev === null ? prev : null));
    };

    const handlePointerEnd = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      scheduleSelectionMeasure(true);
    };

    host.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointerup", handlePointerEnd, true);
    window.addEventListener("pointercancel", handlePointerEnd, true);
    return () => {
      host.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointerup", handlePointerEnd, true);
      window.removeEventListener("pointercancel", handlePointerEnd, true);
      cancelPendingMeasure();
    };
  }, [enabled, props.hostRef, cancelPendingMeasure, scheduleSelectionMeasure]);

  // Keep the floating toolbar aligned across scroll, resize, and formatting changes only while visible.
  const activeSelection = enabled ? measuredSelection : null;
  const isToolbarVisible = activeSelection !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track selection highlight geometry against the Word scroll viewport while the floating toolbar is mounted.
  useLayoutEffect(() => {
    if (!isToolbarVisible) return;
    const host = props.hostRef.current;
    if (!host) return;

    const scrollContainer = host.querySelector<HTMLElement>(".docx-editor__scroll-container");
    const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
    const schedule = () => scheduleSelectionMeasure(false);

    scrollContainer?.addEventListener("scroll", schedule, { passive: true });
    const stopHostResize = observeResize(host, schedule);
    const stopScrollResize = scrollContainer ? observeResize(scrollContainer, schedule) : null;
    const mutationObserver = pagesHost ? new MutationObserver(schedule) : null;
    mutationObserver?.observe(pagesHost!, {
      childList: true,
      attributes: true,
      attributeFilter: ["style"],
    });

    return () => {
      scrollContainer?.removeEventListener("scroll", schedule);
      stopHostResize();
      stopScrollResize?.();
      mutationObserver?.disconnect();
    };
  }, [isToolbarVisible, props.hostRef, scheduleSelectionMeasure]);

  const handleFocusStagedItem = useStableCallback(
    (item: OfficeStagedEditRequest, options?: { readonly openList?: boolean }) => {
      queue.setActiveItemId(item.id);
      if (options?.openList) queue.setListOpen(true);
      if (item.anchor.kind !== "docx") return;
      const editor = props.editorRef.current;
      if (!editor) return;
      const { page, paraId } = item.anchor;
      if (paraId) {
        void editor
          .scrollToParagraph(paraId)
          .then((found) => {
            if (!found) {
              editor.scrollToPage(page);
            }
          })
          .catch(() => {
            editor.scrollToPage(page);
          });
        return;
      }
      editor.scrollToPage(page);
    },
  );

  const handleBadgeClick = useStableCallback((item: OfficeStagedEditRequest) => {
    handleFocusStagedItem(item, { openList: true });
  });

  const handleSubmitSelectionEdit = useStableCallback(
    async (instruction: string, options: OfficeSelectionSubmitOptions) => {
      const editor = props.editorRef.current;
      const host = props.hostRef.current;
      if (!editor) return;

      const fragmentRects = host ? captureDocxUnscaledFragments(host) : [];
      let selectedText = "";
      let paragraphText = "";
      let before = "";
      let after = "";
      let paraId: string | null = null;
      try {
        const info = await editor.readSelectionInfo();
        if (info) {
          selectedText = info.selectedText;
          paragraphText = info.paragraphText;
          before = info.before;
          after = info.after;
          paraId = info.paraId;
        }
      } catch {
        // Proceed with page-level grounding if selection read fails.
      }

      const page = Math.max(1, editor.getCurrentPage() || 1);
      const isInTable = editor.commands.getState("tableAction").value != null;
      const story = isInTable ? "table" : "body";
      const isMultiParagraph = latestSelectionRef.current?.isMultiParagraph ?? false;
      const storyInfo = describeDocxStory(story);

      const { rangeLabel, groundingContext } = buildDocxGroundingContext({
        page,
        story,
        selectedText,
        paragraphText,
        before,
        after,
        isMultiParagraph,
      });

      const pageLabel = gt("Page {page}", { page: String(page) });
      const storyLabel = localizedDocxStoryLabel(storyInfo.code, gt);
      const locationBadge = `${pageLabel} · ${storyLabel}`;
      const startIndex = Math.max(0, before.length);
      const endIndex = Math.max(startIndex, startIndex + selectedText.length);

      const stagedItem: OfficeStagedEditRequest = {
        id: nextOfficeEditRequestId("docx"),
        kind: "docx",
        filePath: props.resolvedFilePath,
        fileName: props.name,
        sectionTitle: OFFICE_EDIT_SECTION_TITLE.docx,
        locationBadge,
        rangeLabel,
        excerptPreview: buildExcerptPreview(selectedText || paragraphText, locationBadge),
        instruction,
        groundingContext,
        startIndex,
        endIndex,
        anchor: {
          kind: "docx",
          page,
          paraId,
          story,
          fragmentRects,
        },
      };

      queue.addItem(stagedItem, { sendImmediately: options.sendImmediately });
    },
  );

  const handleDismissToolbar = useStableCallback(() => {
    if (measuredSelection) {
      dismissedSignatureRef.current = measuredSelection.signature;
    }
    setMeasuredSelection(null);
  });

  return (
    <>
      {activeSelection ? (
        <DocxSelectionToolbar
          selectionRect={activeSelection.selectionRect}
          viewportRect={activeSelection.viewportRect}
          commands={activeSelection.commands}
          readOnly={props.readOnly}
          defaultHighlightValue={lastHighlightValue}
          defaultTextColorRgb={lastTextColorRgb}
          onHighlightColorUsed={setLastHighlightValue}
          onTextColorUsed={setLastTextColorRgb}
          submitMode="stage"
          {...(hasChatBridge ? { onSubmitAiEdit: handleSubmitSelectionEdit } : {})}
          onDismiss={handleDismissToolbar}
        />
      ) : null}
      {hasChatBridge ? (
        <>
          <DocxStagedHighlightsPortal
            hostRef={props.hostRef}
            editorRef={props.editorRef}
            stagedItems={queue.items}
            activeItemId={queue.activeItemId}
            onFocusItem={handleBadgeClick}
          />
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
        </>
      ) : null}
    </>
  );
}

export default function WordDocument(
  props: {
    readonly bytes: ArrayBuffer;
    readonly name: string;
    readonly filePath?: string | undefined;
    readonly documentKey?: string | undefined;
    readonly active?: boolean | undefined;
    readonly readOnly?: boolean;
    readonly systemFonts?: OfficeSystemFontSource | null | undefined;
    readonly onError: (error: unknown) => void;
  } & OfficeEditorCallbacks,
) {
  const gt = useGT();
  const appearance = useRenderedAppearance();
  const docxI18n = useDocxI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<DocxEditorRef>(null);
  const fontProvider = getWordFontProvider(props.systemFonts);
  const hasChatBridge = Boolean(props.onSendSelectionToChat);
  const readOnly = Boolean(props.readOnly);
  const active = props.active ?? true;
  const hasSelectionToolbar = hasChatBridge || !readOnly;
  const resolvedFilePath = props.filePath ?? props.name;
  const viewStateKey = props.documentKey ?? resolvedFilePath;

  const [zoomMode, setZoomMode] = useState<DocxZoomMode>(
    () => readDocxViewState(viewStateKey)?.zoomMode ?? "fit",
  );
  const savedScrollRef = useRef<{ scrollTop: number; scrollLeft: number } | null>(null);
  const manualZoomRef = useRef<number | null>(null);
  const documentChangeListenersRef = useRef<Set<() => void> | null>(null);
  const selectionChangeListenersRef = useRef<Set<(state: SelectionState | null) => void> | null>(
    null,
  );

  const subscribeDocumentChange = useStableCallback((listener: () => void) => {
    let listeners = documentChangeListenersRef.current;
    if (!listeners) {
      listeners = new Set();
      documentChangeListenersRef.current = listeners;
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });

  const notifyOutlineDocumentChange = useStableCallback(() => {
    const listeners = documentChangeListenersRef.current;
    if (!listeners) return;
    for (const listener of listeners) {
      listener();
    }
  });

  const subscribeSelectionChange = useStableCallback(
    (listener: (state: SelectionState | null) => void) => {
      let listeners = selectionChangeListenersRef.current;
      if (!listeners) {
        listeners = new Set();
        selectionChangeListenersRef.current = listeners;
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  );

  const handleSelectionChange = useStableCallback((state: SelectionState | null) => {
    const listeners = selectionChangeListenersRef.current;
    if (!listeners) return;
    for (const listener of listeners) {
      listener(state);
    }
  });

  const readOutlineHeadings = useStableCallback(async () => {
    const editor = editorRef.current;
    if (!editor) return null;
    try {
      const result = await editor.readParagraphs({ view: "accepted" });
      if (!result.ok) return null;
      return extractDocxOutlineHeadings(result.paragraphs);
    } catch {
      return null;
    }
  });

  const handleSelectOutlineHeading = useStableCallback((paraId: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    void editor.scrollToParagraph(paraId).catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe BetterOffice's internal DOM viewport and pages to keep comment popovers clamped inside the visible pane.
  useEffect(() => {
    if (!active) return;
    const host = hostRef.current;
    if (!host) return;
    return observeDocxCommentLayout(host);
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize BetterOffice's imperative zoom level with the preview pane width while fit-width mode is active.
  useLayoutEffect(() => {
    if (!active || zoomMode !== "fit") return;
    const host = hostRef.current;
    if (!host) return;
    return observeDocxFitWidth(host, {
      getZoom: () => editorRef.current?.getZoom(),
      applyZoom: (zoom) => {
        const editor = editorRef.current;
        if (!editor) return false;
        editor.setZoom(zoom);
        return true;
      },
      sideClearance: DOCX_DEFAULT_LEFT_CLEARANCE,
      resetHorizontalScroll: true,
    });
  }, [active, zoomMode]);

  const persistViewState = useStableCallback((scrollTop: number, scrollLeft: number) => {
    savedScrollRef.current = { scrollTop, scrollLeft };
    writeDocxViewState(viewStateKey, {
      scrollTop,
      scrollLeft,
      zoomMode,
      zoom:
        zoomMode === "manual" ? (manualZoomRef.current ?? readEditorZoom(editorRef.current)) : null,
    });
  });

  const initialZoomModeRef = useRef<DocxZoomMode>(zoomMode);
  const lastDocumentBytesRef = useRef<ArrayBuffer>(props.bytes);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track and restore BetterOffice's scroll viewport across keep-alive tab switches, evictions, and hot reloads.
  useLayoutEffect(() => {
    if (!active) return;
    const host = hostRef.current;
    if (!host) return;
    const bytesChanged = lastDocumentBytesRef.current !== props.bytes;
    lastDocumentBytesRef.current = props.bytes;

    const cached = readDocxViewState(viewStateKey);
    if (savedScrollRef.current === null && cached) {
      savedScrollRef.current = { scrollTop: cached.scrollTop, scrollLeft: cached.scrollLeft };
    }
    if (manualZoomRef.current === null && cached?.zoomMode === "manual" && cached.zoom !== null) {
      manualZoomRef.current = cached.zoom;
    }

    const initialScroll = savedScrollRef.current;
    let pendingScroll: { readonly scrollTop: number; readonly scrollLeft: number } | null =
      initialScroll && (initialScroll.scrollTop > 0 || initialScroll.scrollLeft > 0)
        ? { scrollTop: initialScroll.scrollTop, scrollLeft: initialScroll.scrollLeft }
        : null;
    let pendingManualZoom: number | null =
      initialZoomModeRef.current === "manual" ? manualZoomRef.current : null;
    let awaitingHotReloadPages = bytesChanged && pendingScroll !== null;

    let scrollContainer: HTMLElement | null = null;
    let verifyFrameId: number | null = null;
    let observer: MutationObserver | null = null;

    const cancelVerifyFrame = () => {
      if (verifyFrameId !== null) {
        cancelAnimationFrame(verifyFrameId);
        verifyFrameId = null;
      }
    };

    const disconnectObserverIfDone = () => {
      if (scrollContainer && pendingScroll === null && pendingManualZoom === null) {
        observer?.disconnect();
        observer = null;
      }
    };

    const cancelPendingRestore = () => {
      if (pendingScroll === null) return;
      pendingScroll = null;
      cancelVerifyFrame();
      disconnectObserverIfDone();
    };

    const handleScroll = () => {
      if (!scrollContainer || pendingScroll !== null || scrollContainer.clientHeight <= 0) return;
      persistViewState(scrollContainer.scrollTop, scrollContainer.scrollLeft);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "PageUp" ||
        event.key === "PageDown" ||
        event.key === "Home" ||
        event.key === "End" ||
        event.key === " "
      ) {
        cancelPendingRestore();
      }
    };

    const tryRestore = () => {
      if (!scrollContainer || scrollContainer.clientHeight <= 0) return;
      const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
      if (!pagesHost) {
        awaitingHotReloadPages = false;
        return;
      }
      if (awaitingHotReloadPages) {
        awaitingHotReloadPages = false;
      }

      if (pendingManualZoom !== null) {
        const editor = editorRef.current;
        if (editor) {
          if (Math.abs(readEditorZoom(editor) - pendingManualZoom) >= 0.001) {
            editor.setZoom(pendingManualZoom);
          }
          pendingManualZoom = null;
        }
      }

      if (pendingScroll === null) {
        disconnectObserverIfDone();
        return;
      }

      const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
      if (maxScrollTop === 0 && pagesHost.offsetHeight === 0) return;

      const targetTop = Math.min(pendingScroll.scrollTop, maxScrollTop);
      const maxScrollLeft = Math.max(0, scrollContainer.scrollWidth - scrollContainer.clientWidth);
      const targetLeft = Math.min(pendingScroll.scrollLeft, maxScrollLeft);
      scrollContainer.scrollTop = targetTop;
      scrollContainer.scrollLeft = targetLeft;

      // Once pages have mounted with non-zero height, settle restore after one animation frame
      // (so even a shortened hot-reloaded document clamps cleanly without trapping future scrolls).
      const canSettle =
        pagesHost.offsetHeight > 0 &&
        (maxScrollTop < pendingScroll.scrollTop - 1 ||
          Math.abs(scrollContainer.scrollTop - targetTop) <= 1);
      if (canSettle && verifyFrameId === null) {
        const expected = pendingScroll;
        verifyFrameId = requestAnimationFrame(() => {
          verifyFrameId = null;
          if (!scrollContainer || pendingScroll !== expected) return;
          if (scrollContainer.clientHeight > 0) {
            const nextMaxTop = Math.max(
              0,
              scrollContainer.scrollHeight - scrollContainer.clientHeight,
            );
            const nextTargetTop = Math.min(expected.scrollTop, nextMaxTop);
            if (Math.abs(scrollContainer.scrollTop - nextTargetTop) > 1) {
              scrollContainer.scrollTop = nextTargetTop;
            }
          }
          pendingScroll = null;
          disconnectObserverIfDone();
        });
      }
    };

    const attachScrollContainer = () => {
      const next = host.querySelector<HTMLElement>(".docx-editor__scroll-container");
      if (next && next !== scrollContainer) {
        scrollContainer?.removeEventListener("scroll", handleScroll);
        scrollContainer?.removeEventListener("wheel", cancelPendingRestore);
        scrollContainer?.removeEventListener("pointerdown", cancelPendingRestore);
        scrollContainer?.removeEventListener("touchstart", cancelPendingRestore);
        scrollContainer?.removeEventListener("keydown", handleKeyDown);
        scrollContainer = next;
        scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
        scrollContainer.addEventListener("wheel", cancelPendingRestore, { passive: true });
        scrollContainer.addEventListener("pointerdown", cancelPendingRestore, { passive: true });
        scrollContainer.addEventListener("touchstart", cancelPendingRestore, { passive: true });
        scrollContainer.addEventListener("keydown", handleKeyDown, { passive: true });
      }
      tryRestore();
      disconnectObserverIfDone();
    };

    attachScrollContainer();
    if (!scrollContainer || pendingScroll !== null || pendingManualZoom !== null) {
      observer = new MutationObserver(attachScrollContainer);
      observer.observe(host, { childList: true, subtree: true });
    }

    return () => {
      if (scrollContainer && pendingScroll === null && scrollContainer.clientHeight > 0) {
        persistViewState(scrollContainer.scrollTop, scrollContainer.scrollLeft);
      }
      cancelVerifyFrame();
      observer?.disconnect();
      scrollContainer?.removeEventListener("scroll", handleScroll);
      scrollContainer?.removeEventListener("wheel", cancelPendingRestore);
      scrollContainer?.removeEventListener("pointerdown", cancelPendingRestore);
      scrollContainer?.removeEventListener("touchstart", cancelPendingRestore);
      scrollContainer?.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, viewStateKey, props.bytes, persistViewState]);

  const handleSelectFitWidth = useStableCallback(() => {
    setZoomMode("fit");
    initialZoomModeRef.current = "fit";
    manualZoomRef.current = null;
    const current = savedScrollRef.current ?? readDocxViewState(viewStateKey);
    writeDocxViewState(viewStateKey, {
      scrollTop: current?.scrollTop ?? 0,
      scrollLeft: current?.scrollLeft ?? 0,
      zoomMode: "fit",
      zoom: null,
    });
  });

  const handleSelectManualZoom = useStableCallback((scale: number) => {
    setZoomMode("manual");
    initialZoomModeRef.current = "manual";
    manualZoomRef.current = scale;
    const current = savedScrollRef.current ?? readDocxViewState(viewStateKey);
    writeDocxViewState(viewStateKey, {
      scrollTop: current?.scrollTop ?? 0,
      scrollLeft: current?.scrollLeft ?? 0,
      zoomMode: "manual",
      zoom: scale,
    });
  });

  const handleError = useStableCallback((cause: Error, info?: DocxErrorInfo) => {
    if (info?.recoverable) return;
    props.onError(cause);
  });

  const handleDocumentChange = useStableCallback(() => {
    notifyOutlineDocumentChange();
    if (readOnly) return;
    props.onDocumentChange?.();
    props.onDirtyChange?.(true);
  });

  const handleSave = useStableCallback((buffer: ArrayBuffer) => {
    if (readOnly || !props.onSaveBytes) return;
    void props.onSaveBytes(new Uint8Array(buffer));
  });

  const onEditorHandleChange = useStableCallback(
    (handle: Parameters<NonNullable<OfficeEditorCallbacks["onEditorHandleChange"]>>[0]) => {
      props.onEditorHandleChange?.(handle);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register imperative export handle with the parent OfficeSaveController for autosave, Cmd+S, and export.
  useEffect(() => {
    onEditorHandleChange({
      exportBytes: async () => {
        const editor = editorRef.current;
        if (!editor) return null;
        const buffer = await editor.save();
        return buffer ? new Uint8Array(buffer) : null;
      },
    });
    return () => {
      onEditorHandleChange(null);
    };
  }, [onEditorHandleChange]);

  const handleCiteSelection = useStableCallback(() => {
    const send = props.onSendSelectionToChat;
    const editor = editorRef.current;
    if (!send || !editor) return;
    void editor
      .readSelectionInfo()
      .then((info) => {
        const text = (info?.selectedText || info?.paragraphText || "").trim();
        const page = Math.max(1, editor.getCurrentPage() || 1);
        const label = `${props.name} · Page ${page}`;
        const promptSnippet = formatOfficeEditRequestSnippet({ label, excerpt: text });
        const payload: OfficeSelectionPayload = { label, promptSnippet };
        send(payload);
      })
      .catch(() => {
        const page = Math.max(1, editor.getCurrentPage() || 1);
        const label = `${props.name} · Page ${page}`;
        send({ label, promptSnippet: formatOfficeEditRequestSnippet({ label }) });
      });
  });

  const citeLabel = gt("Cite to chat");

  const toolbarExtra = props.onSendSelectionToChat ? (
    <>
      <ToolbarSeparator />
      <ToolbarButton onClick={handleCiteSelection} ariaLabel={citeLabel} overflowLabel={citeLabel}>
        <span className="inline-flex items-center gap-1 px-1 text-xs font-medium">
          <SendIcon className="size-3.5" />
          <span>{citeLabel}</span>
        </span>
      </ToolbarButton>
    </>
  ) : null;

  // Render only the compact formatting rail without BetterOffice's Google-Docs-style TitleBar,
  // because FilePreviewPanel already renders the single document header row.
  const customToolbar = (
    <DocxFormattingToolbar
      zoomMode={zoomMode}
      onSelectFitWidth={handleSelectFitWidth}
      onSelectManualZoom={handleSelectManualZoom}
      toolbarExtra={toolbarExtra}
    />
  );

  return (
    <div
      ref={hostRef}
      data-bo-editor="docx"
      data-bo-ai-edit={hasSelectionToolbar ? "true" : undefined}
      className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <DocxEditor
        ref={editorRef}
        documentBuffer={props.bytes}
        fileName={props.name}
        colorMode={appearance}
        readOnly={readOnly}
        {...(readOnly ? { mode: "viewing" as const } : {})}
        showToolbar={!readOnly}
        toolbar={readOnly ? null : customToolbar}
        showFileOpen={false}
        showHelpMenu={false}
        showRuler={false}
        showZoomControl={true}
        showOutlineButton={false}
        pageMirror="text"
        measurementFontProvider={fontProvider}
        {...(docxI18n ? { i18n: docxI18n } : {})}
        downloadOnSave={false}
        onSave={handleSave}
        onDocumentChange={handleDocumentChange}
        onSelectionChange={handleSelectionChange}
        onError={handleError}
        loadingIndicator={<FileSurfaceLoading />}
        className="h-full min-h-0 flex-1"
      />
      <DocxOutlinePanel
        hostRef={hostRef}
        documentKey={props.bytes}
        readHeadings={readOutlineHeadings}
        onSelectHeading={handleSelectOutlineHeading}
        subscribeDocumentChange={subscribeDocumentChange}
      />
      <DocxSelectionOverlay
        hostRef={hostRef}
        editorRef={editorRef}
        name={props.name}
        resolvedFilePath={resolvedFilePath}
        readOnly={readOnly}
        active={active}
        onSendSelectionToChat={props.onSendSelectionToChat}
        subscribeSelectionChange={subscribeSelectionChange}
      />
    </div>
  );
}
