import { useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import {
  type DesktopNotificationPermissionRequestResult,
  getDesktopNotificationPermission,
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  requestDesktopNotificationPermission,
  subscribeDesktopNotificationPermission,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type NotificationRequestFailure = Exclude<DesktopNotificationPermissionRequestResult, "granted">;

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const permission = useSyncExternalStore(
    subscribeDesktopNotificationPermission,
    getDesktopNotificationPermission,
    () => "unsupported",
  );
  const [requestFailure, setRequestFailure] = useState<NotificationRequestFailure | null>(null);
  const [requesting, setRequesting] = useState(false);

  const desktopEnabled = hasDesktopNotifications(mode);
  const activeFailure =
    requestFailure === "unavailable"
      ? "unavailable"
      : requestFailure !== null && permission !== "granted"
        ? requestFailure
        : null;
  const showAllowButton = desktopEnabled && permission === "default";

  const statusMessage =
    activeFailure === "unsupported" || (desktopEnabled && permission === "unsupported")
      ? {
          tone: "muted" as const,
          text: gt(
            "Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.",
          ),
        }
      : activeFailure === "unavailable"
        ? {
            tone: "warning" as const,
            text: gt(
              "Notifications are unavailable in this browser. Sound only is still available.",
            ),
          }
        : activeFailure === "denied" || (desktopEnabled && permission === "denied")
          ? {
              tone: "warning" as const,
              text: gt(
                "Notifications are blocked. Allow them in your browser or system settings to receive system alerts. Sound only is still available.",
              ),
            }
          : activeFailure === "default" || (desktopEnabled && permission === "default")
            ? {
                tone: "warning" as const,
                text: gt("Browser permission is required before system alerts can appear."),
              }
            : null;

  const requestPermission = async () => {
    setRequestFailure(null);
    setRequesting(true);
    const result = await requestDesktopNotificationPermission();
    setRequesting(false);
    if (result !== "granted") {
      setRequestFailure(result);
    }
    return result;
  };

  return (
    <SettingsRow
      {...searchableSetting("thread-notifications")}
      description={gt(
        "System alerts when a chat finishes, fails, or needs input or approval. Applies to this device while AnyWork is open.",
      )}
      status={
        statusMessage ? (
          <span className={statusMessage.tone === "warning" ? "text-warning" : undefined}>
            {statusMessage.text}
          </span>
        ) : undefined
      }
      control={
        <div className="flex w-full flex-wrap items-center gap-2 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end">
          {showAllowButton ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={requesting}
              onClick={() => void requestPermission()}
            >
              {gt("Allow notifications")}
            </Button>
          ) : null}
          <Select
            value={mode}
            disabled={requesting}
            onValueChange={async (value) => {
              if (
                value !== "off" &&
                value !== "notifications" &&
                value !== "sound" &&
                value !== "notifications-and-sound"
              )
                return;
              setRequestFailure(null);
              if (hasNotificationSound(value)) unlockNotificationAudio();
              if (hasDesktopNotifications(value)) {
                const result = await requestPermission();
                if (result !== "granted") {
                  return;
                }
              }
              updateSettings({ notificationMode: value });
            }}
          >
            <SelectTrigger
              data-notification-mode-select=""
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt("Thread notifications")}
            >
              <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
            </SelectTrigger>
            <SelectPopup data-notification-mode-select="" align="end" alignItemWithTrigger={false}>
              {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
                <SelectItem key={value} hideIndicator value={value}>
                  {m(label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}
