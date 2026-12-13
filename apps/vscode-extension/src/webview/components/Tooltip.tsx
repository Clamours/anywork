import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

interface AnchorBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

const VIEWPORT_PADDING = 6;
const TOOLTIP_GAP = 6;

export function Tooltip({
  label,
  side = "top",
  align = "center",
  disabled = false,
  children,
}: {
  readonly label: string;
  readonly side?: "top" | "bottom";
  readonly align?: "center" | "start" | "end";
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<AnchorBox | null>(null);
  const visibleAnchor = disabled ? null : anchor;

  const show = () => {
    if (disabled) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
    });
  };

  const handleFocus = (event: FocusEvent<HTMLSpanElement>) => {
    if (event.target instanceof Element && event.target.matches(":focus-visible")) {
      show();
    }
  };

  const hide = () => {
    setAnchor(null);
  };

  useEffect(() => {
    if (!visibleAnchor) return;
    const handleDismiss = () => setAnchor(null);
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAnchor(null);
    };
    window.addEventListener("blur", handleDismiss);
    window.addEventListener("scroll", handleDismiss, true);
    document.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener("scroll", handleDismiss, true);
      document.removeEventListener("keydown", handleKey);
    };
  }, [visibleAnchor]);

  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!visibleAnchor || !tip || label.length === 0) return;
    const tipRect = tip.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let x: number;
    if (align === "start") {
      x = visibleAnchor.left;
    } else if (align === "end") {
      x = visibleAnchor.right - tipRect.width;
    } else {
      x = visibleAnchor.left + visibleAnchor.width / 2 - tipRect.width / 2;
    }
    const maxX = Math.max(VIEWPORT_PADDING, viewportW - tipRect.width - VIEWPORT_PADDING);
    x = Math.min(Math.max(VIEWPORT_PADDING, x), maxX);

    let y =
      side === "top"
        ? visibleAnchor.top - TOOLTIP_GAP - tipRect.height
        : visibleAnchor.bottom + TOOLTIP_GAP;
    if (side === "top" && y < VIEWPORT_PADDING) {
      y = visibleAnchor.bottom + TOOLTIP_GAP;
    } else if (side === "bottom" && y + tipRect.height > viewportH - VIEWPORT_PADDING) {
      y = Math.max(VIEWPORT_PADDING, visibleAnchor.top - TOOLTIP_GAP - tipRect.height);
    }

    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
    tip.style.visibility = "visible";
  }, [visibleAnchor, align, side, label]);

  return (
    <span
      ref={triggerRef}
      className="relative inline-flex"
      onMouseEnter={show}
      onMouseLeave={hide}
      onPointerDown={hide}
      onClick={hide}
      onFocus={handleFocus}
      onBlur={hide}
    >
      {children}
      {visibleAnchor &&
        label.length > 0 &&
        createPortal(
          <span
            ref={tipRef}
            role="tooltip"
            style={{
              position: "fixed",
              left: `${Math.round(visibleAnchor.left)}px`,
              top: `${Math.round(side === "top" ? visibleAnchor.top : visibleAnchor.bottom)}px`,
              visibility: "hidden",
            }}
            className="anywork-popover pointer-events-none z-[100] max-w-[calc(100vw-12px)] truncate whitespace-nowrap rounded-[6px] px-2 py-1 text-[11px] font-medium leading-tight text-[var(--popover-foreground)]"
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}
