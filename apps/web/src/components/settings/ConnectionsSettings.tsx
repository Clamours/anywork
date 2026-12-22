import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { useSearch } from "@tanstack/react-router";
import { ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  allowsPreviewTunnel,
  isManagedSettingPath,
  type AuthClientSession,
  type AuthPairingLink,
  type AuthPairingCredentialResult,
  type AdvertisedEndpoint,
  type DesktopWslState,
  EnvironmentId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";

import { useCloudAuth } from "~/cloud/betterAuthClient";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { environmentCatalog } from "~/connection/catalog";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { requestConfirmDialog } from "~/confirmDialog";
import { type ServerClientSessionRecord } from "~/environments/primary";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { m as resolveMessage } from "~/i18n/messages";
import { authEnvironment } from "~/state/auth";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
} from "~/state/desktopNetworkAccess";
import { desktopWslAccessStateAtom, refreshDesktopWslState } from "~/state/desktopWslState";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import { environmentIdsKey } from "~/state/environmentAtomList";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironment,
  useRelayEnvironmentDiscovery,
} from "~/state/environments";
import { usePeerLinkHosts } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { environmentUpdateStatesAtom, serverEnvironment } from "~/state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  resolveServerConfigVersionMismatch,
  resolveServerSelfUpdateCapability,
  supportsDesktopAppUpdate,
} from "~/versionSkew";
import {
  DeregisterConnectEnvironmentDialog,
  type DeregisterConnectEnvironmentTarget,
  useDeregisterConnectEnvironment,
} from "../clerk/DeregisterConnectEnvironmentDialog";
import { RemoveT3ConnectEnvironmentDialog } from "../clerk/RemoveT3ConnectEnvironmentDialog";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ManagedByOrganization } from "../ManagedPolicy";
import {
  ServerUpdateAction,
  ServerUpdateProgress,
  ServerUpdatesAction,
  type ServerUpdateTarget,
} from "../ServerUpdateAction";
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
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AddEnvironmentDialog } from "./AddEnvironmentDialog";
import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";
import { ConnectDeviceApprovalSettings } from "./ConnectDeviceApprovalSettings";
import {
  applyWslEnableSelection,
  connectDeviceName,
  isTailscaleHttpsEndpoint,
  isWslSettingsRowVisible,
  resolveAccessEnvironmentId,
  resolveLocalVersionStatusLabel,
  resolveTailscaleServeBaseUrl,
  sortDesktopClientSessions,
  sortDesktopPairingLinks,
  summarizeAuthorizedClients,
  toDesktopClientSessionRecord,
  toDesktopPairingLinkRecord,
} from "./ConnectionsSettings.logic";
import { EnvironmentIconMenu } from "./EnvironmentIconPicker";
import { EnvironmentRow } from "./EnvironmentRow";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { ITEM_ROW_CLASSNAME } from "./itemRows";
import { LinkedEnvironmentsSettings } from "./LinkedEnvironmentsSettings";
import {
  type ConnectDeviceRevokeRequest,
  RevokeConnectDeviceDialog,
} from "./RevokeConnectDeviceDialog";
import {
  CloudLinkRow,
  CloudRemoteEnvironmentRows,
  SavedBackendListRow,
} from "./SavedEnvironmentRows";
import { SessionPermissions } from "./SessionPermissions";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

// Sessions AnyWork Connect minted for a device signed in to the linked account.
const CLOUD_CONNECT_SESSION_SUBJECT = "cloud-connect";
const DEFAULT_TAILSCALE_SERVE_PORT = 443;
const EMPTY_ADVERTISED_ENDPOINTS: ReadonlyArray<AdvertisedEndpoint> = [];

// Colons are invalid in distro names, keeping picker sentinels collision-free.
const BACKEND_VALUE_DEFAULT_WSL = "backend:default-wsl";
const BACKEND_VALUE_WSL_OFF = "backend:wsl-off";

// Subscribes on its own so desktop download progress does not re-render the page.
function LocalVersionStatusLabel() {
  const m = useMessages();
  const updateState = useDesktopUpdateState();
  return (
    <span className="text-xs text-muted-foreground">
      {resolveLocalVersionStatusLabel(updateState, m)}
    </span>
  );
}

function CloudEnvironmentsRefreshButton({ disabled }: { readonly disabled: boolean }) {
  const { isSignedIn } = useCloudAuth();
  const relayDiscovery = useRelayEnvironmentDiscovery();
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  if (!isSignedIn) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={disabled || relayDiscovery.refreshing}
      onClick={() => void refreshRelayEnvironments()}
    >
      <RefreshIcon aria-hidden="true" size="xs" refreshing={relayDiscovery.refreshing} />
      <T>Refresh</T>
    </Button>
  );
}

function PrimaryEnvironmentRow({
  environment,
  selected,
  onSelect,
  isCloudRegistered,
  onDeregister,
}: {
  readonly environment: EnvironmentPresentation;
  readonly selected: boolean;
  readonly onSelect?: () => void;
  readonly isCloudRegistered: boolean;
  readonly onDeregister?: (target: DeregisterConnectEnvironmentTarget) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = environment.environmentId;
  const serverConfig = environment.serverConfig;
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const versionMismatch = resolveServerConfigVersionMismatch(serverConfig, m);
  const serverUpdateState = useAtomValue(serverEnvironment.updateStateAtom(environmentId));
  const subtitleParts = [
    serverConfig?.environment.serverVersion ?? null,
    environment.displayUrl ?? null,
  ].filter((value): value is string => value !== null);

  return (
    <EnvironmentRow
      kind={serverConfig ? resolveEnvironmentMachineKind(serverConfig) : "desktop"}
      label={environment.label}
      badge={
        <span className="text-3xs text-muted-foreground/80 shrink-0 rounded-md border border-border/50 bg-muted/50 px-1 py-0.5">
          <T>This machine</T>
        </span>
      }
      subtitle={subtitleParts.join(" · ") || gt("Loading…")}
      below={
        serverUpdateState.status !== "idle" ? (
          <div className="mt-1 max-w-md">
            <ServerUpdateProgress state={serverUpdateState} />
          </div>
        ) : null
      }
      selected={selected}
      {...(onSelect ? { onSelect } : {})}
    >
      {canMaintain ? (
        versionMismatch && serverUpdateState.status !== "running" ? (
          <ServerUpdateAction
            size="xs"
            environmentId={environmentId}
            serverLabel={gt("{environment} server", { environment: environment.label })}
            selfUpdate={resolveServerSelfUpdateCapability(serverConfig)}
            installation={serverConfig?.environment.capabilities.serverInstallation}
            desktopAppUpdate={supportsDesktopAppUpdate(serverConfig)}
            targetVersion={versionMismatch.clientVersion}
            label={
              serverUpdateState.status === "failed"
                ? gt("Retry update")
                : gt("Update to {version}", { version: versionMismatch.clientVersion })
            }
          />
        ) : serverUpdateState.status === "idle" && serverConfig ? (
          <LocalVersionStatusLabel />
        ) : null
      ) : null}
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt("More actions for {label}", { label: environment.label })}
            />
          }
        >
          <EllipsisIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          <EnvironmentIconMenu environmentId={environmentId} serverConfig={serverConfig} />
          {isCloudRegistered && onDeregister ? (
            <>
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                onClick={() => onDeregister({ environmentId, label: environment.label })}
              >
                <T>Deregister from AnyWork Connect…</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </EnvironmentRow>
  );
}

function DesktopLocalEnvironmentRow({
  environment,
  selected,
  onSelect,
  isCloudRegistered,
  onDeregister,
}: {
  readonly environment: EnvironmentPresentation;
  readonly selected: boolean;
  readonly onSelect?: () => void;
  readonly isCloudRegistered: boolean;
  readonly onDeregister?: (target: DeregisterConnectEnvironmentTarget) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = environment.environmentId;
  const serverConfig = environment.serverConfig;
  const statusText = [
    serverConfig?.environment.serverVersion ?? null,
    connectionStatusText(environment.connection, m),
  ]
    .filter((value): value is string => value !== null)
    .join(" · ");

  return (
    <EnvironmentRow
      kind={resolveEnvironmentMachineKind(serverConfig)}
      label={environment.label}
      badge={
        <span className="text-3xs text-muted-foreground/80 shrink-0 rounded-md border border-border/50 bg-muted/50 px-1 py-0.5">
          WSL
        </span>
      }
      subtitle={statusText}
      selected={selected}
      {...(onSelect ? { onSelect } : {})}
    >
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt("More actions for {label}", { label: environment.label })}
            />
          }
        >
          <EllipsisIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          <EnvironmentIconMenu environmentId={environmentId} serverConfig={serverConfig} />
          {isCloudRegistered && onDeregister ? (
            <>
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                onClick={() => onDeregister({ environmentId, label: environment.label })}
              >
                <T>Deregister from AnyWork Connect…</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </EnvironmentRow>
  );
}

function EnvironmentAccessPanel({
  environment,
  isPrimaryAccess,
  showEnvironmentName,
  hasWslRegistrationToLose,
  onSetEnabled,
}: {
  readonly environment: EnvironmentPresentation;
  readonly isPrimaryAccess: boolean;
  readonly showEnvironmentName: boolean;
  readonly hasWslRegistrationToLose: boolean;
  readonly onSetEnabled: (environmentId: EnvironmentId, enabled: boolean) => void;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const desktopBridge = window.desktopBridge;
  const environmentId = environment.environmentId;
  const accessServerConfig = environment.serverConfig ?? null;
  const isConnected = environment.connection.phase === "connected";
  const retryNow = useAtomCommand(environmentCatalog.retryNow);

  const accessSessionState = useEnvironmentSessionState(environmentId);
  const currentSessionScopes = accessSessionState.data?.authenticated
    ? (accessSessionState.data.permissions ?? accessSessionState.data.scopes ?? null)
    : null;

  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const canManageRelay = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const canManageLocalBackend = isPrimaryAccess && canMaintain;

  const [desktopServerExposureMutationError, setDesktopServerExposureMutationError] = useState<
    string | null
  >(null);
  const [desktopAccessManagementMutationError, setDesktopAccessManagementMutationError] = useState<
    string | null
  >(null);
  const [createdPairingCredentials, setCreatedPairingCredentials] = useState<
    ReadonlyMap<string, string>
  >(() => new Map());
  const [newestPairingLinkId, setNewestPairingLinkId] = useState<string | null>(null);
  const handlePairingLinkCreated = (created: AuthPairingCredentialResult) => {
    setCreatedPairingCredentials((current) => new Map(current).set(created.id, created.credential));
    setNewestPairingLinkId(created.id);
  };
  const [revokingDesktopPairingLinkId, setRevokingDesktopPairingLinkId] = useState<string | null>(
    null,
  );
  const [revokingDesktopClientSessionId, setRevokingDesktopClientSessionId] = useState<
    string | null
  >(null);
  const [isRevokingOtherDesktopClients, setIsRevokingOtherDesktopClients] = useState(false);
  const [isUpdatingTailscaleServe, setIsUpdatingTailscaleServe] = useState(false);
  const [isUpdatingWslBackend, setIsUpdatingWslBackend] = useState(false);
  const [desktopWslMutationError, setDesktopWslMutationError] = useState<string | null>(null);
  type PendingWslChange =
    | { readonly kind: "disable"; readonly wasWslOnly: boolean }
    | { readonly kind: "distro"; readonly nextDistro: string | null }
    | { readonly kind: "enable"; readonly nextDistro: string | null }
    | { readonly kind: "wsl-only"; readonly nextValue: boolean };
  const [pendingWslChange, setPendingWslChange] = useState<PendingWslChange | null>(null);
  const isWslConfirmDialogOpen = pendingWslChange !== null;
  const [pendingTailscaleServeEndpoint, setPendingTailscaleServeEndpoint] =
    useState<AdvertisedEndpoint | null>(null);
  const [disableTailscaleServeDialogOpen, setDisableTailscaleServeDialogOpen] = useState(false);
  const [tailscaleServePortInput, setTailscaleServePortInput] = useState(
    String(DEFAULT_TAILSCALE_SERVE_PORT),
  );

  // Turning remote access off stays possible; only the way in is managed.
  const remoteClientsDenial = managedCapabilityDenial(
    isPrimaryAccess ? accessServerConfig?.managedPolicy : undefined,
    "remoteClients",
    m,
  );
  const authAccessChanges = useEnvironmentQuery(
    canReadAccess
      ? authEnvironment.accessChanges({
          environmentId,
          input: null,
        })
      : null,
    m,
  );
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const revokeOtherClients = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
  });
  const desktopNetworkAccess = useEnvironmentQuery(
    canManageLocalBackend && desktopBridge ? desktopNetworkAccessStateAtom : null,
    m,
  );
  const desktopWsl = useEnvironmentQuery(
    canManageLocalBackend && desktopBridge ? desktopWslAccessStateAtom : null,
    m,
  );
  const desktopWslState = desktopWsl.data;
  const desktopWslError = desktopWslMutationError ?? desktopWsl.error;
  const isLoadingWslState = desktopWsl.isPending && desktopWsl.data === null;
  const desktopServerExposureState = desktopNetworkAccess.data?.serverExposureState ?? null;
  const desktopAdvertisedEndpoints =
    desktopNetworkAccess.data?.advertisedEndpoints ?? EMPTY_ADVERTISED_ENDPOINTS;
  const desktopServerExposureError =
    desktopServerExposureMutationError ?? desktopNetworkAccess.error;
  const desktopAccessManagementError =
    desktopAccessManagementMutationError ?? authAccessChanges.error;
  const isLoadingDesktopAccessManagement =
    authAccessChanges.isPending && authAccessChanges.data === null;
  const desktopPairingLinks = (() => {
    const event = authAccessChanges.data;
    if (event?.type !== "snapshot") return [];
    return sortDesktopPairingLinks(
      event.payload.pairingLinks.map((pairingLink: AuthPairingLink) =>
        toDesktopPairingLinkRecord(pairingLink),
      ),
    );
  })();
  const desktopClientSessions = (() => {
    const event = authAccessChanges.data;
    if (event?.type !== "snapshot") return [];
    return sortDesktopClientSessions(
      event.payload.clientSessions.map((clientSession: AuthClientSession) =>
        toDesktopClientSessionRecord(clientSession),
      ),
    );
  })();
  const trimmedTailscaleServePortInput = tailscaleServePortInput.trim();
  const parsedTailscaleServePort = Number(trimmedTailscaleServePortInput);
  const isTailscaleServePortValid =
    /^\d+$/u.test(trimmedTailscaleServePortInput) &&
    Number.isInteger(parsedTailscaleServePort) &&
    parsedTailscaleServePort >= 1 &&
    parsedTailscaleServePort <= 65_535;

  const pendingTailscaleServeBaseUrl = resolveTailscaleServeBaseUrl(
    pendingTailscaleServeEndpoint,
    parsedTailscaleServePort,
    isTailscaleServePortValid,
  );

  const handleConfirmTailscaleServeSetup = async () => {
    if (!desktopBridge || !readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope))
      return;
    if (!isTailscaleServePortValid) return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(async () => {
      await desktopBridge.setTailscaleServeEnabled({
        enabled: true,
        port: parsedTailscaleServePort,
      });
      refreshDesktopNetworkAccessState();
      setPendingTailscaleServeEndpoint(null);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to configure Tailscale HTTPS.");
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not set up Tailscale HTTPS"),
          description: message,
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleStartTailscaleServeSetup = (endpoint: AdvertisedEndpoint) => {
    setTailscaleServePortInput(
      String(desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT),
    );
    setPendingTailscaleServeEndpoint(endpoint);
  };

  const handleConfirmTailscaleServeDisable = async () => {
    if (!desktopBridge || !readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope))
      return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(async () => {
      await desktopBridge.setTailscaleServeEnabled({
        enabled: false,
        port: desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT,
      });
      refreshDesktopNetworkAccessState();
      setDisableTailscaleServeDialogOpen(false);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to disable Tailscale HTTPS.");
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not disable Tailscale HTTPS"),
          description: message,
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleStartTailscaleServeDisable = (_endpoint: AdvertisedEndpoint) => {
    setDisableTailscaleServeDialogOpen(true);
  };

  const handleRevokeDesktopPairingLink = async (id: string) => {
    if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
    setRevokingDesktopPairingLinkId(id);
    setDesktopAccessManagementMutationError(null);
    const result = await revokePairingLink({ environmentId, input: { id } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to revoke pairing link.");
      setDesktopAccessManagementMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not revoke pairing link"),
          description: message,
        }),
      );
    }
    setRevokingDesktopPairingLinkId(null);
  };

  const handleRevokeDesktopClientSession = async (
    sessionId: ServerClientSessionRecord["sessionId"],
  ) => {
    if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
    setRevokingDesktopClientSessionId(sessionId);
    setDesktopAccessManagementMutationError(null);
    const result = await revokeClient({ environmentId, input: { sessionId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to revoke client access.");
      setDesktopAccessManagementMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not revoke client access"),
          description: message,
        }),
      );
    }
    setRevokingDesktopClientSessionId(null);
  };

  const handleRevokeOtherDesktopClients = async () => {
    if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
    setIsRevokingOtherDesktopClients(true);
    setDesktopAccessManagementMutationError(null);
    const result = await revokeOtherClients({ environmentId, input: null });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title:
          result.value === 1
            ? gt("Revoked 1 other client")
            : gt("{count, plural, other {Revoked {count} clients}}", { count: result.value }),
        description: gt("Other paired clients will need a new pairing link before reconnecting."),
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to revoke other clients.");
      setDesktopAccessManagementMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not revoke other clients"),
          description: message,
        }),
      );
    }
    setIsRevokingOtherDesktopClients(false);
  };

  // AnyWork Connect devices waiting for approval have their own list.
  const visibleDesktopPairingLinks = desktopPairingLinks.filter(
    (pairingLink) => pairingLink.connectDeviceRequest === undefined,
  );
  const connectDeviceRequests = desktopPairingLinks.filter(
    (pairingLink) => pairingLink.connectDeviceRequest !== undefined,
  );
  // Older servers omit the list; they cannot hold devices for approval.
  const connectDevices =
    authAccessChanges.data?.type === "snapshot"
      ? (authAccessChanges.data.payload.connectDevices ?? null)
      : null;
  const updateAccessSettings = useUpdateEnvironmentSettings(environmentId);
  const [pendingConnectRevoke, setPendingConnectRevoke] =
    useState<ConnectDeviceRevokeRequest | null>(null);
  // With approval off a revoked AnyWork Connect device signs straight back in, so offer to turn it
  // on. Older servers have no such setting, and revoking there goes ahead as before.
  const connectApprovalOff = accessServerConfig?.settings.requireConnectDeviceApproval === false;
  const requestConnectRevoke = (title: string, revoke: () => Promise<void>) => {
    if (connectApprovalOff && canWriteAccess) setPendingConnectRevoke({ title, revoke });
    else void revoke();
  };
  const requireConnectApproval = () =>
    new Promise<boolean>((resolve) =>
      updateAccessSettings(
        { requireConnectDeviceApproval: true },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
  const requestRevokeClientSession = (sessionId: ServerClientSessionRecord["sessionId"]) => {
    const session = desktopClientSessions.find((candidate) => candidate.sessionId === sessionId);
    if (session?.subject === CLOUD_CONNECT_SESSION_SUBJECT) {
      requestConnectRevoke(gt("Revoke {name}?", { name: connectDeviceName(session, m) }), () =>
        handleRevokeDesktopClientSession(sessionId),
      );
    } else {
      void handleRevokeDesktopClientSession(sessionId);
    }
  };
  const requestRevokeOtherClients = () => {
    const revokesConnectDevices =
      (connectDevices?.length ?? 0) > 0 ||
      desktopClientSessions.some(
        (session) => !session.current && session.subject === CLOUD_CONNECT_SESSION_SUBJECT,
      );
    if (revokesConnectDevices) {
      requestConnectRevoke(gt("Revoke all other clients?"), handleRevokeOtherDesktopClients);
    } else {
      void handleRevokeOtherDesktopClients();
    }
  };
  const tailscaleHttpsEndpoint = desktopAdvertisedEndpoints.find(isTailscaleHttpsEndpoint) ?? null;
  const visibleDesktopAdvertisedEndpoints = desktopAdvertisedEndpoints.filter(
    (endpoint) => endpoint.reachability !== "loopback",
  );

  const applyWslSettingChange = async (apply: () => Promise<DesktopWslState>) => {
    if (!desktopBridge || !readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope))
      return;
    setIsUpdatingWslBackend(true);
    setDesktopWslMutationError(null);
    const settled = await settlePromise(async () => {
      await apply();
      refreshDesktopWslState();
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to update WSL backend.");
      setDesktopWslMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not change WSL backend"),
          description: message,
        }),
      );
      refreshDesktopWslState();
    }
    setIsUpdatingWslBackend(false);
  };

  const loadWslState = () => {
    setDesktopWslMutationError(null);
    refreshDesktopWslState();
  };

  const handleSelectWslMode = (value: string) => {
    if (!desktopBridge || !desktopWslState) return;
    const defaultDistroName =
      desktopWslState.distros.find((distro) => distro.isDefault)?.name ?? null;
    if (value === BACKEND_VALUE_WSL_OFF) {
      // Unavailable WSL can remain wslOnly while disabled; switching to Windows must clear both.
      if (!desktopWslState.enabled && !desktopWslState.wslOnly) return;
      const wasWslOnly = desktopWslState.wslOnly;
      if (hasWslRegistrationToLose || wasWslOnly) {
        setPendingWslChange({ kind: "disable", wasWslOnly });
        return;
      }
      void applyWslSettingChange(() => desktopBridge.setWslBackendEnabled(false));
      return;
    }
    const nextDistro = value === BACKEND_VALUE_DEFAULT_WSL ? null : value;
    const resolvedNext = nextDistro ?? defaultDistroName;
    if (!desktopWslState.enabled) {
      setPendingWslChange({ kind: "enable", nextDistro });
      return;
    }
    const resolvedCurrent = desktopWslState.distro ?? defaultDistroName;
    if (resolvedCurrent === resolvedNext) return;
    if (hasWslRegistrationToLose || desktopWslState.wslOnly) {
      setPendingWslChange({ kind: "distro", nextDistro });
      return;
    }
    void applyWslSettingChange(() => desktopBridge.setWslDistro(nextDistro));
  };

  const handleConfirmEnableWsl = (mode: "both" | "wsl-only") => {
    if (!desktopBridge || !pendingWslChange || pendingWslChange.kind !== "enable") return;
    const nextDistro = pendingWslChange.nextDistro;
    setPendingWslChange(null);
    const persistedDistro = desktopWslState?.distro ?? null;
    void applyWslSettingChange(() =>
      applyWslEnableSelection({
        bridge: desktopBridge,
        mode,
        nextDistro,
        persistedDistro,
      }),
    );
  };

  const handleToggleWslOnly = (enabled: boolean) => {
    if (!desktopBridge || !desktopWslState || desktopWslState.wslOnly === enabled) return;
    setPendingWslChange({ kind: "wsl-only", nextValue: enabled });
  };

  const handleConfirmWslChange = () => {
    if (!desktopBridge || !pendingWslChange) return;
    const change = pendingWslChange;
    if (change.kind === "enable") return;
    setPendingWslChange(null);
    if (change.kind === "disable") {
      void applyWslSettingChange(async () => {
        const next = await desktopBridge.setWslBackendEnabled(false);
        if (change.wasWslOnly) {
          return await desktopBridge.setWslOnly(false);
        }
        return next;
      });
      return;
    }
    if (change.kind === "distro") {
      void applyWslSettingChange(() => desktopBridge.setWslDistro(change.nextDistro));
      return;
    }
    void applyWslSettingChange(() => desktopBridge.setWslOnly(change.nextValue));
  };

  const renderWslRow = () => {
    if (!desktopWslState) {
      if (
        isWslSettingsRowVisible({ state: null, error: desktopWslError }) &&
        canManageLocalBackend
      ) {
        return (
          <SettingsRow
            {...searchableSetting("wsl-backend")}
            description={gt("Couldn't load the WSL backend state.")}
            status={<span className="block text-destructive">{desktopWslError}</span>}
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={loadWslState}
                disabled={isLoadingWslState}
              >
                {isLoadingWslState ? gt("Retrying…") : gt("Retry")}
              </Button>
            }
          />
        );
      }
      return null;
    }
    if (!isWslSettingsRowVisible({ state: desktopWslState, error: desktopWslError })) {
      return null;
    }
    if (!desktopWslState.available) {
      return (
        <SettingsRow
          {...searchableSetting("wsl-backend")}
          description={gt(
            "WSL is unavailable, so Windows is running instead. Turn WSL off to clear this preference.",
          )}
          status={
            desktopWslError ? (
              <span className="block text-destructive">{desktopWslError}</span>
            ) : null
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={isUpdatingWslBackend}
              onClick={() => handleSelectWslMode(BACKEND_VALUE_WSL_OFF)}
            >
              <T>Switch to Windows</T>
            </Button>
          }
        />
      );
    }
    const defaultDistroName =
      desktopWslState.distros.find((distro) => distro.isDefault)?.name ?? null;
    const selectValue = !desktopWslState.enabled
      ? BACKEND_VALUE_WSL_OFF
      : (desktopWslState.distro ?? defaultDistroName ?? BACKEND_VALUE_DEFAULT_WSL);
    const selectLabel =
      selectValue === BACKEND_VALUE_WSL_OFF
        ? gt("Off", { $context: "WSL backend is off" })
        : selectValue === BACKEND_VALUE_DEFAULT_WSL
          ? gt("Default distro")
          : selectValue;
    return (
      <>
        <SettingsRow
          {...searchableSetting("wsl-backend")}
          description={gt(
            "Run the selected WSL distro alongside Windows. Projects remain on their current filesystem.",
          )}
          status={
            desktopWslError ? (
              <span className="block text-destructive">{desktopWslError}</span>
            ) : desktopWslState.preflightError ? (
              <span className="block text-destructive">
                <T>
                  WSL backend couldn't start: <Var>{desktopWslState.preflightError}</Var>
                </T>
              </span>
            ) : null
          }
          control={
            <Select
              value={selectValue}
              onValueChange={(value) => {
                if (typeof value !== "string") return;
                handleSelectWslMode(value);
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-56"
                aria-label={gt("WSL backend")}
                disabled={isUpdatingWslBackend}
              >
                <SelectValue>{selectLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={BACKEND_VALUE_WSL_OFF}>
                  {gt("Off", { $context: "WSL backend is off" })}
                </SelectItem>
                {desktopWslState.distros.length === 0 ? (
                  <SelectItem hideIndicator value={BACKEND_VALUE_DEFAULT_WSL}>
                    <T>Default distro</T>
                  </SelectItem>
                ) : (
                  desktopWslState.distros.map((distro) => (
                    <SelectItem hideIndicator key={distro.name} value={distro.name}>
                      {distro.name}
                      {distro.isDefault ? ` ${gt("(default)")}` : ""}
                    </SelectItem>
                  ))
                )}
              </SelectPopup>
            </Select>
          }
        />
        {desktopWslState.enabled ? (
          <SettingsRow
            title={gt("WSL only")}
            description={gt("Run only the WSL backend. AnyWork restarts when this changes.")}
            className="bg-muted/20 pl-7 sm:pl-8"
            control={
              <Switch
                checked={desktopWslState.wslOnly}
                disabled={isUpdatingWslBackend}
                onCheckedChange={(checked) => handleToggleWslOnly(checked)}
                aria-label={gt("Run WSL only")}
              />
            }
          />
        ) : null}
      </>
    );
  };

  const renderTailscaleRow = () => (
    <SettingsRow
      title={searchableSetting("tailscale-https").title}
      description={
        tailscaleHttpsEndpoint
          ? tailscaleHttpsEndpoint.status === "available"
            ? tailscaleHttpsEndpoint.httpBaseUrl
            : gt("Use Tailscale Serve to expose this backend through a MagicDNS HTTPS URL.")
          : gt("Start Tailscale to set up HTTPS access through MagicDNS.")
      }
      status={
        desktopServerExposureError ? (
          <span className="block text-destructive">{desktopServerExposureError}</span>
        ) : null
      }
      control={
        tailscaleHttpsEndpoint ? (
          <Switch
            checked={tailscaleHttpsEndpoint.status === "available"}
            disabled={isUpdatingTailscaleServe}
            onCheckedChange={(checked) => {
              if (checked) {
                handleStartTailscaleServeSetup(tailscaleHttpsEndpoint);
                return;
              }
              handleStartTailscaleServeDisable(tailscaleHttpsEndpoint);
            }}
            aria-label={gt("Enable Tailscale HTTPS")}
          />
        ) : null
      }
      managed={tailscaleHttpsEndpoint?.status === "available" ? undefined : remoteClientsDenial}
    />
  );

  const newestPairingLink = visibleDesktopPairingLinks.find(
    (pairingLink) => pairingLink.id === newestPairingLinkId,
  );
  const renderPairingClientsList = (
    pairingLinks: typeof visibleDesktopPairingLinks,
    clientSessions: typeof desktopClientSessions,
  ) => (
    <PairingClientsList
      servedByEnvironment={isPrimaryAccess}
      endpoints={visibleDesktopAdvertisedEndpoints}
      isLoading={isLoadingDesktopAccessManagement}
      pairingLinks={pairingLinks}
      createdPairingCredentials={createdPairingCredentials}
      sharedPairingLinkId={newestPairingLinkId}
      clientSessions={clientSessions}
      revokingPairingLinkId={revokingDesktopPairingLinkId}
      revokingClientSessionId={revokingDesktopClientSessionId}
      onRevokePairingLink={handleRevokeDesktopPairingLink}
      onRevokeClientSession={requestRevokeClientSession}
      canRevoke={canWriteAccess}
    />
  );

  const sectionTitle = showEnvironmentName
    ? gt("Remote access · {environment}", { environment: environment.label })
    : gt("Remote access");
  const machineIcon = (
    <EnvironmentMachineIcon
      aria-hidden
      kind={accessServerConfig ? resolveEnvironmentMachineKind(accessServerConfig) : "desktop"}
      className="size-4"
    />
  );

  if (!isConnected && accessServerConfig === null) {
    return (
      <SettingsSection
        {...searchableSetting("connections-environment")}
        title={sectionTitle}
        icon={showEnvironmentName ? machineIcon : undefined}
      >
        <SettingsRow
          title={
            !environment.entry.enabled
              ? gt("{environment} is switched off", { environment: environment.label })
              : gt("{environment} is not connected", { environment: environment.label })
          }
          description={gt(
            "Connect to this environment to manage remote access, advanced settings, and authorized clients.",
          )}
          control={
            !environment.entry.enabled ? (
              <Button size="sm" variant="outline" onClick={() => onSetEnabled(environmentId, true)}>
                <T>Switch on</T>
              </Button>
            ) : environment.entry.target._tag !== "PrimaryConnectionTarget" ? (
              <Button size="sm" variant="outline" onClick={() => void retryNow(environmentId)}>
                <T>Retry</T>
              </Button>
            ) : undefined
          }
        />
      </SettingsSection>
    );
  }

  const accessPolicy = accessServerConfig?.managedPolicy;
  const previewTunnelDenial =
    managedCapabilityDenial(accessPolicy, "previewTunnel", m) ??
    (accessPolicy !== undefined && isManagedSettingPath(accessPolicy, "enablePreviewTunnel")
      ? gt("Managed by {organization}.", { organization: accessPolicy.organization })
      : undefined);
  const localAccessSummaryParts: Array<string> = [];
  if (canManageLocalBackend && desktopBridge && tailscaleHttpsEndpoint?.status === "available") {
    localAccessSummaryParts.push("Tailscale HTTPS");
  }
  if (canManageLocalBackend && desktopBridge && desktopWslState?.enabled) {
    localAccessSummaryParts.push("WSL");
  }
  if (
    accessServerConfig?.environment.capabilities.previewTunnelSetting &&
    allowsPreviewTunnel(accessServerConfig)
  ) {
    localAccessSummaryParts.push(gt("Preview tunnel on"));
  }
  const localAccessSummary =
    localAccessSummaryParts.length > 0
      ? localAccessSummaryParts.join(" · ")
      : gt("This machine only");
  const cloudConfigured = hasCloudPublicConfig();
  const hasRemoteAccessSection =
    Boolean(accessPolicy) || (cloudConfigured && (canReadRelay || canManageRelay));

  return (
    <>
      {hasRemoteAccessSection ? (
        <SettingsSection
          {...searchableSetting("connections-environment")}
          title={sectionTitle}
          icon={showEnvironmentName ? machineIcon : undefined}
        >
          {accessPolicy ? (
            <div className="px-3 py-2 sm:px-4">
              <ManagedByOrganization policy={accessPolicy} />
            </div>
          ) : null}
          {canReadRelay || canManageRelay ? (
            <CloudLinkRow
              environmentId={environmentId}
              canReadRelay={canReadRelay}
              canManageRelay={canManageRelay}
              connectDeviceApproval={
                accessServerConfig?.settings.requireConnectDeviceApproval === undefined
                  ? null
                  : {
                      required: accessServerConfig.settings.requireConnectDeviceApproval,
                      canManage: canWriteAccess,
                    }
              }
            />
          ) : null}
        </SettingsSection>
      ) : showEnvironmentName ? (
        <SettingsSearchTarget
          id="connections-environment"
          className="flex items-center gap-2 px-3 text-base font-semibold text-foreground sm:px-4"
        >
          {machineIcon}
          <span className="truncate">{environment.label}</span>
        </SettingsSearchTarget>
      ) : (
        <SettingsSearchTarget id="connections-environment" className="sr-only" />
      )}

      {canReadAccess &&
      connectDevices !== null &&
      (connectDeviceRequests.length > 0 || connectDevices.length > 0) ? (
        <ConnectDeviceApprovalSettings
          environmentId={environmentId}
          requests={connectDeviceRequests}
          devices={connectDevices}
          canWrite={canWriteAccess}
          requestRevoke={requestConnectRevoke}
        />
      ) : null}

      <FoldedSettingsSection
        id="local-advanced-access"
        title={gt("Local & advanced access")}
        summary={localAccessSummary}
        defaultOpen={!cloudConfigured}
      >
        {canManageLocalBackend && desktopBridge ? (
          <>
            {renderTailscaleRow()}
            {renderWslRow()}
          </>
        ) : null}
        {accessServerConfig?.environment.capabilities.previewTunnelSetting ? (
          <SettingsRow
            title={searchableSetting("preview-tunnel").title}
            description={gt(
              "Lets other devices open this machine's local servers: browser tabs loaded on the device, Open on this device, and port forwarding. Off: browser tabs stream from this machine.",
            )}
            managed={previewTunnelDenial}
            control={
              <Switch
                checked={allowsPreviewTunnel(accessServerConfig)}
                disabled={!canWriteAccess}
                aria-label={gt("Allow the preview tunnel")}
                onCheckedChange={(enabled) =>
                  void updateAccessSettings({ enablePreviewTunnel: enabled })
                }
              />
            }
          />
        ) : null}
        <details className="group px-3 sm:px-4">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <T>Permissions</T>
            <ChevronRightIcon
              aria-hidden
              className="size-3 text-muted-foreground group-open:rotate-90"
            />
          </summary>
          <SessionPermissions
            environmentId={environmentId}
            connected={isConnected}
            routeContext={!isPrimaryAccess}
          />
        </details>
      </FoldedSettingsSection>

      {canReadAccess || canWriteAccess ? (
        <FoldedSettingsSection
          id="authorized-clients"
          title={gt("Authorized clients")}
          collapsedContent={
            canReadAccess && newestPairingLink
              ? renderPairingClientsList([newestPairingLink], [])
              : undefined
          }
          summary={summarizeAuthorizedClients(desktopClientSessions, visibleDesktopPairingLinks, m)}
          control={
            canWriteAccess ? (
              <AuthorizedClientsHeaderAction
                environmentId={environmentId}
                delegatableScopes={currentSessionScopes ?? []}
                onPairingLinkCreated={handlePairingLinkCreated}
                clientSessions={
                  canReadAccess &&
                  authAccessChanges.error === null &&
                  authAccessChanges.data?.type === "snapshot"
                    ? desktopClientSessions
                    : null
                }
                isRevokingOtherClients={isRevokingOtherDesktopClients}
                onRevokeOtherClients={requestRevokeOtherClients}
              />
            ) : undefined
          }
        >
          <ScrollArea
            scrollFade
            chainVerticalScroll
            className="max-h-[22.5rem]"
            data-testid="authorized-clients-scroll-area"
          >
            {canReadAccess ? (
              <>
                {desktopAccessManagementError ? (
                  <div className={ITEM_ROW_CLASSNAME}>
                    <p className="text-xs text-destructive">{desktopAccessManagementError}</p>
                  </div>
                ) : null}
                {renderPairingClientsList(visibleDesktopPairingLinks, desktopClientSessions)}
              </>
            ) : (
              <p className="px-4 py-3 text-xs text-muted-foreground">
                <T>This connection can create access links but cannot view authorized clients.</T>
              </p>
            )}
          </ScrollArea>
        </FoldedSettingsSection>
      ) : null}

      <RevokeConnectDeviceDialog
        request={pendingConnectRevoke}
        onClose={() => setPendingConnectRevoke(null)}
        requireApproval={requireConnectApproval}
      />
      <AlertDialog
        open={isWslConfirmDialogOpen && canManageLocalBackend}
        onOpenChange={(open) => {
          if (isUpdatingWslBackend) return;
          if (!open) setPendingWslChange(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingWslChange?.kind === "disable"
                ? pendingWslChange.wasWslOnly
                  ? gt("Turn off WSL and switch back to Windows?")
                  : gt("Disable WSL backend?")
                : pendingWslChange?.kind === "distro"
                  ? gt("Switch WSL distro?")
                  : pendingWslChange?.kind === "enable"
                    ? gt("Start the WSL backend")
                    : pendingWslChange?.nextValue
                      ? gt("Run only the WSL backend?")
                      : gt("Re-enable the Windows backend?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingWslChange?.kind === "disable"
                ? pendingWslChange.wasWslOnly
                  ? gt(
                      "AnyWork will restart on the Windows backend. Threads and projects opened against WSL stay safe inside the distro and become available again when you re-enable WSL.",
                    )
                  : gt(
                      "The WSL backend will stop. Threads and projects opened against WSL stay safe inside the distro, but they'll be unavailable in AnyWork until you re-enable WSL.",
                    )
                : pendingWslChange?.kind === "distro"
                  ? gt(
                      "AnyWork will restart the WSL backend on the new distro. Sessions still running on the current distro will be interrupted.",
                    )
                  : pendingWslChange?.kind === "enable"
                    ? gt(
                        "Run the WSL backend alongside the Windows one, or stop the Windows backend and use only WSL? You can change this later from Settings.",
                      )
                    : pendingWslChange?.nextValue
                      ? gt(
                          "AnyWork will restart and start only the WSL backend. Your Windows-side projects won't be accessible until you turn this off again.",
                        )
                      : gt(
                          "AnyWork will restart and bring the Windows backend back up alongside WSL.",
                        )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingWslBackend}
              render={<Button variant="outline" disabled={isUpdatingWslBackend} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            {pendingWslChange?.kind === "enable" ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => handleConfirmEnableWsl("wsl-only")}
                  disabled={isUpdatingWslBackend || !canManageLocalBackend}
                >
                  {isUpdatingWslBackend ? (
                    <>
                      <Spinner size="sm" />
                      <T>Applying…</T>
                    </>
                  ) : (
                    gt("Use only WSL")
                  )}
                </Button>
                <Button
                  variant="default"
                  onClick={() => handleConfirmEnableWsl("both")}
                  disabled={isUpdatingWslBackend || !canManageLocalBackend}
                >
                  {isUpdatingWslBackend ? (
                    <>
                      <Spinner size="sm" />
                      <T>Applying…</T>
                    </>
                  ) : (
                    gt("Run both backends")
                  )}
                </Button>
              </>
            ) : (
              <Button
                variant={
                  pendingWslChange?.kind === "disable" ||
                  (pendingWslChange?.kind === "wsl-only" && pendingWslChange.nextValue)
                    ? "destructive"
                    : "default"
                }
                onClick={handleConfirmWslChange}
                disabled={isUpdatingWslBackend || !canManageLocalBackend}
              >
                {isUpdatingWslBackend ? (
                  <>
                    <Spinner size="sm" />
                    <T>Applying…</T>
                  </>
                ) : pendingWslChange?.kind === "disable" ? (
                  pendingWslChange.wasWslOnly ? (
                    gt("Switch to Windows")
                  ) : (
                    gt("Disable WSL")
                  )
                ) : pendingWslChange?.kind === "distro" ? (
                  gt("Switch distro")
                ) : pendingWslChange?.nextValue ? (
                  gt("Restart and enable")
                ) : (
                  gt("Restart and disable")
                )}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog
        open={disableTailscaleServeDialogOpen && canManageLocalBackend}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          setDisableTailscaleServeDialogOpen(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Disable Tailscale HTTPS?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>AnyWork will restart the local backend without Tailscale Serve.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmTailscaleServeDisable()}
              disabled={isUpdatingTailscaleServe || !canManageLocalBackend}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  <T>Restarting…</T>
                </>
              ) : (
                gt("Restart and disable")
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <Dialog
        open={pendingTailscaleServeEndpoint !== null}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          if (!open) setPendingTailscaleServeEndpoint(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Set up Tailscale HTTPS?</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                AnyWork will restart the local backend with Tailscale Serve enabled and ask
                Tailscale to proxy HTTPS traffic to this backend.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <label className="block">
              <span className="text-sm font-medium text-foreground">
                <T>HTTPS port</T>
              </span>
              <Input
                className="mt-2"
                type="number"
                inputMode="numeric"
                min={1}
                max={65_535}
                step={1}
                value={tailscaleServePortInput}
                onChange={(event) => setTailscaleServePortInput(event.target.value)}
                disabled={isUpdatingTailscaleServe}
              />
            </label>
            {!isTailscaleServePortValid ? (
              <p className="mt-2 text-xs text-destructive">
                <T>Enter a port from 1 to 65535.</T>
              </p>
            ) : null}
            <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
              <p className="text-xs font-medium text-muted-foreground">
                <T>HTTPS endpoint</T>
              </p>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <p className="mt-1 truncate text-sm text-foreground">
                      {pendingTailscaleServeBaseUrl ?? gt("Pending MagicDNS endpoint")}
                    </p>
                  }
                />
                {pendingTailscaleServeBaseUrl ? (
                  <TooltipPopup side="top">{pendingTailscaleServeBaseUrl}</TooltipPopup>
                ) : null}
              </Tooltip>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              <T>Cancel</T>
            </DialogClose>
            <Button
              onClick={() => void handleConfirmTailscaleServeSetup()}
              disabled={isUpdatingTailscaleServe || !isTailscaleServePortValid}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  <T>Restarting…</T>
                </>
              ) : (
                gt("Enable")
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

/** Unified Environments view: all local, remote, and cloud environments with per-environment access settings. */
export function ConnectionsSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const cloudConfigured = hasCloudPublicConfig();
  const linkedEnvironmentId = useSearch({
    strict: false,
    select: (search) =>
      typeof search.machine === "string" ? EnvironmentId.make(search.machine) : null,
  });
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    linkedEnvironmentId,
  );
  const { environments } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const relayDiscovery = useRelayEnvironmentDiscovery();
  const peerLinkHosts = usePeerLinkHosts();
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const setEnvironmentEnabled = useAtomCommand(environmentCatalog.setEnabled, {
    reportFailure: false,
  });
  const deregisterController = useDeregisterConnectEnvironment();
  const canDeregister = cloudConfigured && deregisterController.canDeregister;

  const savedEnvironments = environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );
  const desktopLocalEnvironments = savedEnvironments.filter((environment) =>
    isDesktopLocalConnectionTarget(environment.entry.target),
  );
  const listedEnvironments = savedEnvironments.filter(
    (environment) => !isDesktopLocalConnectionTarget(environment.entry.target),
  );
  const selectableEnvironments: ReadonlyArray<EnvironmentPresentation> = [
    ...(primaryEnvironment ? [primaryEnvironment] : []),
    ...desktopLocalEnvironments,
    ...listedEnvironments,
  ];
  const activeEnvironmentId = resolveAccessEnvironmentId({
    primaryEnvironmentId,
    environments: selectableEnvironments.map((environment) => ({
      environmentId: environment.environmentId,
      connected: environment.connection.phase === "connected",
    })),
    selected: selectedEnvironmentId,
  });
  const activeEnvironment =
    selectableEnvironments.find((candidate) => candidate.environmentId === activeEnvironmentId) ??
    null;
  const showSelection = selectableEnvironments.length > 1;

  const savedUpdateStates = useAtomValue(
    environmentUpdateStatesAtom(
      environmentIdsKey(savedEnvironments.map(({ environmentId }) => environmentId)),
    ),
  );
  const savedServerUpdateTargets = savedEnvironments.flatMap(
    (environment, index): ServerUpdateTarget[] => {
      const updateStatus = savedUpdateStates[index]!.status;
      const mismatch = resolveServerConfigVersionMismatch(environment.serverConfig, m);
      const selfUpdate = resolveServerSelfUpdateCapability(environment.serverConfig);
      const desktopAppUpdate = supportsDesktopAppUpdate(environment.serverConfig);
      if (
        !mismatch ||
        updateStatus === "running" ||
        !environment.entry.enabled ||
        environment.connection.phase !== "connected" ||
        isDesktopLocalConnectionTarget(environment.entry.target) ||
        selfUpdate === null ||
        (selfUpdate === "desktop-managed" && !desktopAppUpdate)
      ) {
        return [];
      }
      return [
        {
          environmentId: environment.environmentId,
          serverLabel: environment.label,
          selfUpdate,
          installation: environment.serverConfig?.environment.capabilities.serverInstallation,
          desktopAppUpdate,
          targetVersion: mismatch.clientVersion,
        },
      ];
    },
  );

  const [addBackendDialogOpen, setAddBackendDialogOpen] = useState(false);
  const [routeTarget, setRouteTarget] = useState<EnvironmentPresentation | null>(null);
  const [savedBackendError, setSavedBackendError] = useState<string | null>(null);
  const [removingSavedEnvironmentId, setRemovingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const [pendingT3ConnectRemoval, setPendingT3ConnectRemoval] =
    useState<EnvironmentPresentation | null>(null);
  const [pendingDeregister, setPendingDeregister] =
    useState<DeregisterConnectEnvironmentTarget | null>(null);

  const handleAddBackendDialogOpenChange = (open: boolean) => {
    setAddBackendDialogOpen(open);
    if (open) {
      setRouteTarget(null);
    } else {
      setSavedBackendError(null);
    }
  };

  const handleSetSavedBackendEnabled = async (environmentId: EnvironmentId, enabled: boolean) => {
    setSavedBackendError(null);
    const result = await setEnvironmentEnabled({ environmentId, enabled });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (errorDisplayMessage(error, resolveMessage) ?? error.message)
          : enabled
            ? gt("Failed to switch the backend on.")
            : gt("Failed to switch the backend off.");
      setSavedBackendError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: enabled ? gt("Could not switch backend on") : gt("Could not switch backend off"),
          description: message,
        }),
      );
    }
  };

  const removeSavedBackend = async (environment: EnvironmentPresentation) => {
    const environmentId = environment.environmentId;
    setRemovingSavedEnvironmentId(environmentId);
    setSavedBackendError(null);
    const result = await removeEnvironment(environmentId);
    setRemovingSavedEnvironmentId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt("Failed to remove backend.");
      setSavedBackendError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not remove backend"),
          description: message,
        }),
      );
    }
  };

  const handleRemoveSavedBackend = async (environment: EnvironmentPresentation) => {
    if (environment.relayManaged && cloudConfigured) {
      setPendingT3ConnectRemoval(environment);
      return;
    }
    const confirmed = await requestConfirmDialog(
      gt(
        "Remove {environment} from this device?\nThis forgets its pairing, credentials, and cached threads here. Switch it off instead to keep it saved.",
        { environment: environment.label },
      ),
      { variant: "destructive" },
    );
    if (confirmed === true) await removeSavedBackend(environment);
  };

  const handleRemoveAndDeregister = async (environment: EnvironmentPresentation) => {
    const ok = await deregisterController.deregister({
      environmentId: environment.environmentId,
      label: environment.label,
    });
    if (!ok) return;
    setPendingT3ConnectRemoval(null);
    await removeSavedBackend(environment);
  };

  const handleConfirmDeregister = async () => {
    if (!pendingDeregister) return;
    await deregisterController.deregister(pendingDeregister);
    setPendingDeregister(null);
  };

  const requestDeregister = canDeregister
    ? (target: DeregisterConnectEnvironmentTarget) => setPendingDeregister(target)
    : undefined;

  return (
    <SettingsPageContainer>
      <SettingsSection
        {...searchableSetting("remote-environments")}
        title={gt("Environments")}
        headerAction={
          <div className="flex items-center gap-1.5">
            {savedServerUpdateTargets.length > 0 ? (
              <ServerUpdatesAction targets={savedServerUpdateTargets} variant="ghost-muted" />
            ) : null}
            {cloudConfigured ? (
              <CloudEnvironmentsRefreshButton disabled={deregisterController.isDeregistering} />
            ) : null}
            <AddEnvironmentDialog
              open={addBackendDialogOpen}
              routeTarget={routeTarget}
              error={savedBackendError}
              savedEnvironments={savedEnvironments}
              onOpenChange={handleAddBackendDialogOpenChange}
              onErrorChange={setSavedBackendError}
            />
          </div>
        }
      >
        {primaryEnvironment ? (
          <PrimaryEnvironmentRow
            environment={primaryEnvironment}
            selected={showSelection && activeEnvironmentId === primaryEnvironment.environmentId}
            {...(showSelection
              ? { onSelect: () => setSelectedEnvironmentId(primaryEnvironment.environmentId) }
              : {})}
            isCloudRegistered={relayDiscovery.environments.has(primaryEnvironment.environmentId)}
            {...(requestDeregister ? { onDeregister: requestDeregister } : {})}
          />
        ) : null}
        {desktopLocalEnvironments.map((environment) => (
          <DesktopLocalEnvironmentRow
            key={environment.environmentId}
            environment={environment}
            selected={showSelection && activeEnvironmentId === environment.environmentId}
            {...(showSelection
              ? { onSelect: () => setSelectedEnvironmentId(environment.environmentId) }
              : {})}
            isCloudRegistered={relayDiscovery.environments.has(environment.environmentId)}
            {...(requestDeregister ? { onDeregister: requestDeregister } : {})}
          />
        ))}
        {listedEnvironments.map((environment) => (
          <SavedBackendListRow
            key={environment.environmentId}
            environment={environment}
            removingEnvironmentId={removingSavedEnvironmentId}
            selected={showSelection && activeEnvironmentId === environment.environmentId}
            {...(showSelection
              ? { onSelect: () => setSelectedEnvironmentId(environment.environmentId) }
              : {})}
            isCloudRegistered={relayDiscovery.environments.has(environment.environmentId)}
            {...(requestDeregister ? { onDeregister: requestDeregister } : {})}
            onSetEnabled={handleSetSavedBackendEnabled}
            onRemove={handleRemoveSavedBackend}
            onAddRoute={(target) => {
              setRouteTarget(target);
              setSavedBackendError(null);
              setAddBackendDialogOpen(true);
            }}
          />
        ))}
        <CloudRemoteEnvironmentRows
          primaryEnvironmentId={primaryEnvironmentId}
          savedEnvironments={savedEnvironments}
          hasLocalRows={selectableEnvironments.length > 0}
          {...(requestDeregister
            ? {
                onDeregister: (environment) =>
                  requestDeregister({
                    environmentId: environment.environmentId,
                    label: environment.label,
                  }),
              }
            : {})}
        />
      </SettingsSection>

      {activeEnvironment !== null ? (
        <EnvironmentAccessPanel
          key={activeEnvironment.environmentId}
          environment={activeEnvironment}
          isPrimaryAccess={activeEnvironment.environmentId === primaryEnvironmentId}
          showEnvironmentName={showSelection}
          hasWslRegistrationToLose={desktopLocalEnvironments.length > 0}
          onSetEnabled={handleSetSavedBackendEnabled}
        />
      ) : null}

      {peerLinkHosts.map((environment, index) => (
        <LinkedEnvironmentsSettings
          key={environment.environmentId}
          environmentId={environment.environmentId}
          environmentLabel={peerLinkHosts.length > 1 ? environment.label : null}
          isSearchTarget={index === 0}
        />
      ))}

      {cloudConfigured ? (
        <>
          <RemoveT3ConnectEnvironmentDialog
            environmentLabel={pendingT3ConnectRemoval?.label ?? null}
            environmentId={pendingT3ConnectRemoval?.environmentId ?? null}
            busy={deregisterController.isDeregistering}
            onCancel={() => setPendingT3ConnectRemoval(null)}
            onConfirm={() => {
              if (!pendingT3ConnectRemoval) return;
              setPendingT3ConnectRemoval(null);
              void removeSavedBackend(pendingT3ConnectRemoval);
            }}
            {...(canDeregister
              ? {
                  onConfirmAndDeregister: () => {
                    if (!pendingT3ConnectRemoval) return;
                    void handleRemoveAndDeregister(pendingT3ConnectRemoval);
                  },
                }
              : {})}
          />
          <DeregisterConnectEnvironmentDialog
            environment={pendingDeregister}
            busy={deregisterController.isDeregistering}
            onCancel={() => setPendingDeregister(null)}
            onConfirm={() => void handleConfirmDeregister()}
          />
        </>
      ) : null}
    </SettingsPageContainer>
  );
}
