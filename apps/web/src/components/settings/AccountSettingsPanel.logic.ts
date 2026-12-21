import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { msg } from "gt-react";

import { isManagedTunnelProviderKind } from "../../cloud/t3ConnectState";
import { m, type MessageResolver } from "../../i18n/messages";

const linkedAtFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const mobileClientUpdatedAtFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const NOTIFICATION_PREFERENCES = [
  ["notifyOnApproval", msg("approvals")],
  ["notifyOnInput", msg("input requests")],
  ["notifyOnCompletion", msg("completions")],
  ["notifyOnFailure", msg("failures")],
] as const satisfies ReadonlyArray<
  readonly [keyof RelayClientDeviceRecord["notifications"], string]
>;

export function accountAvatarInitials(name: string | null, email: string): string {
  const source = (name?.trim() || email.trim() || "A").toUpperCase();
  const parts = source.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`;
  }
  return source.slice(0, 2);
}

export function accountEnvironmentLinkedAtLabel(
  value: string,
  resolve: MessageResolver = m,
): string {
  const linkedAt = new Date(value);
  return Number.isNaN(linkedAt.getTime())
    ? resolve(msg("Link date unavailable"))
    : resolve(msg("Linked {date}", { date: linkedAtFormatter.format(linkedAt) }));
}

export function accountEnvironmentEndpointLabel(
  environment: RelayClientEnvironmentRecord,
  resolve: MessageResolver = m,
): string {
  return isManagedTunnelProviderKind(environment.endpoint.providerKind)
    ? resolve(msg("Managed tunnel"))
    : resolve(msg("Activity publishing only"));
}

export function mobileClientPlatformLabel(device: RelayClientDeviceRecord): string {
  const platform =
    device.platform === "android"
      ? "Android"
      : device.iosMajorVersion === null
        ? "iOS"
        : `iOS ${device.iosMajorVersion}`;
  return `${platform}${device.appVersion ? ` · AnyWork ${device.appVersion}` : ""}`;
}

/** Components pass `useMessages()` so the detail follows a language switch. */
export function mobileClientNotificationDetail(
  device: RelayClientDeviceRecord,
  resolve: MessageResolver = m,
): string {
  if (!device.notifications.enabled) {
    return resolve(msg("Push notifications are disabled on this device."));
  }

  const enabledPreferences = NOTIFICATION_PREFERENCES.flatMap(([preference, label]) =>
    device.notifications[preference] ? [resolve(label)] : [],
  );
  return enabledPreferences.length > 0
    ? resolve(msg("Alerts enabled for {alerts}.", { alerts: enabledPreferences.join(", ") }))
    : resolve(msg("Push notifications are enabled, but no alert types are selected."));
}

export function mobileClientUpdatedAtLabel(
  updatedAt: string,
  resolve: MessageResolver = m,
): string {
  const date = new Date(updatedAt);
  return Number.isNaN(date.getTime())
    ? resolve(msg("Update time unavailable"))
    : resolve(msg("Updated {date}", { date: mobileClientUpdatedAtFormatter.format(date) }));
}
