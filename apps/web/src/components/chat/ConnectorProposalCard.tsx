import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  McpConnectorAuthMode,
  McpConnectorProposal,
  McpConnectorView,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, ExternalLinkIcon, Loader2Icon, MinusIcon, ShieldCheckIcon } from "lucide-react";
import { memo, useState } from "react";

import { m } from "../../i18n/messages";
import { useEnvironment } from "../../state/environments";
import { pluginsEnvironment } from "../../state/plugins";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkLogRow } from "./WorkLog";
import {
  buildConnectorUpsertFromProposal,
  formatConnectorArgsLine,
  formatConnectorCommandPreview,
  formatConnectorKeyValueLines,
  missingRequiredConnectorSecrets,
  parseConnectorArgsLine,
  parseConnectorKeyValueLines,
  resolveConnectorProposalState,
} from "./connectorProposalCard.logic";

interface EditableProposalDraft {
  readonly name: string;
  readonly command: string;
  readonly argsLine: string;
  readonly cwd: string;
  readonly envLines: string;
  readonly url: string;
  readonly authMode: McpConnectorAuthMode;
  readonly headersLines: string;
}

function initialDraftFromProposal(proposal: McpConnectorProposal): EditableProposalDraft {
  if (proposal.transport.kind === "stdio") {
    return {
      name: proposal.name,
      command: proposal.transport.command,
      argsLine: formatConnectorArgsLine(proposal.transport.args),
      cwd: proposal.transport.cwd ?? "",
      envLines: formatConnectorKeyValueLines(proposal.transport.env),
      url: "",
      authMode: "none",
      headersLines: "",
    };
  }
  return {
    name: proposal.name,
    command: "",
    argsLine: "",
    cwd: "",
    envLines: "",
    url: proposal.transport.url,
    authMode: proposal.transport.authMode,
    headersLines: formatConnectorKeyValueLines(proposal.transport.headers),
  };
}

export const ConnectorProposalCard = memo(function ConnectorProposalCard({
  proposal,
  environmentId,
  threadId,
  className,
}: {
  readonly proposal: McpConnectorProposal;
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const environment = useEnvironment(environmentId);
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const connectorsQuery = useEnvironmentQuery(
    connected ? pluginsEnvironment.connectorsLive({ environmentId, input: {} }) : null,
    messages,
  );
  const canManage =
    useAtomValue(pluginsEnvironment.approveConnectorProposal.permissionAtom(environmentId)) ===
    true;

  const approveProposal = useAtomCommand(pluginsEnvironment.approveConnectorProposal, {
    label: "approve MCP connector proposal",
    reportFailure: false,
  });
  const setConnectorEnabled = useAtomCommand(pluginsEnvironment.setConnectorEnabled, {
    label: "toggle MCP connector",
    reportFailure: false,
  });
  const refreshConnectors = useAtomCommand(pluginsEnvironment.refreshConnectors, {
    label: "reconnect MCP connector",
    reportFailure: false,
  });
  const startOAuth = useAtomCommand(pluginsEnvironment.startConnectorOAuth, {
    label: "start MCP connector sign-in",
    reportFailure: false,
  });
  const waitOAuth = useAtomCommand(pluginsEnvironment.waitConnectorOAuth, {
    label: "wait for MCP connector sign-in",
    reportFailure: false,
  });

  const [submitting, setSubmitting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [approvedLocally, setApprovedLocally] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [bearerToken, setBearerToken] = useState("");
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<EditableProposalDraft>(() =>
    initialDraftFromProposal(proposal),
  );

  const proposalState = resolveConnectorProposalState(proposal, connectorsQuery.data?.connectors, {
    approvedLocally,
  });
  const liveConnector = proposalState.connector;
  const displayName = liveConnector?.name ?? proposal.name;
  const effectiveThreadId = threadId ?? proposal.threadId;

  const secretSlots =
    proposal.transport.kind === "stdio"
      ? (proposal.transport.secretEnv ?? [])
      : (proposal.transport.secretHeaders ?? []);
  const needsBearer =
    proposal.transport.kind === "http" && proposal.transport.authMode === "bearer";
  const isOAuthProposal =
    proposal.transport.kind === "http" && proposal.transport.authMode === "oauth";
  const hasSecretInputs =
    proposalState.status === "pending" && (needsBearer || secretSlots.length > 0);

  const configuredSecretKeys = new Set<string>(
    liveConnector === null
      ? []
      : liveConnector.transport.kind === "stdio"
        ? liveConnector.transport.secretEnvKeys
            .filter((slot) => slot.configured)
            .map((slot) => slot.key)
        : liveConnector.transport.secretHeaderKeys
            .filter((slot) => slot.configured)
            .map((slot) => slot.key),
  );
  const existingBearerConfigured =
    liveConnector?.transport.kind === "http" && liveConnector.transport.bearerConfigured;

  const startSignInForConnector = async (connector: McpConnectorView) => {
    if (!canManage || startingOAuth) return;
    setStartingOAuth(true);
    setFormError(null);
    const callbackOrigin =
      typeof window !== "undefined" &&
      (window.location.protocol === "http:" || window.location.protocol === "https:")
        ? window.location.origin
        : undefined;
    const started = await startOAuth({
      environmentId,
      input: {
        id: connector.id,
        ...(callbackOrigin ? { callbackOrigin } : {}),
      },
    });
    setStartingOAuth(false);
    if (started._tag !== "Success") {
      if (!isAtomCommandInterrupted(started)) {
        const error = squashAtomCommandFailure(started);
        const description = thrownErrorMessage(error, m) ?? gt("Could not start OAuth sign-in.");
        setFormError(description);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not start sign-in"),
            description,
          }),
        );
      }
      return;
    }
    const flow = started.value;
    window.open(flow.authorizationUrl, "_blank", "noopener,noreferrer");
    if (flow.kind === "authorization_code") {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt("Continue sign-in in your browser"),
          description: gt("After approving access, this connector will connect automatically."),
        }),
      );
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: gt("Enter code {code} to sign in", { code: flow.userCode }),
        description: gt("Approve access in the browser window that just opened."),
      }),
    );
    void waitOAuth({
      environmentId,
      input: { id: connector.id, flowId: flow.flowId },
    });
  };

  const submitApproval = async (
    effectiveProposal: McpConnectorProposal,
    closeEditorOnSuccess: boolean,
  ) => {
    if (!canManage || submitting) return;
    const missing = missingRequiredConnectorSecrets(effectiveProposal, liveConnector, {
      bearerToken,
      secretValues,
    });
    if (missing.length > 0) {
      setFormError(gt("Fill in required credentials: {keys}", { keys: missing.join(", ") }));
      return;
    }
    setSubmitting(true);
    setFormError(null);
    const connectorInput = buildConnectorUpsertFromProposal(effectiveProposal, liveConnector, {
      bearerToken,
      secretValues,
    });
    const isOAuth =
      effectiveProposal.transport.kind === "http" &&
      effectiveProposal.transport.authMode === "oauth";
    const result = await approveProposal({
      environmentId,
      input: {
        proposalId: effectiveProposal.proposalId,
        connector: connectorInput,
        ...(effectiveThreadId !== undefined ? { threadId: effectiveThreadId } : {}),
        wakeAgent: !isOAuth,
      },
    });
    setSubmitting(false);
    if (result._tag === "Success") {
      setApprovedLocally(true);
      setBearerToken("");
      setSecretValues({});
      if (closeEditorOnSuccess) setEditorOpen(false);
      const saved = result.value.connector;
      if (saved.status === "connected") {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt("Connector enabled"),
            description: gt("{name} connected ({count} tools)", {
              name: saved.name,
              count: saved.toolCount,
            }),
          }),
        );
      } else if (saved.status === "auth_required") {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt("Connector added"),
            description: gt("Sign in to finish connecting {name}.", { name: saved.name }),
          }),
        );
        if (isOAuth) {
          void startSignInForConnector(saved);
        }
      } else if (saved.status === "error") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Connector saved, but connection failed"),
            description: saved.errorMessage ?? gt("Check the command or endpoint settings."),
          }),
        );
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const description =
        thrownErrorMessage(error, m) ?? gt("Check the connector settings or edit first.");
      setFormError(description);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not add connector"),
          description,
        }),
      );
    }
  };

  const handleToggleEnabled = (enabled: boolean) => {
    if (!canManage || toggling || liveConnector === null) return;
    setToggling(true);
    setFormError(null);
    void (async () => {
      const result = await setConnectorEnabled({
        environmentId,
        input: { id: liveConnector.id, enabled },
      });
      setToggling(false);
      if (result._tag === "Success") {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: enabled ? gt("Connector enabled") : gt("Connector disabled"),
            description: result.value.name,
          }),
        );
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: enabled ? gt("Could not enable connector") : gt("Could not disable connector"),
            description: thrownErrorMessage(error, m) ?? gt("Please try again."),
          }),
        );
      }
    })();
  };

  const handleReconnect = () => {
    if (!canManage || reconnecting || liveConnector === null) return;
    setReconnecting(true);
    setFormError(null);
    void (async () => {
      const result = await refreshConnectors({
        environmentId,
        input: { id: liveConnector.id },
      });
      setReconnecting(false);
      if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not reconnect connector"),
            description: thrownErrorMessage(error, m) ?? gt("Please try again."),
          }),
        );
      }
    })();
  };

  const openEditor = () => {
    setDraft(initialDraftFromProposal(proposal));
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSaveFromEditor = () => {
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setFormError(gt("Connector name is required."));
      return;
    }
    if (proposal.transport.kind === "stdio") {
      const trimmedCommand = draft.command.trim();
      if (!trimmedCommand) {
        setFormError(gt("Command is required."));
        return;
      }
      const env = parseConnectorKeyValueLines(draft.envLines);
      const edited: McpConnectorProposal = {
        ...proposal,
        name: trimmedName,
        transport: {
          ...proposal.transport,
          command: trimmedCommand,
          args: parseConnectorArgsLine(draft.argsLine),
          ...(draft.cwd.trim().length > 0 ? { cwd: draft.cwd.trim() } : { cwd: undefined }),
          ...(Object.keys(env).length > 0 ? { env } : { env: undefined }),
        },
      };
      void submitApproval(edited, true);
      return;
    }

    const trimmedUrl = draft.url.trim();
    if (!trimmedUrl) {
      setFormError(gt("Server URL is required."));
      return;
    }
    const headers = parseConnectorKeyValueLines(draft.headersLines);
    const edited: McpConnectorProposal = {
      ...proposal,
      name: trimmedName,
      transport: {
        ...proposal.transport,
        url: trimmedUrl,
        authMode: draft.authMode,
        ...(Object.keys(headers).length > 0 ? { headers } : { headers: undefined }),
      },
    };
    void submitApproval(edited, true);
  };

  if (declined && proposalState.status === "pending") {
    return (
      <WorkLogRow
        data-connector-proposal-card="true"
        data-proposal-status="declined"
        icon={<MinusIcon className="size-3.5 text-icon-muted" aria-hidden="true" />}
        label={
          <T>
            <Var>{proposal.name}</Var> · Declined
          </T>
        }
        trailing={
          <Button type="button" size="xs" variant="ghost-muted" onClick={() => setDeclined(false)}>
            <T>Undo</T>
          </Button>
        }
      />
    );
  }

  if (proposalState.status === "connecting") {
    return (
      <WorkLogRow
        data-connector-proposal-card="true"
        data-proposal-status="connecting"
        icon={<Loader2Icon className="size-3.5 animate-spin text-icon-muted" aria-hidden="true" />}
        label={
          <T>
            <Var>{displayName}</Var> · Connecting...
          </T>
        }
      />
    );
  }

  if (proposalState.status === "connected") {
    const toolCount = liveConnector?.toolCount ?? 0;
    return (
      <WorkLogRow
        data-connector-proposal-card="true"
        data-proposal-status="connected"
        icon={<CheckIcon className="size-3.5 text-icon-muted" aria-hidden="true" />}
        label={
          toolCount > 0 ? (
            <T>
              <Var>{displayName}</Var> · Connected (<Var>{toolCount}</Var> tools)
            </T>
          ) : (
            <T>
              <Var>{displayName}</Var> · Connected
            </T>
          )
        }
        trailing={
          <div className="flex shrink-0 items-center gap-1">
            {canManage ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={toggling}
                onClick={() => handleToggleEnabled(false)}
              >
                {toggling ? <T>Disabling...</T> : <T>Disable</T>}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => void navigate({ to: "/customize" })}
            >
              <T>Manage</T>
            </Button>
          </div>
        }
      />
    );
  }

  if (proposalState.status === "disabled") {
    return (
      <WorkLogRow
        data-connector-proposal-card="true"
        data-proposal-status="disabled"
        icon={<MinusIcon className="size-3.5 text-icon-muted" aria-hidden="true" />}
        label={
          <T>
            <Var>{displayName}</Var> · Disabled
          </T>
        }
        trailing={
          <div className="flex shrink-0 items-center gap-1">
            {canManage ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={toggling}
                onClick={() => handleToggleEnabled(true)}
              >
                {toggling ? <T>Enabling...</T> : <T>Enable</T>}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => void navigate({ to: "/customize" })}
            >
              <T>Manage</T>
            </Button>
          </div>
        }
      />
    );
  }

  const commandOrUrlPreview =
    proposal.transport.kind === "stdio"
      ? formatConnectorCommandPreview(proposal.transport.command, proposal.transport.args)
      : proposal.transport.url;
  const plainEnvKeys =
    proposal.transport.kind === "stdio" ? Object.keys(proposal.transport.env ?? {}) : [];
  const plainHeaderKeys =
    proposal.transport.kind === "http" ? Object.keys(proposal.transport.headers ?? {}) : [];
  const showDocsInMeta = hasSecretInputs && Boolean(proposal.docsUrl);
  const hasExtraMeta =
    (proposal.transport.kind === "stdio" && Boolean(proposal.transport.cwd)) ||
    (proposal.transport.kind === "http" && proposal.transport.authMode !== "none") ||
    plainEnvKeys.length > 0 ||
    plainHeaderKeys.length > 0 ||
    showDocsInMeta;

  return (
    <>
      <div
        data-connector-proposal-card="true"
        data-proposal-status={proposalState.status}
        className={cn(
          "flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4",
          className,
        )}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-baseline justify-between gap-3">
            <h3
              data-thread-find-text="true"
              className="truncate text-sm font-medium text-foreground"
            >
              {proposalState.status === "pending" && proposalState.isUpdate ? (
                <T>
                  Update <Var>{displayName}</Var>
                </T>
              ) : (
                displayName
              )}
            </h3>
            <span
              className={cn(
                "shrink-0 text-xs",
                proposalState.status === "error"
                  ? "text-destructive"
                  : proposalState.status === "auth_required"
                    ? "text-warning-foreground"
                    : "text-muted-foreground",
              )}
            >
              {proposalState.status === "auth_required" ? (
                <T>Sign in required</T>
              ) : proposalState.status === "error" ? (
                <T>Connection failed</T>
              ) : proposalState.status === "disconnected" ? (
                <T>Disconnected</T>
              ) : proposal.transport.kind === "stdio" ? (
                <T>Local command</T>
              ) : (
                <T>Remote MCP</T>
              )}
            </span>
          </div>

          {proposal.reason ? (
            <p className="text-sm wrap-anywhere text-muted-foreground">{proposal.reason}</p>
          ) : proposal.description ? (
            <p className="text-sm wrap-anywhere text-muted-foreground">{proposal.description}</p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <p
            data-thread-find-text="true"
            className="font-mono text-xs wrap-anywhere text-muted-foreground"
          >
            {commandOrUrlPreview}
          </p>
          {hasExtraMeta ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              {proposal.transport.kind === "stdio" && proposal.transport.cwd ? (
                <span className="truncate font-mono">
                  <T>
                    Working dir: <Var>{proposal.transport.cwd}</Var>
                  </T>
                </span>
              ) : null}
              {proposal.transport.kind === "http" && proposal.transport.authMode !== "none" ? (
                <span>
                  <T>
                    Auth: <Var>{proposal.transport.authMode}</Var>
                  </T>
                </span>
              ) : null}
              {plainEnvKeys.length > 0 ? (
                <span className="font-mono">
                  <T>
                    Env: <Var>{plainEnvKeys.join(", ")}</Var>
                  </T>
                </span>
              ) : null}
              {plainHeaderKeys.length > 0 ? (
                <span className="font-mono">
                  <T>
                    Headers: <Var>{plainHeaderKeys.join(", ")}</Var>
                  </T>
                </span>
              ) : null}
              {showDocsInMeta && proposal.docsUrl ? (
                <a
                  href={proposal.docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <T>Docs</T>
                  <ExternalLinkIcon aria-hidden="true" className="size-3" />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>

        {hasSecretInputs ? (
          <div className="flex min-w-0 flex-col gap-2.5">
            {needsBearer ? (
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-foreground">
                  <T>Bearer token</T>
                  {!existingBearerConfigured ? " *" : ""}
                </label>
                {proposal.transport.kind === "http" && proposal.transport.bearerDescription ? (
                  <span className="text-xs text-muted-foreground">
                    {proposal.transport.bearerDescription}
                  </span>
                ) : null}
                <Input
                  type="password"
                  size="sm"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={bearerToken}
                  placeholder={
                    existingBearerConfigured
                      ? gt("Leave blank to keep existing token")
                      : gt("Enter bearer token")
                  }
                  onChange={(event) => setBearerToken(event.target.value)}
                />
              </div>
            ) : null}
            {secretSlots.map((slot) => {
              const configured = configuredSecretKeys.has(slot.key);
              const required = slot.required !== false && !configured;
              return (
                <div key={slot.key} className="flex flex-col gap-1">
                  <label className="font-mono text-xs font-medium text-foreground">
                    {slot.key}
                    {required ? " *" : ""}
                  </label>
                  {slot.description ? (
                    <span className="text-xs text-muted-foreground">{slot.description}</span>
                  ) : null}
                  <Input
                    type="password"
                    size="sm"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={secretValues[slot.key] ?? ""}
                    placeholder={
                      configured
                        ? gt("Leave blank to keep existing value")
                        : gt("Enter value for {key}", { key: slot.key })
                    }
                    onChange={(event) =>
                      setSecretValues((current) => ({
                        ...current,
                        [slot.key]: event.target.value,
                      }))
                    }
                  />
                </div>
              );
            })}
          </div>
        ) : null}

        {formError ? (
          <p role="alert" className="text-xs text-destructive">
            {formError}
          </p>
        ) : proposalState.status === "error" && liveConnector?.errorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {liveConnector.errorMessage}
          </p>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
            {!canManage ? (
              <span>
                <T>Settings permission required</T>
              </span>
            ) : hasSecretInputs ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <T>Saved directly to AnyWork's secure store, never shared with the agent.</T>
                </span>
              </span>
            ) : proposal.docsUrl ? (
              <a
                href={proposal.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                <T>Docs</T>
                <ExternalLinkIcon aria-hidden="true" className="size-3" />
              </a>
            ) : null}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {proposalState.status === "pending" ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={submitting}
                  onClick={() => setDeclined(true)}
                >
                  <T>Decline</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={!canManage || submitting}
                  onClick={openEditor}
                >
                  <T>Edit</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={!canManage || submitting}
                  onClick={() => void submitApproval(proposal, false)}
                >
                  {submitting ? (
                    <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
                  ) : null}
                  {submitting ? (
                    <T>Connecting...</T>
                  ) : isOAuthProposal ? (
                    <T>Add &amp; sign in</T>
                  ) : proposalState.isUpdate ? (
                    <T>Update &amp; reconnect</T>
                  ) : (
                    <T>Add &amp; enable</T>
                  )}
                </Button>
              </>
            ) : proposalState.status === "auth_required" && liveConnector !== null ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => void navigate({ to: "/customize" })}
                >
                  <T>Manage</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={!canManage || startingOAuth}
                  onClick={() => void startSignInForConnector(liveConnector)}
                >
                  {startingOAuth ? <T>Opening sign-in...</T> : <T>Sign in</T>}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={!canManage || submitting}
                  onClick={openEditor}
                >
                  <T>Edit</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => void navigate({ to: "/customize" })}
                >
                  <T>Manage</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={!canManage || reconnecting}
                  onClick={handleReconnect}
                >
                  {reconnecting ? (
                    <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
                  ) : null}
                  <T>Reconnect</T>
                </Button>
              </>
            )}
          </div>
        </div>
      </div>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Edit MCP connector</T>
            </DialogTitle>
            <DialogDescription>
              <T>Review and adjust the connector settings before saving and connecting.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-foreground">
                  <T>Display name</T>
                </label>
                <Input
                  size="sm"
                  value={draft.name}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, name: event.target.value }))
                  }
                />
              </div>

              {proposal.transport.kind === "stdio" ? (
                <>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Command</T>
                    </label>
                    <Input
                      size="sm"
                      value={draft.command}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, command: event.target.value }))
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Arguments</T>
                    </label>
                    <Input
                      size="sm"
                      value={draft.argsLine}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, argsLine: event.target.value }))
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Working directory (optional)</T>
                    </label>
                    <Input
                      size="sm"
                      value={draft.cwd}
                      placeholder={gt("/absolute/path")}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, cwd: event.target.value }))
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Environment variables (KEY=VALUE per line)</T>
                    </label>
                    <Textarea
                      size="sm"
                      rows={3}
                      value={draft.envLines}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, envLines: event.target.value }))
                      }
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Server URL</T>
                    </label>
                    <Input
                      size="sm"
                      value={draft.url}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, url: event.target.value }))
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Authentication</T>
                    </label>
                    <Select
                      value={draft.authMode}
                      onValueChange={(value) => {
                        if (
                          value === "none" ||
                          value === "bearer" ||
                          value === "headers" ||
                          value === "oauth"
                        ) {
                          setDraft((current) => ({ ...current, authMode: value }));
                        }
                      }}
                    >
                      <SelectTrigger size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="none">
                          <T>None</T>
                        </SelectItem>
                        <SelectItem value="oauth">
                          <T>OAuth</T>
                        </SelectItem>
                        <SelectItem value="bearer">
                          <T>Bearer token</T>
                        </SelectItem>
                        <SelectItem value="headers">
                          <T>Custom headers</T>
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Headers (Key: Value per line)</T>
                    </label>
                    <Textarea
                      size="sm"
                      rows={3}
                      value={draft.headersLines}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, headersLines: event.target.value }))
                      }
                    />
                  </div>
                </>
              )}

              {formError ? (
                <p role="alert" className="text-xs text-destructive">
                  {formError}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => setEditorOpen(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={!canManage || submitting}
              onClick={handleSaveFromEditor}
            >
              {submitting ? <T>Saving...</T> : <T>Save &amp; connect</T>}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
});
