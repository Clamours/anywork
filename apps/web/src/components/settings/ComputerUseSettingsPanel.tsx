import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  desktopKillSwitchShortcutLabel,
  formatComputerAppListInput,
  parseComputerAppListInput,
  totalComputerSessionGrantCount,
} from "@t3tools/client-runtime/state/computer";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  type ComputerAppPolicyMode,
  type ComputerApprovalDecision,
  type ComputerDeliveryMode,
  type ComputerDriverBinarySource,
  type ComputerLinuxDisplayServer,
  type ComputerPendingApproval,
  type ComputerRuntimePlatform,
  type ComputerUseSettings,
  type ComputerUseSettingsPatch,
  type EnvironmentId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "~/env";
import { clientHostEnvironmentAtom } from "~/state/clientHostEnvironment";
import { computerEnvironment } from "~/state/computer";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  classifyComputerRuntimeNotice,
  type ComputerRuntimeNotice,
} from "./ComputerUseSettingsPanel.logic";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function driverSourceLabel(source: ComputerDriverBinarySource) {
  switch (source) {
    case "bundled":
      return msg("Bundled");
    case "remote":
      return msg("Downloaded");
    case "override":
      return msg("Custom path");
    case "path":
      return msg("System PATH");
    case "missing":
      return msg("Not found");
  }
}

function platformDisplayLabel(platform: ComputerRuntimePlatform) {
  switch (platform) {
    case "darwin":
      return msg("macOS");
    case "win32":
      return msg("Windows");
    case "linux":
      return msg("Linux");
    case "other":
      return msg("Unsupported OS");
  }
}

function linuxDisplayServerLabel(server: ComputerLinuxDisplayServer) {
  switch (server) {
    case "x11":
      return msg("X11");
    case "xwayland":
      return msg("XWayland");
    case "wayland":
      return msg("Wayland");
    case "unknown":
      return msg("No display session");
  }
}

function permissionBadgeVariant(value: boolean | null): "success" | "warning" | "secondary" {
  if (value === true) return "success";
  if (value === false) return "warning";
  return "secondary";
}

function permissionStateLabel(value: boolean | null) {
  if (value === true) return msg("Granted");
  if (value === false) return msg("Not granted");
  return msg("Unknown");
}

function readinessStateLabel(value: boolean | null) {
  if (value === true) return msg("Ready");
  if (value === false) return msg("Unavailable");
  return msg("Unknown");
}

const DELIVERY_MODE_LABELS: Record<ComputerDeliveryMode, string> = {
  background: msg("Background (when supported)"),
  foreground: msg("Foreground"),
};

const APP_POLICY_MODE_LABELS: Record<ComputerAppPolicyMode, string> = {
  blocklist: msg("Blocklist (allow except blocked)"),
  allowlist: msg("Allowlist (only listed apps)"),
};

export function ComputerUseSettingsPanel() {
  const gt = useGT();
  const resolve = useMessages();
  const searchableSetting = useSearchableSetting();
  const { scope, target } = useSettingsScope();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const scopedSettings = useScopedSettings();
  const updateScopedSettings = useUpdateScopedSettings();
  const canWriteSettings = useScopedSettingsWriteAllowed();

  const targetEnvironmentId: EnvironmentId | null =
    target?.environmentId ??
    (scope.kind === "environment" ? scope.environmentId : null) ??
    primaryEnvironmentId;

  const targetEnvironment =
    targetEnvironmentId !== null
      ? (environments.find((candidate) => candidate.environmentId === targetEnvironmentId) ?? null)
      : null;

  const isClientHost = useAtomValue(clientHostEnvironmentAtom(targetEnvironmentId));
  const isLocalDesktopEnvironment = isElectron && isClientHost;

  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";

  const computerUse: ComputerUseSettings =
    scopedSettings.computerUse ?? DEFAULT_SERVER_SETTINGS.computerUse;

  const stateResult = useAtomValue(computerEnvironment.stateForEnvironment(targetEnvironmentId));
  const brokerState = AsyncResult.getOrElse(stateResult, () => null);

  const statusQuery = useEnvironmentQuery(
    targetEnvironmentId !== null
      ? computerEnvironment.runtimeStatus({
          environmentId: targetEnvironmentId,
          input: {},
        })
      : null,
    resolve,
  );
  const refreshStatusQuery = statusQuery.refresh;

  const refreshRuntimeStatusCommand = useAtomCommand(computerEnvironment.refreshRuntimeStatus, {
    label: "computer-runtime-status-refresh",
    reportFailure: false,
  });
  const prepareRuntimeCommand = useAtomCommand(computerEnvironment.prepareRuntime, {
    label: "computer-runtime-prepare",
    reportFailure: false,
  });
  const emergencyStopCommand = useAtomCommand(computerEnvironment.emergencyStop, {
    label: "computer-emergency-stop",
    reportFailure: false,
  });
  const resumeCommand = useAtomCommand(computerEnvironment.resume, {
    label: "computer-resume",
    reportFailure: false,
  });
  const respondApprovalCommand = useAtomCommand(computerEnvironment.respondApproval, {
    label: "computer-respond-approval",
    reportFailure: false,
  });
  const revokeGrantsCommand = useAtomCommand(computerEnvironment.revokeSessionGrants, {
    label: "computer-revoke-session-grants",
    reportFailure: false,
  });

  const canPrepareRuntime = useAtomValue(
    computerEnvironment.prepareRuntime.permissionAtom(targetEnvironmentId),
  );
  const canEmergencyStop = useAtomValue(
    computerEnvironment.emergencyStop.permissionAtom(targetEnvironmentId),
  );
  const canResume = useAtomValue(computerEnvironment.resume.permissionAtom(targetEnvironmentId));
  const canRespondApproval = useAtomValue(
    computerEnvironment.respondApproval.permissionAtom(targetEnvironmentId),
  );
  const canRevokeGrants = useAtomValue(
    computerEnvironment.revokeSessionGrants.permissionAtom(targetEnvironmentId),
  );

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [appListDraft, setAppListDraft] = useState<{
    readonly mode: ComputerAppPolicyMode;
    readonly text: string;
  } | null>(null);

  const runtimeStatus = statusQuery.data;
  const runtimeNotice: ComputerRuntimeNotice | null = runtimeStatus
    ? classifyComputerRuntimeNotice(runtimeStatus)
    : null;
  const isServerProvisioning = runtimeStatus?.provisioning === true;
  const isPreparingRuntime = busyAction === "prepare" || isServerProvisioning;
  const downloadProgress = runtimeStatus?.downloadProgress ?? null;
  const shouldWatchMacPermissionFocus =
    targetEnvironmentId !== null && runtimeNotice?.watchMacPermissionFocus === true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls cua-driver status on an interval only while a download/install operation is active
  useEffect(() => {
    if (!isPreparingRuntime || targetEnvironmentId === null) return;
    const timer = window.setInterval(() => {
      refreshStatusQuery();
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isPreparingRuntime, targetEnvironmentId, refreshStatusQuery]);

  const refreshMacPermissionsOnReturn = useEffectEvent(() => {
    if (targetEnvironmentId === null) return Promise.resolve();
    return refreshRuntimeStatusCommand({
      environmentId: targetEnvironmentId,
      input: { refresh: true },
    }).then(() => {
      refreshStatusQuery();
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-probes macOS TCC permissions when returning from System Settings
  useEffect(() => {
    if (!shouldWatchMacPermissionFocus) return;
    let inFlight = false;
    const triggerRefresh = () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      void refreshMacPermissionsOnReturn().finally(() => {
        inFlight = false;
      });
    };
    window.addEventListener("focus", triggerRefresh);
    document.addEventListener("visibilitychange", triggerRefresh);
    return () => {
      window.removeEventListener("focus", triggerRefresh);
      document.removeEventListener("visibilitychange", triggerRefresh);
    };
  }, [shouldWatchMacPermissionFocus]);

  const managedDenialMessage = managedCapabilityDenial(
    targetEnvironment?.serverConfig?.managedPolicy,
    "computerUse",
    resolve,
  );
  const managedDeniedBy = brokerState?.managedDeniedBy ?? null;
  const policyLocked = managedDenialMessage !== undefined || managedDeniedBy !== null;
  const controlsDisabled =
    !canWriteSettings || policyLocked || isProjectScope || targetEnvironmentId === null;

  const activeApps =
    computerUse.appPolicyMode === "allowlist" ? computerUse.allowedApps : computerUse.blockedApps;
  const formattedApps = formatComputerAppListInput(activeApps);
  const displayedAppListText =
    appListDraft !== null && appListDraft.mode === computerUse.appPolicyMode
      ? appListDraft.text
      : formattedApps;
  const appListDirty =
    appListDraft !== null &&
    appListDraft.mode === computerUse.appPolicyMode &&
    appListDraft.text !== formattedApps;

  const sessionGrantCount = totalComputerSessionGrantCount(brokerState);
  const activeLease = brokerState?.activeLease ?? null;
  const pendingApprovals = brokerState?.pendingApprovals ?? [];
  const isPaused = brokerState?.paused === true;

  const patchComputerUse = (patch: ComputerUseSettingsPatch) => {
    updateScopedSettings({ computerUse: patch });
  };

  const handleSaveAppList = () => {
    if (controlsDisabled) return;
    const parsed = parseComputerAppListInput(displayedAppListText);
    if (computerUse.appPolicyMode === "allowlist") {
      patchComputerUse({ allowedApps: parsed });
    } else {
      patchComputerUse({ blockedApps: parsed });
    }
    setAppListDraft(null);
  };

  const handleRefreshStatus = async () => {
    if (!targetEnvironmentId || busyAction !== null) return;
    setBusyAction("refresh");
    const result = await refreshRuntimeStatusCommand({
      environmentId: targetEnvironmentId,
      input: { refresh: true },
    });
    setBusyAction(null);
    refreshStatusQuery();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not refresh Computer Use status"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            resolve(msg("Something went wrong.")),
        }),
      );
    }
  };

  const handleEmergencyStop = async () => {
    if (!targetEnvironmentId || busyAction !== null) return;
    setBusyAction("stop");
    const result = await emergencyStopCommand({
      environmentId: targetEnvironmentId,
      input: { reason: "Stopped from Computer Use settings" },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt("Computer Use stopped"),
          description: gt(
            "Desktop automation is paused and all session app approvals were revoked.",
          ),
        }),
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not stop Computer Use"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            resolve(msg("Something went wrong.")),
        }),
      );
    }
  };

  const handleResume = async () => {
    if (!targetEnvironmentId || busyAction !== null) return;
    setBusyAction("resume");
    const result = await resumeCommand({
      environmentId: targetEnvironmentId,
      input: {},
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt("Computer Use resumed"),
          description: gt("Agents can request desktop control again."),
        }),
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not resume Computer Use"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            resolve(msg("Something went wrong.")),
        }),
      );
    }
  };

  const handleRespondApproval = async (
    approval: ComputerPendingApproval,
    decision: ComputerApprovalDecision,
  ) => {
    if (!targetEnvironmentId || busyAction !== null) return;
    setBusyAction(`approval:${approval.approvalId}:${decision}`);
    const result = await respondApprovalCommand({
      environmentId: targetEnvironmentId,
      input: {
        approvalId: approval.approvalId,
        decision,
      },
    });
    setBusyAction(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not submit Computer Use approval"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            resolve(msg("Something went wrong.")),
        }),
      );
    }
  };

  const handleRevokeSessionGrants = async () => {
    if (!targetEnvironmentId || busyAction !== null) return;
    setBusyAction("revoke");
    const result = await revokeGrantsCommand({
      environmentId: targetEnvironmentId,
      input: {},
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt("Session app approvals revoked"),
          description: gt(
            "Agents must ask for confirmation before controlling desktop apps again.",
          ),
        }),
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not revoke session approvals"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            resolve(msg("Something went wrong.")),
        }),
      );
    }
  };

  const handlePrepareRuntime = async (force = false) => {
    if (!targetEnvironmentId || busyAction !== null) return;
    setBusyAction("prepare");
    const result = await prepareRuntimeCommand({
      environmentId: targetEnvironmentId,
      input: { force },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      refreshStatusQuery();
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt("cua-driver is ready"),
          description: gt("Downloaded and verified the local MIT cua-driver binary."),
        }),
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not download cua-driver"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            resolve(msg("Something went wrong.")),
        }),
      );
    }
  };

  const handleOpenMacSettings = async (pane: "accessibility" | "screen-recording") => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    try {
      await bridge.openSystemSettings(pane);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not open macOS System Settings"),
          description: thrownErrorMessage(error, resolve) ?? resolve(msg("Something went wrong.")),
        }),
      );
      return;
    }
    if (targetEnvironmentId !== null) {
      await refreshRuntimeStatusCommand({
        environmentId: targetEnvironmentId,
        input: { refresh: true },
      });
      refreshStatusQuery();
    }
  };

  const provisioningHeadline =
    downloadProgress?.stage === "downloading"
      ? downloadProgress.totalBytes != null && downloadProgress.totalBytes > 0
        ? gt("Downloading cua-driver ({downloaded} / {total})...", {
            downloaded: formatMegabytes(downloadProgress.downloadedBytes),
            total: formatMegabytes(downloadProgress.totalBytes),
          })
        : gt("Downloading cua-driver ({downloaded})...", {
            downloaded: formatMegabytes(downloadProgress.downloadedBytes),
          })
      : downloadProgress?.stage === "verifying"
        ? gt("Verifying downloaded cua-driver...")
        : downloadProgress?.stage === "extracting"
          ? gt("Extracting cua-driver...")
          : gt("Preparing cua-driver...");

  const runtimeHeadline = (() => {
    if (statusQuery.error) {
      return gt("Could not check Computer Use runtime status.");
    }
    if (isPreparingRuntime) {
      return provisioningHeadline;
    }
    if (!runtimeStatus || !runtimeNotice) {
      return gt("Checking local cua-driver binary and OS automation permissions...");
    }
    switch (runtimeNotice.kind) {
      case "missing-remote-available":
        return gt(
          "cua-driver is not downloaded yet. Download it (~12 MB) or enable Computer Use to install it automatically.",
        );
      case "missing-no-remote":
        return gt(
          "Bundled cua-driver binary was not found. Use the AnyWork desktop app or install cua-driver on PATH.",
        );
      case "ready":
        return gt("Ready on {platform} using {mode} delivery.", {
          platform: resolve(platformDisplayLabel(runtimeStatus.platform)),
          mode:
            runtimeStatus.effectiveDeliveryMode === "background"
              ? gt("background")
              : gt("foreground"),
        });
      case "binary-unexecutable":
        return gt(
          "cua-driver could not be executed. Check file permissions or reinstall the driver.",
        );
      case "mac-permissions-missing-desktop":
        return gt(
          "Driver is installed. Grant the missing macOS permissions below to enable desktop control.",
        );
      case "mac-permissions-missing-terminal":
        return gt(
          "Driver is installed. Grant the missing macOS permissions below to the terminal running the AnyWork server.",
        );
      case "win-uia-unavailable":
        return gt("Driver is installed, but Windows UI Automation is unavailable in this session.");
      case "linux-no-display":
        return gt("Driver is installed, but no graphical display session was detected.");
      case "linux-at-spi-unavailable":
        return gt(
          "Driver is installed, but AT-SPI2 accessibility is unavailable in this Linux session.",
        );
      case "unsupported-platform":
        return gt("Computer Use is only supported on macOS, Windows, and Linux.");
      case "generic-setup-required":
        return (
          runtimeStatus.degradedReason ??
          gt("Computer Use runtime requires setup before agents can drive desktop apps.")
        );
    }
  })();

  const readyDegradedNotice =
    runtimeStatus?.available && runtimeStatus.degradedReason
      ? runtimeStatus.platform === "linux" &&
        runtimeStatus.permissions.linuxDisplayServer === "wayland"
        ? gt(
            "Native Wayland session detected; using foreground delivery with limited input support.",
          )
        : runtimeStatus.effectiveDeliveryMode === "foreground"
          ? gt("Background delivery is unavailable in this environment; using foreground delivery.")
          : runtimeStatus.degradedReason
      : null;

  const killSwitchShortcut = desktopKillSwitchShortcutLabel(runtimeStatus?.platform);

  return (
    <SettingsPageContainer>
      <SettingsSection id="computer-agent-access" title={gt("Agent access")}>
        <SettingsRow
          serverScoped
          settingKeys={["computerUse"]}
          managedPaths={["computerUse.enabled"]}
          managed={managedDenialMessage}
          {...searchableSetting("computer-use-enabled")}
          description={
            managedDenialMessage ??
            (managedDeniedBy !== null
              ? gt("Disabled by your organization's managed policy ({source}).", {
                  source: managedDeniedBy,
                })
              : gt(
                  "Allow agents on this environment to inspect and interact with native desktop apps through the local MIT cua-driver. Off by default; web tasks still prefer the built-in preview browser and Office tasks prefer Office tools.",
                ))
          }
          resetAction={
            computerUse.enabled !== DEFAULT_SERVER_SETTINGS.computerUse.enabled && !policyLocked ? (
              <SettingResetButton
                ariaLabel={gt("Reset Computer Use enabled setting to default")}
                onClick={() =>
                  patchComputerUse({ enabled: DEFAULT_SERVER_SETTINGS.computerUse.enabled })
                }
              />
            ) : null
          }
          control={
            <Switch
              aria-label={gt("Enable Computer Use")}
              checked={!policyLocked && computerUse.enabled}
              disabled={controlsDisabled}
              onCheckedChange={(enabled) => {
                patchComputerUse({ enabled });
                if (
                  enabled &&
                  runtimeStatus?.binarySource === "missing" &&
                  runtimeStatus.remoteAvailable &&
                  canPrepareRuntime &&
                  busyAction === null &&
                  !isServerProvisioning
                ) {
                  void handlePrepareRuntime(false);
                }
              }}
            />
          }
        />

        {brokerState !== null &&
        (activeLease !== null ||
          isPaused ||
          sessionGrantCount > 0 ||
          pendingApprovals.length > 0 ||
          computerUse.enabled) ? (
          <SettingsRow
            title={gt("Live desktop control")}
            description={
              activeLease !== null
                ? gt(
                    "An agent is currently controlling {app}. Press {shortcut} or use Emergency stop to immediately halt automation and revoke session approvals.",
                    {
                      app: activeLease.appName ?? gt("the desktop"),
                      shortcut: killSwitchShortcut,
                    },
                  )
                : isPaused
                  ? (brokerState.pauseReason ??
                    gt("Computer Use is paused after an emergency stop. Resume when ready."))
                  : gt(
                      "Idle. While an agent controls a desktop app, press {shortcut} on the host to trigger an immediate emergency stop.",
                      { shortcut: killSwitchShortcut },
                    )
            }
            status={
              <div className="flex flex-wrap items-center gap-2">
                {activeLease !== null ? (
                  <Badge variant="warning" size="sm">
                    <T>Active lease</T>
                  </Badge>
                ) : isPaused ? (
                  <Badge variant="error" size="sm">
                    <T>Paused</T>
                  </Badge>
                ) : (
                  <Badge variant="secondary" size="sm">
                    <T>Idle</T>
                  </Badge>
                )}
                {sessionGrantCount > 0 ? (
                  <Badge variant="outline" size="sm">
                    {gt(
                      "{count, plural, one {{count} session app approval} other {{count} session app approvals}}",
                      { count: sessionGrantCount },
                    )}
                  </Badge>
                ) : null}
              </div>
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                {sessionGrantCount > 0 && canRevokeGrants ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyAction !== null}
                    onClick={() => void handleRevokeSessionGrants()}
                  >
                    {busyAction === "revoke" ? <T>Revoking...</T> : <T>Revoke approvals</T>}
                  </Button>
                ) : null}
                {isPaused ? (
                  canResume ? (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busyAction !== null}
                      onClick={() => void handleResume()}
                    >
                      {busyAction === "resume" ? <T>Resuming...</T> : <T>Resume</T>}
                    </Button>
                  ) : null
                ) : canEmergencyStop ? (
                  <Button
                    size="sm"
                    variant={activeLease !== null ? "destructive" : "outline"}
                    disabled={busyAction !== null}
                    onClick={() => void handleEmergencyStop()}
                  >
                    {busyAction === "stop" ? <T>Stopping...</T> : <T>Emergency stop</T>}
                  </Button>
                ) : null}
              </div>
            }
          />
        ) : null}

        {pendingApprovals.map((approval) => (
          <SettingsRow
            key={approval.approvalId}
            title={gt("Allow control of {app}?", { app: approval.appName })}
            description={
              approval.windowTitle
                ? gt("{summary} ({window})", {
                    summary: approval.summary,
                    window: approval.windowTitle,
                  })
                : approval.summary
            }
            control={
              canRespondApproval ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondApproval(approval, "deny")}
                  >
                    <T>Deny</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondApproval(approval, "allow_app_for_session")}
                  >
                    {gt("Allow {app} for session", { app: approval.appName })}
                  </Button>
                  <Button
                    size="sm"
                    variant="default"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondApproval(approval, "allow_once")}
                  >
                    <T>Allow once</T>
                  </Button>
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">
                  <T>Missing computer permission</T>
                </span>
              )
            }
          />
        ))}
      </SettingsSection>

      <SettingsSection id="computer-runtime" title={gt("Runtime & permissions")}>
        <SettingsRow
          {...searchableSetting("computer-use-runtime")}
          description={runtimeHeadline}
          status={
            runtimeStatus ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge
                    variant={runtimeStatus.binarySource === "missing" ? "warning" : "success"}
                    size="sm"
                  >
                    {resolve(driverSourceLabel(runtimeStatus.binarySource))}
                  </Badge>
                  {runtimeStatus.version ? (
                    <Badge variant="outline" size="sm">
                      {runtimeStatus.version}
                    </Badge>
                  ) : null}
                  <Badge variant="secondary" size="sm">
                    {resolve(platformDisplayLabel(runtimeStatus.platform))}
                  </Badge>
                  <Badge
                    variant={
                      runtimeStatus.effectiveDeliveryMode === "background" ? "info" : "outline"
                    }
                    size="sm"
                  >
                    {runtimeStatus.effectiveDeliveryMode === "background" ? (
                      <T>Background delivery</T>
                    ) : (
                      <T>Foreground delivery</T>
                    )}
                  </Badge>
                </div>
                {readyDegradedNotice ? (
                  <p className="text-xs text-muted-foreground">{readyDegradedNotice}</p>
                ) : null}
                {runtimeNotice?.showRawDiagnostics && runtimeStatus.diagnostics.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                    {runtimeStatus.diagnostics.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={
                  busyAction !== null || statusQuery.isPending || targetEnvironmentId === null
                }
                onClick={() => void handleRefreshStatus()}
              >
                {busyAction === "refresh" ? <T>Refreshing...</T> : <T>Refresh</T>}
              </Button>
              {canPrepareRuntime &&
              runtimeStatus?.remoteAvailable &&
              (runtimeStatus.binarySource === "missing" ||
                runtimeStatus.binarySource === "remote") ? (
                <Button
                  size="sm"
                  variant={runtimeStatus.binarySource === "missing" ? "default" : "outline"}
                  disabled={
                    busyAction !== null || isServerProvisioning || targetEnvironmentId === null
                  }
                  onClick={() => void handlePrepareRuntime(runtimeStatus.binarySource === "remote")}
                >
                  {isPreparingRuntime ? (
                    <T>Downloading...</T>
                  ) : runtimeStatus.binarySource === "remote" ? (
                    <T>Reinstall driver</T>
                  ) : (
                    <T>Download driver</T>
                  )}
                </Button>
              ) : null}
            </div>
          }
        />

        {runtimeStatus?.platform === "darwin" ? (
          <>
            <SettingsRow
              title={gt("macOS Accessibility")}
              description={
                runtimeStatus.permissions.macTccOwnerHint === "terminal"
                  ? gt(
                      "Required to inspect UI elements and send clicks or keystrokes. Grant permission to the terminal running the AnyWork server.",
                    )
                  : gt(
                      "Required to inspect UI elements and send clicks or keystrokes to macOS apps.",
                    )
              }
              status={
                <Badge
                  variant={permissionBadgeVariant(runtimeStatus.permissions.accessibility)}
                  size="sm"
                >
                  {resolve(permissionStateLabel(runtimeStatus.permissions.accessibility))}
                </Badge>
              }
              control={
                isLocalDesktopEnvironment ? (
                  <Button
                    size="sm"
                    variant={
                      runtimeStatus.permissions.accessibility === true ? "outline" : "default"
                    }
                    onClick={() => void handleOpenMacSettings("accessibility")}
                  >
                    <T>Open Settings</T>
                  </Button>
                ) : null
              }
            />
            <SettingsRow
              title={gt("macOS Screen Recording")}
              description={
                runtimeStatus.permissions.macTccOwnerHint === "terminal"
                  ? gt(
                      "Required for window metadata and on-demand visual snapshots. Grant permission to the terminal running the AnyWork server.",
                    )
                  : gt("Required for window metadata and on-demand visual snapshots on macOS.")
              }
              status={
                <Badge
                  variant={permissionBadgeVariant(runtimeStatus.permissions.screenRecording)}
                  size="sm"
                >
                  {resolve(permissionStateLabel(runtimeStatus.permissions.screenRecording))}
                </Badge>
              }
              control={
                isLocalDesktopEnvironment ? (
                  <Button
                    size="sm"
                    variant={
                      runtimeStatus.permissions.screenRecording === true ? "outline" : "default"
                    }
                    onClick={() => void handleOpenMacSettings("screen-recording")}
                  >
                    <T>Open Settings</T>
                  </Button>
                ) : null
              }
            />
          </>
        ) : null}

        {runtimeStatus?.platform === "win32" ? (
          <SettingsRow
            title={gt("Windows UI Automation")}
            description={gt(
              "Inspects desktop windows through Windows UI Automation and falls back to foreground input delivery when background delivery is unavailable.",
            )}
            status={
              <Badge variant={permissionBadgeVariant(runtimeStatus.permissions.uiaReady)} size="sm">
                {resolve(readinessStateLabel(runtimeStatus.permissions.uiaReady))}
              </Badge>
            }
          />
        ) : null}

        {runtimeStatus?.platform === "linux" ? (
          <SettingsRow
            title={gt("Linux display & accessibility")}
            description={gt(
              "Uses AT-SPI2 for UI inspection and X11/XWayland when available. Pure Wayland sessions degrade to foreground delivery.",
            )}
            status={
              <div className="flex flex-wrap items-center gap-1.5">
                {runtimeStatus.permissions.linuxDisplayServer ? (
                  <Badge variant="secondary" size="sm">
                    {resolve(linuxDisplayServerLabel(runtimeStatus.permissions.linuxDisplayServer))}
                  </Badge>
                ) : null}
                <Badge
                  variant={permissionBadgeVariant(runtimeStatus.permissions.atSpiReady)}
                  size="sm"
                >
                  <T>
                    AT-SPI2:{" "}
                    <Var>{resolve(readinessStateLabel(runtimeStatus.permissions.atSpiReady))}</Var>
                  </T>
                </Badge>
              </div>
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection id="computer-policy" title={gt("Delivery & app policy")}>
        <SettingsRow
          serverScoped
          settingKeys={["computerUse"]}
          managedPaths={["computerUse.deliveryMode"]}
          managed={managedDenialMessage}
          {...searchableSetting("computer-use-policy")}
          description={gt(
            "Background delivery drives target windows without stealing focus when supported by the OS. Falls back to foreground automatically on Windows or Wayland.",
          )}
          resetAction={
            computerUse.deliveryMode !== DEFAULT_SERVER_SETTINGS.computerUse.deliveryMode &&
            !policyLocked ? (
              <SettingResetButton
                ariaLabel={gt("Reset delivery mode to default")}
                onClick={() =>
                  patchComputerUse({
                    deliveryMode: DEFAULT_SERVER_SETTINGS.computerUse.deliveryMode,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={computerUse.deliveryMode}
              disabled={controlsDisabled}
              onValueChange={(value) => {
                if (value === "background" || value === "foreground") {
                  patchComputerUse({ deliveryMode: value });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Delivery mode")}>
                <SelectValue>{resolve(DELIVERY_MODE_LABELS[computerUse.deliveryMode])}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="background">
                  {resolve(DELIVERY_MODE_LABELS.background)}
                </SelectItem>
                <SelectItem value="foreground">
                  {resolve(DELIVERY_MODE_LABELS.foreground)}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["computerUse"]}
          managedPaths={["computerUse.appPolicyMode"]}
          managed={managedDenialMessage}
          title={gt("Application policy")}
          description={gt(
            "Choose whether agents can interact with all apps except a blocklist, or only explicitly allowlisted apps. Password managers and OS security prompts are always blocked.",
          )}
          control={
            <Select
              value={computerUse.appPolicyMode}
              disabled={controlsDisabled}
              onValueChange={(value) => {
                if (value === "blocklist" || value === "allowlist") {
                  setAppListDraft(null);
                  patchComputerUse({ appPolicyMode: value });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Application policy")}>
                <SelectValue>
                  {resolve(APP_POLICY_MODE_LABELS[computerUse.appPolicyMode])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="blocklist">
                  {resolve(APP_POLICY_MODE_LABELS.blocklist)}
                </SelectItem>
                <SelectItem value="allowlist">
                  {resolve(APP_POLICY_MODE_LABELS.allowlist)}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["computerUse"]}
          managedPaths={["computerUse.allowedApps", "computerUse.blockedApps"]}
          managed={managedDenialMessage}
          title={
            computerUse.appPolicyMode === "allowlist"
              ? gt("Allowed applications")
              : gt("Additional blocked applications")
          }
          description={
            computerUse.appPolicyMode === "allowlist"
              ? gt(
                  "One app name or bundle ID per line. Only these applications can be inspected or controlled.",
                )
              : gt(
                  "One app name or bundle ID per line. Built-in protection already blocks Keychain, Apple Passwords, 1Password, Bitwarden, KeePassXC, UAC, and polkit.",
                )
          }
        >
          <div className="mt-3 flex w-full flex-col gap-2 pb-2">
            <Textarea
              rows={3}
              size="sm"
              disabled={controlsDisabled}
              value={displayedAppListText}
              placeholder={
                computerUse.appPolicyMode === "allowlist"
                  ? gt("e.g. com.apple.Notes or Figma")
                  : gt("e.g. com.apple.mail or Banking")
              }
              onChange={(event) =>
                setAppListDraft({
                  mode: computerUse.appPolicyMode,
                  text: event.target.value,
                })
              }
            />
            <div className="flex items-center justify-end gap-2">
              {appListDirty ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={controlsDisabled}
                  onClick={() => setAppListDraft(null)}
                >
                  <T>Cancel</T>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={controlsDisabled || !appListDirty}
                onClick={handleSaveAppList}
              >
                <T>Save list</T>
              </Button>
            </div>
          </div>
        </SettingsRow>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
