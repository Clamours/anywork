import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  CalendarClockIcon,
  FolderKanbanIcon,
  LayersIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { memo } from "react";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { isBotsFeatureEnabled } from "../../env";
import { useBotSidebarBadge } from "../../state/bots";

export const SidebarWorkNav = memo(function SidebarWorkNav() {
  const gt = useGT();
  const navigate = useNavigate();
  const location = useLocation({
    select: (loc) => ({
      pathname: loc.pathname,
      search: loc.search as Record<string, unknown>,
    }),
  });
  const pathname = location.pathname;
  const hasSpecificBotSelected =
    pathname === "/bots" &&
    typeof location.search.bot === "string" &&
    location.search.bot.length > 0;
  const { isMobile, setOpenMobile } = useSidebar();
  const botBadge = useBotSidebarBadge();

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const items = [
    {
      key: "projects",
      label: gt("Projects"),
      icon: FolderKanbanIcon,
      active: pathname === "/spaces",
      onClick: () => {
        closeMobile();
        void navigate({ to: "/spaces" });
      },
    },
    ...(isBotsFeatureEnabled
      ? [
          {
            key: "bots",
            label: gt("Bots"),
            icon: BotIcon,
            active: pathname === "/bots" && !hasSpecificBotSelected,
            onClick: () => {
              closeMobile();
              void navigate({ to: "/bots" });
            },
          } as const,
        ]
      : []),
    {
      key: "outputs",
      label: gt("Outputs"),
      icon: LayersIcon,
      active: pathname === "/outputs",
      onClick: () => {
        closeMobile();
        void navigate({ to: "/outputs" });
      },
    },
    {
      key: "scheduled",
      label: gt("Scheduled"),
      icon: CalendarClockIcon,
      active: pathname === "/scheduled",
      onClick: () => {
        closeMobile();
        void navigate({ to: "/scheduled" });
      },
    },
    {
      key: "customize",
      label: gt("Customize"),
      icon: SlidersHorizontalIcon,
      active: pathname === "/customize",
      onClick: () => {
        closeMobile();
        void navigate({ to: "/customize" });
      },
    },
  ] as const;

  return (
    <div className="mt-0.5 pb-1.5">
      <nav aria-label={gt("Workspace navigation")}>
        <SidebarMenu>
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <SidebarMenuItem key={item.key}>
                <SidebarMenuButton
                  isActive={item.active}
                  aria-current={item.active ? "page" : undefined}
                  onClick={item.onClick}
                >
                  <Icon />
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.key === "bots" && botBadge.tone !== null && (
                    <span className="ml-auto inline-flex items-center gap-1">
                      {botBadge.tone === "attention" ? (
                        <span
                          className="size-2 rounded-full bg-warning"
                          aria-label={gt("Bots need attention")}
                        />
                      ) : botBadge.tone === "running" ? (
                        <span
                          className="size-2 rounded-full bg-success"
                          aria-label={gt("Bots working")}
                        />
                      ) : (
                        <span
                          className="size-2 rounded-full bg-info"
                          aria-label={gt("Unread Bot updates")}
                        />
                      )}
                    </span>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </nav>
    </div>
  );
});
