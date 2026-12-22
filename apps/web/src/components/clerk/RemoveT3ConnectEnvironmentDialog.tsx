import { Discovery } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useCloudAuth } from "../../cloud/betterAuthClient";
import { useRelayEnvironmentDiscovery } from "../../state/environments";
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

export function RemoveT3ConnectEnvironmentDialog({
  environmentLabel,
  environmentId,
  busy = false,
  onCancel,
  onConfirm,
  onConfirmAndDeregister,
}: {
  readonly environmentLabel: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly busy?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onConfirmAndDeregister?: () => void;
}) {
  const { isSignedIn } = useCloudAuth();
  const gt = useGT();
  const discovery = useRelayEnvironmentDiscovery();
  const registration = environmentId
    ? Discovery.relayEnvironmentRegistration(discovery, environmentId)
    : "unknown";
  const [shown, setShown] = useState({ label: environmentLabel, registration });
  if (
    environmentLabel !== null &&
    (environmentLabel !== shown.label || registration !== shown.registration)
  ) {
    setShown({ label: environmentLabel, registration });
  }
  const canAlsoDeregister =
    shown.registration === "registered" &&
    Boolean(isSignedIn) &&
    onConfirmAndDeregister !== undefined;

  return (
    <AlertDialog
      open={environmentLabel !== null}
      onOpenChange={(open) => {
        if (busy) return;
        if (!open) onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Remove <Var>{shown.label}</Var> from this device?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>This forgets its pairing, credentials, and cached threads here.</T>
          </AlertDialogDescription>
          <AlertDialogDescription>
            {canAlsoDeregister ? (
              <T>
                It is still registered on your AnyWork Connect account. You can remove it only from
                this device, or also deregister it to revoke remote access on all devices.
              </T>
            ) : shown.registration === "registered" ? (
              <T>It stays registered on your AnyWork Connect account until you deregister it.</T>
            ) : shown.registration === "unregistered" ? (
              gt("It's no longer on your AnyWork Connect account.")
            ) : (
              <T>This doesn't change your AnyWork Connect account.</T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {canAlsoDeregister ? (
            <>
              <Button variant="outline" disabled={busy} onClick={onConfirm}>
                <T>Remove from this device</T>
              </Button>
              <Button variant="destructive" disabled={busy} onClick={onConfirmAndDeregister}>
                {busy ? gt("Deregistering…") : gt("Remove and deregister")}
              </Button>
            </>
          ) : (
            <Button variant="destructive" disabled={busy} onClick={onConfirm}>
              <T>Remove from this device</T>
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
