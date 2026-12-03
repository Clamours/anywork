import type { ShapeSnapshot } from "@betteroffice/pptx";
import {
  definePptxPlugin,
  EditorToolbar,
  PptxEditor,
  usePptxCommand,
  type PptxAsyncEditorApi,
  type PptxPlugin,
  type PptxPluginContext,
  type PptxPluginGeometry,
  type PptxPluginSelection,
} from "@betteroffice/pptx-react";
import { useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { usePptxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import type { OfficeEditorCallbacks, OfficeSelectionPayload } from "./officeEditBridge";
import {
  buildExcerptPreview,
  buildPptxGroundingContext,
  nextOfficeEditRequestId,
  OFFICE_EDIT_SECTION_TITLE,
  type OfficeStagedEditRequest,
} from "./officeEditRequest.logic";
import { OfficeEditQueueDock } from "./OfficeEditQueueDock";
import {
  formatOfficeEditRequestSnippet,
  type OfficeOverlayRect,
} from "./officeSelectionAnchor.logic";
import {
  OfficeSelectionEditBar,
  type OfficeSelectionSubmitOptions,
} from "./OfficeSelectionEditBar";
import type { OfficeSystemFontSource } from "./officeSystemFonts";
import { preparePptxFonts, registerPptxFallbackFonts, type PreparedPptxFonts } from "./pptxFonts";
import {
  cropCanvasRegionToBlob,
  RegionSelectOverlay,
  type NormalizedRegionBox,
} from "./RegionSelectOverlay";
import { useOfficeEditQueue } from "./useOfficeEditQueue";

const CITE_PLUGIN_ID = "t3-pptx-chat-bridge";
const CITE_COMMAND_ID = "cite-to-chat";
const REGION_COMMAND_ID = "region-select";
const EMPTY_PLUGINS: readonly PptxPlugin[] = [];

function PptxPresentButton() {
  const slideshow = usePptxCommand("slideshow");
  const disabled = !slideshow.state.enabled;
  const title = disabled
    ? (slideshow.state.disabledReason?.message ?? slideshow.label)
    : slideshow.label;
  return (
    <div className="mr-3 ml-1 shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="compact"
              variant="default"
              disabled={disabled}
              data-testid="pptx-present"
              onClick={() => {
                if (slideshow.state.enabled) {
                  void slideshow.execute(null);
                }
              }}
            >
              <PlayIcon className="fill-current" aria-hidden="true" />
              <span>{slideshow.label}</span>
            </Button>
          }
        />
        <TooltipPopup side="bottom">{title}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

// Replace PptxEditor's default toolbar shell to omit BetterOffice's unused Agent Proposals button
// while preserving the full command toolbar, plugin actions, and Present trigger.
const PPTX_TOOLBAR = (
  <div className="flex min-w-0 flex-1 items-center border-b border-border/60 bg-background">
    <div className="min-w-0 flex-1">
      <EditorToolbar mode="commands" />
    </div>
    <PptxPresentButton />
  </div>
);

interface ChatBridgeState {
  readonly regionMode: boolean;
  readonly selectionKey: string | null;
  readonly dismissedSelectionKey: string | null;
  readonly fileName: string;
  readonly filePath: string;
  readonly stagedItems: ReadonlyArray<OfficeStagedEditRequest>;
  readonly activeItemId: string | null;
  readonly sendSelectionToChat: (payload: OfficeSelectionPayload) => void;
  readonly stageEditRequest: (
    item: OfficeStagedEditRequest,
    options?: { readonly sendImmediately?: boolean | undefined },
  ) => void;
  readonly onFocusItem: (item: OfficeStagedEditRequest) => void;
}

function pptxSelectionKey(selection: PptxPluginSelection): string | null {
  if (!selection || selection.target.kind === "slide") return null;
  if (selection.target.kind === "shape") {
    return `${selection.slideId}:shape:${selection.target.shapeId}`;
  }
  const start = Math.min(selection.target.anchor, selection.target.focus);
  const end = Math.max(selection.target.anchor, selection.target.focus);
  // Single-clicking a text box in PptxEditor enters text mode with a collapsed caret;
  // key by shapeId when collapsed so moving the caret inside the same box keeps the bar stable.
  if (start === end) {
    return `${selection.slideId}:text-box:${selection.target.shapeId}`;
  }
  return `${selection.slideId}:text:${selection.target.shapeId}:${selection.target.storyId}:${start}:${end}`;
}

function findPptxShape(
  shapes: ReadonlyArray<ShapeSnapshot>,
  shapeId: string,
): ShapeSnapshot | null {
  for (const shape of shapes) {
    if (shape.id === shapeId) return shape;
    if ("children" in shape && Array.isArray(shape.children)) {
      const nested = findPptxShape(shape.children as ReadonlyArray<ShapeSnapshot>, shapeId);
      if (nested) return nested;
    }
  }
  return null;
}

function extractPptxSelectionText(
  selection: PptxPluginSelection,
  stories: ReadonlyArray<{
    readonly shapeId: string;
    readonly storyId: string;
    readonly text: string;
  }>,
  fallbackToAllStories: boolean,
): {
  readonly selectedText: string;
  readonly fullStoryText: string;
  readonly selectionStart?: number | undefined;
  readonly selectionEnd?: number | undefined;
} {
  if (selection?.target.kind === "text") {
    const target = selection.target;
    const story = stories.find(
      (entry) => entry.shapeId === target.shapeId && entry.storyId === target.storyId,
    );
    if (story) {
      const start = Math.min(target.anchor, target.focus);
      const end = Math.max(target.anchor, target.focus);
      if (end > start) {
        return {
          selectedText: story.text.slice(start, end),
          fullStoryText: story.text,
          selectionStart: start,
          selectionEnd: end,
        };
      }
      return {
        selectedText: story.text,
        fullStoryText: story.text,
      };
    }
  } else if (selection?.target.kind === "shape") {
    const shapeId = selection.target.shapeId;
    const text = stories
      .filter((entry) => entry.shapeId === shapeId)
      .map((entry) => entry.text.trim())
      .filter(Boolean)
      .join("\n");
    if (text) {
      return { selectedText: text, fullStoryText: text };
    }
  }
  if (fallbackToAllStories) {
    const text = stories
      .map((entry) => entry.text.trim())
      .filter(Boolean)
      .join("\n");
    return { selectedText: text.slice(0, 2_000), fullStoryText: text.slice(0, 2_000) };
  }
  return { selectedText: "", fullStoryText: "" };
}

function PptxSelectionOverlay(props: {
  readonly context: PptxPluginContext<ChatBridgeState>;
  readonly geometry: PptxPluginGeometry;
}) {
  const gt = useGT();
  const anchorRef = useRef<HTMLDivElement>(null);
  const [stageViewport, setStageViewport] = useState<OfficeOverlayRect | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const slideDisplayWidth = props.geometry.layout.width * props.geometry.layout.zoom;
  const slideDisplayHeight = props.geometry.layout.height * props.geometry.layout.zoom;

  // Measure the visible slide stage surround relative to .pptx-plugin-overlays so top-edge shapes
  // can float neatly into the stage margin while staying strictly inside the editor pane.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure slide stage bounds and track canvas pointer drags for smooth overlay positioning.
  useLayoutEffect(() => {
    const node = anchorRef.current;
    if (!node) return;
    const overlayEl = node.closest<HTMLElement>(".pptx-plugin-overlays");
    if (!overlayEl) return;
    const editorHost = overlayEl.closest<HTMLElement>('[data-bo-editor="pptx"]');
    const stageEl = overlayEl.parentElement?.parentElement ?? editorHost ?? overlayEl;

    const syncViewport = () => {
      const overlayRect = overlayEl.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;
      const next: OfficeOverlayRect = {
        left: stageRect.left - overlayRect.left,
        top: stageRect.top - overlayRect.top,
        width: stageRect.width,
        height: stageRect.height,
      };
      setStageViewport((prev) =>
        prev &&
        Math.round(prev.left) === Math.round(next.left) &&
        Math.round(prev.top) === Math.round(next.top) &&
        Math.round(prev.width) === Math.round(next.width) &&
        Math.round(prev.height) === Math.round(next.height)
          ? prev
          : next,
      );
    };

    syncViewport();
    const stopOverlayResize = observeResize(overlayEl, syncViewport);
    const stopStageResize = stageEl !== overlayEl ? observeResize(stageEl, syncViewport) : null;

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
      if (target instanceof Element && target.closest('[role="application"]') !== null) {
        dragging = true;
        setIsDragging(true);
      }
    };
    const handlePointerEnd = () => {
      if (!dragging) return;
      dragging = false;
      setIsDragging(false);
    };

    editorHost?.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointerup", handlePointerEnd, true);
    window.addEventListener("pointercancel", handlePointerEnd, true);
    return () => {
      stopOverlayResize();
      stopStageResize?.();
      editorHost?.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointerup", handlePointerEnd, true);
      window.removeEventListener("pointercancel", handlePointerEnd, true);
    };
  }, []);

  const {
    fileName,
    filePath,
    regionMode,
    dismissedSelectionKey,
    stagedItems,
    activeItemId,
    stageEditRequest,
    onFocusItem,
  } = props.context.state;

  const currentSlideId = props.geometry.layout.slideId;
  const currentSlideNumber = props.geometry.layout.slide;

  const stagedHighlights = stagedItems.map((item, index) => {
    if (item.anchor.kind !== "pptx" || item.anchor.slideId !== currentSlideId) return null;
    let rect: OfficeOverlayRect | null = null;
    if (item.anchor.shapeId) {
      const shapeBounds = props.geometry.getShapeRect(item.anchor.shapeId);
      if (shapeBounds && shapeBounds.width > 0 && shapeBounds.height > 0) {
        rect = {
          left: shapeBounds.x,
          top: shapeBounds.y,
          width: shapeBounds.width,
          height: shapeBounds.height,
        };
      }
    } else if (item.anchor.regionBox && slideDisplayWidth > 0 && slideDisplayHeight > 0) {
      const box = item.anchor.regionBox;
      rect = {
        left: box.normX * slideDisplayWidth,
        top: box.normY * slideDisplayHeight,
        width: box.normW * slideDisplayWidth,
        height: box.normH * slideDisplayHeight,
      };
    }
    if (!rect) return null;
    const isActive = item.id === activeItemId;
    return (
      <div key={item.id} data-testid="pptx-staged-highlight">
        <div
          style={{
            position: "absolute",
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            border: isActive
              ? "1.5px dashed rgba(37, 99, 235, 0.9)"
              : "1px dashed rgba(37, 99, 235, 0.55)",
            backgroundColor: isActive ? "rgba(59, 130, 246, 0.1)" : "rgba(59, 130, 246, 0.04)",
            borderRadius: 3,
            boxSizing: "border-box",
            pointerEvents: "none",
          }}
        />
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
            left: rect.left + rect.width - 6,
            top: Math.max(0, rect.top - 9),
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
  });

  if (regionMode) {
    return (
      <div ref={anchorRef} className="pointer-events-none absolute inset-0">
        {stagedHighlights}
        <RegionSelectOverlay
          submitMode="stage"
          onCapture={async ({ box, imageBlob, instruction, sendImmediately }) => {
            const imageFileName = imageBlob
              ? `${fileName.replace(/\.pptx$/i, "")}-slide-${currentSlideNumber}.png`
              : undefined;
            const { rangeLabel, groundingContext } = buildPptxGroundingContext({
              slideNumber: currentSlideNumber,
              box,
              imageFileName,
            });
            const slideBadge = gt("Slide {slide}", { slide: String(currentSlideNumber) });
            const regionBadge = gt("Region");
            const locationBadge = `${slideBadge} · ${regionBadge}`;
            stageEditRequest(
              {
                id: nextOfficeEditRequestId("pptx"),
                kind: "pptx",
                filePath,
                fileName,
                sectionTitle: OFFICE_EDIT_SECTION_TITLE.pptx,
                locationBadge,
                rangeLabel,
                excerptPreview: locationBadge,
                instruction,
                groundingContext,
                startIndex: currentSlideNumber,
                endIndex: currentSlideNumber,
                anchor: {
                  kind: "pptx",
                  slideId: currentSlideId,
                  slideNumber: currentSlideNumber,
                  regionBox: box,
                },
                imageBlob,
                imageFileName,
              },
              { sendImmediately },
            );
            props.context.setState((prev) => ({ ...prev, regionMode: false }));
          }}
        />
      </div>
    );
  }

  const selection = props.context.snapshot.selection;
  const selectionKey = pptxSelectionKey(selection);
  const shapeId = selection && selection.target.kind !== "slide" ? selection.target.shapeId : null;
  const shapeRect =
    !isDragging && shapeId && selectionKey && selectionKey !== dismissedSelectionKey
      ? props.geometry.getShapeRect(shapeId)
      : null;

  const viewportRect: OfficeOverlayRect = stageViewport ?? {
    left: 0,
    top: 0,
    width: slideDisplayWidth,
    height: slideDisplayHeight,
  };

  return (
    <div ref={anchorRef} className="pointer-events-none absolute inset-0">
      {stagedHighlights}
      {selection &&
      selectionKey &&
      shapeId &&
      shapeRect &&
      shapeRect.width > 0 &&
      shapeRect.height > 0 ? (
        <OfficeSelectionEditBar
          key={selectionKey}
          selectionRect={{
            left: shapeRect.x,
            top: shapeRect.y,
            width: shapeRect.width,
            height: shapeRect.height,
          }}
          viewportRect={viewportRect}
          submitMode="stage"
          onDismiss={() => {
            props.context.setState((prev) => ({
              ...prev,
              dismissedSelectionKey: selectionKey,
            }));
          }}
          onSubmit={async (instruction: string, options: OfficeSelectionSubmitOptions) => {
            let extracted: ReturnType<typeof extractPptxSelectionText> = {
              selectedText: "",
              fullStoryText: "",
            };
            let shapeName: string | undefined;
            try {
              const read = await props.context.read.readContent({ slideIds: [selection.slideId] });
              if (read.ok) {
                extracted = extractPptxSelectionText(selection, read.stories, false);
                const slide = read.slides.find((entry) => entry.id === selection.slideId);
                const matchedShape = slide ? findPptxShape(slide.shapes, shapeId) : null;
                if (matchedShape) {
                  shapeName = matchedShape.name || undefined;
                }
              }
            } catch {
              // Proceed with visual crop and slide-level grounding.
            }

            let box: NormalizedRegionBox | undefined;
            let imageBlob: Blob | undefined;
            const slideCanvas = anchorRef.current
              ?.closest<HTMLElement>('[data-bo-editor="pptx"]')
              ?.querySelector<HTMLCanvasElement>('[data-testid="pptx-slide-canvas"]');
            if (slideDisplayWidth > 0 && slideDisplayHeight > 0) {
              const normX = Math.max(0, Math.min(1, shapeRect.x / slideDisplayWidth));
              const normY = Math.max(0, Math.min(1, shapeRect.y / slideDisplayHeight));
              const normW = Math.max(
                0.01,
                Math.min(1 - normX, shapeRect.width / slideDisplayWidth),
              );
              const normH = Math.max(
                0.01,
                Math.min(1 - normY, shapeRect.height / slideDisplayHeight),
              );
              box = { normX, normY, normW, normH };
              if (slideCanvas) {
                try {
                  imageBlob = await cropCanvasRegionToBlob(slideCanvas, box);
                } catch {
                  imageBlob = undefined;
                }
              }
            }

            const imageFileName = imageBlob
              ? `${fileName.replace(/\.pptx$/i, "")}-slide-${selection.slide}.png`
              : undefined;
            const { rangeLabel, groundingContext } = buildPptxGroundingContext({
              slideNumber: selection.slide,
              shapeName,
              selectedText: extracted.selectedText,
              fullStoryText: extracted.fullStoryText,
              selectionStart: extracted.selectionStart,
              selectionEnd: extracted.selectionEnd,
              box,
              imageFileName,
            });
            const slideBadge = gt("Slide {slide}", { slide: String(selection.slide) });
            const locationBadge = shapeName ? `${slideBadge} · ${shapeName}` : slideBadge;

            stageEditRequest(
              {
                id: nextOfficeEditRequestId("pptx"),
                kind: "pptx",
                filePath,
                fileName,
                sectionTitle: OFFICE_EDIT_SECTION_TITLE.pptx,
                locationBadge,
                rangeLabel,
                excerptPreview: buildExcerptPreview(extracted.selectedText, locationBadge),
                instruction,
                groundingContext,
                startIndex: extracted.selectionStart ?? selection.slide,
                endIndex: extracted.selectionEnd ?? selection.slide,
                anchor: {
                  kind: "pptx",
                  slideId: selection.slideId,
                  slideNumber: selection.slide,
                  shapeId,
                  regionBox: box,
                },
                imageBlob,
                imageFileName,
              },
              { sendImmediately: options.sendImmediately },
            );
          }}
        />
      ) : null}
    </div>
  );
}

export default function Presentation(
  props: {
    readonly bytes: ArrayBuffer;
    readonly bytesView?: Uint8Array;
    readonly name: string;
    readonly filePath?: string | undefined;
    readonly readOnly?: boolean;
    readonly systemFonts?: OfficeSystemFontSource | null | undefined;
    readonly onError: (error: unknown) => void;
  } & OfficeEditorCallbacks,
) {
  const gt = useGT();
  const pptxI18n = usePptxI18n();
  const [preparedFonts, setPreparedFonts] = useState<PreparedPptxFonts | null>(null);
  const apiRef = useRef<PptxAsyncEditorApi | null>(null);
  const pluginContextRef = useRef<PptxPluginContext<ChatBridgeState> | null>(null);

  const fileBytes = props.bytesView ?? new Uint8Array(props.bytes);
  const handleError = useStableCallback(props.onError);
  const resolvedFilePath = props.filePath ?? props.name;
  const queue = useOfficeEditQueue(props.onSendSelectionToChat);

  const handleFocusStagedItem = useStableCallback((item: OfficeStagedEditRequest) => {
    queue.setActiveItemId(item.id);
    if (item.anchor.kind !== "pptx") return;
    const ctx = pluginContextRef.current;
    if (!ctx) return;
    const { slideId, shapeId } = item.anchor;
    const expectVersion = ctx.snapshot.version;
    if (shapeId) {
      void ctx.navigation.selectShape({ slideId, shapeId }, { expectVersion }).catch(() => {
        void ctx.navigation.goToSlide({ slideId }, { expectVersion }).catch(() => undefined);
      });
    } else {
      void ctx.navigation.goToSlide({ slideId }, { expectVersion }).catch(() => undefined);
    }
  });

  const handleBadgeClick = useStableCallback((item: OfficeStagedEditRequest) => {
    queue.setListOpen(true);
    handleFocusStagedItem(item);
  });

  const registerPluginContext = useStableCallback((context: PptxPluginContext<ChatBridgeState>) => {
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
  });

  const unregisterPluginContext = useStableCallback(
    (context: PptxPluginContext<ChatBridgeState>) => {
      if (pluginContextRef.current === context) {
        pluginContextRef.current = null;
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Push staged queue items into BetterOffice's PPTX plugin store for on-slide dashed highlights.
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Prepare host and bundled font faces for this deck off-WASM before mounting PptxEditor.
  useEffect(() => {
    let cancelled = false;
    void preparePptxFonts(props.bytes, props.systemFonts)
      .then((loaded) => {
        if (!cancelled) setPreparedFonts(loaded);
      })
      .catch((cause: unknown) => {
        if (!cancelled) handleError(cause);
      });
    return () => {
      cancelled = true;
    };
  }, [props.bytes, props.systemFonts, handleError]);

  const handleReady = useStableCallback((api: PptxAsyncEditorApi) => {
    apiRef.current = api;
    props.onEditorHandleChange?.({
      exportBytes: async () => (apiRef.current ? await apiRef.current.save() : null),
    });
    if (preparedFonts && preparedFonts.fallbackFonts.length > 0) {
      void registerPptxFallbackFonts(api, preparedFonts.fallbackFonts);
    }
    return () => {
      if (apiRef.current === api) {
        apiRef.current = null;
        props.onEditorHandleChange?.(null);
      }
    };
  });

  const handleDocumentChange = useStableCallback(() => {
    if (props.readOnly) return;
    props.onDocumentChange?.();
    props.onDirtyChange?.(true);
  });

  const handleSave = useStableCallback((savedBytes: Uint8Array) => {
    if (props.readOnly || !props.onSaveBytes) return;
    void props.onSaveBytes(savedBytes);
  });

  const sendSelectionToChat = useStableCallback((payload: OfficeSelectionPayload) => {
    props.onSendSelectionToChat?.(payload);
  });

  const hasChatBridge = Boolean(props.onSendSelectionToChat);
  const citeLabel = gt("Cite to chat");
  const regionLabel = gt("Free region select");
  const readFailedLabel = gt("Could not read slide content.");
  const fileName = props.name;

  const plugins: readonly PptxPlugin[] = hasChatBridge
    ? [
        definePptxPlugin<ChatBridgeState>({
          id: CITE_PLUGIN_ID,
          revision: `${resolvedFilePath}|${citeLabel}|${regionLabel}`,
          createState: () => ({
            regionMode: false,
            selectionKey: null,
            dismissedSelectionKey: null,
            fileName,
            filePath: resolvedFilePath,
            stagedItems: [],
            activeItemId: null,
            sendSelectionToChat,
            stageEditRequest: queue.addItem,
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
            if (event.type === "load") {
              const nextKey = pptxSelectionKey(context.snapshot.selection);
              context.setState((prev) => ({
                ...prev,
                selectionKey: nextKey,
                dismissedSelectionKey: null,
              }));
            } else if (event.type === "document-change") {
              // Quietly dismiss while the user types or edits the selected shape manually.
              if (context.state.selectionKey !== null) {
                context.setState((prev) => ({
                  ...prev,
                  dismissedSelectionKey: prev.selectionKey,
                }));
              }
            } else if (event.type === "selection-change") {
              const nextKey = pptxSelectionKey(event.selection);
              const clearDismiss =
                context.state.dismissedSelectionKey !== null &&
                context.state.dismissedSelectionKey !== nextKey;
              if (nextKey !== context.state.selectionKey || clearDismiss) {
                context.setState((prev) => ({
                  ...prev,
                  selectionKey: nextKey,
                  dismissedSelectionKey: clearDismiss ? null : prev.dismissedSelectionKey,
                }));
              }
            }
          },
          overlay: PptxSelectionOverlay,
          commands: [
            {
              id: CITE_COMMAND_ID,
              label: citeLabel,
              mutatesDocument: false,
              execute: async (context) => {
                const selection = context.snapshot.selection;
                const slideId = selection?.slideId;
                const slideNumber = selection?.slide ?? 1;
                const read = await context.read.readContent(slideId ? { slideIds: [slideId] } : {});
                if (!read.ok) {
                  return {
                    ok: false,
                    failure: { code: "read-failed", message: readFailedLabel },
                  };
                }

                const extracted = extractPptxSelectionText(selection, read.stories, true);
                const label = `${fileName} · Slide ${slideNumber}`;
                sendSelectionToChat({
                  label,
                  promptSnippet: formatOfficeEditRequestSnippet({
                    label,
                    excerpt: extracted.selectedText,
                  }),
                });
                return { ok: true, status: "executed" };
              },
            },
            {
              id: REGION_COMMAND_ID,
              label: regionLabel,
              mutatesDocument: false,
              getState: (context) => ({
                enabled: true,
                active: context.state.regionMode,
              }),
              execute: (context) => {
                context.setState((prev) => ({ ...prev, regionMode: !prev.regionMode }));
                return { ok: true, status: "executed" };
              },
            },
          ],
          toolbar: [CITE_COMMAND_ID, REGION_COMMAND_ID],
        }),
      ]
    : EMPTY_PLUGINS;

  if (!preparedFonts) {
    return <FileSurfaceLoading />;
  }

  return (
    <div
      data-bo-editor="pptx"
      className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <PptxEditor
        file={fileBytes}
        fonts={preparedFonts.fonts}
        fileName={props.name}
        readOnly={Boolean(props.readOnly)}
        {...(props.readOnly ? {} : { toolbar: PPTX_TOOLBAR })}
        {...(pptxI18n ? { i18n: pptxI18n } : {})}
        downloadOnSave={false}
        onReady={handleReady}
        onDocumentChange={handleDocumentChange}
        onSave={handleSave}
        onError={handleError}
        plugins={plugins}
        loadingIndicator={<FileSurfaceLoading />}
        style={{
          flex: 1,
          minHeight: 0,
          height: "100%",
          color: "var(--foreground)",
          background: "var(--background)",
          fontFamily: "var(--font-sans)",
        }}
      />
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
