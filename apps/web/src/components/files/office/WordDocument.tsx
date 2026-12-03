import "@betteroffice/docx-react/styles.css";
import type { BundledFontProvider } from "@betteroffice/docx/layout";
import {
  defineDocxPlugin,
  DocxEditor,
  EditorToolbar,
  ToolbarButton,
  ToolbarSeparator,
  type DocxEditorRef,
  type DocxErrorInfo,
  type DocxPlugin,
  type DocxPluginContext,
  type DocxPluginGeometry,
  type DocxPluginSelection,
} from "@betteroffice/docx-react";
import { useGT } from "gt-react";
import { SendIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { observeResize } from "~/lib/observeResize";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { useDocxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import { observeDocxCommentLayout } from "./docxCommentLayout";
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
import {
  OfficeSelectionEditBar,
  type OfficeSelectionSubmitOptions,
} from "./OfficeSelectionEditBar";
import type { OfficeSystemFontSource } from "./officeSystemFonts";
import { useOfficeEditQueue } from "./useOfficeEditQueue";

const DEFAULT_DOCX_FONT_PROVIDER = wordFonts();
const DOCX_FONT_PROVIDERS = new WeakMap<OfficeSystemFontSource, BundledFontProvider>();
const DOCX_AI_EDIT_PLUGIN_ID = "t3-docx-ai-selection";
const EMPTY_DOCX_PLUGINS: readonly DocxPlugin[] = [];

interface MeasuredDocxAnchor {
  readonly selectionRect: OfficeOverlayRect;
  readonly viewportRect: OfficeOverlayRect;
}

interface DocxAiEditPluginState {
  readonly stagedItems: ReadonlyArray<OfficeStagedEditRequest>;
  readonly activeItemId: string | null;
  readonly onFocusItem: (item: OfficeStagedEditRequest) => void;
}

function getWordFontProvider(systemFonts?: OfficeSystemFontSource | null): BundledFontProvider {
  if (!systemFonts) return DEFAULT_DOCX_FONT_PROVIDER;
  const cached = DOCX_FONT_PROVIDERS.get(systemFonts);
  if (cached) return cached;
  const provider = wordFonts(systemFonts);
  DOCX_FONT_PROVIDERS.set(systemFonts, provider);
  return provider;
}

function docxSelectionKey(selection: DocxPluginSelection | null): string | null {
  const range = selection?.displayRange;
  if (!range || range.from === range.to) return null;
  const start = Math.min(range.from, range.to);
  const end = Math.max(range.from, range.to);
  return `${range.story}:${start}:${end}`;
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

function measureDocxSelectionAnchor(host: HTMLElement): MeasuredDocxAnchor | null {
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
  }

  const selectionRect = computeSelectionAnchorRect(fragmentRects);
  return selectionRect ? { selectionRect, viewportRect } : null;
}

function sameMeasuredDocxAnchor(
  left: MeasuredDocxAnchor | null,
  right: MeasuredDocxAnchor | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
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

/** Renders persistent dashed highlights and numbered markers for staged Word edit requests inside .docx-plugin-overlays. */
function DocxStagedHighlightsOverlay(props: {
  readonly context: DocxPluginContext<DocxAiEditPluginState>;
  readonly geometry: DocxPluginGeometry;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [pagesOffset, setPagesOffset] = useState<{
    readonly dx: number;
    readonly dy: number;
  } | null>(null);
  const { stagedItems, activeItemId, onFocusItem } = props.context.state;
  const hasItems = stagedItems.length > 0;
  const zoom = props.geometry.layout.zoom;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Align unscaled page-host highlight fragments with .docx-plugin-overlays across zoom and resize.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const overlayEl = root.closest<HTMLElement>(".docx-plugin-overlays");
    const host = root.closest<HTMLElement>('[data-bo-editor="docx"]');
    const pagesHost = host?.querySelector<HTMLElement>("[data-docx-pages-host]") ?? null;
    if (!overlayEl || !pagesHost) return;
    const pagesWrapper = pagesHost.parentElement;

    const syncOffset = () => {
      const overlayRect = overlayEl.getBoundingClientRect();
      const pagesRect = pagesHost.getBoundingClientRect();
      const dx = pagesRect.left - overlayRect.left;
      const dy = pagesRect.top - overlayRect.top;
      setPagesOffset((prev) =>
        prev && Math.round(prev.dx) === Math.round(dx) && Math.round(prev.dy) === Math.round(dy)
          ? prev
          : { dx, dy },
      );
    };

    syncOffset();
    const stopOverlayResize = observeResize(overlayEl, syncOffset);
    const stopPagesResize = observeResize(pagesHost, syncOffset);
    const stopWrapperResize =
      pagesWrapper && pagesWrapper !== overlayEl ? observeResize(pagesWrapper, syncOffset) : null;
    return () => {
      stopOverlayResize();
      stopPagesResize();
      stopWrapperResize?.();
    };
  }, []);

  return (
    <div ref={rootRef} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      {hasItems && pagesOffset
        ? stagedItems.map((item, index) => {
            if (item.anchor.kind !== "docx" || item.anchor.fragmentRects.length === 0) return null;
            const isActive = item.id === activeItemId;
            const first = item.anchor.fragmentRects[0]!;
            let badgeRight = pagesOffset.dx + (first.left + first.width) * zoom;
            let badgeTop = pagesOffset.dy + first.top * zoom;
            for (const frag of item.anchor.fragmentRects) {
              const top = pagesOffset.dy + frag.top * zoom;
              const right = pagesOffset.dx + (frag.left + frag.width) * zoom;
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
                      left: pagesOffset.dx + frag.left * zoom,
                      top: pagesOffset.dy + frag.top * zoom,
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
                    onFocusItem(item);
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
          })
        : null}
    </div>
  );
}

export default function WordDocument(
  props: {
    readonly bytes: ArrayBuffer;
    readonly name: string;
    readonly filePath?: string | undefined;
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
  const pluginContextRef = useRef<DocxPluginContext<DocxAiEditPluginState> | null>(null);
  const latestSelectionRef = useRef<DocxPluginSelection | null>(null);
  const fontProvider = getWordFontProvider(props.systemFonts);
  const hasChatBridge = Boolean(props.onSendSelectionToChat);
  const resolvedFilePath = props.filePath ?? props.name;

  const [selectionKey, setSelectionKey] = useState<string | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [measuredAnchor, setMeasuredAnchor] = useState<MeasuredDocxAnchor | null>(null);
  const scheduleAnchorMeasureRef = useRef<(() => void) | null>(null);

  const queue = useOfficeEditQueue(props.onSendSelectionToChat);

  const handleFocusStagedItem = useStableCallback(
    (item: OfficeStagedEditRequest, options?: { readonly openList?: boolean }) => {
      queue.setActiveItemId(item.id);
      if (options?.openList) queue.setListOpen(true);
      if (item.anchor.kind !== "docx") return;
      const ctx = pluginContextRef.current;
      const { page, paraId, story } = item.anchor;
      if (ctx && paraId) {
        void ctx.navigation
          .scrollToParagraph(
            { story: story ?? "body", paraId },
            { expectVersion: ctx.snapshot.version },
          )
          .then((result) => {
            if (!result.ok) {
              editorRef.current?.scrollToPage(page);
            }
          })
          .catch(() => {
            editorRef.current?.scrollToPage(page);
          });
        return;
      }
      editorRef.current?.scrollToPage(page);
    },
  );

  const handleBadgeClick = useStableCallback((item: OfficeStagedEditRequest) => {
    handleFocusStagedItem(item, { openList: true });
  });

  const registerPluginContext = useStableCallback(
    (context: DocxPluginContext<DocxAiEditPluginState>) => {
      pluginContextRef.current = context;
      if (
        context.state.stagedItems !== queue.items ||
        context.state.activeItemId !== queue.activeItemId
      ) {
        context.setState((prev) => ({
          ...prev,
          stagedItems: queue.items,
          activeItemId: queue.activeItemId,
          onFocusItem: handleBadgeClick,
        }));
      }
    },
  );

  const unregisterPluginContext = useStableCallback(
    (context: DocxPluginContext<DocxAiEditPluginState>) => {
      if (pluginContextRef.current === context) {
        pluginContextRef.current = null;
      }
    },
  );

  // Sync staged items into plugin state so the on-document dashed highlight overlay updates immediately.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Push React staged queue state into BetterOffice's plugin store for overlay painting.
  useEffect(() => {
    const ctx = pluginContextRef.current;
    if (!ctx) return;
    ctx.setState((prev) => ({
      ...prev,
      stagedItems: queue.items,
      activeItemId: queue.activeItemId,
      onFocusItem: handleBadgeClick,
    }));
  }, [queue.items, queue.activeItemId, handleBadgeClick]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe BetterOffice's internal DOM viewport and pages to keep comment popovers clamped inside the visible pane.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return observeDocxCommentLayout(host);
  }, []);

  // Track pointer drags on the document canvas so the floating edit bar waits until pointer release.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Suppress floating AI edit bar jitter while the user is drag-selecting text.
  useEffect(() => {
    if (!hasChatBridge) return;
    const host = hostRef.current;
    if (!host) return;
    let dragging = false;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest('[data-testid="office-selection-edit-bar"]') !== null ||
          target.closest('[data-testid="office-edit-queue-dock"]') !== null)
      ) {
        return;
      }
      dragging = true;
      setIsDragging(true);
    };
    const handlePointerEnd = () => {
      if (!dragging) return;
      dragging = false;
      setIsDragging(false);
      scheduleAnchorMeasureRef.current?.();
    };
    host.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointerup", handlePointerEnd, true);
    window.addEventListener("pointercancel", handlePointerEnd, true);
    return () => {
      host.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointerup", handlePointerEnd, true);
      window.removeEventListener("pointercancel", handlePointerEnd, true);
    };
  }, [hasChatBridge]);

  const showSelectionBar =
    hasChatBridge && selectionKey !== null && selectionKey !== dismissedKey && !isDragging;

  // Measure the painted selection highlight rects in host coordinates (outside .oox-root) and track scroll/resize/paint updates.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track selection highlight geometry against the Word scroll viewport.
  useLayoutEffect(() => {
    if (!showSelectionBar) {
      scheduleAnchorMeasureRef.current = null;
      return;
    }
    const host = hostRef.current;
    if (!host) return;

    let frameId: number | null = null;
    const sync = () => {
      const next = measureDocxSelectionAnchor(host);
      setMeasuredAnchor((current) => (sameMeasuredDocxAnchor(current, next) ? current : next));
    };
    const scheduleSync = () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        sync();
      });
    };
    scheduleAnchorMeasureRef.current = scheduleSync;

    // Selection highlight divs may commit one frame after plugin selection-change fires.
    scheduleSync();

    const scrollContainer = host.querySelector<HTMLElement>(".docx-editor__scroll-container");
    const pagesHost = host.querySelector<HTMLElement>("[data-docx-pages-host]");
    scrollContainer?.addEventListener("scroll", scheduleSync, { passive: true });
    const stopHostResize = observeResize(host, scheduleSync);
    const stopScrollResize = scrollContainer ? observeResize(scrollContainer, scheduleSync) : null;
    const mutationObserver = new MutationObserver(scheduleSync);
    mutationObserver.observe(pagesHost ?? host, {
      childList: true,
      subtree: pagesHost === null,
      attributes: true,
      attributeFilter: ["style"],
    });

    return () => {
      scheduleAnchorMeasureRef.current = null;
      if (frameId !== null) cancelAnimationFrame(frameId);
      scrollContainer?.removeEventListener("scroll", scheduleSync);
      stopHostResize();
      stopScrollResize?.();
      mutationObserver.disconnect();
    };
  }, [showSelectionBar]);

  const handlePluginSelection = useStableCallback((selection: DocxPluginSelection | null) => {
    latestSelectionRef.current = selection;
    const nextKey = docxSelectionKey(selection);
    setSelectionKey(nextKey);
    setDismissedKey((prev) => (nextKey !== null && prev === nextKey ? prev : null));
    if (nextKey === null) {
      setMeasuredAnchor(null);
    } else {
      scheduleAnchorMeasureRef.current?.();
    }
  });

  const handlePluginLayoutChange = useStableCallback(() => {
    scheduleAnchorMeasureRef.current?.();
  });

  const handleError = useStableCallback((cause: Error, info?: DocxErrorInfo) => {
    if (info?.recoverable) return;
    props.onError(cause);
  });

  const handleDocumentChange = useStableCallback(() => {
    if (props.readOnly) return;
    props.onDocumentChange?.();
    props.onDirtyChange?.(true);
  });

  const handleSave = useStableCallback((buffer: ArrayBuffer) => {
    if (props.readOnly || !props.onSaveBytes) return;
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

  const handleSubmitSelectionEdit = useStableCallback(
    async (instruction: string, options: OfficeSelectionSubmitOptions) => {
      const editor = editorRef.current;
      const host = hostRef.current;
      if (!editor) return;

      const fragmentRects = host ? captureDocxUnscaledFragments(host) : [];
      const selection = pluginContextRef.current?.snapshot.selection ?? latestSelectionRef.current;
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
      const story = selection?.displayRange?.story ?? "body";
      const isMultiParagraph = selection?.formatting?.isMultiParagraph ?? false;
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
        filePath: resolvedFilePath,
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

  const plugins: readonly DocxPlugin[] = hasChatBridge
    ? [
        defineDocxPlugin<DocxAiEditPluginState>({
          id: DOCX_AI_EDIT_PLUGIN_ID,
          revision: "v2",
          createState: () => ({
            stagedItems: [],
            activeItemId: null,
            onFocusItem: handleBadgeClick,
          }),
          initialize: (context) => {
            registerPluginContext(context);
            context.onCleanup(() => {
              unregisterPluginContext(context);
            });
          },
          onEvent: (context, event) => {
            registerPluginContext(context);
            if (event.type === "selection-change") {
              handlePluginSelection(event.selection);
            } else if (event.type === "load") {
              handlePluginSelection(context.snapshot.selection);
            } else if (event.type === "layout-change") {
              handlePluginLayoutChange();
            }
          },
          overlay: DocxStagedHighlightsOverlay,
        }),
      ]
    : EMPTY_DOCX_PLUGINS;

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
    <EditorToolbar>
      <EditorToolbar.Toolbar />
    </EditorToolbar>
  );

  return (
    <div
      ref={hostRef}
      data-bo-editor="docx"
      data-bo-ai-edit={hasChatBridge ? "true" : undefined}
      className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <DocxEditor
        ref={editorRef}
        documentBuffer={props.bytes}
        fileName={props.name}
        colorMode={appearance}
        readOnly={Boolean(props.readOnly)}
        {...(props.readOnly ? { mode: "viewing" as const } : {})}
        initialZoom={0.75}
        showToolbar={!props.readOnly}
        toolbar={props.readOnly ? null : customToolbar}
        {...(toolbarExtra ? { toolbarExtra } : {})}
        showFileOpen={false}
        showHelpMenu={false}
        showRuler={false}
        showZoomControl={true}
        showOutlineButton={true}
        measurementFontProvider={fontProvider}
        {...(docxI18n ? { i18n: docxI18n } : {})}
        plugins={plugins}
        downloadOnSave={false}
        onSave={handleSave}
        onDocumentChange={handleDocumentChange}
        onError={handleError}
        loadingIndicator={<FileSurfaceLoading />}
        className="h-full min-h-0 flex-1"
      />
      {showSelectionBar && measuredAnchor && selectionKey ? (
        <OfficeSelectionEditBar
          key={selectionKey}
          selectionRect={measuredAnchor.selectionRect}
          viewportRect={measuredAnchor.viewportRect}
          submitMode="stage"
          onSubmit={handleSubmitSelectionEdit}
          onDismiss={() => setDismissedKey(selectionKey)}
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
  );
}
