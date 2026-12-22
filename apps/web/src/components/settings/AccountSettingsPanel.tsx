import type { RelayClientDeviceRecord } from "@t3tools/contracts/relay";
import { T, useGT, useMessages } from "gt-react";
import { LogInIcon, LogOutIcon, RotateCwIcon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";

import { useCloudAuth } from "../../cloud/betterAuthClient";
import { useManagedRelayDevices } from "../../cloud/managedRelayState";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Skeleton } from "../ui/skeleton";
import {
  accountAvatarInitials,
  mobileClientNotificationDetail,
  mobileClientPlatformLabel,
  mobileClientUpdatedAtLabel,
} from "./AccountSettingsPanel.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const SKELETON_ROWS = ["primary", "secondary"] as const;

function SectionRefreshButton({
  disabled = false,
  isPending,
  onClick,
}: {
  readonly disabled?: boolean;
  readonly isPending: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button size="xs" variant="outline" disabled={disabled || isPending} onClick={onClick}>
      <RefreshIcon aria-hidden="true" size="xs" refreshing={isPending} />
      <T>Refresh</T>
    </Button>
  );
}

function AccountProfileAvatar({
  image,
  name,
  email,
}: {
  readonly image: string | null;
  readonly name: string | null;
  readonly email: string;
}) {
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const showImage = image !== null && image.length > 0 && failedImageUrl !== image;

  return (
    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border/60 bg-muted text-xs font-medium text-foreground">
      {showImage ? (
        <img
          src={image}
          alt={name ?? email}
          className="size-full object-cover"
          onError={() => setFailedImageUrl(image)}
        />
      ) : (
        accountAvatarInitials(name, email)
      )}
    </div>
  );
}

function AccountProfileSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { status, isSignedIn, user, retry, signOut } = useCloudAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    await signOut().finally(() => {
      setSigningOut(false);
    });
  };

  return (
    <SettingsSection {...setting("account-profile")}>
      {status === "loading" ? (
        <div aria-label={gt("Loading account…")} className={ITEM_ROW_CLASSNAME} role="status">
          <div className={ITEM_ROW_INNER_CLASSNAME}>
            <div className="flex min-w-0 items-center gap-3">
              <Skeleton shape="pill" className="size-10 shrink-0" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-48" />
              </div>
            </div>
            <Skeleton className="h-7 w-20 shrink-0" />
          </div>
        </div>
      ) : status === "error" ? (
        <SettingsRow
          title={gt("Could not reach AnyWork Connect")}
          description={gt("Check your network connection and try again.")}
          control={
            <Button size="sm" variant="outline" onClick={retry}>
              <RotateCwIcon aria-hidden="true" />
              <T>Retry</T>
            </Button>
          }
        />
      ) : !isSignedIn || user === null ? (
        <SettingsRow
          title={gt("Sign in to AnyWork Connect")}
          description={gt(
            "Access your linked environments from any device and get push notifications on mobile.",
          )}
          control={
            <Button size="sm" onClick={openAuthPrompt}>
              <LogInIcon aria-hidden="true" />
              <T>Sign in</T>
            </Button>
          }
        />
      ) : (
        <div className={ITEM_ROW_CLASSNAME}>
          <div className={ITEM_ROW_INNER_CLASSNAME}>
            <div className="flex min-w-0 items-center gap-3">
              <AccountProfileAvatar image={user.image} name={user.name} email={user.email} />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-medium text-foreground">
                  {user.name || user.email || "AnyWork Connect"}
                </h3>
                {user.email ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{user.email}</p>
                ) : null}
              </div>
            </div>
            <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
              >
                <LogOutIcon aria-hidden="true" />
                {signingOut ? <T>Signing out…</T> : <T>Sign out</T>}
              </Button>
            </div>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}

function MobileClientStatusBadge({
  enabled,
  label,
}: {
  readonly enabled: boolean;
  readonly label: string;
}) {
  const gt = useGT();
  return (
    <Badge variant={enabled ? "success" : "outline"}>
      {enabled
        ? gt("{label}: On", { label, $context: "a setting is on" })
        : gt("{label}: Off", { label, $context: "a setting is off" })}
    </Badge>
  );
}

function MobileClientsSkeleton() {
  const gt = useGT();
  return (
    <div
      aria-label={gt("Loading mobile clients")}
      className="divide-y divide-border/50"
      role="status"
    >
      {SKELETON_ROWS.map((row) => (
        <div key={row} className={ITEM_ROW_CLASSNAME}>
          <div className="flex gap-3">
            <Skeleton shape="card" className="size-8 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-3 w-28" />
              <div className="flex gap-2">
                <Skeleton className="h-4.5 w-28" />
                <Skeleton className="h-4.5 w-24" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function MobileClientRow({ device }: { readonly device: RelayClientDeviceRecord }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className="flex items-start gap-3">
        <div
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/30 text-muted-foreground"
        >
          <SmartphoneIcon className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="min-w-0">
              <h3 className="truncate text-sm font-medium text-foreground">{device.label}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {mobileClientPlatformLabel(device)}
              </p>
            </div>
            <p className="shrink-0 text-2xs text-muted-foreground/75">
              {mobileClientUpdatedAtLabel(device.updatedAt, m)}
            </p>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <MobileClientStatusBadge
              enabled={device.notifications.enabled}
              label={gt("Push notifications")}
            />
            <MobileClientStatusBadge
              enabled={device.liveActivities.enabled}
              label={gt("Live Activities")}
            />
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {mobileClientNotificationDetail(device, m)}
          </p>
        </div>
      </div>
    </div>
  );
}

function AccountMobileClientsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const devicesState = useManagedRelayDevices();
  const devices = devicesState.data ?? [];
  const isInitialLoad =
    !devicesState.accountId || (devicesState.data === null && !devicesState.error);
  const hasErrorWithoutData = devicesState.error !== null && devicesState.data === null;

  return (
    <SettingsSection
      {...setting("account-mobile-clients")}
      headerAction={
        <SectionRefreshButton isPending={devicesState.isPending} onClick={devicesState.refresh} />
      }
    >
      {devicesState.error ? (
        <div className={ITEM_ROW_CLASSNAME} role="alert">
          <div className={ITEM_ROW_INNER_CLASSNAME}>
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-sm font-medium text-destructive">
                <T>Could not load mobile clients</T>
              </p>
              <p className="text-xs text-muted-foreground">{devicesState.error}</p>
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={devicesState.isPending}
              onClick={devicesState.refresh}
            >
              <T>Try again</T>
            </Button>
          </div>
        </div>
      ) : null}

      {isInitialLoad ? (
        <MobileClientsSkeleton />
      ) : hasErrorWithoutData ? null : devices.length > 0 ? (
        devices.map((device) => <MobileClientRow key={device.deviceId} device={device} />)
      ) : (
        <SettingsRow
          title={gt("No mobile clients")}
          description={gt(
            "Install AnyWork on your phone and sign in to AnyWork Connect to get push notifications and Live Activities.",
          )}
        />
      )}
    </SettingsSection>
  );
}

export function AccountSettingsPanel() {
  const { isSignedIn, user } = useCloudAuth();
  const showAccountResources = isSignedIn && user !== null;

  return (
    <SettingsPageContainer>
      <AccountProfileSection />
      {showAccountResources ? <AccountMobileClientsSection /> : null}
    </SettingsPageContainer>
  );
}
