import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { CheckIcon, SearchIcon } from "lucide-react";

import { OfficeTooltip } from "./OfficeTooltip.tsx";

export interface TaskPaneMenuItem {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly group?: string;
  readonly icon?: ReactNode;
}

export function TaskPaneMenu({
  items,
  selectedId,
  disabled = false,
  side = "bottom",
  align = "start",
  minWidthClass = "min-w-[188px]",
  maxWidthClass = "max-w-[280px]",
  searchable = false,
  searchPlaceholder = "Search...",
  emptyLabel = "No matches",
  tooltip,
  ariaLabel,
  triggerClassName,
  triggerOpenClassName,
  triggerClosedClassName,
  triggerContent,
  onSelect,
}: {
  readonly items: ReadonlyArray<TaskPaneMenuItem>;
  readonly selectedId: string | null;
  readonly disabled?: boolean;
  readonly side?: "top" | "bottom";
  readonly align?: "start" | "end";
  readonly minWidthClass?: string;
  readonly maxWidthClass?: string;
  readonly searchable?: boolean;
  readonly searchPlaceholder?: string;
  readonly emptyLabel?: string;
  readonly tooltip?: string;
  readonly ariaLabel: string;
  readonly triggerClassName: string;
  readonly triggerOpenClassName: string;
  readonly triggerClosedClassName: string;
  readonly triggerContent: ReactNode;
  readonly onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const effectiveOpen = open && !disabled && items.length > 0;
  const showSearch = searchable && items.length > 5;

  const filteredItems = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!showSearch || trimmed.length === 0) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(trimmed) ||
        (item.detail?.toLowerCase().includes(trimmed) ?? false),
    );
  }, [items, query, showSearch]);

  const activeHighlightedId = useMemo(() => {
    if (highlightedId && filteredItems.some((item) => item.id === highlightedId)) {
      return highlightedId;
    }
    if (selectedId && filteredItems.some((item) => item.id === selectedId)) {
      return selectedId;
    }
    return filteredItems[0]?.id ?? null;
  }, [highlightedId, filteredItems, selectedId]);

  useEffect(() => {
    if (!effectiveOpen) return;
    const frame = window.requestAnimationFrame(() => {
      if (showSearch) {
        searchInputRef.current?.focus({ preventScroll: true });
      } else {
        const target =
          listRef.current?.querySelector<HTMLButtonElement>(
            '[role="option"][aria-selected="true"]',
          ) ?? listRef.current?.querySelector<HTMLButtonElement>('[role="option"]');
        target?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [effectiveOpen, showSearch]);

  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!effectiveOpen || !popup) return;
    popup.style.transform = "";
    const rect = popup.getBoundingClientRect();
    const margin = 12;
    let shiftX = 0;
    if (rect.right > window.innerWidth - margin) {
      shiftX = window.innerWidth - margin - rect.right;
    } else if (rect.left < margin) {
      shiftX = margin - rect.left;
    }
    if (shiftX !== 0) {
      popup.style.transform = `translateX(${Math.round(shiftX)}px)`;
    }
  }, [effectiveOpen]);

  useEffect(() => {
    if (!effectiveOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setQuery("");
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        setOpen(false);
        setQuery("");
        window.requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [effectiveOpen]);

  const grouped: Array<{ readonly group?: string; readonly entries: Array<TaskPaneMenuItem> }> = [];
  for (const item of filteredItems) {
    const existing = grouped.find((section) => section.group === item.group);
    if (existing) {
      existing.entries.push(item);
    } else {
      grouped.push({ ...(item.group ? { group: item.group } : {}), entries: [item] });
    }
  }

  const moveHighlight = (delta: 1 | -1) => {
    if (filteredItems.length === 0) return;
    const currentIndex = filteredItems.findIndex((item) => item.id === activeHighlightedId);
    const nextIndex =
      currentIndex < 0
        ? delta > 0
          ? 0
          : filteredItems.length - 1
        : (currentIndex + delta + filteredItems.length) % filteredItems.length;
    const next = filteredItems[nextIndex];
    if (!next) return;
    setHighlightedId(next.id);
    window.requestAnimationFrame(() => {
      const el = listRef.current?.querySelector<HTMLButtonElement>(
        `[data-menu-item-id="${CSS.escape(next.id)}"]`,
      );
      if (!showSearch) el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
    });
  };

  const handleNavKeyDown = (event: ReactKeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(-1);
    } else if (event.key === "Enter" && activeHighlightedId) {
      event.preventDefault();
      onSelect(activeHighlightedId);
      setOpen(false);
      setQuery("");
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex shrink-0">
      <OfficeTooltip
        label={effectiveOpen ? undefined : tooltip}
        side={side === "bottom" ? "bottom" : "top"}
        className="inline-flex shrink-0"
      >
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          data-popup-open={effectiveOpen ? "true" : undefined}
          onClick={() => {
            if (disabled || items.length === 0) return;
            setOpen((prev) => {
              if (prev) {
                setQuery("");
                return false;
              }
              setQuery("");
              setHighlightedId(selectedId);
              return true;
            });
          }}
          aria-haspopup="listbox"
          aria-expanded={effectiveOpen}
          aria-label={ariaLabel}
          className={`${triggerClassName} ${effectiveOpen ? triggerOpenClassName : triggerClosedClassName}`}
        >
          {triggerContent}
        </button>
      </OfficeTooltip>

      {effectiveOpen && (
        <div
          ref={popupRef}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={showSearch ? undefined : handleNavKeyDown}
          className={`dropdown-glass absolute z-30 flex flex-col overflow-hidden ${minWidthClass} ${maxWidthClass} max-w-[calc(100vw-24px)] rounded-[var(--radius)] p-1 text-[var(--popover-foreground)] ${
            side === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${align === "end" ? "right-0" : "left-0"}`}
        >
          {showSearch && (
            <div className="shrink-0 px-2 pt-1 pb-1">
              <div className="flex h-[28px] items-center gap-1.5 border-b border-[var(--border)] pb-1 transition-colors focus-within:border-[var(--ring)]">
                <SearchIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setHighlightedId(null);
                  }}
                  onKeyDown={handleNavKeyDown}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--popover-foreground)] placeholder:text-[var(--placeholder)] focus:outline-none"
                />
              </div>
            </div>
          )}

          <div ref={listRef} className="max-h-60 overflow-y-auto overscroll-contain">
            {filteredItems.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-[12px] text-[var(--muted-foreground)]">
                {emptyLabel}
              </div>
            ) : (
              grouped.map((section, idx) => (
                <div
                  key={section.group ?? `section-${idx}`}
                  className={idx > 0 ? "mt-1 border-t border-[var(--border)] pt-1" : ""}
                >
                  {section.group && (
                    <div className="px-2 py-1 text-[11px] font-medium text-[var(--muted-foreground)]">
                      {section.group}
                    </div>
                  )}
                  {section.entries.map((item) => {
                    const selected = item.id === selectedId;
                    const highlighted = item.id === activeHighlightedId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        data-menu-item-id={item.id}
                        aria-selected={selected}
                        onMouseEnter={() => setHighlightedId(item.id)}
                        onClick={() => {
                          onSelect(item.id);
                          setOpen(false);
                          setQuery("");
                        }}
                        className={`flex min-h-[30px] w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[12.5px] text-[var(--popover-foreground)] outline-none transition-colors ${
                          highlighted
                            ? "bg-[var(--foreground)]/[0.09]"
                            : selected
                              ? "bg-[var(--foreground)]/[0.05]"
                              : "hover:bg-[var(--foreground)]/[0.09]"
                        }`}
                      >
                        {item.icon && (
                          <span className="flex shrink-0 items-center text-[var(--muted-foreground)]">
                            {item.icon}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          <span className={selected ? "font-medium" : "font-normal"}>
                            {item.label}
                          </span>
                          {item.detail && (
                            <span className="ml-1.5 text-[11px] font-normal text-[var(--muted-foreground)]">
                              {item.detail}
                            </span>
                          )}
                        </span>
                        {selected && (
                          <CheckIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-[var(--popover-foreground)]"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
