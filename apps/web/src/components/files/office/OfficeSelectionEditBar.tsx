import { useGT } from "gt-react";
import { ArrowUpIcon, CheckIcon, SquareDashedMousePointerIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";

import {
  computeOfficeEditBarPosition,
  OFFICE_EDIT_BAR_INPUT_HEIGHT,
  OFFICE_EDIT_BAR_INPUT_WIDTH,
  OFFICE_EDIT_BAR_PILL_HEIGHT,
  OFFICE_EDIT_BAR_PILL_WIDTH,
  type OfficeOverlayRect,
} from "./officeSelectionAnchor.logic";

export interface OfficeSelectionSubmitOptions {
  readonly sendImmediately: boolean;
}

export interface OfficeSelectionEditBarProps {
  readonly selectionRect: OfficeOverlayRect;
  readonly viewportRect: OfficeOverlayRect;
  readonly defaultExpanded?: boolean;
  /** "stage" queues the request into the bottom review dock (Enter stages, Mod+Enter sends immediately); "send" dispatches immediately. */
  readonly submitMode?: "stage" | "send";
  readonly onExpandedChange?: (expanded: boolean) => void;
  readonly onSubmit: (
    instruction: string,
    options: OfficeSelectionSubmitOptions,
  ) => Promise<void> | void;
  readonly onDismiss?: () => void;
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

/** Floating selection pill that expands into a single-row AI edit input above Word, PDF, PPT, or Excel selections. */
export function OfficeSelectionEditBar(props: OfficeSelectionEditBarProps) {
  const gt = useGT();
  const submitMode = props.submitMode ?? "stage";
  const [expanded, setExpanded] = useState(Boolean(props.defaultExpanded));
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const notifyExpandedChange = useStableCallback((next: boolean) => {
    props.onExpandedChange?.(next);
  });
  const notifyDismiss = useStableCallback(() => {
    props.onDismiss?.();
  });

  const setExpandedState = (next: boolean) => {
    setExpanded(next);
    notifyExpandedChange(next);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus input without scrolling the underlying document canvas when expanded.
  useEffect(() => {
    if (!expanded) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [expanded]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss the expanded edit bar when the user presses outside it.
  useEffect(() => {
    if (!expanded) return;
    const handlePointerDownOutside = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) {
        return;
      }
      setExpanded(false);
      notifyExpandedChange(false);
      notifyDismiss();
    };
    document.addEventListener("pointerdown", handlePointerDownOutside, true);
    return () => document.removeEventListener("pointerdown", handlePointerDownOutside, true);
  }, [expanded, notifyDismiss, notifyExpandedChange]);

  const position = computeOfficeEditBarPosition({
    selectionRect: props.selectionRect,
    viewportRect: props.viewportRect,
    barWidth: expanded ? OFFICE_EDIT_BAR_INPUT_WIDTH : OFFICE_EDIT_BAR_PILL_WIDTH,
    barHeight: expanded ? OFFICE_EDIT_BAR_INPUT_HEIGHT : OFFICE_EDIT_BAR_PILL_HEIGHT,
  });

  if (!position) return null;

  const trimmed = value.trim();
  const sendNowShortcut = isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform)
    ? "⌘↵"
    : "Ctrl+Enter";

  const submit = async (sendImmediately: boolean) => {
    if (!trimmed || submitting) return;
    setSubmitting(true);
    await Promise.resolve()
      .then(() => props.onSubmit(trimmed, { sendImmediately }))
      .then(() => {
        setValue("");
        setExpandedState(false);
        notifyDismiss();
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit(submitMode === "send");
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setValue("");
      setExpandedState(false);
      notifyDismiss();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit(true);
    }
  };

  const submitAriaLabel =
    submitMode === "stage" ? gt("Add change request") : gt("Send edit request");
  const submitTooltip =
    submitMode === "stage"
      ? gt("Add change request ({shortcut} to send now)", { shortcut: sendNowShortcut })
      : gt("Send edit request");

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
          className="dropdown-glass flex items-center gap-1.5 rounded-full py-1 pr-1 pl-3.5 text-popover-foreground"
          style={{
            width: Math.min(
              OFFICE_EDIT_BAR_INPUT_WIDTH,
              position.maxWidth || OFFICE_EDIT_BAR_INPUT_WIDTH,
            ),
          }}
        >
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
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-foreground caret-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="submit"
                  size="icon-sm-pill"
                  variant="default"
                  disabled={!trimmed || submitting}
                  aria-label={submitAriaLabel}
                  data-testid="office-selection-edit-submit"
                >
                  {submitting ? (
                    <Spinner className="size-3.5" />
                  ) : submitMode === "stage" ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <ArrowUpIcon className="size-3.5" />
                  )}
                </Button>
              }
            />
            <TooltipPopup side="top">{submitTooltip}</TooltipPopup>
          </Tooltip>
        </form>
      ) : (
        <button
          type="button"
          data-testid="office-selection-edit-trigger"
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            setExpandedState(true);
          }}
          className="dropdown-glass inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap text-popover-foreground transition-colors hover:bg-accent"
        >
          <SquareDashedMousePointerIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span>
            {gt("Request changes", {
              $context:
                "floating pill button over a selected Office document region to ask AI for edits",
            })}
          </span>
        </button>
      )}
    </div>
  );
}
