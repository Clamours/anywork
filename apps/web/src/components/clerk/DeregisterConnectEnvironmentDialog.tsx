import { useAtomValue } from "@effect/atom-react";
import { findErrorTraceId, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useRef, useState } from "react";

import {
  deregisterManagedRelayEnvironmentCommand,
  refreshManagedRelayEnvironments,
} from "../../cloud/managedRelayState";
import { relayFailureReason } from "../../cloud/relayFailureReason";
import { m as resolveMessage } from "../../i18n/messages";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";

export interface DeregisterConnectEnvironmentTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function useDeregisterConnectEnvironment() {
  const gt = useGT();
  const session = useAtomValue(managedRelaySessionAtom);
  const accountId = session?.accountId ?? null;
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const [deregisteringEnvironmentId, setDeregisteringEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const mutationPendingRef = useRef(false);

  const deregister = async (environment: DeregisterConnectEnvironmentTarget): Promise<boolean> => {
    if (!accountId || mutationPendingRef.current) return false;

    mutationPendingRef.current = true;
    setDeregisteringEnvironmentId(environment.environmentId);
    const result = await deregisterEnvironment({
      accountId,
      environmentId: environment.environmentId,
    });
    mutationPendingRef.current = false;
    setDeregisteringEnvironmentId(null);

    if (result._tag === "Success") {
      refreshManagedRelayEnvironments();
      void refreshRelayEnvironments();
      toastManager.add({
        type: "success",
        title: gt("Server deregistered"),
        description: gt("AnyWork Connect access was revoked."),
      });
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;

    // The relay may have removed it before failing.
    refreshManagedRelayEnvironments();
    void refreshRelayEnvironments();
    const cause = squashAtomCommandFailure(result);
    const message =
      thrownErrorMessage(cause, resolveMessage) ?? gt("Could not deregister the server.");
    const traceId = findErrorTraceId(cause);
    console.error("[t3-connect] Could not deregister environment", {
      environmentId: environment.environmentId,
      message,
      traceId,
      cause,
    });
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt("Could not deregister server"),
        description: relayFailureReason(cause) ?? message,
        ...(traceId
          ? {
              actionProps: {
                children: gt("Copy trace ID"),
                onClick: () => void navigator.clipboard?.writeText(traceId),
              },
              actionVariant: "outline",
            }
          : {}),
        data: { hideCopyButton: true },
      }),
    );
    return false;
  };

  return {
    canDeregister: accountId !== null,
    deregisteringEnvironmentId,
    isDeregistering: deregisteringEnvironmentId !== null,
    deregister,
  };
}

export function DeregisterConnectEnvironmentDialog({
  environment,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly environment: DeregisterConnectEnvironmentTarget | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const [shownLabel, setShownLabel] = useState("");
  if (environment !== null && environment.label !== shownLabel) {
    setShownLabel(environment.label);
  }

  return (
    <AlertDialog
      open={environment !== null}
      onOpenChange={(open) => {
        if (busy) return;
        if (!open) onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Deregister server</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              “<Var>{shownLabel}</Var>” will be removed from this account.
            </T>
          </AlertDialogDescription>
          <AlertDialogDescription>
            <T>
              AnyWork Connect access will be revoked and any managed tunnel will be removed. Local
              connections on your devices are not changed.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? gt("Deregistering…") : gt("Deregister")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
