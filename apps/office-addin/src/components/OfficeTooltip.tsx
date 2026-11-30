import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function OfficeTooltip({
  label,
  side = "top",
  children,
  className,
}: {
  readonly label: string | undefined;
  readonly side?: "top" | "bottom" | "right";
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const [coords, setCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!coords || !el) return;
    const margin = 8;
    const rect = el.getBoundingClientRect();
    let dx = 0;
    if (rect.right > window.innerWidth - margin) {
      dx = window.innerWidth - margin - rect.right;
    } else if (rect.left < margin) {
      dx = margin - rect.left;
    }
    if (dx !== 0) {
      el.style.left = `${coords.x + dx}px`;
    }
  }, [coords]);

  if (!label) {
    return <>{children}</>;
  }

  const show = () => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (side === "right") {
      setCoords({
        x: Math.min(window.innerWidth - 12, rect.right + 8),
        y: rect.top + rect.height / 2,
      });
    } else if (side === "bottom") {
      setCoords({
        x: rect.left + rect.width / 2,
        y: Math.min(window.innerHeight - 12, rect.bottom + 6),
      });
    } else {
      setCoords({
        x: rect.left + rect.width / 2,
        y: Math.max(12, rect.top - 6),
      });
    }
  };

  const hide = () => setCoords(null);

  const transformClass =
    side === "right"
      ? "-translate-y-1/2"
      : side === "bottom"
        ? "-translate-x-1/2"
        : "-translate-x-1/2 -translate-y-full";

  return (
    <span
      ref={anchorRef}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      className={className ?? "inline-flex min-w-0 max-w-full"}
    >
      {children}
      {coords &&
        typeof document !== "undefined" &&
        createPortal(
          <span
            ref={tooltipRef}
            role="tooltip"
            style={{ left: coords.x, top: coords.y }}
            className={`pointer-events-none fixed z-50 w-max max-w-[220px] rounded-[6px] border border-[var(--border)] bg-[var(--popover)] px-2 py-1 text-[11px] leading-snug text-[var(--popover-foreground)] shadow-[var(--shadow-popover)] ${transformClass}`}
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}
