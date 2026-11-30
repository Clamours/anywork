import { T, useGT } from "gt-react";
import { PlusIcon, SearchIcon } from "lucide-react";
import { type ComponentProps, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SidebarMenuButton } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  isProjectScoped: boolean;
  projectScope: ReactNode;
  onNewThread: () => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  onOpenSearch: () => void;
  searchShortcutLabel: string | null | undefined;
}

export function SidebarThreadHeader({
  hasProjects,
  isProjectScoped,
  projectScope,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  onOpenSearch,
  searchShortcutLabel,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const newThreadLabel = newThreadShortcutLabel
    ? gt("New thread ({shortcut})", { shortcut: newThreadShortcutLabel })
    : gt("New thread");
  const searchTooltip = searchShortcutLabel
    ? gt("Search ({shortcut})", { shortcut: searchShortcutLabel })
    : gt("Search", { $context: "search field placeholder" });

  return (
    <div className="flex flex-col gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              type="button"
              variant="subtle"
              aria-label={gt("New thread")}
              disabled={newThreadDisabled}
              onClick={onNewThread}
              className="w-full"
            >
              <PlusIcon aria-hidden />
              <span className="font-medium">
                <T>New chat</T>
              </span>
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="right">{newThreadLabel}</TooltipPopup>
      </Tooltip>
      <div className="flex min-w-0 items-center gap-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuButton
                type="button"
                aria-label={gt("Search", { $context: "search field placeholder" })}
                onClick={onOpenSearch}
                className="min-w-0 flex-1"
              >
                <SearchIcon aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {gt("Search", { $context: "search field placeholder" })}
                </span>
                {searchShortcutLabel ? (
                  <kbd className="ms-auto shrink-0 font-sans text-xs tabular-nums text-sidebar-muted-foreground/55">
                    {searchShortcutLabel}
                  </kbd>
                ) : null}
              </SidebarMenuButton>
            }
          />
          <TooltipPopup side="right">{searchTooltip}</TooltipPopup>
        </Tooltip>
        {hasProjects ? (
          <div
            className={cn(
              "flex shrink-0 items-center transition-opacity",
              isProjectScoped
                ? "opacity-100"
                : "opacity-65 hover:opacity-100 focus-within:opacity-100",
            )}
          >
            {projectScope}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <SidebarMenuButton
            size="icon"
            type="button"
            aria-label={label}
            {...rest}
            className={cn("relative size-7 shrink-0", className)}
          />
        }
      >
        {children}
        <span
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
        />
      </TooltipTrigger>
      <TooltipPopup side="top">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
