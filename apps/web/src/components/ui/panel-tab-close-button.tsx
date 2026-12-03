import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

interface PanelTabCloseButtonProps {
  children: ReactNode;
  label: string;
  onClick: () => void;
  size?: "sm" | "md";
  tooltip?: string;
}

export function PanelTabCloseButton({
  children,
  label,
  onClick,
  size = "sm",
  tooltip,
}: PanelTabCloseButtonProps) {
  const button = (
    <button
      type="button"
      className={cn(
        "cursor-pointer group/close relative flex shrink-0 items-center justify-center rounded-sm hover:bg-muted",
        size === "md" ? "size-5" : "size-4",
      )}
      aria-label={label}
      onClick={onClick}
    >
      <span
        className={cn(
          "relative flex items-center justify-center group-hover/tab:hidden group-focus-visible/close:hidden",
          size === "md" ? "size-4" : "size-3",
        )}
      >
        {children}
      </span>
      <X
        className={cn(
          "hidden group-hover/tab:block group-focus-visible/close:block",
          size === "md" ? "size-3.5" : "size-3",
        )}
      />
    </button>
  );

  if (!tooltip) return button;

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
