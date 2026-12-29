import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  computerApprovalsForThread,
  computerSessionGrantsForThread,
  desktopKillSwitchShortcutLabel,
} from "@t3tools/client-runtime/state/computer";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type ComputerApprovalDecision,
  type ComputerPendingApproval,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT } from "gt-react";
import { MonitorIcon, MonitorOffIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import { computerEnvironment } from "~/state/computer";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

interface ComputerComposerBannersInput {
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly activeThreadId: ThreadId | null;
  readonly computerUseEnabled: boolean;
  readonly hostPlatform: string | null;
}

/**
 * Composer banners for native Computer Use: active desktop control lease with
 * an immediate emergency stop, paused state with resume, and per-app session
 * approval prompts for the active thread.
 */
export function useComputerComposerBanners(
  input: ComputerComposerBannersInput,
): ReadonlyArray<ComposerBannerStackItem> {
  const { activeEnvironmentId, activeThreadId, computerUseEnabled, hostPlatform } = input;
  const gt = useGT();

  const subscribeEnvironmentId = computerUseEnabled ? activeEnvironmentId : null;
  const stateResult = useAtomValue(computerEnvironment.stateForEnvironment(subscribeEnvironmentId));
  const brokerState = AsyncResult.getOrElse(stateResult, () => null);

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
  const revokeSessionGrantsCommand = useAtomCommand(computerEnvironment.revokeSessionGrants, {
    label: "computer-revoke-session-grants",
    reportFailure: false,
  });

  const canEmergencyStop = useAtomValue(
    computerEnvironment.emergencyStop.permissionAtom(subscribeEnvironmentId),
  );
  const canResume = useAtomValue(computerEnvironment.resume.permissionAtom(subscribeEnvironmentId));
  const canRespondApproval = useAtomValue(
    computerEnvironment.respondApproval.permissionAtom(subscribeEnvironmentId),
  );
  const canRevokeSessionGrants = useAtomValue(
    computerEnvironment.revokeSessionGrants.permissionAtom(subscribeEnvironmentId),
  );

  const [busyKey, setBusyKey] = useState<string | null>(null);

  if (!computerUseEnabled || subscribeEnvironmentId === null || brokerState === null) {
    return [];
  }

  const handleEmergencyStop = async () => {
    if (busyKey !== null) return;
    setBusyKey("stop");
    const result = await emergencyStopCommand({
      environmentId: subscribeEnvironmentId,
      input: { reason: "Stopped from chat banner" },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not stop Computer Use")),
          description: thrownErrorMessage(error, m) ?? m(msg("Failed to stop desktop automation.")),
        }),
      );
    }
  };

  const handleResume = async () => {
    if (busyKey !== null) return;
    setBusyKey("resume");
    const result = await resumeCommand({
      environmentId: subscribeEnvironmentId,
      input: {},
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not resume Computer Use")),
          description:
            thrownErrorMessage(error, m) ?? m(msg("Failed to resume desktop automation.")),
        }),
      );
    }
  };

  const handleRevokeThreadGrants = async (threadId: ThreadId) => {
    if (busyKey !== null) return;
    setBusyKey(`revoke:${threadId}`);
    const result = await revokeSessionGrantsCommand({
      environmentId: subscribeEnvironmentId,
      input: { threadId },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not revoke session approvals")),
          description:
            thrownErrorMessage(error, m) ?? m(msg("Failed to revoke desktop app approvals.")),
        }),
      );
    }
  };

  const handleRespondApproval = async (
    approval: ComputerPendingApproval,
    decision: ComputerApprovalDecision,
  ) => {
    if (busyKey !== null) return;
    setBusyKey(`approval:${approval.approvalId}:${decision}`);
    const result = await respondApprovalCommand({
      environmentId: subscribeEnvironmentId,
      input: {
        approvalId: approval.approvalId,
        decision,
      },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not submit Computer Use approval")),
          description:
            thrownErrorMessage(error, m) ?? m(msg("Failed to send desktop approval decision.")),
        }),
      );
    }
  };

  const items: ComposerBannerStackItem[] = [];
  const killSwitchShortcut = desktopKillSwitchShortcutLabel(hostPlatform);
  const activeLease = brokerState.activeLease;
  const threadSessionGrants = computerSessionGrantsForThread(brokerState, activeThreadId);

  if (activeLease !== null) {
    const appLabel = activeLease.appName ?? gt("the desktop");
    const ownedByCurrentThread = activeThreadId !== null && activeLease.threadId === activeThreadId;
    items.push({
      id: `computer-active-lease:${subscribeEnvironmentId}`,
      variant: "warning",
      group: "environment",
      icon: <MonitorIcon />,
      title: ownedByCurrentThread
        ? gt("Controlling {app}", { app: appLabel })
        : gt("Another thread is controlling {app}", { app: appLabel }),
      description: gt("Press {shortcut} on the host or stop here to halt desktop automation.", {
        shortcut: killSwitchShortcut,
      }),
      actions: (
        <>
          {activeThreadId !== null && threadSessionGrants.length > 0 && canRevokeSessionGrants ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busyKey !== null}
              onClick={() => void handleRevokeThreadGrants(activeThreadId)}
            >
              <T>Revoke approvals</T>
            </Button>
          ) : null}
          {canEmergencyStop ? (
            <Button
              size="xs"
              variant="destructive"
              disabled={busyKey !== null}
              onClick={() => void handleEmergencyStop()}
            >
              {busyKey === "stop" ? <T>Stopping...</T> : <T>Emergency stop</T>}
            </Button>
          ) : null}
        </>
      ),
    });
  } else if (brokerState.paused) {
    items.push({
      id: `computer-paused:${subscribeEnvironmentId}`,
      variant: "default",
      group: "environment",
      icon: <MonitorOffIcon />,
      title: gt("Computer Use paused"),
      description:
        brokerState.pauseReason ?? gt("Desktop automation is paused until you resume it."),
      actions: canResume ? (
        <Button
          size="xs"
          variant="outline"
          disabled={busyKey !== null}
          onClick={() => void handleResume()}
        >
          {busyKey === "resume" ? <T>Resuming...</T> : <T>Resume</T>}
        </Button>
      ) : undefined,
    });
  } else if (activeThreadId !== null && threadSessionGrants.length > 0) {
    items.push({
      id: `computer-session-grants:${subscribeEnvironmentId}:${activeThreadId}`,
      variant: "default",
      group: "environment",
      icon: <MonitorIcon />,
      title: gt(
        "{count, plural, one {{count} desktop app approved for this session} other {{count} desktop apps approved for this session}}",
        { count: threadSessionGrants.length },
      ),
      description: threadSessionGrants.join(", "),
      actions: canRevokeSessionGrants ? (
        <Button
          size="xs"
          variant="outline"
          disabled={busyKey !== null}
          onClick={() => void handleRevokeThreadGrants(activeThreadId)}
        >
          <T>Revoke approvals</T>
        </Button>
      ) : undefined,
    });
  }

  const threadApprovals =
    activeThreadId !== null ? computerApprovalsForThread(brokerState, activeThreadId) : [];

  for (const approval of threadApprovals) {
    items.push({
      id: `computer-approval:${approval.approvalId}`,
      variant: "default",
      group: "attention",
      icon: <ShieldAlertIcon />,
      title: gt("Allow control of {app}?", { app: approval.appName }),
      description: approval.windowTitle
        ? gt("{summary} ({window})", {
            summary: approval.summary,
            window: approval.windowTitle,
          })
        : approval.summary,
      actions: canRespondApproval ? (
        <>
          <Button
            size="xs"
            variant="ghost"
            disabled={busyKey !== null}
            onClick={() => void handleRespondApproval(approval, "deny")}
          >
            <T>Deny</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busyKey !== null}
            onClick={() => void handleRespondApproval(approval, "allow_app_for_session")}
          >
            {gt("Allow {app} for session", { app: approval.appName })}
          </Button>
          <Button
            size="xs"
            variant="default"
            disabled={busyKey !== null}
            onClick={() => void handleRespondApproval(approval, "allow_once")}
          >
            <T>Allow once</T>
          </Button>
        </>
      ) : (
        <span className="text-xs text-muted-foreground">
          <T>Missing computer permission</T>
        </span>
      ),
    });
  }

  return items;
}
