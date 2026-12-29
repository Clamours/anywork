import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  computerApprovalsForThread,
  computerSessionGrantsForThread,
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
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { computerEnvironment } from "../../state/computer";
import { useAtomCommand } from "../../state/use-atom-command";

export interface ComputerControlCardProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly computerUseEnabled: boolean;
}

export function ComputerControlCard(props: ComputerControlCardProps) {
  const gt = useGT();
  const m = useMessages();

  const subscribeEnvironmentId = props.computerUseEnabled ? props.environmentId : null;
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

  if (!props.computerUseEnabled || subscribeEnvironmentId === null || brokerState === null) {
    return null;
  }

  const activeLease = brokerState.activeLease;
  const isPaused = activeLease === null && brokerState.paused;
  const threadApprovals =
    props.threadId !== null ? computerApprovalsForThread(brokerState, props.threadId) : [];
  const threadSessionGrants = computerSessionGrantsForThread(brokerState, props.threadId);

  if (
    activeLease === null &&
    !isPaused &&
    threadApprovals.length === 0 &&
    threadSessionGrants.length === 0
  ) {
    return null;
  }

  const reportFailure = (title: string, error: unknown) => {
    Alert.alert(title, errorDisplayMessage(error, m));
  };

  const handleEmergencyStop = async () => {
    if (busyKey !== null) return;
    setBusyKey("stop");
    const result = await emergencyStopCommand({
      environmentId: subscribeEnvironmentId,
      input: { reason: "Stopped from mobile" },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt("Could not stop Computer Use"), squashAtomCommandFailure(result));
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
      reportFailure(gt("Could not resume Computer Use"), squashAtomCommandFailure(result));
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
      reportFailure(gt("Could not revoke session approvals"), squashAtomCommandFailure(result));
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
      reportFailure(gt("Could not submit Computer Use approval"), squashAtomCommandFailure(result));
    }
  };

  return (
    <View className="shrink-0 gap-3 px-4 pb-3">
      {activeLease !== null ? (
        <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
          <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-warning-foreground">
            <T>Desktop control active</T>
          </Text>
          <Text className="font-t3-bold text-lg text-foreground">
            {props.threadId !== null && activeLease.threadId === props.threadId
              ? gt("Controlling {app}", { app: activeLease.appName ?? gt("the desktop") })
              : gt("Another thread is controlling {app}", {
                  app: activeLease.appName ?? gt("the desktop"),
                })}
          </Text>
          <Text className="font-sans text-sm leading-normal text-foreground-secondary">
            <T>
              Emergency stop immediately halts desktop automation and revokes session app approvals.
            </T>
          </Text>
          <View className="gap-2">
            {canEmergencyStop ? (
              <Button
                label={busyKey === "stop" ? gt("Stopping...") : gt("Emergency stop")}
                tone="danger"
                disabled={busyKey !== null}
                onPress={() => void handleEmergencyStop()}
                fullWidth
              />
            ) : null}
            {props.threadId !== null && threadSessionGrants.length > 0 && canRevokeSessionGrants ? (
              <Button
                label={gt("Revoke approvals")}
                tone="secondary"
                disabled={busyKey !== null}
                onPress={() => {
                  if (props.threadId !== null) {
                    void handleRevokeThreadGrants(props.threadId);
                  }
                }}
                fullWidth
              />
            ) : null}
          </View>
          {!canEmergencyStop ? (
            <Text className="font-sans text-xs text-foreground-muted">
              <T>This connection cannot control Computer Use.</T>
            </Text>
          ) : null}
        </View>
      ) : null}

      {isPaused ? (
        <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
          <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
            <T>Computer Use paused</T>
          </Text>
          <Text className="font-sans text-sm leading-normal text-foreground-secondary">
            {brokerState.pauseReason ?? gt("Desktop automation is paused until you resume it.")}
          </Text>
          {canResume ? (
            <Button
              label={busyKey === "resume" ? gt("Resuming...") : gt("Resume")}
              tone="secondary"
              disabled={busyKey !== null}
              onPress={() => void handleResume()}
              fullWidth
            />
          ) : (
            <Text className="font-sans text-xs text-foreground-muted">
              <T>This connection cannot resume Computer Use.</T>
            </Text>
          )}
        </View>
      ) : null}

      {activeLease === null &&
      !isPaused &&
      threadSessionGrants.length > 0 &&
      props.threadId !== null ? (
        <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
          <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
            <T>Session app approvals</T>
          </Text>
          <Text className="font-t3-bold text-base text-foreground">
            {gt(
              "{count, plural, one {{count} desktop app approved for this session} other {{count} desktop apps approved for this session}}",
              { count: threadSessionGrants.length },
            )}
          </Text>
          <Text className="font-sans text-xs leading-normal text-foreground-secondary">
            {threadSessionGrants.join(", ")}
          </Text>
          {canRevokeSessionGrants ? (
            <Button
              label={gt("Revoke approvals")}
              tone="secondary"
              disabled={busyKey !== null}
              onPress={() => {
                if (props.threadId !== null) {
                  void handleRevokeThreadGrants(props.threadId);
                }
              }}
              fullWidth
            />
          ) : null}
        </View>
      ) : null}

      {threadApprovals.map((approval) => (
        <View
          key={approval.approvalId}
          className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4"
        >
          <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
            <T>Computer Use approval</T>
          </Text>
          <Text className="font-t3-bold text-lg text-foreground">
            {gt("Allow control of {app}?", { app: approval.appName })}
          </Text>
          <Text className="font-sans text-sm leading-normal text-foreground-secondary">
            {approval.summary}
          </Text>
          {approval.windowTitle ? (
            <Text className="font-sans text-xs leading-normal text-foreground-muted">
              {approval.windowTitle}
            </Text>
          ) : null}
          <View className="gap-2">
            <Button
              label={gt("Allow once")}
              tone="primary"
              disabled={busyKey !== null || !canRespondApproval}
              onPress={() => void handleRespondApproval(approval, "allow_once")}
              fullWidth
            />
            <Button
              label={gt("Allow {app} for session", { app: approval.appName })}
              tone="secondary"
              disabled={busyKey !== null || !canRespondApproval}
              onPress={() => void handleRespondApproval(approval, "allow_app_for_session")}
              fullWidth
            />
            <Button
              label={gt("Deny")}
              tone="danger"
              disabled={busyKey !== null || !canRespondApproval}
              onPress={() => void handleRespondApproval(approval, "deny")}
              fullWidth
            />
          </View>
          {!canRespondApproval ? (
            <Text className="font-sans text-xs text-foreground-muted">
              <T>This connection cannot respond to Computer Use approvals.</T>
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
