import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  McpConnectorProposal,
  McpConnectorView,
  ThreadId,
} from "@t3tools/contracts";
import {
  buildConnectorUpsertFromProposal,
  formatConnectorCommandPreview,
  missingRequiredConnectorSecrets,
  resolveConnectorProposalState,
} from "@t3tools/shared/connectorProposal";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View, type ColorValue } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { m } from "../../i18n/messages";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { pluginsEnvironment } from "../../state/plugins";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

const PRIVATE_SYMBOL: AppSymbolName = { ios: "checkmark.shield", android: "lock" };

export function ConnectorProposalCard(props: {
  readonly environmentId: EnvironmentId;
  readonly proposal: McpConnectorProposal;
  readonly threadId?: ThreadId | null;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const navigation = useNavigation<{
    readonly navigate: (route: "Customize", params?: { readonly tab?: "connectors" }) => void;
  }>();
  const connectorsQuery = useEnvironmentQuery(
    pluginsEnvironment.connectorsLive({ environmentId: props.environmentId, input: {} }),
  );
  const canManage =
    useAtomValue(
      pluginsEnvironment.approveConnectorProposal.permissionAtom(props.environmentId),
    ) === true;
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

  const proposalState = resolveConnectorProposalState(
    props.proposal,
    connectorsQuery.data?.connectors,
    { approvedLocally },
  );
  const liveConnector = proposalState.connector;
  const displayName = liveConnector?.name ?? props.proposal.name;
  const effectiveThreadId = props.threadId ?? props.proposal.threadId;

  const secretSlots =
    props.proposal.transport.kind === "stdio"
      ? (props.proposal.transport.secretEnv ?? [])
      : (props.proposal.transport.secretHeaders ?? []);
  const needsBearer =
    props.proposal.transport.kind === "http" && props.proposal.transport.authMode === "bearer";
  const isOAuthProposal =
    props.proposal.transport.kind === "http" && props.proposal.transport.authMode === "oauth";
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

  const startSignIn = async (connector: McpConnectorView) => {
    if (!canManage || startingOAuth) return;
    setStartingOAuth(true);
    setFormError(null);
    const started = await startOAuth({
      environmentId: props.environmentId,
      input: { id: connector.id },
    });
    setStartingOAuth(false);
    if (started._tag !== "Success") {
      if (!isAtomCommandInterrupted(started)) {
        const error = squashAtomCommandFailure(started);
        const message = errorDisplayMessage(error, m) ?? String(error);
        setFormError(message);
        Dialog.alert(gt("Could not start sign-in"), message);
      }
      return;
    }
    const flow = started.value;
    await tryOpenExternalUrl(flow.authorizationUrl, "provider-auth");
    if (flow.kind === "device_code") {
      Dialog.alert(
        gt("Enter code {code} to sign in", { code: flow.userCode }),
        gt("Approve access in the browser window that just opened."),
      );
      void waitOAuth({
        environmentId: props.environmentId,
        input: { id: connector.id, flowId: flow.flowId },
      });
    }
  };

  const approve = async () => {
    if (!canManage || submitting) return;
    const missing = missingRequiredConnectorSecrets(props.proposal, liveConnector, {
      bearerToken,
      secretValues,
    });
    if (missing.length > 0) {
      setFormError(gt("Fill in required credentials: {keys}", { keys: missing.join(", ") }));
      return;
    }
    setSubmitting(true);
    setFormError(null);
    const connectorInput = buildConnectorUpsertFromProposal(props.proposal, liveConnector, {
      bearerToken,
      secretValues,
    });
    const result = await approveProposal({
      environmentId: props.environmentId,
      input: {
        proposalId: props.proposal.proposalId,
        connector: connectorInput,
        ...(effectiveThreadId !== undefined ? { threadId: effectiveThreadId } : {}),
        wakeAgent: !isOAuthProposal,
      },
    });
    setSubmitting(false);
    if (result._tag === "Success") {
      setApprovedLocally(true);
      setBearerToken("");
      setSecretValues({});
      const saved = result.value.connector;
      if (saved.status === "connected") {
        Dialog.alert(
          gt("Connector enabled"),
          gt("{name} connected ({count} tools)", { name: saved.name, count: saved.toolCount }),
        );
      } else if (saved.status === "auth_required" && isOAuthProposal) {
        void startSignIn(saved);
      } else if (saved.status === "error") {
        Dialog.alert(
          gt("Connector saved, but connection failed"),
          saved.errorMessage ?? gt("Check the command or endpoint settings."),
        );
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message = errorDisplayMessage(error, m) ?? String(error);
      setFormError(message);
      Dialog.alert(gt("Could not add connector"), message);
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    if (!canManage || toggling || liveConnector === null) return;
    setToggling(true);
    const result = await setConnectorEnabled({
      environmentId: props.environmentId,
      input: { id: liveConnector.id, enabled },
    });
    setToggling(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        enabled ? gt("Could not enable connector") : gt("Could not disable connector"),
        errorDisplayMessage(error, m) ?? String(error),
      );
    }
  };

  const reconnect = async () => {
    if (!canManage || reconnecting || liveConnector === null) return;
    setReconnecting(true);
    const result = await refreshConnectors({
      environmentId: props.environmentId,
      input: { id: liveConnector.id },
    });
    setReconnecting(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt("Could not reconnect connector"),
        errorDisplayMessage(error, m) ?? String(error),
      );
    }
  };

  if (declined && proposalState.status === "pending") {
    return (
      <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
        <SymbolView name="minus" size={13} tintColor={props.iconColor} type="monochrome" />
        <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
          <T>
            <Var>{props.proposal.name}</Var> · Declined
          </T>
        </Text>
        <Button label={gt("Undo")} tone="text" size="compact" onPress={() => setDeclined(false)} />
      </View>
    );
  }

  if (proposalState.status === "connecting") {
    return (
      <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
        <SymbolView name="ellipsis" size={13} tintColor={props.iconColor} type="monochrome" />
        <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
          <T>
            <Var>{displayName}</Var> · Connecting...
          </T>
        </Text>
      </View>
    );
  }

  if (proposalState.status === "connected") {
    const toolCount = liveConnector?.toolCount ?? 0;
    return (
      <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
        <SymbolView name="checkmark" size={13} tintColor={props.iconColor} type="monochrome" />
        <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
          {toolCount > 0 ? (
            <T>
              <Var>{displayName}</Var> · Connected (<Var>{toolCount}</Var> tools)
            </T>
          ) : (
            <T>
              <Var>{displayName}</Var> · Connected
            </T>
          )}
        </Text>
        {canManage ? (
          <Button
            label={toggling ? gt("Disabling...") : gt("Disable")}
            tone="text"
            size="compact"
            disabled={toggling}
            onPress={() => void toggleEnabled(false)}
          />
        ) : null}
        <Button
          label={gt("Manage")}
          tone="text"
          size="compact"
          onPress={() => navigation.navigate("Customize", { tab: "connectors" })}
        />
      </View>
    );
  }

  if (proposalState.status === "disabled") {
    return (
      <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
        <SymbolView name="minus" size={13} tintColor={props.iconColor} type="monochrome" />
        <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
          <T>
            <Var>{displayName}</Var> · Disabled
          </T>
        </Text>
        {canManage ? (
          <Button
            label={toggling ? gt("Enabling...") : gt("Enable")}
            tone="text"
            size="compact"
            disabled={toggling}
            onPress={() => void toggleEnabled(true)}
          />
        ) : null}
        <Button
          label={gt("Manage")}
          tone="text"
          size="compact"
          onPress={() => navigation.navigate("Customize", { tab: "connectors" })}
        />
      </View>
    );
  }

  const commandOrUrlPreview =
    props.proposal.transport.kind === "stdio"
      ? formatConnectorCommandPreview(
          props.proposal.transport.command,
          props.proposal.transport.args,
        )
      : props.proposal.transport.url;

  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="gap-1">
        <View className="flex-row items-baseline justify-between gap-2">
          <Text
            accessibilityRole="header"
            className="flex-1 font-t3-bold text-base text-foreground"
            numberOfLines={1}
          >
            {proposalState.status === "pending" && proposalState.isUpdate ? (
              <T>
                Update <Var>{displayName}</Var>
              </T>
            ) : (
              displayName
            )}
          </Text>
          <Text
            className={
              proposalState.status === "error"
                ? "text-xs text-destructive"
                : proposalState.status === "auth_required"
                  ? "text-xs text-warning"
                  : "text-xs text-foreground-muted"
            }
          >
            {proposalState.status === "auth_required" ? (
              <T>Sign in required</T>
            ) : proposalState.status === "error" ? (
              <T>Connection failed</T>
            ) : proposalState.status === "disconnected" ? (
              <T>Disconnected</T>
            ) : props.proposal.transport.kind === "stdio" ? (
              <T>Local command</T>
            ) : (
              <T>Remote MCP</T>
            )}
          </Text>
        </View>

        {props.proposal.reason ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted" selectable>
            {props.proposal.reason}
          </Text>
        ) : props.proposal.description ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted" selectable>
            {props.proposal.description}
          </Text>
        ) : null}
      </View>

      <View className="gap-1">
        <Text selectable className="font-t3-mono text-xs leading-5 text-foreground-muted">
          {commandOrUrlPreview}
        </Text>
        {props.proposal.transport.kind === "stdio" && props.proposal.transport.cwd ? (
          <Text className="font-t3-mono text-xs text-foreground-muted">
            <T>
              Working dir: <Var>{props.proposal.transport.cwd}</Var>
            </T>
          </Text>
        ) : null}
        {props.proposal.transport.kind === "http" &&
        props.proposal.transport.authMode !== "none" ? (
          <Text className="text-xs text-foreground-muted">
            <T>
              Auth: <Var>{props.proposal.transport.authMode}</Var>
            </T>
          </Text>
        ) : null}
      </View>

      {hasSecretInputs ? (
        <View className="gap-2.5">
          {needsBearer ? (
            <View className="gap-1">
              <Text className="font-t3-medium text-xs text-foreground">
                <T>Bearer token</T>
                {!existingBearerConfigured ? " *" : ""}
              </Text>
              <SecretTextInput
                accessibilityLabel={gt("Bearer token")}
                placeholder={
                  existingBearerConfigured
                    ? gt("Leave blank to keep existing token")
                    : gt("Enter bearer token")
                }
                value={bearerToken}
                onChangeText={setBearerToken}
                editable={!submitting}
                onSubmitEditing={() => void approve()}
              />
            </View>
          ) : null}
          {secretSlots.map((slot) => {
            const configured = configuredSecretKeys.has(slot.key);
            const required = slot.required !== false && !configured;
            return (
              <View key={slot.key} className="gap-1">
                <Text className="font-t3-mono text-xs text-foreground">
                  {slot.key}
                  {required ? " *" : ""}
                </Text>
                {slot.description ? (
                  <Text className="text-xs text-foreground-muted">{slot.description}</Text>
                ) : null}
                <SecretTextInput
                  accessibilityLabel={slot.key}
                  placeholder={
                    configured
                      ? gt("Leave blank to keep existing value")
                      : gt("Enter value for {key}", { key: slot.key })
                  }
                  value={secretValues[slot.key] ?? ""}
                  onChangeText={(next) =>
                    setSecretValues((current) => ({ ...current, [slot.key]: next }))
                  }
                  editable={!submitting}
                  onSubmitEditing={() => void approve()}
                />
              </View>
            );
          })}
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name={PRIVATE_SYMBOL}
              size={12}
              tintColor={props.iconColor}
              type="monochrome"
            />
            <Text className="flex-1 text-xs text-foreground-muted">
              <T>Saved directly to AnyWork's secure store, never shared with the agent.</T>
            </Text>
          </View>
        </View>
      ) : null}

      {formError ? (
        <Text className="text-xs text-destructive">{formError}</Text>
      ) : proposalState.status === "error" && liveConnector?.errorMessage ? (
        <Text className="text-xs text-destructive">{liveConnector.errorMessage}</Text>
      ) : null}

      {!canManage ? (
        <Text className="text-xs text-foreground-muted">
          <T>Settings permission required</T>
        </Text>
      ) : null}

      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="flex-row items-center">
          {props.proposal.docsUrl ? (
            <Button
              label={gt("Docs")}
              tone="text"
              size="compact"
              onPress={() => {
                if (props.proposal.docsUrl) void tryOpenExternalUrl(props.proposal.docsUrl);
              }}
            />
          ) : null}
        </View>

        <View className="flex-row items-center gap-2">
          {proposalState.status === "pending" ? (
            <>
              <Button
                label={gt("Decline")}
                tone="text"
                size="compact"
                disabled={submitting}
                onPress={() => setDeclined(true)}
              />
              <Button
                label={
                  submitting
                    ? gt("Connecting...")
                    : isOAuthProposal
                      ? gt("Add & sign in")
                      : proposalState.isUpdate
                        ? gt("Update & reconnect")
                        : gt("Add & enable")
                }
                tone="primary"
                size="compact"
                disabled={!canManage || submitting}
                loading={submitting}
                onPress={() => void approve()}
              />
            </>
          ) : proposalState.status === "auth_required" && liveConnector !== null ? (
            <>
              <Button
                label={gt("Manage")}
                tone="text"
                size="compact"
                onPress={() => navigation.navigate("Customize", { tab: "connectors" })}
              />
              <Button
                label={startingOAuth ? gt("Opening sign-in...") : gt("Sign in")}
                tone="primary"
                size="compact"
                disabled={!canManage || startingOAuth}
                loading={startingOAuth}
                onPress={() => void startSignIn(liveConnector)}
              />
            </>
          ) : (
            <>
              <Button
                label={gt("Manage")}
                tone="text"
                size="compact"
                onPress={() => navigation.navigate("Customize", { tab: "connectors" })}
              />
              <Button
                label={gt("Reconnect")}
                tone="primary"
                size="compact"
                disabled={!canManage || reconnecting}
                loading={reconnecting}
                onPress={() => void reconnect()}
              />
            </>
          )}
        </View>
      </View>
    </View>
  );
}
