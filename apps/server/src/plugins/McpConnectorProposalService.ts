import {
  CommandId,
  MCP_CONNECTOR_ID_PATTERN,
  type McpConnectorApproveProposalInput,
  type McpConnectorApproveProposalResult,
  type McpConnectorId,
  type McpConnectorProposal,
  type McpConnectorProposalSecretSlot,
  type McpConnectorProposalTransport,
  type McpConnectorView,
  type McpRegistrySource,
  MessageId,
  PluginError,
  type ThreadId,
} from "@t3tools/contracts";
import {
  CONNECTOR_PROPOSAL_ARG_MAX_LENGTH,
  CONNECTOR_PROPOSAL_COMMAND_MAX_LENGTH,
  CONNECTOR_PROPOSAL_CWD_MAX_LENGTH,
  CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH,
  CONNECTOR_PROPOSAL_DOCS_URL_MAX_LENGTH,
  CONNECTOR_PROPOSAL_MAX_ARGS,
  CONNECTOR_PROPOSAL_MAX_RECORD_ENTRIES,
  CONNECTOR_PROPOSAL_MAX_SECRET_SLOTS,
  CONNECTOR_PROPOSAL_NAME_MAX_LENGTH,
  CONNECTOR_PROPOSAL_REASON_MAX_LENGTH,
  CONNECTOR_PROPOSAL_RECORD_VALUE_MAX_LENGTH,
  CONNECTOR_PROPOSAL_URL_MAX_LENGTH,
} from "@t3tools/shared/connectorProposal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHubService from "./McpHubService.ts";
import { hasUnresolvedUrlTemplateVariable, sanitizeSafeHttpsUrl } from "./McpRegistrySchema.ts";

const SENSITIVE_HEADER_PATTERN =
  /^(?:authorization|proxy-authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie)$|(?:token|secret|apikey|api_key|api-key|password|passwd|auth)/i;
const SENSITIVE_ENV_PATTERN =
  /(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE|PAT)$/i;

export interface ProposeMcpConnectorInput {
  readonly proposalId: string;
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly reason?: string;
  readonly docsUrl?: string;
  readonly catalogId?: string;
  readonly registrySource?: McpRegistrySource;
  readonly registryServerName?: string;
  readonly registryVersion?: string;
  readonly threadId?: ThreadId;
  readonly transport: McpConnectorProposalTransport;
}

export interface ProposeMcpConnectorResult {
  readonly connectorProposal: McpConnectorProposal;
  readonly alreadyConfigured: boolean;
}

export class McpConnectorProposalService extends Context.Service<
  McpConnectorProposalService,
  {
    readonly propose: (
      input: ProposeMcpConnectorInput,
    ) => Effect.Effect<ProposeMcpConnectorResult, PluginError>;
    readonly approve: (
      input: McpConnectorApproveProposalInput,
      options?: { readonly allowThreadWake?: boolean },
    ) => Effect.Effect<McpConnectorApproveProposalResult, PluginError>;
  }
>()("t3/plugins/McpConnectorProposalService") {}

function invalidInput(message: string): PluginError {
  return new PluginError({ code: "invalid_input", message });
}

function slugifyConnectorId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
}

function parseSafeHttpUrl(raw: string): URL | undefined {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function normalizeSecretSlots(
  slots: ReadonlyArray<McpConnectorProposalSecretSlot> | undefined,
  fieldName: string,
): Effect.Effect<ReadonlyArray<McpConnectorProposalSecretSlot> | undefined, PluginError> {
  if (slots === undefined || slots.length === 0) return Effect.undefined;
  if (slots.length > CONNECTOR_PROPOSAL_MAX_SECRET_SLOTS) {
    return Effect.fail(
      invalidInput(
        `${fieldName} cannot declare more than ${CONNECTOR_PROPOSAL_MAX_SECRET_SLOTS} entries.`,
      ),
    );
  }
  const seen = new Set<string>();
  const normalized: Array<McpConnectorProposalSecretSlot> = [];
  for (const slot of slots) {
    const key = slot.key.trim();
    if (!key || key.length > 128) {
      return Effect.fail(invalidInput(`${fieldName} contains an invalid key '${slot.key}'.`));
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const description = slot.description?.trim();
    if (
      description !== undefined &&
      description.length > CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH
    ) {
      return Effect.fail(
        invalidInput(
          `Description for ${fieldName} key '${key}' exceeds ${CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH} characters.`,
        ),
      );
    }
    normalized.push({
      key,
      ...(description ? { description } : {}),
      ...(slot.required !== undefined ? { required: slot.required } : {}),
    });
  }
  return Effect.succeed(normalized.length > 0 ? normalized : undefined);
}

function validatePlainRecord(
  record: Readonly<Record<string, string>> | undefined,
  options: {
    readonly fieldName: string;
    readonly secretFieldName: string;
    readonly sensitivePattern: RegExp;
  },
): Effect.Effect<Record<string, string> | undefined, PluginError> {
  if (record === undefined) return Effect.undefined;
  const entries = Object.entries(record);
  if (entries.length === 0) return Effect.undefined;
  if (entries.length > CONNECTOR_PROPOSAL_MAX_RECORD_ENTRIES) {
    return Effect.fail(
      invalidInput(
        `${options.fieldName} cannot contain more than ${CONNECTOR_PROPOSAL_MAX_RECORD_ENTRIES} entries.`,
      ),
    );
  }
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!key || key.length > 128) {
      return Effect.fail(invalidInput(`${options.fieldName} contains an invalid key.`));
    }
    if (rawValue.length > CONNECTOR_PROPOSAL_RECORD_VALUE_MAX_LENGTH) {
      return Effect.fail(
        invalidInput(
          `Value for ${options.fieldName} key '${key}' exceeds ${CONNECTOR_PROPOSAL_RECORD_VALUE_MAX_LENGTH} characters.`,
        ),
      );
    }
    if (rawValue.trim().length > 0 && options.sensitivePattern.test(key)) {
      return Effect.fail(
        invalidInput(
          `Do not pass secret value '${key}' in plaintext ${options.fieldName}. Declare '${key}' in ${options.secretFieldName} so the user can enter it securely in the approval card.`,
        ),
      );
    }
    normalized[key] = rawValue;
  }
  return Effect.succeed(normalized);
}

function buildWakePayload(connector: McpConnectorView): {
  readonly text: string;
  readonly summary: string;
  readonly outcome: "completed" | "failed";
} {
  if (connector.status === "connected") {
    const toolWord = connector.toolCount === 1 ? "tool" : "tools";
    const sampleNames = connector.tools.slice(0, 8).map((tool) => tool.proxyToolName);
    const sampleText =
      sampleNames.length > 0
        ? ` (${sampleNames.join(", ")}${connector.toolCount > sampleNames.length ? ", ..." : ""})`
        : "";
    return {
      text: `The user approved and enabled MCP connector "${connector.name}" (id: "${connector.id}"). It is now connected with ${connector.toolCount} ${toolWord}${sampleText}. You can immediately discover and call its tools with tool_search and tool_call in this conversation.`,
      summary: `Connected ${connector.name} (${connector.toolCount} ${toolWord})`,
      outcome: "completed",
    };
  }
  const detail = connector.errorMessage?.trim() || "could not establish a connection";
  return {
    text: `The user approved MCP connector "${connector.name}" (id: "${connector.id}"), but connecting failed: ${detail}. Please diagnose the error and help fix the configuration.`,
    summary: `Failed to connect ${connector.name}`,
    outcome: "failed",
  };
}

const make = Effect.fn("McpConnectorProposalService.make")(function* () {
  const mcpHub = yield* McpHubService.McpHubService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const path = yield* Path.Path;

  const propose: McpConnectorProposalService["Service"]["propose"] = Effect.fn(
    "McpConnectorProposalService.propose",
  )(function* (input) {
    const name = input.name.trim();
    if (!name || name.length > CONNECTOR_PROPOSAL_NAME_MAX_LENGTH) {
      return yield* invalidInput(
        `Connector name must be between 1 and ${CONNECTOR_PROPOSAL_NAME_MAX_LENGTH} characters.`,
      );
    }

    const rawId = input.id !== undefined ? input.id.trim().toLowerCase() : slugifyConnectorId(name);
    if (!MCP_CONNECTOR_ID_PATTERN.test(rawId)) {
      return yield* invalidInput(
        `Invalid connector id '${rawId}'. Use lowercase letters, numbers, hyphens, or underscores (1-48 chars, starting with a letter or digit).`,
      );
    }
    const id = rawId as McpConnectorId;

    const description = input.description?.trim();
    if (
      description !== undefined &&
      description.length > CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH
    ) {
      return yield* invalidInput(
        `Description exceeds ${CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH} characters.`,
      );
    }

    const reason = input.reason?.trim();
    if (reason !== undefined && reason.length > CONNECTOR_PROPOSAL_REASON_MAX_LENGTH) {
      return yield* invalidInput(
        `Reason exceeds ${CONNECTOR_PROPOSAL_REASON_MAX_LENGTH} characters.`,
      );
    }

    let docsUrl: string | undefined;
    if (input.docsUrl !== undefined && input.docsUrl.trim().length > 0) {
      const trimmedDocs = input.docsUrl.trim();
      if (trimmedDocs.length > CONNECTOR_PROPOSAL_DOCS_URL_MAX_LENGTH) {
        return yield* invalidInput(
          `docsUrl exceeds ${CONNECTOR_PROPOSAL_DOCS_URL_MAX_LENGTH} characters.`,
        );
      }
      docsUrl = sanitizeSafeHttpsUrl(trimmedDocs);
      if (docsUrl === undefined) {
        return yield* invalidInput("docsUrl must be a valid https:// URL.");
      }
    }

    let transport: McpConnectorProposalTransport;
    if (input.transport.kind === "stdio") {
      const command = input.transport.command.trim();
      if (
        !command ||
        command.includes("\0") ||
        command.length > CONNECTOR_PROPOSAL_COMMAND_MAX_LENGTH
      ) {
        return yield* invalidInput("Stdio MCP command is empty or invalid.");
      }
      if (input.transport.args.length > CONNECTOR_PROPOSAL_MAX_ARGS) {
        return yield* invalidInput(
          `Stdio MCP args cannot exceed ${CONNECTOR_PROPOSAL_MAX_ARGS} items.`,
        );
      }
      const args: Array<string> = [];
      for (const arg of input.transport.args) {
        if (arg.includes("\0") || arg.length > CONNECTOR_PROPOSAL_ARG_MAX_LENGTH) {
          return yield* invalidInput("Stdio MCP args contain an invalid or oversized argument.");
        }
        args.push(arg);
      }
      const cwd = input.transport.cwd?.trim();
      if (cwd !== undefined && cwd.length > 0) {
        if (cwd.length > CONNECTOR_PROPOSAL_CWD_MAX_LENGTH || !path.isAbsolute(cwd)) {
          return yield* invalidInput("Stdio MCP working directory must be an absolute path.");
        }
      }
      const env = yield* validatePlainRecord(input.transport.env, {
        fieldName: "env",
        secretFieldName: "secretEnv",
        sensitivePattern: SENSITIVE_ENV_PATTERN,
      });
      const secretEnv = yield* normalizeSecretSlots(input.transport.secretEnv, "secretEnv");
      transport = {
        kind: "stdio",
        command,
        args,
        ...(cwd ? { cwd } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(secretEnv !== undefined ? { secretEnv } : {}),
      };
    } else {
      const url = input.transport.url.trim();
      if (!url || url.length > CONNECTOR_PROPOSAL_URL_MAX_LENGTH) {
        return yield* invalidInput("Remote MCP connector URL is empty or too long.");
      }
      if (hasUnresolvedUrlTemplateVariable(url)) {
        return yield* invalidInput(
          "Fill in all URL template variables (such as {tenant}) before proposing this connector.",
        );
      }
      if (parseSafeHttpUrl(url) === undefined) {
        return yield* invalidInput(
          `Remote MCP connector URL must be a valid http:// or https:// URL: '${url}'.`,
        );
      }
      const headers = yield* validatePlainRecord(input.transport.headers, {
        fieldName: "headers",
        secretFieldName: "secretHeaders",
        sensitivePattern: SENSITIVE_HEADER_PATTERN,
      });
      const secretHeaders = yield* normalizeSecretSlots(
        input.transport.secretHeaders,
        "secretHeaders",
      );
      const bearerDescription = input.transport.bearerDescription?.trim();
      if (
        bearerDescription !== undefined &&
        bearerDescription.length > CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH
      ) {
        return yield* invalidInput(
          `bearerDescription exceeds ${CONNECTOR_PROPOSAL_DESCRIPTION_MAX_LENGTH} characters.`,
        );
      }
      transport = {
        kind: "http",
        url,
        authMode: input.transport.authMode,
        ...(headers !== undefined ? { headers } : {}),
        ...(secretHeaders !== undefined ? { secretHeaders } : {}),
        ...(bearerDescription ? { bearerDescription } : {}),
        ...(input.transport.oauth !== undefined ? { oauth: input.transport.oauth } : {}),
      };
    }

    const { connectors } = yield* mcpHub.list();
    const alreadyConfigured = connectors.some((candidate) => candidate.id === id);

    const connectorProposal: McpConnectorProposal = {
      proposalId: input.proposalId,
      id,
      name,
      ...(description ? { description } : {}),
      ...(reason ? { reason } : {}),
      ...(docsUrl !== undefined ? { docsUrl } : {}),
      ...(input.catalogId !== undefined ? { catalogId: input.catalogId } : {}),
      ...(input.registrySource !== undefined ? { registrySource: input.registrySource } : {}),
      ...(input.registryServerName !== undefined
        ? { registryServerName: input.registryServerName }
        : {}),
      ...(input.registryVersion !== undefined ? { registryVersion: input.registryVersion } : {}),
      ...(alreadyConfigured ? { replacesExisting: true } : {}),
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      transport,
    };

    return { connectorProposal, alreadyConfigured };
  });

  const approve: McpConnectorProposalService["Service"]["approve"] = Effect.fn(
    "McpConnectorProposalService.approve",
  )(function* (input, options) {
    const connector = yield* mcpHub.upsert(input.connector);
    const shouldWake =
      options?.allowThreadWake !== false &&
      input.wakeAgent !== false &&
      input.threadId !== undefined &&
      connector.status !== "auth_required" &&
      connector.status !== "disabled";

    if (!shouldWake || input.threadId === undefined) {
      return { connector, wokeThread: false };
    }

    const threadId = input.threadId;
    const shell = yield* threadManagement.getThreadShell(threadId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not load thread shell to wake after connector approval.", {
          threadId,
          connectorId: connector.id,
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
      return { connector, wokeThread: false };
    }

    const wake = buildWakePayload(connector);
    const wakeKey = `${input.proposalId}:${connector.status === "connected" ? "connected" : "failed"}`;
    const wokeThread = yield* threadManagement
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`connector-proposal:${wakeKey}`),
        threadId,
        messageId: MessageId.make(`message:connector-proposal:${wakeKey}`),
        text: wake.text,
        notification: {
          source: {
            kind: "connector",
            connectorId: connector.id,
            connectorName: connector.name,
            ...(connector.status === "connected" ? { toolCount: connector.toolCount } : {}),
          },
          outcome: wake.outcome,
          summary: wake.summary,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logWarning("Could not wake thread after connector approval.", {
            threadId,
            connectorId: connector.id,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );

    return { connector, wokeThread };
  });

  return McpConnectorProposalService.of({ propose, approve });
});

export const layer = Layer.effect(McpConnectorProposalService, make());
