import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  CalendarClockIcon,
  FolderKanbanIcon,
  LayersIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { memo } from "react";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

export const SidebarWorkNav = memo(function SidebarWorkNav() {
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useLocation({
    select: (loc) => loc.pathname,
  });
  const { isMobile, setOpenMobile } = useSidebar();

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
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </nav>
    </div>
  );
});
