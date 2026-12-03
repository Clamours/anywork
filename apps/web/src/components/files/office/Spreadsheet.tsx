import { normalizeRange } from "@betteroffice/xlsx";
import {
  defineXlsxPlugin,
  EditorToolbar,
  XlsxEditor,
  type XlsxAsyncEditorApi,
  type XlsxPlugin,
  type XlsxPluginContext,
  type XlsxPluginGeometry,
  type XlsxPluginSelection,
} from "@betteroffice/xlsx-react";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { useXlsxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import {
  formatRangeA1,
  type OfficeEditorCallbacks,
  type OfficeSelectionPayload,
} from "./officeEditBridge";
import {
  buildExcerptPreview,
  buildXlsxGroundingContext,
  formatXlsxCellsMarkdownTable,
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
import { useOfficeEditQueue } from "./useOfficeEditQueue";
import { prepareXlsxFonts } from "./xlsxFonts";

const CITE_PLUGIN_ID = "t3-xlsx-chat-bridge";
const CITE_COMMAND_ID = "cite-to-chat";
const MAX_CITED_ROWS = 40;
const MAX_CITED_COLS = 16;
const EMPTY_PLUGINS: readonly XlsxPlugin[] = [];

// Replace XlsxEditor's default toolbar to omit BetterOffice's unused Agent Proposals button
// while preserving the full command formatting toolbar, plugin actions, and formula bar.
const XLSX_TOOLBAR = (
  <EditorToolbar mode="commands">
    <EditorToolbar.Toolbar />
    <div className="flex min-h-9 items-center overflow-x-auto overflow-y-hidden border-t border-border/50 bg-background px-3 py-1 text-foreground">
      <EditorToolbar.FormulaBar />
    </div>
  </EditorToolbar>
);

interface XlsxChatBridgeState {
  readonly fileName: string;
  readonly filePath: string;
  readonly initialSelectionKey: string | null;
  readonly selectionKey: string | null;
  readonly userMovedSelection: boolean;
  readonly dismissedSelectionKey: string | null;
  readonly stagedItems: ReadonlyArray<OfficeStagedEditRequest>;
  readonly activeItemId: string | null;
  readonly sendSelectionToChat: (payload: OfficeSelectionPayload) => void;
  readonly stageEditRequest: (
    item: OfficeStagedEditRequest,
    options?: { readonly sendImmediately?: boolean | undefined },
  ) => void;
  readonly onFocusItem: (item: OfficeStagedEditRequest) => void;
}

function xlsxSelectionKey(selection: XlsxPluginSelection): string | null {
  if (!selection?.cells) return null;
  const normalized = normalizeRange(selection.cells);
  return `${selection.sheetId}:${normalized.top}:${normalized.left}:${normalized.bottom}:${normalized.right}`;
}

async function readXlsxSelectedRange(context: XlsxPluginContext<XlsxChatBridgeState>) {
  const selection = context.snapshot.selection;
  if (!selection) return null;
  const rawRange = selection.cells
    ? normalizeRange(selection.cells)
    : { top: 0, left: 0, bottom: 0, right: 0 };
  const clampedRange = {
    top: rawRange.top,
    left: rawRange.left,
    bottom: Math.min(rawRange.bottom, rawRange.top + MAX_CITED_ROWS - 1),
    right: Math.min(rawRange.right, rawRange.left + MAX_CITED_COLS - 1),
  };
  const a1 = formatRangeA1(clampedRange);
  const read = await context.read.readCells({
    ranges: [{ sheetId: selection.sheetId, range: { kind: "a1", a1 } }],
  });
  if (!read.ok) return null;
  const sheetName =
    read.sheets.find((sheet) => sheet.sheetId === selection.sheetId)?.name ??
    `Sheet ${selection.sheetIndex + 1}`;
  const cells = read.ranges[0]?.cells ?? [];
  return {
    sheetId: selection.sheetId,
    sheetName,
    a1,
    range: clampedRange,
    cells,
  };
}

function XlsxSelectionOverlay(props: {
  readonly context: XlsxPluginContext<XlsxChatBridgeState>;
  readonly geometry: XlsxPluginGeometry;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [overlaySize, setOverlaySize] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [clickedCanvas, setClickedCanvas] = useState(false);
  const [isCellEditing, setIsCellEditing] = useState(false);

  // Measure the .xlsx-plugin-overlays container (which has overflow: hidden), suppress while
  // dragging or typing in the inline cell editor, and require user interaction before showing.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe spreadsheet overlay size, canvas pointer drags, and inline cell editor presence.
  useLayoutEffect(() => {
    const node = anchorRef.current;
    if (!node) return;
    const overlayEl = node.closest<HTMLElement>(".xlsx-plugin-overlays");
    const editorHost = node.closest<HTMLElement>('[data-bo-editor="xlsx"]');

    const syncSize = () => {
      if (!overlayEl) return;
      const width = overlayEl.clientWidth;
      const height = overlayEl.clientHeight;
      if (width <= 0 || height <= 0) return;
      setOverlaySize((prev) =>
        prev && prev.width === width && prev.height === height ? prev : { width, height },
      );
    };

    syncSize();
    const stopResize = overlayEl ? observeResize(overlayEl, syncSize) : null;

    const syncCellEditor = () => {
      if (!editorHost) return;
      const editing = editorHost.querySelector('[data-testid="xlsx-cell-editor"]') !== null;
      setIsCellEditing(editing);
    };
    syncCellEditor();
    const mutationObserver = editorHost ? new MutationObserver(syncCellEditor) : null;
    if (editorHost && mutationObserver) {
      mutationObserver.observe(editorHost, { childList: true, subtree: true });
    }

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
      if (target instanceof HTMLCanvasElement) {
        dragging = true;
        setIsDragging(true);
      }
    };
    const handlePointerEnd = () => {
      if (!dragging) return;
      dragging = false;
      setIsDragging(false);
      setClickedCanvas(true);
    };

    editorHost?.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointerup", handlePointerEnd, true);
    window.addEventListener("pointercancel", handlePointerEnd, true);
    return () => {
      stopResize?.();
      mutationObserver?.disconnect();
      editorHost?.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointerup", handlePointerEnd, true);
      window.removeEventListener("pointercancel", handlePointerEnd, true);
    };
  }, []);

  const {
    fileName,
    filePath,
    userMovedSelection,
    dismissedSelectionKey,
    stagedItems,
    activeItemId,
    stageEditRequest,
    onFocusItem,
  } = props.context.state;
  const selection = props.context.snapshot.selection;
  const selectionKey = xlsxSelectionKey(selection);
  const selectedCells = selection?.cells ?? null;
  const canShow =
    (userMovedSelection || clickedCanvas) &&
    !isDragging &&
    !isCellEditing &&
    selection !== null &&
    selectedCells !== null &&
    selectionKey !== null &&
    selectionKey !== dismissedSelectionKey;

  const rangeRect =
    canShow && selection !== null && selectedCells !== null
      ? props.geometry.getRangeRect({
          sheetId: selection.sheetId,
          range: normalizeRange(selectedCells),
        })
      : null;

  const viewportRect: OfficeOverlayRect = {
    left: 0,
    top: 0,
    width: overlaySize?.width ?? props.geometry.layout.viewport.width * props.geometry.layout.zoom,
    height:
      overlaySize?.height ?? props.geometry.layout.viewport.height * props.geometry.layout.zoom,
  };

  const currentSheetId = props.geometry.layout.sheetId;

  return (
    <div ref={anchorRef} className="pointer-events-none absolute inset-0">
      {stagedItems.map((item, index) => {
        if (item.anchor.kind !== "xlsx" || item.anchor.sheetId !== currentSheetId) return null;
        const rect = props.geometry.getRangeRect({
          sheetId: item.anchor.sheetId,
          range: item.anchor.range,
        });
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        const isActive = item.id === activeItemId;
        return (
          <div key={item.id} data-testid="xlsx-staged-highlight">
            <div
              style={{
                position: "absolute",
                left: rect.x,
                top: rect.y,
                width: rect.width,
                height: rect.height,
                border: isActive
                  ? "1.5px dashed rgba(37, 99, 235, 0.9)"
                  : "1px dashed rgba(37, 99, 235, 0.55)",
                backgroundColor: isActive ? "rgba(59, 130, 246, 0.1)" : "rgba(59, 130, 246, 0.04)",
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
                left: Math.min(viewportRect.width - 20, rect.x + rect.width - 6),
                top: Math.max(2, rect.y - 8),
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
      {canShow &&
      selectionKey !== null &&
      rangeRect &&
      rangeRect.width > 0 &&
      rangeRect.height > 0 ? (
        <OfficeSelectionEditBar
          key={selectionKey}
          selectionRect={{
            left: rangeRect.x,
            top: rangeRect.y,
            width: rangeRect.width,
            height: rangeRect.height,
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
            const read = await readXlsxSelectedRange(props.context);
            if (!read) return;
            const { rangeLabel, groundingContext } = buildXlsxGroundingContext({
              sheetName: read.sheetName,
              a1: read.a1,
              rows: read.cells,
            });
            const cellPreview = read.cells
              .flatMap((row) => row.map((cell) => cell.displayText.trim()))
              .filter(Boolean)
              .slice(0, 6)
              .join(" · ");

            stageEditRequest(
              {
                id: nextOfficeEditRequestId("xlsx"),
                kind: "xlsx",
                filePath,
                fileName,
                sectionTitle: OFFICE_EDIT_SECTION_TITLE.xlsx,
                locationBadge: rangeLabel,
                rangeLabel,
                excerptPreview: buildExcerptPreview(cellPreview, rangeLabel),
                instruction,
                groundingContext,
                startIndex: read.range.top + 1,
                endIndex: read.range.bottom + 1,
                anchor: {
                  kind: "xlsx",
                  sheetId: read.sheetId,
                  sheetName: read.sheetName,
                  range: read.range,
                },
              },
              { sendImmediately: options.sendImmediately },
            );
          }}
        />
      ) : null}
    </div>
  );
}

export default function Spreadsheet(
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
  const xlsxI18n = useXlsxI18n();
  const apiRef = useRef<XlsxAsyncEditorApi | null>(null);
  const pluginContextRef = useRef<XlsxPluginContext<XlsxChatBridgeState> | null>(null);
  const [fontsReady, setFontsReady] = useState(false);

  const fileBytes = props.bytesView ?? new Uint8Array(props.bytes);
  const handleError = useStableCallback(props.onError);
  const resolvedFilePath = props.filePath ?? props.name;
  const queue = useOfficeEditQueue(props.onSendSelectionToChat);

  const handleFocusStagedItem = useStableCallback((item: OfficeStagedEditRequest) => {
    queue.setActiveItemId(item.id);
    if (item.anchor.kind !== "xlsx") return;
    const ctx = pluginContextRef.current;
    if (!ctx) return;
    const { sheetId, range } = item.anchor;
    void ctx.navigation
      .selectCells(
        {
          sheetId,
          selection: {
            anchor: { row: range.top, col: range.left },
            focus: { row: range.bottom, col: range.right },
          },
        },
        { expectVersion: ctx.snapshot.version },
      )
      .catch(() => undefined);
  });

  const handleBadgeClick = useStableCallback((item: OfficeStagedEditRequest) => {
    queue.setListOpen(true);
    handleFocusStagedItem(item);
  });

  const registerPluginContext = useStableCallback(
    (context: XlsxPluginContext<XlsxChatBridgeState>) => {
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
    (context: XlsxPluginContext<XlsxChatBridgeState>) => {
      if (pluginContextRef.current === context) {
        pluginContextRef.current = null;
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Push staged queue items into BetterOffice's XLSX plugin store for on-grid dashed highlights.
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register workbook fonts into document.fonts before XlsxEditor paints its initial Canvas frame.
  useEffect(() => {
    let cancelled = false;
    void prepareXlsxFonts(props.bytes, props.systemFonts)
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setFontsReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [props.bytes, props.systemFonts]);

  const handleReady = useStableCallback((api: XlsxAsyncEditorApi) => {
    apiRef.current = api;
    props.onEditorHandleChange?.({
      exportBytes: async () => (apiRef.current ? await apiRef.current.save() : null),
    });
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
  const readFailedLabel = gt("Could not read selected cells.");
  const fileName = props.name;

  const plugins: readonly XlsxPlugin[] = hasChatBridge
    ? [
        defineXlsxPlugin<XlsxChatBridgeState>({
          id: CITE_PLUGIN_ID,
          revision: `${resolvedFilePath}|${citeLabel}`,
          createState: () => ({
            fileName,
            filePath: resolvedFilePath,
            initialSelectionKey: null,
            selectionKey: null,
            userMovedSelection: false,
            dismissedSelectionKey: null,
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
              const initialKey = xlsxSelectionKey(context.snapshot.selection);
              context.setState((prev) => ({
                ...prev,
                initialSelectionKey: initialKey,
                selectionKey: initialKey,
                userMovedSelection: false,
                dismissedSelectionKey: null,
              }));
            } else if (event.type === "selection-change") {
              const nextKey = xlsxSelectionKey(event.selection);
              const moved =
                context.state.userMovedSelection ||
                (nextKey !== null && nextKey !== context.state.initialSelectionKey);
              const clearDismiss =
                context.state.dismissedSelectionKey !== null &&
                context.state.dismissedSelectionKey !== nextKey;
              if (
                nextKey !== context.state.selectionKey ||
                moved !== context.state.userMovedSelection ||
                clearDismiss
              ) {
                context.setState((prev) => ({
                  ...prev,
                  selectionKey: nextKey,
                  userMovedSelection: moved,
                  dismissedSelectionKey: clearDismiss ? null : prev.dismissedSelectionKey,
                }));
              }
            }
          },
          overlay: XlsxSelectionOverlay,
          commands: [
            {
              id: CITE_COMMAND_ID,
              label: citeLabel,
              mutatesDocument: false,
              execute: async (context) => {
                if (!context.snapshot.selection) {
                  return { ok: true, status: "noop" };
                }
                const read = await readXlsxSelectedRange(context);
                if (!read) {
                  return {
                    ok: false,
                    failure: { code: "read-failed", message: readFailedLabel },
                  };
                }
                const table = formatXlsxCellsMarkdownTable(read.cells);
                const label = `${fileName} · ${read.sheetName}!${read.a1}`;
                sendSelectionToChat({
                  label,
                  promptSnippet: formatOfficeEditRequestSnippet({
                    label,
                    excerpt: table,
                    isMarkdownTable: true,
                  }),
                });
                return { ok: true, status: "executed" };
              },
            },
          ],
          toolbar: [CITE_COMMAND_ID],
        }),
      ]
    : EMPTY_PLUGINS;

  if (!fontsReady) {
    return <FileSurfaceLoading />;
  }

  return (
    <div
      data-bo-editor="xlsx"
      className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <XlsxEditor
        file={fileBytes}
        fileName={props.name}
        readOnly={Boolean(props.readOnly)}
        toolbar={props.readOnly ? null : XLSX_TOOLBAR}
        {...(xlsxI18n ? { i18n: xlsxI18n } : {})}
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
