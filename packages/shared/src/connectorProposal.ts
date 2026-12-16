import {
  McpConnectorProposal,
  type McpConnectorProposalSecretSlot,
  type McpConnectorProposalTransport,
  type McpConnectorSecretValueInput,
  type McpConnectorTransportView,
  type McpConnectorUpsertInput,
  type McpConnectorView,
} from "@t3tools/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export const PROPOSE_CONNECTOR_TOOL_NAME = "t3_connector_propose";

export const CONNECTOR_PROPOSAL_NAME_MAX_LENGTH = 120;
export const CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH = 300;
export const CONNECTOR_PROPOSAL_REASON_MAX_LENGTH = 500;
export const CONNECTOR_PROPOSAL_DOCS_URL_MAX_LENGTH = 500;
export const CONNECTOR_PROPOSAL_COMMAND_MAX_LENGTH = 500;
export const CONNECTOR_PROPOSAL_CWD_MAX_LENGTH = 500;
export const CONNECTOR_PROPOSAL_URL_MAX_LENGTH = 1_000;
export const CONNECTOR_PROPOSAL_MAX_ARGS = 32;
export const CONNECTOR_PROPOSAL_ARG_MAX_LENGTH = 500;
export const CONNECTOR_PROPOSAL_MAX_RECORD_ENTRIES = 32;
export const CONNECTOR_PROPOSAL_RECORD_VALUE_MAX_LENGTH = 500;
export const CONNECTOR_PROPOSAL_MAX_SECRET_SLOTS = 16;

const decodeMcpConnectorProposal = Schema.decodeUnknownResult(McpConnectorProposal);

function recordWithinBounds(record: Readonly<Record<string, string>> | undefined): boolean {
  if (record === undefined) return true;
  const entries = Object.entries(record);
  if (entries.length > CONNECTOR_PROPOSAL_MAX_RECORD_ENTRIES) return false;
  return entries.every(
    ([key, value]) =>
      key.length <= 128 && value.length <= CONNECTOR_PROPOSAL_RECORD_VALUE_MAX_LENGTH,
  );
}

function secretSlotsWithinBounds(
  slots: ReadonlyArray<McpConnectorProposalSecretSlot> | undefined,
): boolean {
  if (slots === undefined) return true;
  if (slots.length > CONNECTOR_PROPOSAL_MAX_SECRET_SLOTS) return false;
  return slots.every(
    (slot) =>
      slot.key.length <= 128 &&
      (slot.description === undefined ||
        slot.description.length <= CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH),
  );
}

export function readMcpConnectorProposal(value: unknown): McpConnectorProposal | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const decoded = decodeMcpConnectorProposal(value);
  if (Result.isFailure(decoded)) return undefined;
  const proposal = decoded.success;
  if (
    proposal.proposalId.length > 256 ||
    proposal.name.length > CONNECTOR_PROPOSAL_NAME_MAX_LENGTH ||
    (proposal.description !== undefined &&
      proposal.description.length > CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH) ||
    (proposal.reason !== undefined &&
      proposal.reason.length > CONNECTOR_PROPOSAL_REASON_MAX_LENGTH) ||
    (proposal.docsUrl !== undefined &&
      proposal.docsUrl.length > CONNECTOR_PROPOSAL_DOCS_URL_MAX_LENGTH)
  ) {
    return undefined;
  }
  const { transport } = proposal;
  if (transport.kind === "stdio") {
    if (
      transport.command.length > CONNECTOR_PROPOSAL_COMMAND_MAX_LENGTH ||
      transport.args.length > CONNECTOR_PROPOSAL_MAX_ARGS ||
      transport.args.some((arg) => arg.length > CONNECTOR_PROPOSAL_ARG_MAX_LENGTH) ||
      (transport.cwd !== undefined && transport.cwd.length > CONNECTOR_PROPOSAL_CWD_MAX_LENGTH) ||
      !recordWithinBounds(transport.env) ||
      !secretSlotsWithinBounds(transport.secretEnv)
    ) {
      return undefined;
    }
  } else {
    if (
      transport.url.length > CONNECTOR_PROPOSAL_URL_MAX_LENGTH ||
      (transport.bearerDescription !== undefined &&
        transport.bearerDescription.length > CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH) ||
      !recordWithinBounds(transport.headers) ||
      !secretSlotsWithinBounds(transport.secretHeaders)
    ) {
      return undefined;
    }
  }
  return proposal;
}

function recordsEqual(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  const leftEntries = Object.entries(left ?? {});
  const rightEntries = Object.entries(right ?? {});
  if (leftEntries.length !== rightEntries.length) return false;
  for (const [key, value] of leftEntries) {
    if ((right ?? {})[key] !== value) return false;
  }
  return true;
}

function normalizeHttpUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`.toLowerCase();
  } catch {
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
}

export function connectorTransportMatchesProposal(
  live: McpConnectorTransportView,
  proposed: McpConnectorProposalTransport,
): boolean {
  if (live.kind !== proposed.kind) return false;
  if (live.kind === "stdio" && proposed.kind === "stdio") {
    if (live.command !== proposed.command) return false;
    if ((live.cwd ?? "") !== (proposed.cwd ?? "")) return false;
    if (live.args.length !== proposed.args.length) return false;
    for (let i = 0; i < live.args.length; i += 1) {
      if (live.args[i] !== proposed.args[i]) return false;
    }
    return recordsEqual(live.env, proposed.env);
  }
  if (live.kind === "http" && proposed.kind === "http") {
    return (
      normalizeHttpUrl(live.url) === normalizeHttpUrl(proposed.url) &&
      live.authMode === proposed.authMode &&
      recordsEqual(live.headers, proposed.headers)
    );
  }
  return false;
}

export function mcpConnectorProposalsEqual(
  left: McpConnectorProposal,
  right: McpConnectorProposal,
): boolean {
  return (
    left.proposalId === right.proposalId &&
    left.id === right.id &&
    left.name === right.name &&
    left.description === right.description &&
    left.reason === right.reason &&
    left.docsUrl === right.docsUrl &&
    left.catalogId === right.catalogId &&
    left.registrySource === right.registrySource &&
    left.registryServerName === right.registryServerName &&
    left.registryVersion === right.registryVersion &&
    left.replacesExisting === right.replacesExisting &&
    left.threadId === right.threadId &&
    JSON.stringify(left.transport) === JSON.stringify(right.transport)
  );
}

interface McpConnectorProposalSecretInputs {
  readonly bearerToken?: string;
  readonly keepExistingBearer?: boolean;
  readonly secretHeaders?: Readonly<Record<string, string>>;
  readonly keepExistingSecretHeaders?: ReadonlyArray<string>;
  readonly secretEnv?: Readonly<Record<string, string>>;
  readonly keepExistingSecretEnv?: ReadonlyArray<string>;
}

function mcpConnectorProposalToUpsertInput(
  proposal: McpConnectorProposal,
  options?: {
    readonly enabled?: boolean;
    readonly secrets?: McpConnectorProposalSecretInputs;
  },
): McpConnectorUpsertInput {
  const secrets = options?.secrets;
  const source =
    proposal.catalogId !== undefined
      ? ("catalog" as const)
      : proposal.registrySource !== undefined
        ? ("registry" as const)
        : ("custom" as const);

  let transport: McpConnectorUpsertInput["transport"];
  if (proposal.transport.kind === "stdio") {
    const secretEnv: Record<string, McpConnectorSecretValueInput> = {};
    const keepKeys = new Set(secrets?.keepExistingSecretEnv ?? []);
    for (const slot of proposal.transport.secretEnv ?? []) {
      const value = secrets?.secretEnv?.[slot.key]?.trim() ?? "";
      if (value.length > 0) {
        secretEnv[slot.key] = { kind: "literal", value };
      } else if (keepKeys.has(slot.key)) {
        secretEnv[slot.key] = { kind: "keep" };
      }
    }
    for (const [key, rawValue] of Object.entries(secrets?.secretEnv ?? {})) {
      if (key in secretEnv) continue;
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) {
        secretEnv[key] = { kind: "literal", value: trimmed };
      }
    }
    transport = {
      kind: "stdio",
      command: proposal.transport.command,
      args: [...proposal.transport.args],
      ...(proposal.transport.cwd !== undefined ? { cwd: proposal.transport.cwd } : {}),
      ...(proposal.transport.env !== undefined ? { env: { ...proposal.transport.env } } : {}),
      ...(Object.keys(secretEnv).length > 0 ? { secretEnv } : {}),
    };
  } else {
    const secretHeaders: Record<string, McpConnectorSecretValueInput> = {};
    const keepKeys = new Set(secrets?.keepExistingSecretHeaders ?? []);
    for (const slot of proposal.transport.secretHeaders ?? []) {
      const value = secrets?.secretHeaders?.[slot.key]?.trim() ?? "";
      if (value.length > 0) {
        secretHeaders[slot.key] = { kind: "literal", value };
      } else if (keepKeys.has(slot.key)) {
        secretHeaders[slot.key] = { kind: "keep" };
      }
    }
    for (const [key, rawValue] of Object.entries(secrets?.secretHeaders ?? {})) {
      if (key in secretHeaders) continue;
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) {
        secretHeaders[key] = { kind: "literal", value: trimmed };
      }
    }
    const bearerValue = secrets?.bearerToken?.trim() ?? "";
    const bearerToken: McpConnectorSecretValueInput | undefined =
      bearerValue.length > 0
        ? { kind: "literal", value: bearerValue }
        : secrets?.keepExistingBearer
          ? { kind: "keep" }
          : undefined;

    transport = {
      kind: "http",
      url: proposal.transport.url,
      authMode: proposal.transport.authMode,
      ...(proposal.transport.headers !== undefined
        ? { headers: { ...proposal.transport.headers } }
        : {}),
      ...(Object.keys(secretHeaders).length > 0 ? { secretHeaders } : {}),
      ...(bearerToken !== undefined ? { bearerToken } : {}),
      ...(proposal.transport.oauth !== undefined ? { oauth: proposal.transport.oauth } : {}),
    };
  }

  return {
    id: proposal.id,
    name: proposal.name,
    ...(proposal.description !== undefined ? { description: proposal.description } : {}),
    ...(proposal.docsUrl !== undefined ? { docsUrl: proposal.docsUrl } : {}),
    enabled: options?.enabled ?? true,
    source,
    ...(proposal.catalogId !== undefined ? { catalogId: proposal.catalogId } : {}),
    ...(proposal.registrySource !== undefined ? { registrySource: proposal.registrySource } : {}),
    ...(proposal.registryServerName !== undefined
      ? { registryServerName: proposal.registryServerName }
      : {}),
    ...(proposal.registryVersion !== undefined
      ? { registryVersion: proposal.registryVersion }
      : {}),
    transport,
  };
}

export type ConnectorProposalCardStatus =
  | "pending"
  | "connecting"
  | "connected"
  | "auth_required"
  | "error"
  | "disconnected"
  | "disabled";

export interface ConnectorProposalState {
  readonly status: ConnectorProposalCardStatus;
  readonly connector: McpConnectorView | null;
  readonly isUpdate: boolean;
}

export function resolveConnectorProposalState(
  proposal: McpConnectorProposal,
  connectors: ReadonlyArray<McpConnectorView> | null | undefined,
  options?: { readonly approvedLocally?: boolean },
): ConnectorProposalState {
  if (!connectors || connectors.length === 0) {
    return { status: "pending", connector: null, isUpdate: false };
  }
  const connector = connectors.find((candidate) => candidate.id === proposal.id) ?? null;
  if (connector === null) {
    return { status: "pending", connector: null, isUpdate: false };
  }
  if (
    proposal.replacesExisting === true &&
    options?.approvedLocally !== true &&
    !connectorTransportMatchesProposal(connector.transport, proposal.transport)
  ) {
    return { status: "pending", connector, isUpdate: true };
  }
  if (!connector.enabled || connector.status === "disabled") {
    return { status: "disabled", connector, isUpdate: false };
  }
  return {
    status: connector.status,
    connector,
    isUpdate: false,
  };
}

export function formatConnectorCommandPreview(
  command: string,
  args: ReadonlyArray<string>,
): string {
  if (args.length === 0) return command;
  const formattedArgs = args.map((arg) =>
    arg.length === 0 || /[\s"'\\]/.test(arg)
      ? `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
      : arg,
  );
  return `${command} ${formattedArgs.join(" ")}`;
}

export function missingRequiredConnectorSecrets(
  proposal: McpConnectorProposal,
  existingConnector: McpConnectorView | null,
  values: {
    readonly bearerToken: string;
    readonly secretValues: Readonly<Record<string, string>>;
  },
): ReadonlyArray<string> {
  const missing: Array<string> = [];
  if (proposal.transport.kind === "stdio") {
    const configuredKeys = new Set(
      existingConnector?.transport.kind === "stdio"
        ? existingConnector.transport.secretEnvKeys
            .filter((slot) => slot.configured)
            .map((slot) => slot.key)
        : [],
    );
    for (const slot of proposal.transport.secretEnv ?? []) {
      const required = slot.required !== false;
      if (!required) continue;
      const provided = values.secretValues[slot.key]?.trim() ?? "";
      if (provided.length === 0 && !configuredKeys.has(slot.key)) {
        missing.push(slot.key);
      }
    }
    return missing;
  }

  const existingHttp =
    existingConnector?.transport.kind === "http" ? existingConnector.transport : null;
  if (proposal.transport.authMode === "bearer") {
    if (values.bearerToken.trim().length === 0 && existingHttp?.bearerConfigured !== true) {
      missing.push("Bearer token");
    }
  }
  const configuredHeaders = new Set(
    existingHttp
      ? existingHttp.secretHeaderKeys.filter((slot) => slot.configured).map((slot) => slot.key)
      : [],
  );
  for (const slot of proposal.transport.secretHeaders ?? []) {
    const required = slot.required !== false;
    if (!required) continue;
    const provided = values.secretValues[slot.key]?.trim() ?? "";
    if (provided.length === 0 && !configuredHeaders.has(slot.key)) {
      missing.push(slot.key);
    }
  }
  return missing;
}

export function buildConnectorUpsertFromProposal(
  proposal: McpConnectorProposal,
  existingConnector: McpConnectorView | null,
  values: {
    readonly bearerToken: string;
    readonly secretValues: Readonly<Record<string, string>>;
  },
): McpConnectorUpsertInput {
  let secrets: McpConnectorProposalSecretInputs;
  if (proposal.transport.kind === "stdio") {
    const keepExistingSecretEnv =
      existingConnector?.transport.kind === "stdio"
        ? existingConnector.transport.secretEnvKeys
            .filter((slot) => slot.configured)
            .map((slot) => slot.key)
        : [];
    secrets = {
      secretEnv: values.secretValues,
      keepExistingSecretEnv,
    };
  } else {
    const existingHttp =
      existingConnector?.transport.kind === "http" ? existingConnector.transport : null;
    const keepExistingSecretHeaders = existingHttp
      ? existingHttp.secretHeaderKeys.filter((slot) => slot.configured).map((slot) => slot.key)
      : [];
    secrets = {
      bearerToken: values.bearerToken,
      keepExistingBearer: existingHttp?.bearerConfigured === true,
      secretHeaders: values.secretValues,
      keepExistingSecretHeaders,
    };
  }
  return mcpConnectorProposalToUpsertInput(proposal, { enabled: true, secrets });
}
