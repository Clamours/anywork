import type { DocxCommandStore } from "@betteroffice/docx-react";
import { useGT } from "gt-react";
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  HighlighterIcon,
  PencilLineIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";

import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn, isMacPlatform } from "~/lib/utils";

import "./betterOfficeTheme.css";
import {
  DOCX_DEFAULT_HIGHLIGHT_VALUE,
  DOCX_DEFAULT_TEXT_COLOR_RGB,
  DOCX_FONT_SIZE_MAX_PT,
  DOCX_FONT_SIZE_MIN_PT,
  DOCX_HIGHLIGHT_SWATCHES,
  DOCX_SELECTION_TOOLBAR_HEIGHT,
  DOCX_TEXT_COLOR_SWATCHES,
  normalizeDocxTextColorRgb,
  resolveDocxHighlightHex,
  resolveDocxSelectionToolbarWidth,
  resolveDocxTextColorHex,
  stepDocxFontSize,
} from "./docxSelectionToolbar.logic";
import {
  computeOfficeEditBarPosition,
  OFFICE_EDIT_BAR_INPUT_HEIGHT,
  OFFICE_EDIT_BAR_INPUT_WIDTH,
  type OfficeOverlayRect,
} from "./officeSelectionAnchor.logic";
import type { OfficeSelectionSubmitOptions } from "./OfficeSelectionEditBar";

type OpenPalette = "highlight" | "text" | null;

interface CommandStoreTracker {
  version: number;
  readonly listeners: Set<() => void>;
  unsubscribe: (() => void) | null;
}

const COMMAND_STORE_TRACKERS = new WeakMap<DocxCommandStore, CommandStoreTracker>();
const NOOP_UNSUBSCRIBE = () => {};

function getOrCreateCommandStoreTracker(commands: DocxCommandStore): CommandStoreTracker {
  let tracker = COMMAND_STORE_TRACKERS.get(commands);
  if (!tracker) {
    tracker = {
      version: 0,
      listeners: new Set(),
      unsubscribe: null,
    };
    COMMAND_STORE_TRACKERS.set(commands, tracker);
  }
  return tracker;
}

function subscribeCommandStore(commands: DocxCommandStore, listener: () => void): () => void {
  const tracker = getOrCreateCommandStoreTracker(commands);
  tracker.listeners.add(listener);
  if (tracker.unsubscribe === null) {
    tracker.unsubscribe = commands.subscribe(() => {
      tracker.version += 1;
      for (const notify of tracker.listeners) {
        notify();
      }
    });
  }
  return () => {
    tracker.listeners.delete(listener);
    if (tracker.listeners.size === 0 && tracker.unsubscribe !== null) {
      tracker.unsubscribe();
      tracker.unsubscribe = null;
    }
  };
}

function getCommandStoreVersion(commands: DocxCommandStore): number {
  return COMMAND_STORE_TRACKERS.get(commands)?.version ?? 0;
}

interface DocxFormattingSnapshot {
  readonly fontSizeEnabled: boolean;
  readonly fontSizePoints: number | null;
  readonly boldEnabled: boolean;
  readonly boldActive: boolean;
  readonly italicEnabled: boolean;
  readonly italicActive: boolean;
  readonly underlineEnabled: boolean;
  readonly underlineActive: boolean;
  readonly strikeEnabled: boolean;
  readonly strikeActive: boolean;
  readonly highlightEnabled: boolean;
  readonly highlightValue: string | null;
  readonly textColorEnabled: boolean;
  readonly textColorValue: string | null;
}

const EMPTY_FORMATTING_SNAPSHOT: DocxFormattingSnapshot = {
  fontSizeEnabled: false,
  fontSizePoints: null,
  boldEnabled: false,
  boldActive: false,
  italicEnabled: false,
  italicActive: false,
  underlineEnabled: false,
  underlineActive: false,
  strikeEnabled: false,
  strikeActive: false,
  highlightEnabled: false,
  highlightValue: null,
  textColorEnabled: false,
  textColorValue: null,
};

function readDocxFormattingSnapshot(
  commands: DocxCommandStore | null,
  _version: number,
): DocxFormattingSnapshot {
  if (!commands) return EMPTY_FORMATTING_SNAPSHOT;
  const fontSize = commands.getState("fontSize");
  const bold = commands.getState("bold");
  const italic = commands.getState("italic");
  const underline = commands.getState("underline");
  const strike = commands.getState("strikethrough");
  const highlight = commands.getState("highlightColor");
  const textColor = commands.getState("textColor");
  return {
    fontSizeEnabled: fontSize.enabled,
    fontSizePoints: typeof fontSize.value === "number" ? fontSize.value : null,
    boldEnabled: bold.enabled,
    boldActive: bold.active === true,
    italicEnabled: italic.enabled,
    italicActive: italic.active === true,
    underlineEnabled: underline.enabled,
    underlineActive: underline.active === true,
    strikeEnabled: strike.enabled,
    strikeActive: strike.active === true,
    highlightEnabled: highlight.enabled,
    highlightValue: typeof highlight.value === "string" ? highlight.value : null,
    textColorEnabled: textColor.enabled,
    textColorValue: typeof textColor.value === "string" ? textColor.value : null,
  };
}

function stopSurfaceEvent(
  event:
    | MouseEvent
    | PointerEvent
    | KeyboardEvent
    | ClipboardEvent
    | CompositionEvent
    | SyntheticEvent,
): void {
  event.stopPropagation();
}

function preserveSelectionMouseDown(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

const FOCUS_RING_CLASS =
  "focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-info focus-visible:outline-none";

const FLOATING_SURFACE_CLASS = "rounded-lg";

export interface DocxSelectionToolbarProps {
  readonly selectionRect: OfficeOverlayRect;
  readonly viewportRect: OfficeOverlayRect;
  readonly commands: DocxCommandStore | null;
  readonly readOnly?: boolean;
  readonly defaultExpanded?: boolean;
  readonly defaultHighlightValue?: string;
  readonly defaultTextColorRgb?: string;
  readonly onHighlightColorUsed?: (highlightValue: string) => void;
  readonly onTextColorUsed?: (rgb: string) => void;
  /** "stage" queues the request into the bottom review dock (Enter stages, Mod+Enter sends immediately); "send" dispatches immediately. */
  readonly submitMode?: "stage" | "send";
  readonly onSubmitAiEdit?: (
    instruction: string,
    options: OfficeSelectionSubmitOptions,
  ) => Promise<void> | void;
  readonly onDismiss?: () => void;
}

/**
 * WorkBuddy-inspired dark floating selection toolbar for Word previews.
 * Pairs one-click AI editing with inline formatting controls (`A+`, `A-`, `B`, `I`, `U`, `S`,
 * highlight color, and text color) wired directly to BetterOffice's command store.
 */
export function DocxSelectionToolbar(props: DocxSelectionToolbarProps) {
  const gt = useGT();
  const submitMode = props.submitMode ?? "stage";
  const hasAiEdit = Boolean(props.onSubmitAiEdit);
  const commands = props.readOnly ? null : props.commands;
  const hasFormatting = commands !== null;

  const [expanded, setExpanded] = useState(Boolean(props.defaultExpanded && hasAiEdit));
  const [openPalette, setOpenPalette] = useState<OpenPalette>(null);
  const [lastHighlightValue, setLastHighlightValue] = useState(
    props.defaultHighlightValue ?? DOCX_DEFAULT_HIGHLIGHT_VALUE,
  );
  const [lastTextColorRgb, setLastTextColorRgb] = useState(
    props.defaultTextColorRgb ?? DOCX_DEFAULT_TEXT_COLOR_RGB,
  );
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [measuredToolbarWidth, setMeasuredToolbarWidth] = useState<number | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the rendered toolbar width across locales so horizontal viewport clamping never clips the right edge.
  useLayoutEffect(() => {
    if (expanded) return;
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const syncWidth = () => {
      const next = Math.ceil(toolbar.getBoundingClientRect().width);
      if (next > 0) {
        setMeasuredToolbarWidth((prev) => (prev === next ? prev : next));
      }
    };
    syncWidth();
    return observeResize(toolbar, syncWidth);
  }, [expanded]);

  const storeVersion = useSyncExternalStore(
    (listener) => (commands ? subscribeCommandStore(commands, listener) : NOOP_UNSUBSCRIBE),
    () => (commands ? getCommandStoreVersion(commands) : 0),
    () => 0,
  );
  const formatting = readDocxFormattingSnapshot(commands, storeVersion);

  const notifyDismiss = useStableCallback(() => {
    props.onDismiss?.();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus AI edit input without scrolling the underlying document canvas when expanded.
  useEffect(() => {
    if (!expanded) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [expanded]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss expanded AI edit input or open color palette when pressing outside the floating bar.
  useEffect(() => {
    if (!expanded && openPalette === null) return;
    const handlePointerDownOutside = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) {
        return;
      }
      if (openPalette !== null) {
        setOpenPalette(null);
      }
      if (expanded) {
        setExpanded(false);
        notifyDismiss();
      }
    };
    document.addEventListener("pointerdown", handlePointerDownOutside, true);
    return () => document.removeEventListener("pointerdown", handlePointerDownOutside, true);
  }, [expanded, openPalette, notifyDismiss]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close an open color palette (or dismiss the collapsed toolbar when focus is in Word) on Escape.
  useEffect(() => {
    if (expanded) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (openPalette !== null) {
        event.preventDefault();
        event.stopPropagation();
        setOpenPalette(null);
        return;
      }
      const root = rootRef.current;
      const active = document.activeElement;
      const insideToolbar = root !== null && active instanceof Node && root.contains(active);
      const insideWordEditor =
        active instanceof Element && active.closest('[data-bo-editor="docx"]') !== null;
      if (!insideToolbar && !insideWordEditor) return;
      event.preventDefault();
      event.stopPropagation();
      notifyDismiss();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [expanded, openPalette, notifyDismiss]);

  if (!hasAiEdit && !hasFormatting) return null;

  const estimatedBarWidth = resolveDocxSelectionToolbarWidth({
    hasAiEdit,
    hasFormatting,
    expanded,
  });
  const barWidth = expanded ? estimatedBarWidth : (measuredToolbarWidth ?? estimatedBarWidth);
  const barHeight = expanded ? OFFICE_EDIT_BAR_INPUT_HEIGHT : DOCX_SELECTION_TOOLBAR_HEIGHT;

  const position = computeOfficeEditBarPosition({
    selectionRect: props.selectionRect,
    viewportRect: props.viewportRect,
    barWidth,
    barHeight,
    align: "center",
  });

  if (!position) return null;

  const isMac = isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform);
  const sendNowShortcut = isMac ? "⌘↵" : "Ctrl+Enter";
  const modKey = isMac ? "⌘" : "Ctrl+";

  const trimmed = value.trim();
  const paletteAbove =
    position.top + barHeight + 148 > props.viewportRect.top + props.viewportRect.height &&
    position.top - props.viewportRect.top > 148;

  const activeHighlightHex = resolveDocxHighlightHex(formatting.highlightValue);
  const highlightIndicatorColor =
    activeHighlightHex ?? resolveDocxHighlightHex(lastHighlightValue) ?? "#FACC15";
  const normalizedActiveHighlight = formatting.highlightValue?.trim().toLowerCase() ?? null;

  const activeTextColorRgb = normalizeDocxTextColorRgb(formatting.textColorValue);
  const activeTextColorHex = resolveDocxTextColorHex(formatting.textColorValue);
  const textColorIndicatorColor = activeTextColorHex ?? `#${lastTextColorRgb}`;

  const canIncreaseFontSize =
    formatting.fontSizeEnabled &&
    (formatting.fontSizePoints === null || formatting.fontSizePoints < DOCX_FONT_SIZE_MAX_PT);
  const canDecreaseFontSize =
    formatting.fontSizeEnabled &&
    (formatting.fontSizePoints === null || formatting.fontSizePoints > DOCX_FONT_SIZE_MIN_PT);

  const runFontSizeStep = (direction: 1 | -1) => {
    if (!commands) return;
    setOpenPalette(null);
    const nextPoints = stepDocxFontSize(formatting.fontSizePoints, direction);
    void commands.execute("fontSize", { points: nextPoints });
  };

  const runToggle = (id: "bold" | "italic" | "underline" | "strikethrough") => {
    if (!commands) return;
    setOpenPalette(null);
    void commands.execute(id, null);
  };

  const applyHighlight = (highlightValue: string) => {
    if (!commands) return;
    if (highlightValue !== "none") {
      setLastHighlightValue(highlightValue);
      props.onHighlightColorUsed?.(highlightValue);
    }
    setOpenPalette(null);
    void commands.execute("highlightColor", { color: highlightValue });
  };

  const handleQuickHighlight = () => {
    if (!commands) return;
    setOpenPalette(null);
    const targetLower = lastHighlightValue.toLowerCase();
    const nextValue =
      normalizedActiveHighlight !== null &&
      (normalizedActiveHighlight === targetLower ||
        resolveDocxHighlightHex(normalizedActiveHighlight) ===
          resolveDocxHighlightHex(lastHighlightValue))
        ? "none"
        : lastHighlightValue;
    void commands.execute("highlightColor", { color: nextValue });
  };

  const applyTextColor = (rgb: string | "auto") => {
    if (!commands) return;
    if (rgb !== "auto") {
      setLastTextColorRgb(rgb);
      props.onTextColorUsed?.(rgb);
    }
    setOpenPalette(null);
    void commands.execute("textColor", {
      color: rgb === "auto" ? "auto" : { rgb },
    });
  };

  const handleQuickTextColor = () => {
    if (!commands) return;
    setOpenPalette(null);
    void commands.execute("textColor", { color: { rgb: lastTextColorRgb } });
  };

  const submitAiEdit = async (sendImmediately: boolean) => {
    const onSubmitAiEdit = props.onSubmitAiEdit;
    if (!onSubmitAiEdit || !trimmed || submitting) return;
    setSubmitting(true);
    await Promise.resolve()
      .then(() => onSubmitAiEdit(trimmed, { sendImmediately }))
      .then(() => {
        setValue("");
        setExpanded(false);
        notifyDismiss();
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitAiEdit(submitMode === "send");
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setValue("");
      setExpanded(false);
      notifyDismiss();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submitAiEdit(true);
    }
  };

  const aiEditLabel = gt("AI Edit", {
    $context: "short button label on floating Word text-selection toolbar to ask AI for edits",
  });
  const increaseFontLabel = gt("Increase font size");
  const decreaseFontLabel = gt("Decrease font size");
  const boldLabel = gt("Bold");
  const italicLabel = gt("Italic");
  const underlineLabel = gt("Underline");
  const strikethroughLabel = gt("Strikethrough");
  const highlightLabel = gt("Highlight color");
  const textColorLabel = gt("Text color");
  const noHighlightLabel = gt("No highlight");
  const automaticColorLabel = gt("Automatic");
  const submitAriaLabel =
    submitMode === "stage" ? gt("Add change request") : gt("Send edit request");
  const submitTooltip =
    submitMode === "stage"
      ? gt("Add change request ({shortcut} to send now)", { shortcut: sendNowShortcut })
      : gt("Send edit request");

  const toolbarButtonClass = (active: boolean, disabled: boolean) =>
    cn(
      "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-xs transition-colors duration-100 select-none",
      FOCUS_RING_CLASS,
      disabled
        ? "cursor-not-allowed opacity-35"
        : active
          ? "bg-white/18 text-white"
          : "text-white/88 hover:bg-white/10 hover:text-white",
    );

  return (
    <div
      ref={rootRef}
      data-testid="office-selection-edit-bar"
      data-expanded={expanded ? "true" : "false"}
      data-placement={position.placement}
      className="pointer-events-auto absolute z-30 font-sans"
      style={{
        left: position.left,
        top: position.top,
        maxWidth: position.maxWidth > 0 ? position.maxWidth : undefined,
      }}
      onPointerDown={stopSurfaceEvent}
      onPointerUp={stopSurfaceEvent}
      onMouseDown={stopSurfaceEvent}
      onClick={stopSurfaceEvent}
      onKeyDown={stopSurfaceEvent}
      onKeyUp={stopSurfaceEvent}
      onPaste={stopSurfaceEvent}
      onBeforeInput={stopSurfaceEvent}
      onCompositionStart={stopSurfaceEvent}
    >
      {expanded ? (
        <form
          onSubmit={handleFormSubmit}
          data-bo-selection-surface="true"
          className={cn("flex h-10 items-center gap-1.5 py-1 pr-1.5 pl-3", FLOATING_SURFACE_CLASS)}
          style={{
            width: Math.min(
              OFFICE_EDIT_BAR_INPUT_WIDTH,
              position.maxWidth || OFFICE_EDIT_BAR_INPUT_WIDTH,
            ),
          }}
        >
          <PencilLineIcon className="size-3.5 shrink-0 text-white/70" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={value}
            readOnly={submitting}
            onChange={(event) => setValue(event.currentTarget.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={gt("Describe your changes…")}
            aria-label={gt("Describe your changes…")}
            data-testid="office-selection-edit-input"
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-white caret-info placeholder:text-white/45 focus:outline-none"
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="submit"
                  disabled={!trimmed || submitting}
                  aria-label={submitAriaLabel}
                  data-testid="office-selection-edit-submit"
                  className={cn(
                    "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors duration-100",
                    FOCUS_RING_CLASS,
                    !trimmed || submitting
                      ? "cursor-not-allowed bg-white/10 text-white/35"
                      : "bg-info text-white hover:bg-info/90",
                  )}
                >
                  {submitting ? (
                    <Spinner className="size-3.5" />
                  ) : submitMode === "stage" ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <ArrowUpIcon className="size-3.5" />
                  )}
                </button>
              }
            />
            <TooltipPopup side="top">{submitTooltip}</TooltipPopup>
          </Tooltip>
        </form>
      ) : (
        <div className="relative">
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label={gt("Text formatting")}
            data-bo-selection-surface="true"
            className={cn(
              "flex h-9.5 max-w-full items-center gap-0.5 overflow-x-auto px-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
              FLOATING_SURFACE_CLASS,
            )}
          >
            {hasAiEdit ? (
              <button
                type="button"
                data-testid="office-selection-edit-trigger"
                onMouseDown={preserveSelectionMouseDown}
                onClick={() => {
                  setOpenPalette(null);
                  setExpanded(true);
                }}
                className={cn(
                  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-white/95 transition-colors duration-100 select-none hover:bg-white/10",
                  FOCUS_RING_CLASS,
                )}
              >
                <PencilLineIcon className="size-3.5 shrink-0 text-white/85" aria-hidden="true" />
                <span>{aiEditLabel}</span>
              </button>
            ) : null}

            {hasAiEdit && hasFormatting ? (
              <span className="mx-1 h-4 w-px shrink-0 bg-white/14" aria-hidden="true" />
            ) : null}

            {hasFormatting ? (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="docx-selection-font-increase"
                        aria-label={increaseFontLabel}
                        disabled={!canIncreaseFontSize}
                        onMouseDown={preserveSelectionMouseDown}
                        onClick={() => runFontSizeStep(1)}
                        className={toolbarButtonClass(false, !canIncreaseFontSize)}
                      >
                        <span className="inline-flex items-start leading-none font-medium">
                          <span className="text-xs">A</span>
                          <span className="-mt-0.5 text-3xs font-semibold">+</span>
                        </span>
                      </button>
                    }
                  />
                  <TooltipPopup side="top">{increaseFontLabel}</TooltipPopup>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="docx-selection-font-decrease"
                        aria-label={decreaseFontLabel}
                        disabled={!canDecreaseFontSize}
                        onMouseDown={preserveSelectionMouseDown}
                        onClick={() => runFontSizeStep(-1)}
                        className={toolbarButtonClass(false, !canDecreaseFontSize)}
                      >
                        <span className="inline-flex items-start leading-none font-medium">
                          <span className="text-xs">A</span>
                          <span className="-mt-0.5 text-3xs font-semibold">-</span>
                        </span>
                      </button>
                    }
                  />
                  <TooltipPopup side="top">{decreaseFontLabel}</TooltipPopup>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="docx-selection-bold"
                        aria-label={boldLabel}
                        aria-pressed={formatting.boldActive}
                        disabled={!formatting.boldEnabled}
                        onMouseDown={preserveSelectionMouseDown}
                        onClick={() => runToggle("bold")}
                        className={toolbarButtonClass(
                          formatting.boldActive,
                          !formatting.boldEnabled,
                        )}
                      >
                        <span className="text-sm leading-none font-bold">B</span>
                      </button>
                    }
                  />
                  <TooltipPopup side="top">{`${boldLabel} (${modKey}B)`}</TooltipPopup>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="docx-selection-italic"
                        aria-label={italicLabel}
                        aria-pressed={formatting.italicActive}
                        disabled={!formatting.italicEnabled}
                        onMouseDown={preserveSelectionMouseDown}
                        onClick={() => runToggle("italic")}
                        className={toolbarButtonClass(
                          formatting.italicActive,
                          !formatting.italicEnabled,
                        )}
                      >
                        <span className="font-serif text-sm leading-none italic">I</span>
                      </button>
                    }
                  />
                  <TooltipPopup side="top">{`${italicLabel} (${modKey}I)`}</TooltipPopup>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="docx-selection-underline"
                        aria-label={underlineLabel}
                        aria-pressed={formatting.underlineActive}
                        disabled={!formatting.underlineEnabled}
                        onMouseDown={preserveSelectionMouseDown}
                        onClick={() => runToggle("underline")}
                        className={toolbarButtonClass(
                          formatting.underlineActive,
                          !formatting.underlineEnabled,
                        )}
                      >
                        <span className="text-sm leading-none underline decoration-1 underline-offset-2">
                          U
                        </span>
                      </button>
                    }
                  />
                  <TooltipPopup side="top">{`${underlineLabel} (${modKey}U)`}</TooltipPopup>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="docx-selection-strikethrough"
                        aria-label={strikethroughLabel}
                        aria-pressed={formatting.strikeActive}
                        disabled={!formatting.strikeEnabled}
                        onMouseDown={preserveSelectionMouseDown}
                        onClick={() => runToggle("strikethrough")}
                        className={toolbarButtonClass(
                          formatting.strikeActive,
                          !formatting.strikeEnabled,
                        )}
                      >
                        <span className="text-sm leading-none line-through decoration-1">S</span>
                      </button>
                    }
                  />
                  <TooltipPopup side="top">{strikethroughLabel}</TooltipPopup>
                </Tooltip>

                {/* Highlight color split button */}
                <div className="inline-flex shrink-0 items-center">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-testid="docx-selection-highlight-apply"
                          aria-label={highlightLabel}
                          disabled={!formatting.highlightEnabled}
                          onMouseDown={preserveSelectionMouseDown}
                          onClick={handleQuickHighlight}
                          className={cn(
                            "inline-flex h-7 w-6 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-l-md transition-colors duration-100 select-none",
                            FOCUS_RING_CLASS,
                            !formatting.highlightEnabled
                              ? "cursor-not-allowed opacity-35"
                              : activeHighlightHex !== null
                                ? "bg-white/14 text-white"
                                : "text-white/88 hover:bg-white/10 hover:text-white",
                          )}
                        >
                          <HighlighterIcon className="size-3.5" aria-hidden="true" />
                          <span
                            className="h-0.5 w-3.5 rounded-full"
                            style={{ backgroundColor: highlightIndicatorColor }}
                            aria-hidden="true"
                          />
                        </button>
                      }
                    />
                    <TooltipPopup side="top">{highlightLabel}</TooltipPopup>
                  </Tooltip>
                  <button
                    type="button"
                    data-testid="docx-selection-highlight-menu"
                    aria-label={highlightLabel}
                    aria-haspopup="dialog"
                    aria-expanded={openPalette === "highlight"}
                    disabled={!formatting.highlightEnabled}
                    onMouseDown={preserveSelectionMouseDown}
                    onClick={() =>
                      setOpenPalette((prev) => (prev === "highlight" ? null : "highlight"))
                    }
                    className={cn(
                      "inline-flex h-7 w-3.5 cursor-pointer items-center justify-center rounded-r-md transition-colors duration-100 select-none",
                      FOCUS_RING_CLASS,
                      !formatting.highlightEnabled
                        ? "cursor-not-allowed opacity-35"
                        : openPalette === "highlight"
                          ? "bg-white/18 text-white"
                          : "text-white/65 hover:bg-white/10 hover:text-white",
                    )}
                  >
                    <ChevronDownIcon className="size-2.5" aria-hidden="true" />
                  </button>
                </div>

                {/* Text color split button */}
                <div className="inline-flex shrink-0 items-center">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-testid="docx-selection-text-color-apply"
                          aria-label={textColorLabel}
                          disabled={!formatting.textColorEnabled}
                          onMouseDown={preserveSelectionMouseDown}
                          onClick={handleQuickTextColor}
                          className={cn(
                            "inline-flex h-7 w-6 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-l-md transition-colors duration-100 select-none",
                            FOCUS_RING_CLASS,
                            !formatting.textColorEnabled
                              ? "cursor-not-allowed opacity-35"
                              : "text-white/88 hover:bg-white/10 hover:text-white",
                          )}
                        >
                          <span className="text-xs leading-none font-medium">A</span>
                          <span
                            className="h-0.5 w-3.5 rounded-full"
                            style={{ backgroundColor: textColorIndicatorColor }}
                            aria-hidden="true"
                          />
                        </button>
                      }
                    />
                    <TooltipPopup side="top">{textColorLabel}</TooltipPopup>
                  </Tooltip>
                  <button
                    type="button"
                    data-testid="docx-selection-text-color-menu"
                    aria-label={textColorLabel}
                    aria-haspopup="dialog"
                    aria-expanded={openPalette === "text"}
                    disabled={!formatting.textColorEnabled}
                    onMouseDown={preserveSelectionMouseDown}
                    onClick={() => setOpenPalette((prev) => (prev === "text" ? null : "text"))}
                    className={cn(
                      "inline-flex h-7 w-3.5 cursor-pointer items-center justify-center rounded-r-md transition-colors duration-100 select-none",
                      FOCUS_RING_CLASS,
                      !formatting.textColorEnabled
                        ? "cursor-not-allowed opacity-35"
                        : openPalette === "text"
                          ? "bg-white/18 text-white"
                          : "text-white/65 hover:bg-white/10 hover:text-white",
                    )}
                  >
                    <ChevronDownIcon className="size-2.5" aria-hidden="true" />
                  </button>
                </div>
              </>
            ) : null}
          </div>

          {openPalette === "highlight" ? (
            <div
              role="dialog"
              aria-label={highlightLabel}
              data-testid="docx-selection-color-popover"
              data-bo-selection-surface="true"
              className={cn(
                "absolute right-0 z-40 w-44 p-2",
                FLOATING_SURFACE_CLASS,
                paletteAbove ? "bottom-full mb-1.5" : "top-full mt-1.5",
              )}
              onMouseDown={preserveSelectionMouseDown}
            >
              <div className="grid grid-cols-5 gap-1.5">
                {DOCX_HIGHLIGHT_SWATCHES.map((swatch) => {
                  const isSelected =
                    normalizedActiveHighlight === swatch.value.toLowerCase() ||
                    activeHighlightHex === swatch.hex;
                  return (
                    <button
                      key={swatch.value}
                      type="button"
                      data-testid={`docx-highlight-swatch-${swatch.value}`}
                      aria-label={swatch.name}
                      aria-pressed={isSelected}
                      onMouseDown={preserveSelectionMouseDown}
                      onClick={() => applyHighlight(swatch.value)}
                      className={cn(
                        "flex size-6 cursor-pointer items-center justify-center rounded-md border transition-transform duration-100 hover:scale-110",
                        FOCUS_RING_CLASS,
                        isSelected
                          ? "border-white ring-1 ring-inset ring-white/80"
                          : "border-white/15 hover:border-white/50",
                      )}
                      style={{ backgroundColor: swatch.hex }}
                    >
                      {isSelected ? (
                        <CheckIcon className="size-3 text-black/80" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                data-testid="docx-highlight-clear"
                onMouseDown={preserveSelectionMouseDown}
                onClick={() => applyHighlight("none")}
                className={cn(
                  "mt-2 flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/6 px-2 text-xs text-white/85 transition-colors hover:bg-white/12 hover:text-white",
                  FOCUS_RING_CLASS,
                )}
              >
                <span
                  className="relative inline-block size-3.5 overflow-hidden rounded-xs border border-white/30 bg-white"
                  aria-hidden="true"
                >
                  <span className="absolute top-1/2 -right-0.5 -left-0.5 h-0.5 -rotate-45 bg-destructive" />
                </span>
                <span>{noHighlightLabel}</span>
              </button>
            </div>
          ) : null}

          {openPalette === "text" ? (
            <div
              role="dialog"
              aria-label={textColorLabel}
              data-testid="docx-selection-color-popover"
              data-bo-selection-surface="true"
              className={cn(
                "absolute right-0 z-40 w-52 p-2",
                FLOATING_SURFACE_CLASS,
                paletteAbove ? "bottom-full mb-1.5" : "top-full mt-1.5",
              )}
              onMouseDown={preserveSelectionMouseDown}
            >
              <div className="grid grid-cols-6 gap-1.5">
                {DOCX_TEXT_COLOR_SWATCHES.map((swatch) => {
                  const isSelected = activeTextColorRgb === swatch.rgb;
                  return (
                    <button
                      key={swatch.rgb}
                      type="button"
                      data-testid={`docx-text-color-swatch-${swatch.rgb}`}
                      aria-label={swatch.name}
                      aria-pressed={isSelected}
                      onMouseDown={preserveSelectionMouseDown}
                      onClick={() => applyTextColor(swatch.rgb)}
                      className={cn(
                        "flex size-6 cursor-pointer items-center justify-center rounded-md border transition-transform duration-100 hover:scale-110",
                        FOCUS_RING_CLASS,
                        isSelected
                          ? "border-white ring-1 ring-inset ring-white/80"
                          : "border-white/18 hover:border-white/55",
                      )}
                      style={{ backgroundColor: swatch.hex }}
                    >
                      {isSelected ? (
                        <CheckIcon
                          className="size-3 text-white drop-shadow-xs"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                data-testid="docx-text-color-auto"
                onMouseDown={preserveSelectionMouseDown}
                onClick={() => applyTextColor("auto")}
                className={cn(
                  "mt-2 flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/6 px-2 text-xs text-white/85 transition-colors hover:bg-white/12 hover:text-white",
                  FOCUS_RING_CLASS,
                )}
              >
                <span
                  className="inline-block size-3.5 rounded-xs border border-white/30 bg-black"
                  aria-hidden="true"
                />
                <span>{automaticColorLabel}</span>
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
