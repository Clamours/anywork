import { T, useGT } from "gt-react";
import { LogInIcon, RotateCwIcon } from "lucide-react";

import { useCloudAuth } from "../../cloud/betterAuthClient";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useT3ConnectAuthPrompt } from "./useT3ConnectAuthPrompt";

function avatarInitials(name: string | null, email: string): string {
  const source = (name?.trim() || email.trim() || "A").toUpperCase();
  const parts = source.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`;
  }
  return source.slice(0, 2);
}

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarAvatar />;
}

function ConfiguredT3ConnectSidebarAvatar() {
  const gt = useGT();
  const { isLoaded, isSignedIn, user, openAccountProfile } = useCloudAuth();

  if (!isLoaded || !isSignedIn || !user) return null;

  const accountLabel = user.email || user.name || gt("AnyWork Connect account");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={accountLabel}
            onClick={() => openAccountProfile("t3-connect")}
            className="mb-1 flex size-7 items-center justify-center rounded-full border bg-muted text-2xs font-medium text-foreground transition-colors hover:bg-sidebar-row-hover"
          >
            {user.image ? (
              <img
                src={user.image}
                alt={user.name ?? user.email}
                className="size-full rounded-full object-cover"
              />
            ) : (
              avatarInitials(user.name, user.email)
            )}
          </button>
        }
      />
      <TooltipPopup side="right">{accountLabel}</TooltipPopup>
    </Tooltip>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn, status, retry } = useCloudAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (status === "error") {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={retry}>
            <RotateCwIcon />
            <span>
              <T>Retry AnyWork Connect</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openAuthPrompt}>
          <LogInIcon />
          <span>
            <T>Sign in to AnyWork Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
