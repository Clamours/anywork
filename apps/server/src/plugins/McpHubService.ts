import {
  McpConnectorAuthMode,
  McpConnectorId,
  type McpConnectorDeleteInput,
  type McpConnectorDiscoverLocalInput,
  type McpConnectorDiscoverLocalResult,
  type McpConnectorImportLocalInput,
  type McpConnectorImportLocalResult,
  type McpConnectorImportLocalSkipped,
  type McpConnectorListResult,
  type McpConnectorOAuthCancelInput,
  type McpConnectorOAuthCompleteInput,
  McpConnectorOAuthConfig,
  type McpConnectorOAuthDisconnectInput,
  type McpConnectorOAuthStartInput,
  type McpConnectorOAuthStartResult,
  type McpConnectorOAuthWaitInput,
  type McpConnectorRefreshInput,
  type McpConnectorSecretSlotView,
  type McpConnectorSecretValueInput,
  type McpConnectorSetEnabledInput,
  McpConnectorSourceKind,
  type McpConnectorStatus,
  type McpConnectorToolSummary,
  type McpConnectorTransportView,
  type McpConnectorUpsertInput,
  type McpConnectorView,
  McpRegistrySource,
  PluginError,
  PluginId,
  SecretReference,
  type ThreadId,
} from "@t3tools/contracts";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { MCP_APP_OUTPUT_KEY, mcpAppToolResourceUri } from "@t3tools/shared/mcpApp";
import { buildMcpHubProxyToolName, isRecordObject, mcpHubServerId } from "@t3tools/shared/mcpHub";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { snapshotMcpApp } from "../mcpApps/McpAppSnapshot.ts";
import {
  discoverLocalMcpServers,
  type DiscoverLocalMcpOptions,
} from "./LocalMcpConfigDiscovery.ts";
import {
  MCP_CONNECTOR_CATALOG,
  resolveDefaultCatalogOAuthClientId,
} from "./McpConnectorCatalog.ts";
import * as McpOAuthClient from "./McpOAuthClient.ts";
import { hasUnresolvedUrlTemplateVariable, sanitizeSafeHttpsUrl } from "./McpRegistrySchema.ts";
import {
  connectHttpUpstreamMcp,
  connectStdioUpstreamMcp,
  isUpstreamMcpUnauthorizedError,
  type UpstreamCallToolResult,
  type UpstreamMcpSession,
  type UpstreamMcpTool,
  UpstreamMcpUnauthorizedError,
  type UpstreamReadResourceResult,
} from "./McpUpstreamClient.ts";

const StoredSecretBinding = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("literal"),
  }),
  Schema.Struct({
    kind: Schema.Literal("reference"),
    reference: SecretReference,
  }),
]);
type StoredSecretBinding = typeof StoredSecretBinding.Type;

const StoredHttpTransport = Schema.Struct({
  kind: Schema.Literal("http"),
  url: Schema.String,
  authMode: McpConnectorAuthMode,
  headers: Schema.Record(Schema.String, Schema.String),
  secretHeaders: Schema.Record(Schema.String, StoredSecretBinding),
  bearer: Schema.optional(StoredSecretBinding),
  oauth: Schema.optional(McpConnectorOAuthConfig),
});

const StoredStdioTransport = Schema.Struct({
  kind: Schema.Literal("stdio"),
  command: Schema.String,
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
  secretEnv: Schema.Record(Schema.String, StoredSecretBinding),
});

const StoredConnectorRecord = Schema.Struct({
  id: McpConnectorId,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  iconSlug: Schema.optional(Schema.String),
  iconUrl: Schema.optional(Schema.String),
  darkIconUrl: Schema.optional(Schema.String),
  docsUrl: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  source: McpConnectorSourceKind,
  catalogId: Schema.optional(Schema.String),
  registrySource: Schema.optional(McpRegistrySource),
  registryServerName: Schema.optional(Schema.String),
  registryVersion: Schema.optional(Schema.String),
  pluginId: Schema.optional(PluginId),
  transport: Schema.Union([StoredHttpTransport, StoredStdioTransport]),
  updatedAt: Schema.String,
});
type StoredConnectorRecord = typeof StoredConnectorRecord.Type;

const StoredConnectorsFile = Schema.Struct({
  version: Schema.Literal(1),
  connectors: Schema.Array(StoredConnectorRecord),
});

const decodeStoredConnectors = Schema.decodeUnknownOption(
  fromJsonStringPretty(StoredConnectorsFile),
);
const encodeStoredConnectors = Schema.encodeSync(fromJsonStringPretty(StoredConnectorsFile));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isPluginError = Schema.is(PluginError);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function connectorSecretSlotName(
  connectorId: string,
  kind: "bearer" | "header" | "env",
  key: string,
): string {
  const idPart = Buffer.from(connectorId, "utf8").toString("base64url");
  const keyPart = Buffer.from(key, "utf8").toString("base64url");
  return `mcp-hub-${idPart}-${kind}-${keyPart}`;
}

interface LiveConnectorState {
  readonly status: McpConnectorStatus;
  readonly errorMessage?: string;
  readonly tools: ReadonlyArray<UpstreamMcpTool>;
  readonly session?: UpstreamMcpSession;
  readonly scope?: Scope.Closeable;
  readonly lastSyncedAt?: string;
}

export interface ActiveProxyToolDescriptor {
  readonly connectorId: McpConnectorId;
  readonly connectorName: string;
  readonly proxyToolName: string;
  readonly upstreamTool: UpstreamMcpTool;
  readonly searchDescription: string;
}

export interface PluginConnectorSpec {
  readonly id: McpConnectorId;
  readonly name: string;
  readonly description?: string;
  readonly enabled: boolean;
  readonly transport: McpConnectorUpsertInput["transport"];
}

export type McpHubToolContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly data: Uint8Array };

export interface McpHubToolCallOutcome {
  readonly isError: boolean;
  readonly content: ReadonlyArray<McpHubToolContentBlock>;
  readonly structuredContent?: unknown;
}

export interface McpHubProxyToolRegistration {
  readonly connectorId: McpConnectorId;
  readonly proxyToolName: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
  readonly _meta?: Record<string, unknown>;
  readonly isEnabled: () => boolean;
  readonly execute: (input: {
    readonly args: Record<string, unknown>;
    readonly threadId: ThreadId | undefined;
  }) => Effect.Effect<McpHubToolCallOutcome>;
}

export interface McpHubToolRegistrar {
  readonly registerTool: (registration: McpHubProxyToolRegistration) => Effect.Effect<void>;
  readonly notifyToolsChanged: () => Effect.Effect<void>;
}

export class McpHubService extends Context.Service<
  McpHubService,
  {
    readonly list: () => Effect.Effect<McpConnectorListResult, PluginError>;
    readonly subscribeList: () => Stream.Stream<McpConnectorListResult, PluginError>;
    readonly upsert: (
      input: McpConnectorUpsertInput,
    ) => Effect.Effect<McpConnectorView, PluginError>;
    readonly remove: (input: McpConnectorDeleteInput) => Effect.Effect<void, PluginError>;
    readonly setEnabled: (
      input: McpConnectorSetEnabledInput,
    ) => Effect.Effect<McpConnectorView, PluginError>;
    readonly refresh: (
      input: McpConnectorRefreshInput,
    ) => Effect.Effect<McpConnectorListResult, PluginError>;
    readonly startOAuth: (
      input: McpConnectorOAuthStartInput,
    ) => Effect.Effect<McpConnectorOAuthStartResult, PluginError>;
    readonly waitOAuth: (
      input: McpConnectorOAuthWaitInput,
    ) => Effect.Effect<McpConnectorView, PluginError>;
    readonly cancelOAuth: (input: McpConnectorOAuthCancelInput) => Effect.Effect<void, PluginError>;
    readonly completeOAuth: (
      input: McpConnectorOAuthCompleteInput,
    ) => Effect.Effect<McpConnectorView, PluginError>;
    readonly disconnectOAuth: (
      input: McpConnectorOAuthDisconnectInput,
    ) => Effect.Effect<McpConnectorView, PluginError>;
    readonly discoverLocal: (
      input: McpConnectorDiscoverLocalInput,
    ) => Effect.Effect<McpConnectorDiscoverLocalResult, PluginError>;
    readonly importLocal: (
      input: McpConnectorImportLocalInput,
    ) => Effect.Effect<McpConnectorImportLocalResult, PluginError>;

    readonly upsertPluginConnectors: (
      pluginId: PluginId,
      specs: ReadonlyArray<PluginConnectorSpec>,
    ) => Effect.Effect<ReadonlyArray<McpConnectorId>, PluginError>;
    readonly setPluginConnectorsEnabled: (
      pluginId: PluginId,
      enabled: boolean,
    ) => Effect.Effect<void, PluginError>;
    readonly removePluginConnectors: (pluginId: PluginId) => Effect.Effect<void, PluginError>;

    readonly attachToolRegistrar: (registrar: McpHubToolRegistrar) => Effect.Effect<void>;
    readonly listActiveProxyTools: () => Effect.Effect<ReadonlyArray<ActiveProxyToolDescriptor>>;
    readonly listReadOnlyProxyToolNames: () => Effect.Effect<ReadonlyArray<string>>;
    readonly isProxyToolActive: (proxyToolName: string) => Effect.Effect<boolean>;

    readonly findConnectorTool: (
      connectorId: string,
      toolName: string,
    ) => Effect.Effect<UpstreamMcpTool | undefined>;
    readonly callConnectorTool: (
      connectorId: string,
      toolName: string,
      args: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<UpstreamCallToolResult, PluginError>;
    readonly readConnectorResource: (
      connectorId: string,
      uri: string,
    ) => Effect.Effect<UpstreamReadResourceResult, PluginError>;
    readonly reloadFromDisk?: () => Effect.Effect<void>;
  }
>()("t3/plugins/McpHubService") {}

function validateConnectorTransport(
  transport: McpConnectorUpsertInput["transport"],
  path: Path.Path,
): Effect.Effect<void, PluginError> {
  if (transport.kind === "http") {
    if (hasUnresolvedUrlTemplateVariable(transport.url)) {
      return Effect.fail(
        new PluginError({
          code: "invalid_input",
          message: "Fill in all URL template variables (such as {tenant}) before saving.",
        }),
      );
    }
    try {
      const parsed = new URL(transport.url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return Effect.fail(
          new PluginError({
            code: "invalid_input",
            message: "Remote MCP connector URL must use http:// or https://.",
          }),
        );
      }
    } catch {
      return Effect.fail(
        new PluginError({
          code: "invalid_input",
          message: `Invalid MCP server URL: '${transport.url}'.`,
        }),
      );
    }
    return Effect.void;
  }
  if (transport.command.includes("\0")) {
    return Effect.fail(
      new PluginError({
        code: "invalid_input",
        message: "Stdio MCP command contains invalid characters.",
      }),
    );
  }
  if (transport.cwd && !path.isAbsolute(transport.cwd)) {
    return Effect.fail(
      new PluginError({
        code: "invalid_input",
        message: "Stdio MCP working directory must be an absolute path.",
      }),
    );
  }
  return Effect.void;
}

function summarizeUpstreamTool(
  connectorId: string,
  tool: UpstreamMcpTool,
): McpConnectorToolSummary {
  const uiResourceUri = mcpAppToolResourceUri(tool._meta);
  const readOnly =
    tool.annotations && typeof tool.annotations.readOnlyHint === "boolean"
      ? tool.annotations.readOnlyHint
      : undefined;
  return {
    name: tool.name,
    proxyToolName: buildMcpHubProxyToolName(connectorId, tool.name),
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    ...(tool.description !== undefined ? { description: tool.description } : {}),
    ...(readOnly !== undefined ? { readOnly } : {}),
    hasUiApp: uiResourceUri !== undefined,
    ...(uiResourceUri !== undefined ? { uiResourceUri } : {}),
  };
}

function toMcpCallToolContent(blocks: ReadonlyArray<unknown>): Array<McpHubToolContentBlock> {
  const result: Array<McpHubToolContentBlock> = [];
  for (const block of blocks) {
    if (!isRecordObject(block) || typeof block.type !== "string") continue;
    if (block.type === "text" && typeof block.text === "string") {
      result.push({ type: "text", text: block.text });
    } else if (
      block.type === "image" &&
      typeof block.mimeType === "string" &&
      typeof block.data === "string"
    ) {
      result.push({
        type: "image",
        mimeType: block.mimeType,
        data: new Uint8Array(Buffer.from(block.data, "base64")),
      });
    } else {
      result.push({ type: "text", text: encodeUnknownJson(block) });
    }
  }
  return result;
}

export interface McpHubOptions {
  readonly fetchImplementation?: typeof fetch;
  readonly localDiscoveryOptions?: Omit<DiscoverLocalMcpOptions, "spaceRoots">;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

const make = Effect.fn("McpHubService.make")(function* (options: McpHubOptions = {}) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const oauthClient = yield* McpOAuthClient.McpOAuthClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const secretResolverOption = yield* Effect.serviceOption(SecretResolverCore.SecretResolver);

  const pluginsDir = path.join(serverConfig.stateDir, "plugins");
  const connectorsFilePath = path.join(pluginsDir, "connectors.json");

  const recordsRef = yield* Ref.make<ReadonlyMap<McpConnectorId, StoredConnectorRecord>>(new Map());
  const liveRef = yield* Ref.make<ReadonlyMap<McpConnectorId, LiveConnectorState>>(new Map());
  const proxyToolsRef = yield* Ref.make<ReadonlyMap<string, ActiveProxyToolDescriptor>>(new Map());
  const activeProxyToolNames = new Set<string>();
  const registrarRef = yield* Ref.make<McpHubToolRegistrar | null>(null);
  const persistSemaphore = yield* Semaphore.make(1);
  const connectorSemaphores = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map());
  const changesPubSub = yield* PubSub.unbounded<void>();
  const publishConnectorsChanged = PubSub.publish(changesPubSub, undefined).pipe(Effect.ignore);

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const writeAtomic = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  const getConnectorSemaphore = Effect.fn("McpHubService.getConnectorSemaphore")(function* (
    id: string,
  ) {
    const existing = (yield* Ref.get(connectorSemaphores)).get(id);
    if (existing) return existing;
    const created = yield* Semaphore.make(1);
    yield* Ref.update(connectorSemaphores, (m) => new Map(m).set(id, created));
    return created;
  });

  const persistRecords = Effect.fn("McpHubService.persistRecords")(function* () {
    yield* persistSemaphore.withPermits(1)(
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(pluginsDir, { recursive: true });
        const records = [...(yield* Ref.get(recordsRef)).values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        const content = encodeStoredConnectors({ version: 1, connectors: records });
        yield* writeAtomic(connectorsFilePath, content);
      }).pipe(
        Effect.mapError(
          (cause) =>
            new PluginError({
              code: "internal_error",
              message: "Failed to save MCP connector configuration.",
              cause,
            }),
        ),
      ),
    );
  });

  const resolveBindingValue = Effect.fn("McpHubService.resolveBindingValue")(function* (
    connectorId: string,
    kind: "bearer" | "header" | "env",
    key: string,
    binding: StoredSecretBinding,
  ): Effect.fn.Return<string | undefined, PluginError> {
    if (binding.kind === "literal") {
      const bytes = yield* secretStore
        .get(connectorSecretSlotName(connectorId, kind, key))
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(bytes)) return undefined;
      const value = textDecoder.decode(bytes.value);
      return value.length > 0 ? value : undefined;
    }
    if (Option.isNone(secretResolverOption)) return undefined;
    const [resolved] = yield* secretResolverOption.value.read([binding.reference]);
    return resolved;
  });

  const writeSecretSlot = Effect.fn("McpHubService.writeSecretSlot")(function* (
    connectorId: string,
    kind: "bearer" | "header" | "env",
    key: string,
    input: McpConnectorSecretValueInput,
    existing: StoredSecretBinding | undefined,
  ): Effect.fn.Return<StoredSecretBinding | undefined, PluginError> {
    const slotName = connectorSecretSlotName(connectorId, kind, key);
    if (input.kind === "keep") {
      return existing;
    }
    if (input.kind === "reference") {
      yield* secretStore.remove(slotName).pipe(Effect.ignore);
      return { kind: "reference", reference: input.reference };
    }
    const trimmed = input.value;
    if (trimmed.length === 0) {
      yield* secretStore.remove(slotName).pipe(Effect.ignore);
      return undefined;
    }
    yield* secretStore.set(slotName, textEncoder.encode(trimmed)).pipe(
      Effect.mapError(
        (cause) =>
          new PluginError({
            code: "internal_error",
            message: `Failed to store secret '${key}' for connector '${connectorId}'.`,
            cause,
          }),
      ),
    );
    return { kind: "literal" };
  });

  const removeConnectorSecrets = Effect.fn("McpHubService.removeConnectorSecrets")(function* (
    record: StoredConnectorRecord,
  ) {
    if (record.transport.kind === "http") {
      yield* secretStore
        .remove(connectorSecretSlotName(record.id, "bearer", "token"))
        .pipe(Effect.ignore);
      for (const key of Object.keys(record.transport.secretHeaders)) {
        yield* secretStore
          .remove(connectorSecretSlotName(record.id, "header", key))
          .pipe(Effect.ignore);
      }
      yield* oauthClient.disconnect(record.id).pipe(Effect.ignore);
    } else {
      for (const key of Object.keys(record.transport.secretEnv)) {
        yield* secretStore
          .remove(connectorSecretSlotName(record.id, "env", key))
          .pipe(Effect.ignore);
      }
    }
  });

  const closeLiveSession = Effect.fn("McpHubService.closeLiveSession")(function* (
    connectorId: McpConnectorId,
  ) {
    const live = (yield* Ref.get(liveRef)).get(connectorId);
    if (live?.scope) {
      yield* Scope.close(live.scope, Exit.void).pipe(Effect.ignore);
    }
  });

  const executeUpstreamTool = Effect.fn("McpHubService.executeUpstreamTool")(function* (
    connectorId: McpConnectorId,
    upstreamToolName: string,
    args: Readonly<Record<string, unknown>>,
  ): Effect.fn.Return<UpstreamCallToolResult, PluginError> {
    const record = (yield* Ref.get(recordsRef)).get(connectorId);
    if (!record || !record.enabled) {
      return yield* new PluginError({
        code: "not_found",
        message: `Connector '${connectorId}' is disabled or no longer installed.`,
      });
    }
    let live = (yield* Ref.get(liveRef)).get(connectorId);
    if (!live?.session) {
      yield* connectConnectorInternal(connectorId);
      live = (yield* Ref.get(liveRef)).get(connectorId);
    }
    if (!live?.session) {
      return yield* new PluginError({
        code: "transport_error",
        message:
          live?.errorMessage ??
          `Connector '${record.name}' is not connected. Check its settings or sign in again.`,
      });
    }
    const attempt = yield* live.session.callTool(upstreamToolName, args).pipe(Effect.result);
    if (attempt._tag === "Success") return attempt.success;
    if (
      isUpstreamMcpUnauthorizedError(attempt.failure) ||
      (isPluginError(attempt.failure) && attempt.failure.code === "oauth_error")
    ) {
      yield* closeLiveSession(connectorId);
      yield* Ref.update(liveRef, (current) => {
        const next = new Map(current);
        const existing = next.get(connectorId);
        next.set(connectorId, {
          tools: existing?.tools ?? [],
          status: "auth_required",
          errorMessage: attempt.failure.message,
        });
        return next;
      });
      yield* publishConnectorsChanged;
      return yield* new PluginError({
        code: "oauth_error",
        message: `Connector '${record.name}' requires re-authentication.`,
      });
    }
    return yield* attempt.failure;
  });

  const readUpstreamResource = Effect.fn("McpHubService.readUpstreamResource")(function* (
    connectorId: McpConnectorId,
    uri: string,
  ): Effect.fn.Return<UpstreamReadResourceResult, PluginError> {
    const record = (yield* Ref.get(recordsRef)).get(connectorId);
    if (!record || !record.enabled) {
      return yield* new PluginError({
        code: "not_found",
        message: `Connector '${connectorId}' is disabled or no longer installed.`,
      });
    }
    let live = (yield* Ref.get(liveRef)).get(connectorId);
    if (!live?.session) {
      yield* connectConnectorInternal(connectorId);
      live = (yield* Ref.get(liveRef)).get(connectorId);
    }
    if (!live?.session) {
      return yield* new PluginError({
        code: "transport_error",
        message: live?.errorMessage ?? `Connector '${record.name}' is not connected.`,
      });
    }
    const attempt = yield* live.session.readResource(uri).pipe(Effect.result);
    if (attempt._tag === "Success") return attempt.success;
    if (
      isUpstreamMcpUnauthorizedError(attempt.failure) ||
      (isPluginError(attempt.failure) && attempt.failure.code === "oauth_error")
    ) {
      yield* closeLiveSession(connectorId);
      yield* Ref.update(liveRef, (current) => {
        const next = new Map(current);
        const existing = next.get(connectorId);
        next.set(connectorId, {
          tools: existing?.tools ?? [],
          status: "auth_required",
          errorMessage: attempt.failure.message,
        });
        return next;
      });
      yield* publishConnectorsChanged;
      return yield* new PluginError({
        code: "oauth_error",
        message: `Connector '${record.name}' requires authentication to read resources.`,
      });
    }
    return yield* attempt.failure;
  });

  const buildProxyToolRegistration = (
    descriptor: ActiveProxyToolDescriptor,
  ): McpHubProxyToolRegistration => {
    const { connectorId, connectorName, proxyToolName, upstreamTool } = descriptor;
    const uiResourceUri = mcpAppToolResourceUri(upstreamTool._meta);
    const rawAnnotations = upstreamTool.annotations ?? {};
    return {
      connectorId,
      proxyToolName,
      title:
        typeof upstreamTool.title === "string"
          ? `${connectorName}: ${upstreamTool.title}`
          : `${connectorName}: ${upstreamTool.name}`,
      description: descriptor.searchDescription,
      inputSchema: upstreamTool.inputSchema,
      annotations: {
        ...(typeof rawAnnotations.title === "string"
          ? { title: rawAnnotations.title }
          : { title: `${connectorName}: ${upstreamTool.name}` }),
        ...(typeof rawAnnotations.readOnlyHint === "boolean"
          ? { readOnlyHint: rawAnnotations.readOnlyHint }
          : {}),
        ...(typeof rawAnnotations.destructiveHint === "boolean"
          ? { destructiveHint: rawAnnotations.destructiveHint }
          : {}),
        ...(typeof rawAnnotations.idempotentHint === "boolean"
          ? { idempotentHint: rawAnnotations.idempotentHint }
          : {}),
        openWorldHint:
          typeof rawAnnotations.openWorldHint === "boolean" ? rawAnnotations.openWorldHint : true,
      },
      ...(upstreamTool._meta !== undefined ? { _meta: upstreamTool._meta } : {}),
      isEnabled: () => activeProxyToolNames.has(proxyToolName),
      execute: Effect.fn("McpHubService.executeProxyTool")(
        function* ({
          args,
          threadId,
        }: {
          readonly args: Record<string, unknown>;
          readonly threadId: ThreadId | undefined;
        }) {
          const callResult = yield* executeUpstreamTool(connectorId, upstreamTool.name, args);
          const contentBlocks = toMcpCallToolContent(callResult.content);
          let structuredContent = callResult.structuredContent;

          if (uiResourceUri !== undefined && !callResult.isError && threadId !== undefined) {
            const resourceAttempt = yield* readUpstreamResource(connectorId, uiResourceUri).pipe(
              Effect.result,
            );
            if (resourceAttempt._tag === "Success") {
              const reference = yield* snapshotMcpApp({
                attachmentsDir: serverConfig.attachmentsDir,
                threadId,
                server: mcpHubServerId(connectorId),
                tool: upstreamTool.name,
                resourceUri: uiResourceUri,
                contents: resourceAttempt.success.contents,
              }).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.orElseSucceed(() => undefined),
              );
              if (reference !== undefined) {
                const baseStructured = isRecordObject(structuredContent)
                  ? structuredContent
                  : structuredContent !== undefined
                    ? { result: structuredContent }
                    : {};
                structuredContent = {
                  ...baseStructured,
                  [MCP_APP_OUTPUT_KEY]: reference,
                };
                if (contentBlocks.length === 0) {
                  contentBlocks.push({
                    type: "text",
                    text: encodeUnknownJson({ [MCP_APP_OUTPUT_KEY]: reference }),
                  });
                }
              }
            }
          }

          return {
            isError: callResult.isError === true,
            content:
              contentBlocks.length > 0
                ? contentBlocks
                : [{ type: "text" as const, text: encodeUnknownJson(structuredContent ?? {}) }],
            ...(structuredContent !== undefined ? { structuredContent } : {}),
          };
        },
        Effect.catch((error) =>
          Effect.succeed({
            isError: true,
            content: [
              {
                type: "text" as const,
                text: isPluginError(error) ? error.message : String(error),
              },
            ],
          }),
        ),
      ),
    };
  };

  const rebuildProxyToolsAndSync = Effect.fn("McpHubService.rebuildProxyToolsAndSync")(
    function* () {
      const records = yield* Ref.get(recordsRef);
      const liveMap = yield* Ref.get(liveRef);
      const nextMap = new Map<string, ActiveProxyToolDescriptor>();
      for (const [id, record] of records) {
        if (!record.enabled) continue;
        const live = liveMap.get(id);
        if (!live || live.status !== "connected") continue;
        for (const upstreamTool of live.tools) {
          const proxyToolName = buildMcpHubProxyToolName(id, upstreamTool.name);
          const descBody = upstreamTool.description?.trim() ?? upstreamTool.title?.trim() ?? "";
          const searchDescription = descBody
            ? `[${record.name} · ${id}] ${descBody}`
            : `[${record.name} · ${id}] Tool '${upstreamTool.name}' from connector ${record.name}.`;
          nextMap.set(proxyToolName, {
            connectorId: id,
            connectorName: record.name,
            proxyToolName,
            upstreamTool,
            searchDescription,
          });
        }
      }
      activeProxyToolNames.clear();
      for (const key of nextMap.keys()) {
        activeProxyToolNames.add(key);
      }
      yield* Ref.set(proxyToolsRef, nextMap);

      const registrar = yield* Ref.get(registrarRef);
      if (registrar !== null) {
        for (const descriptor of nextMap.values()) {
          yield* registrar.registerTool(buildProxyToolRegistration(descriptor));
        }
        yield* registrar.notifyToolsChanged().pipe(Effect.ignore);
      }
      yield* publishConnectorsChanged;
    },
  );

  const connectConnectorInternal: (connectorId: McpConnectorId) => Effect.Effect<void> = Effect.fn(
    "McpHubService.connectConnectorInternal",
  )(function* (connectorId) {
    const semaphore = yield* getConnectorSemaphore(connectorId);
    yield* semaphore.withPermits(1)(
      Effect.gen(function* () {
        const record = (yield* Ref.get(recordsRef)).get(connectorId);
        yield* closeLiveSession(connectorId);
        if (!record) {
          yield* Ref.update(liveRef, (current) => {
            const next = new Map(current);
            next.delete(connectorId);
            return next;
          });
          yield* rebuildProxyToolsAndSync();
          return;
        }
        if (!record.enabled) {
          yield* Ref.update(liveRef, (current) =>
            new Map(current).set(connectorId, { status: "disabled", tools: [] }),
          );
          yield* rebuildProxyToolsAndSync();
          return;
        }

        yield* Ref.update(liveRef, (current) =>
          new Map(current).set(connectorId, { status: "connecting", tools: [] }),
        );
        yield* publishConnectorsChanged;

        const sessionScope = yield* Scope.make();
        const handleSessionClosed = () =>
          Ref.update(liveRef, (current) => {
            const existing = current.get(connectorId);
            if (!existing || existing.scope !== sessionScope) return current;
            const next = new Map(current);
            next.set(connectorId, {
              status: "disconnected",
              tools: existing.tools,
              ...(existing.lastSyncedAt !== undefined
                ? { lastSyncedAt: existing.lastSyncedAt }
                : {}),
            });
            return next;
          }).pipe(Effect.andThen(publishConnectorsChanged));
        const connectAttempt = yield* Effect.gen(function* () {
          let session: UpstreamMcpSession;
          if (record.transport.kind === "http") {
            const httpTransport = record.transport;
            if (httpTransport.authMode === "oauth") {
              const token = yield* oauthClient.getAccessToken(connectorId);
              if (Option.isNone(token)) {
                return yield* new UpstreamMcpUnauthorizedError({
                  message: "Sign in with OAuth to connect this MCP server.",
                  challenge: {},
                });
              }
            }
            const getHeaders = Effect.fn("McpHubService.resolveHttpHeaders")(function* () {
              const headers: Record<string, string> = { ...httpTransport.headers };
              for (const [key, binding] of Object.entries(httpTransport.secretHeaders)) {
                const val = yield* resolveBindingValue(connectorId, "header", key, binding);
                if (val !== undefined) headers[key] = val;
              }
              if (httpTransport.authMode === "bearer" && httpTransport.bearer) {
                const token = yield* resolveBindingValue(
                  connectorId,
                  "bearer",
                  "token",
                  httpTransport.bearer,
                );
                if (token) headers["authorization"] = `Bearer ${token}`;
              } else if (httpTransport.authMode === "oauth") {
                const token = yield* oauthClient.getAccessToken(connectorId);
                if (Option.isSome(token)) {
                  headers["authorization"] = `Bearer ${token.value}`;
                }
              }
              return headers;
            });
            session = yield* connectHttpUpstreamMcp({
              url: httpTransport.url,
              getHeaders,
              onClosed: handleSessionClosed,
              ...(options.fetchImplementation !== undefined
                ? { fetchImplementation: options.fetchImplementation }
                : {}),
            }).pipe(Effect.provideService(Scope.Scope, sessionScope));
          } else {
            const stdioTransport = record.transport;
            const env: Record<string, string> = { ...stdioTransport.env };
            for (const [key, binding] of Object.entries(stdioTransport.secretEnv)) {
              const val = yield* resolveBindingValue(connectorId, "env", key, binding);
              if (val !== undefined) env[key] = val;
            }
            session = yield* connectStdioUpstreamMcp({
              command: stdioTransport.command,
              args: stdioTransport.args,
              ...(stdioTransport.cwd !== undefined ? { cwd: stdioTransport.cwd } : {}),
              env,
              onClosed: handleSessionClosed,
            }).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(Scope.Scope, sessionScope),
            );
          }

          const tools = yield* session.listTools();
          return { session, tools };
        }).pipe(Effect.result);

        if (connectAttempt._tag === "Success") {
          const syncedAt = yield* nowIso;
          yield* Ref.update(liveRef, (current) =>
            new Map(current).set(connectorId, {
              status: "connected",
              tools: connectAttempt.success.tools,
              session: connectAttempt.success.session,
              scope: sessionScope,
              lastSyncedAt: syncedAt,
            }),
          );
        } else {
          yield* Scope.close(sessionScope, Exit.void).pipe(Effect.ignore);
          const failure = connectAttempt.failure;
          const isAuth =
            isUpstreamMcpUnauthorizedError(failure) ||
            (isPluginError(failure) && failure.code === "oauth_error");
          yield* Ref.update(liveRef, (current) =>
            new Map(current).set(connectorId, {
              status: isAuth ? "auth_required" : "error",
              errorMessage: failure.message,
              tools: [],
            }),
          );
        }
        yield* rebuildProxyToolsAndSync();
      }),
    );
  });

  const buildConnectorView = Effect.fn("McpHubService.buildConnectorView")(function* (
    record: StoredConnectorRecord,
  ): Effect.fn.Return<McpConnectorView> {
    const live = (yield* Ref.get(liveRef)).get(record.id);
    const oauthState =
      record.transport.kind === "http" && record.transport.authMode === "oauth"
        ? yield* oauthClient.getState(record.id)
        : undefined;

    let transportView: McpConnectorTransportView;
    if (record.transport.kind === "http") {
      const secretHeaderKeys: Array<McpConnectorSecretSlotView> = Object.entries(
        record.transport.secretHeaders,
      ).map(([key, binding]) => ({
        key,
        configured: true,
        mode: binding.kind,
        ...(binding.kind === "reference" ? { reference: binding.reference } : {}),
      }));
      transportView = {
        kind: "http",
        url: record.transport.url,
        authMode: record.transport.authMode,
        headers: { ...record.transport.headers },
        secretHeaderKeys,
        bearerConfigured: record.transport.bearer !== undefined,
        bearerMode: record.transport.bearer?.kind ?? "unset",
        ...(record.transport.bearer?.kind === "reference"
          ? { bearerReference: record.transport.bearer.reference }
          : {}),
        ...(record.transport.oauth !== undefined ? { oauth: record.transport.oauth } : {}),
      };
    } else {
      const secretEnvKeys: Array<McpConnectorSecretSlotView> = Object.entries(
        record.transport.secretEnv,
      ).map(([key, binding]) => ({
        key,
        configured: true,
        mode: binding.kind,
        ...(binding.kind === "reference" ? { reference: binding.reference } : {}),
      }));
      transportView = {
        kind: "stdio",
        command: record.transport.command,
        args: [...record.transport.args],
        ...(record.transport.cwd !== undefined ? { cwd: record.transport.cwd } : {}),
        env: { ...record.transport.env },
        secretEnvKeys,
      };
    }

    const tools = (live?.tools ?? []).map((tool) => summarizeUpstreamTool(record.id, tool));
    const uiAppCount = tools.filter((tool) => tool.hasUiApp).length;
    const status: McpConnectorStatus = !record.enabled
      ? "disabled"
      : (live?.status ?? "disconnected");

    const catalogFallback = record.catalogId
      ? MCP_CONNECTOR_CATALOG.find((entry) => entry.id === record.catalogId)
      : undefined;
    const iconUrl = record.iconUrl ?? catalogFallback?.iconUrl;
    const darkIconUrl = record.darkIconUrl ?? catalogFallback?.darkIconUrl;

    return {
      id: record.id,
      name: record.name,
      ...(record.description !== undefined ? { description: record.description } : {}),
      ...(record.category !== undefined ? { category: record.category } : {}),
      ...(record.iconSlug !== undefined ? { iconSlug: record.iconSlug } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
      ...(darkIconUrl !== undefined ? { darkIconUrl } : {}),
      ...(record.docsUrl !== undefined ? { docsUrl: record.docsUrl } : {}),
      enabled: record.enabled,
      source: record.source,
      ...(record.catalogId !== undefined ? { catalogId: record.catalogId } : {}),
      ...(record.registrySource !== undefined ? { registrySource: record.registrySource } : {}),
      ...(record.registryServerName !== undefined
        ? { registryServerName: record.registryServerName }
        : {}),
      ...(record.registryVersion !== undefined ? { registryVersion: record.registryVersion } : {}),
      ...(record.pluginId !== undefined ? { pluginId: record.pluginId } : {}),
      transport: transportView,
      status,
      ...(live?.errorMessage !== undefined ? { errorMessage: live.errorMessage } : {}),
      ...(oauthState !== undefined ? { oauthState } : {}),
      tools,
      toolCount: tools.length,
      uiAppCount,
      ...(live?.lastSyncedAt !== undefined ? { lastSyncedAt: live.lastSyncedAt } : {}),
      updatedAt: record.updatedAt,
    };
  });

  const buildStoredRecordFromInput = Effect.fn("McpHubService.buildStoredRecordFromInput")(
    function* (
      input: McpConnectorUpsertInput,
      existing: StoredConnectorRecord | undefined,
      pluginId: PluginId | undefined,
    ): Effect.fn.Return<StoredConnectorRecord, PluginError> {
      yield* validateConnectorTransport(input.transport, path);
      let storedTransport: StoredConnectorRecord["transport"];
      if (input.transport.kind === "http") {
        const existingHttp = existing?.transport.kind === "http" ? existing.transport : undefined;
        let nextSecretHeaders: Record<string, StoredSecretBinding>;
        if (input.transport.secretHeaders === undefined) {
          // Preserve existing secret headers when a partial UI edit omits secretHeaders.
          nextSecretHeaders = existingHttp ? { ...existingHttp.secretHeaders } : {};
        } else {
          nextSecretHeaders = {};
          for (const [key, valueInput] of Object.entries(input.transport.secretHeaders)) {
            const binding = yield* writeSecretSlot(
              input.id,
              "header",
              key,
              valueInput,
              existingHttp?.secretHeaders[key],
            );
            if (binding) nextSecretHeaders[key] = binding;
          }
          if (existingHttp) {
            for (const oldKey of Object.keys(existingHttp.secretHeaders)) {
              if (!(oldKey in nextSecretHeaders)) {
                yield* secretStore
                  .remove(connectorSecretSlotName(input.id, "header", oldKey))
                  .pipe(Effect.ignore);
              }
            }
          }
        }
        const bearerBinding = input.transport.bearerToken
          ? yield* writeSecretSlot(
              input.id,
              "bearer",
              "token",
              input.transport.bearerToken,
              existingHttp?.bearer,
            )
          : input.transport.authMode === "bearer"
            ? existingHttp?.bearer
            : undefined;
        if (!bearerBinding && existingHttp?.bearer) {
          yield* secretStore
            .remove(connectorSecretSlotName(input.id, "bearer", "token"))
            .pipe(Effect.ignore);
        }
        storedTransport = {
          kind: "http",
          url: input.transport.url,
          authMode: input.transport.authMode,
          headers: { ...input.transport.headers },
          secretHeaders: nextSecretHeaders,
          ...(bearerBinding !== undefined ? { bearer: bearerBinding } : {}),
          ...(input.transport.oauth !== undefined ? { oauth: input.transport.oauth } : {}),
        };
      } else {
        const existingStdio = existing?.transport.kind === "stdio" ? existing.transport : undefined;
        let nextSecretEnv: Record<string, StoredSecretBinding>;
        if (input.transport.secretEnv === undefined) {
          // Preserve existing secret env vars when a partial UI edit omits secretEnv.
          nextSecretEnv = existingStdio ? { ...existingStdio.secretEnv } : {};
        } else {
          nextSecretEnv = {};
          for (const [key, valueInput] of Object.entries(input.transport.secretEnv)) {
            const binding = yield* writeSecretSlot(
              input.id,
              "env",
              key,
              valueInput,
              existingStdio?.secretEnv[key],
            );
            if (binding) nextSecretEnv[key] = binding;
          }
          if (existingStdio) {
            for (const oldKey of Object.keys(existingStdio.secretEnv)) {
              if (!(oldKey in nextSecretEnv)) {
                yield* secretStore
                  .remove(connectorSecretSlotName(input.id, "env", oldKey))
                  .pipe(Effect.ignore);
              }
            }
          }
        }
        storedTransport = {
          kind: "stdio",
          command: input.transport.command,
          args: [...(input.transport.args ?? [])],
          ...(input.transport.cwd !== undefined ? { cwd: input.transport.cwd } : {}),
          env: { ...input.transport.env },
          secretEnv: nextSecretEnv,
        };
      }

      const timestamp = yield* nowIso;
      const sanitizedIconUrl =
        input.iconUrl !== undefined ? sanitizeSafeHttpsUrl(input.iconUrl) : existing?.iconUrl;
      const sanitizedDarkIconUrl =
        input.darkIconUrl !== undefined
          ? sanitizeSafeHttpsUrl(input.darkIconUrl)
          : existing?.darkIconUrl;
      const registrySource = input.registrySource ?? existing?.registrySource;
      const registryServerName = input.registryServerName ?? existing?.registryServerName;
      const registryVersion = input.registryVersion ?? existing?.registryVersion;
      return {
        id: input.id,
        name: input.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.iconSlug !== undefined ? { iconSlug: input.iconSlug } : {}),
        ...(sanitizedIconUrl !== undefined ? { iconUrl: sanitizedIconUrl } : {}),
        ...(sanitizedDarkIconUrl !== undefined ? { darkIconUrl: sanitizedDarkIconUrl } : {}),
        ...(input.docsUrl !== undefined ? { docsUrl: input.docsUrl } : {}),
        enabled: input.enabled ?? existing?.enabled ?? true,
        source: pluginId ? "plugin" : (input.source ?? existing?.source ?? "custom"),
        ...(input.catalogId !== undefined
          ? { catalogId: input.catalogId }
          : existing?.catalogId !== undefined
            ? { catalogId: existing.catalogId }
            : {}),
        ...(registrySource !== undefined ? { registrySource } : {}),
        ...(registryServerName !== undefined ? { registryServerName } : {}),
        ...(registryVersion !== undefined ? { registryVersion } : {}),
        ...(pluginId !== undefined
          ? { pluginId }
          : existing?.pluginId !== undefined
            ? { pluginId: existing.pluginId }
            : {}),
        transport: storedTransport,
        updatedAt: timestamp,
      };
    },
  );

  const rawContent = yield* fileSystem
    .readFileString(connectorsFilePath)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (rawContent !== undefined) {
    const decoded = decodeStoredConnectors(rawContent);
    if (Option.isSome(decoded)) {
      const initial = new Map<McpConnectorId, StoredConnectorRecord>();
      for (const connector of decoded.value.connectors) {
        initial.set(connector.id, connector);
      }
      yield* Ref.set(recordsRef, initial);
      for (const connector of decoded.value.connectors) {
        if (connector.enabled) {
          yield* Effect.forkScoped(
            connectConnectorInternal(connector.id).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Initial MCP connector sync failed.", {
                  connectorId: connector.id,
                  cause: Cause.pretty(cause),
                }),
              ),
            ),
          );
        }
      }
    }
  }

  yield* oauthClient.registerCompletionListener((connectorId) =>
    connectConnectorInternal(connectorId),
  );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* PubSub.shutdown(changesPubSub).pipe(Effect.ignore);
      const liveMap = yield* Ref.get(liveRef);
      for (const state of liveMap.values()) {
        if (state.scope) {
          yield* Scope.close(state.scope, Exit.void).pipe(Effect.ignore);
        }
      }
    }),
  );

  const list: McpHubService["Service"]["list"] = Effect.fn("McpHubService.list")(function* () {
    const records = [...(yield* Ref.get(recordsRef)).values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const connectors = yield* Effect.forEach(records, buildConnectorView);
    return {
      connectors,
      catalog: [...MCP_CONNECTOR_CATALOG],
    };
  });

  const subscribeList: McpHubService["Service"]["subscribeList"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading to buffer concurrent changes.
        const subscription = yield* PubSub.subscribe(changesPubSub);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const upsert: McpHubService["Service"]["upsert"] = Effect.fn("McpHubService.upsert")(
    function* (input) {
      const existing = (yield* Ref.get(recordsRef)).get(input.id);
      const nextRecord = yield* buildStoredRecordFromInput(input, existing, undefined);
      const oauthTargetChanged =
        existing?.transport.kind === "http" &&
        (nextRecord.transport.kind !== "http" ||
          existing.transport.url !== nextRecord.transport.url ||
          existing.transport.authMode !== nextRecord.transport.authMode ||
          existing.transport.oauth?.clientId !== nextRecord.transport.oauth?.clientId ||
          existing.transport.oauth?.authorizationServerUrl !==
            nextRecord.transport.oauth?.authorizationServerUrl);
      if (oauthTargetChanged) {
        yield* oauthClient.cancelDeviceFlow(nextRecord.id);
      }
      yield* Ref.update(recordsRef, (current) => new Map(current).set(nextRecord.id, nextRecord));
      yield* persistRecords();
      yield* connectConnectorInternal(nextRecord.id);
      return yield* buildConnectorView(nextRecord);
    },
  );

  const remove: McpHubService["Service"]["remove"] = Effect.fn("McpHubService.remove")(
    function* (input) {
      const existing = (yield* Ref.get(recordsRef)).get(input.id);
      if (!existing) {
        return yield* new PluginError({
          code: "not_found",
          message: `MCP connector '${input.id}' was not found.`,
        });
      }
      yield* closeLiveSession(input.id);
      yield* Ref.update(recordsRef, (current) => {
        const next = new Map(current);
        next.delete(input.id);
        return next;
      });
      yield* Ref.update(liveRef, (current) => {
        const next = new Map(current);
        next.delete(input.id);
        return next;
      });
      yield* removeConnectorSecrets(existing);
      yield* persistRecords();
      yield* rebuildProxyToolsAndSync();
    },
  );

  const setEnabled: McpHubService["Service"]["setEnabled"] = Effect.fn("McpHubService.setEnabled")(
    function* (input) {
      const existing = (yield* Ref.get(recordsRef)).get(input.id);
      if (!existing) {
        return yield* new PluginError({
          code: "not_found",
          message: `MCP connector '${input.id}' was not found.`,
        });
      }
      const timestamp = yield* nowIso;
      const updated: StoredConnectorRecord = {
        ...existing,
        enabled: input.enabled,
        updatedAt: timestamp,
      };
      yield* Ref.update(recordsRef, (current) => new Map(current).set(updated.id, updated));
      yield* persistRecords();
      yield* connectConnectorInternal(updated.id);
      return yield* buildConnectorView(updated);
    },
  );

  const refresh: McpHubService["Service"]["refresh"] = Effect.fn("McpHubService.refresh")(
    function* (input) {
      if (input.id) {
        const existing = (yield* Ref.get(recordsRef)).get(input.id);
        if (!existing) {
          return yield* new PluginError({
            code: "not_found",
            message: `MCP connector '${input.id}' was not found.`,
          });
        }
        yield* connectConnectorInternal(input.id);
      } else {
        const records = [...(yield* Ref.get(recordsRef)).values()];
        yield* Effect.forEach(
          records.filter((r) => r.enabled),
          (record) => connectConnectorInternal(record.id),
          { concurrency: 4 },
        );
      }
      return yield* list();
    },
  );

  const startOAuth: McpHubService["Service"]["startOAuth"] = Effect.fn("McpHubService.startOAuth")(
    function* (input) {
      const record = (yield* Ref.get(recordsRef)).get(input.id);
      if (!record) {
        return yield* new PluginError({
          code: "not_found",
          message: `MCP connector '${input.id}' was not found.`,
        });
      }
      if (record.transport.kind !== "http") {
        return yield* new PluginError({
          code: "invalid_input",
          message: "OAuth sign-in is only supported for remote HTTP MCP connectors.",
        });
      }
      const defaultClientId = resolveDefaultCatalogOAuthClientId({
        ...(record.catalogId !== undefined ? { catalogId: record.catalogId } : {}),
        resourceUrl: record.transport.url,
        ...(options.env !== undefined ? { env: options.env } : {}),
      });
      return yield* oauthClient.startFlow({
        connectorId: record.id,
        connectorName: record.name,
        resourceUrl: record.transport.url,
        ...(record.transport.oauth !== undefined ? { oauth: record.transport.oauth } : {}),
        ...(defaultClientId !== undefined ? { defaultClientId } : {}),
        ...(input.callbackOrigin !== undefined ? { callbackOrigin: input.callbackOrigin } : {}),
      });
    },
  );

  const waitOAuth: McpHubService["Service"]["waitOAuth"] = Effect.fn("McpHubService.waitOAuth")(
    function* (input) {
      const existing = (yield* Ref.get(recordsRef)).get(input.id);
      if (!existing) {
        return yield* new PluginError({
          code: "not_found",
          message: `MCP connector '${input.id}' was not found.`,
        });
      }
      yield* oauthClient.waitForDeviceFlow(input.id, input.flowId);
      const latest = (yield* Ref.get(recordsRef)).get(input.id);
      if (!latest) {
        return yield* new PluginError({
          code: "not_found",
          message: `MCP connector '${input.id}' was not found.`,
        });
      }
      return yield* buildConnectorView(latest);
    },
  );

  const cancelOAuth: McpHubService["Service"]["cancelOAuth"] = Effect.fn(
    "McpHubService.cancelOAuth",
  )(function* (input) {
    yield* oauthClient.cancelDeviceFlow(input.id, input.flowId);
  });

  const completeOAuth: McpHubService["Service"]["completeOAuth"] = Effect.fn(
    "McpHubService.completeOAuth",
  )(function* (input) {
    const record = (yield* Ref.get(recordsRef)).get(input.id);
    if (!record) {
      return yield* new PluginError({
        code: "not_found",
        message: `MCP connector '${input.id}' was not found.`,
      });
    }
    yield* oauthClient.completeFromCallbackUrl(input.id, input.callbackUrl);
    return yield* buildConnectorView(record);
  });

  const disconnectOAuth: McpHubService["Service"]["disconnectOAuth"] = Effect.fn(
    "McpHubService.disconnectOAuth",
  )(function* (input) {
    const record = (yield* Ref.get(recordsRef)).get(input.id);
    if (!record) {
      return yield* new PluginError({
        code: "not_found",
        message: `MCP connector '${input.id}' was not found.`,
      });
    }
    yield* oauthClient.disconnect(input.id);
    yield* connectConnectorInternal(input.id);
    return yield* buildConnectorView(record);
  });

  const normalizeUrl = (raw: string): string => {
    try {
      const parsed = new URL(raw);
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();
    } catch {
      return raw.trim().replace(/\/+$/, "").toLowerCase();
    }
  };

  const scanLocalEntries = (spaceRoots: ReadonlyArray<string> | undefined) =>
    discoverLocalMcpServers({
      ...options.localDiscoveryOptions,
      ...(spaceRoots !== undefined ? { spaceRoots } : {}),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.HomeDirectory, hostHome),
    );

  const discoverLocal: McpHubService["Service"]["discoverLocal"] = Effect.fn(
    "McpHubService.discoverLocal",
  )(function* (input) {
    const existingRecords = yield* Ref.get(recordsRef);
    const existingUrls = new Set<string>();
    for (const record of existingRecords.values()) {
      if (record.transport.kind === "http") {
        existingUrls.add(normalizeUrl(record.transport.url));
      }
    }
    const parsed = yield* scanLocalEntries(input.spaceRoots);
    return {
      entries: parsed.map((entry) => ({
        suggestedId: entry.suggestedId,
        name: entry.name,
        source: entry.source,
        sourcePath: entry.sourcePath,
        enabledInSource: entry.enabledInSource,
        alreadyConfigured:
          existingRecords.has(entry.suggestedId) ||
          (entry.transportKind === "http" && existingUrls.has(normalizeUrl(entry.summary))),
        transportKind: entry.transportKind,
        summary: entry.summary,
        ...(entry.authMode !== undefined ? { authMode: entry.authMode } : {}),
        secretCount: entry.secretCount,
      })),
    };
  });

  const importLocal: McpHubService["Service"]["importLocal"] = Effect.fn(
    "McpHubService.importLocal",
  )(function* (input) {
    const parsed = yield* scanLocalEntries(input.spaceRoots);
    const byKey = new Map(
      parsed.map((entry) => [`${entry.source}\0${entry.sourcePath}\0${entry.name}`, entry]),
    );
    const imported: Array<McpConnectorView> = [];
    const skipped: Array<McpConnectorImportLocalSkipped> = [];

    for (const item of input.items) {
      const key = `${item.source}\0${item.sourcePath}\0${item.name}`;
      const match = byKey.get(key);
      if (!match) {
        skipped.push({
          name: item.name,
          reason: "Entry not found in local CLI configuration.",
        });
        continue;
      }
      const targetId = item.targetId ?? match.suggestedId;
      const existing = (yield* Ref.get(recordsRef)).get(targetId);
      if (existing && input.overwrite !== true) {
        skipped.push({
          name: match.name,
          reason: `Connector '${targetId}' is already configured.`,
        });
        continue;
      }
      const view = yield* upsert({
        id: targetId,
        name: match.name,
        ...(match.description !== undefined ? { description: match.description } : {}),
        ...(match.catalogId !== undefined
          ? { catalogId: match.catalogId, source: "catalog" as const }
          : { source: "custom" as const }),
        ...(match.docsUrl !== undefined ? { docsUrl: match.docsUrl } : {}),
        enabled: input.enabled ?? true,
        transport: match.upsertTransport,
      });
      imported.push(view);
    }

    return { imported, skipped };
  });

  const upsertPluginConnectors: McpHubService["Service"]["upsertPluginConnectors"] = Effect.fn(
    "McpHubService.upsertPluginConnectors",
  )(function* (pluginId, specs) {
    const ids: Array<McpConnectorId> = [];
    for (const spec of specs) {
      const existing = (yield* Ref.get(recordsRef)).get(spec.id);
      const record = yield* buildStoredRecordFromInput(
        {
          id: spec.id,
          name: spec.name,
          ...(spec.description !== undefined ? { description: spec.description } : {}),
          enabled: spec.enabled,
          source: "plugin",
          transport: spec.transport,
        },
        existing,
        pluginId,
      );
      yield* Ref.update(recordsRef, (current) => new Map(current).set(record.id, record));
      ids.push(record.id);
    }
    yield* persistRecords();
    for (const id of ids) {
      yield* connectConnectorInternal(id);
    }
    return ids;
  });

  const setPluginConnectorsEnabled: McpHubService["Service"]["setPluginConnectorsEnabled"] =
    Effect.fn("McpHubService.setPluginConnectorsEnabled")(function* (pluginId, enabled) {
      const records = [...(yield* Ref.get(recordsRef)).values()].filter(
        (record) => record.pluginId === pluginId,
      );
      const timestamp = yield* nowIso;
      for (const record of records) {
        const updated: StoredConnectorRecord = {
          ...record,
          enabled,
          updatedAt: timestamp,
        };
        yield* Ref.update(recordsRef, (current) => new Map(current).set(updated.id, updated));
      }
      if (records.length > 0) {
        yield* persistRecords();
        for (const record of records) {
          yield* connectConnectorInternal(record.id);
        }
      }
    });

  const removePluginConnectors: McpHubService["Service"]["removePluginConnectors"] = Effect.fn(
    "McpHubService.removePluginConnectors",
  )(function* (pluginId) {
    const records = [...(yield* Ref.get(recordsRef)).values()].filter(
      (record) => record.pluginId === pluginId,
    );
    for (const record of records) {
      yield* closeLiveSession(record.id);
      yield* Ref.update(recordsRef, (current) => {
        const next = new Map(current);
        next.delete(record.id);
        return next;
      });
      yield* Ref.update(liveRef, (current) => {
        const next = new Map(current);
        next.delete(record.id);
        return next;
      });
      yield* removeConnectorSecrets(record);
    }
    if (records.length > 0) {
      yield* persistRecords();
      yield* rebuildProxyToolsAndSync();
    }
  });

  const attachToolRegistrar: McpHubService["Service"]["attachToolRegistrar"] = Effect.fn(
    "McpHubService.attachToolRegistrar",
  )(function* (registrar) {
    yield* Ref.set(registrarRef, registrar);
    const active = yield* Ref.get(proxyToolsRef);
    for (const descriptor of active.values()) {
      yield* registrar.registerTool(buildProxyToolRegistration(descriptor));
    }
  });

  const listActiveProxyTools: McpHubService["Service"]["listActiveProxyTools"] = () =>
    Ref.get(proxyToolsRef).pipe(Effect.map((map) => [...map.values()]));

  const listReadOnlyProxyToolNames: McpHubService["Service"]["listReadOnlyProxyToolNames"] = () =>
    Ref.get(proxyToolsRef).pipe(
      Effect.map((map) =>
        [...map.values()]
          .filter((descriptor) => descriptor.upstreamTool.annotations?.readOnlyHint === true)
          .map((descriptor) => descriptor.proxyToolName),
      ),
    );

  const isProxyToolActive: McpHubService["Service"]["isProxyToolActive"] = (proxyToolName) =>
    Ref.get(proxyToolsRef).pipe(Effect.map((map) => map.has(proxyToolName)));

  const findConnectorTool: McpHubService["Service"]["findConnectorTool"] = (
    connectorId,
    toolName,
  ) =>
    Ref.get(liveRef).pipe(
      Effect.map((map) => {
        const live = map.get(connectorId as McpConnectorId);
        return live?.tools.find((candidate) => candidate.name === toolName);
      }),
    );

  const callConnectorTool: McpHubService["Service"]["callConnectorTool"] = (
    connectorId,
    toolName,
    args,
  ) => executeUpstreamTool(connectorId as McpConnectorId, toolName, args);

  const readConnectorResource: McpHubService["Service"]["readConnectorResource"] = (
    connectorId,
    uri,
  ) => readUpstreamResource(connectorId as McpConnectorId, uri);

  const reloadFromDisk: NonNullable<McpHubService["Service"]["reloadFromDisk"]> = Effect.fn(
    "McpHubService.reloadFromDisk",
  )(function* () {
    const raw = yield* fileSystem
      .readFileString(connectorsFilePath)
      .pipe(Effect.orElseSucceed(() => undefined));
    const nextMap = new Map<McpConnectorId, StoredConnectorRecord>();
    if (raw !== undefined) {
      const decoded = decodeStoredConnectors(raw);
      if (Option.isSome(decoded)) {
        for (const connector of decoded.value.connectors) {
          nextMap.set(connector.id, connector);
        }
      }
    }
    yield* Ref.set(recordsRef, nextMap);
    yield* Ref.update(liveRef, (current) => {
      const kept = new Map<McpConnectorId, LiveConnectorState>();
      for (const [id, live] of current) {
        if (nextMap.has(id)) kept.set(id, live);
      }
      return kept;
    });
    yield* rebuildProxyToolsAndSync();
    yield* publishConnectorsChanged;
    for (const connector of nextMap.values()) {
      if (connector.enabled) {
        yield* connectConnectorInternal(connector.id).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("MCP connector sync after reload failed.", {
              connectorId: connector.id,
              cause: Cause.pretty(cause),
            }),
          ),
          Effect.forkIn(serviceScope),
        );
      }
    }
  });

  return McpHubService.of({
    list,
    subscribeList,
    upsert,
    remove,
    setEnabled,
    refresh,
    startOAuth,
    waitOAuth,
    cancelOAuth,
    completeOAuth,
    disconnectOAuth,
    discoverLocal,
    importLocal,
    upsertPluginConnectors,
    setPluginConnectorsEnabled,
    removePluginConnectors,
    attachToolRegistrar,
    listActiveProxyTools,
    listReadOnlyProxyToolNames,
    isProxyToolActive,
    findConnectorTool,
    callConnectorTool,
    readConnectorResource,
    reloadFromDisk,
  });
});

export const layer = Layer.effect(McpHubService, make());
export const layerWithOptions = (options: McpHubOptions) =>
  Layer.effect(McpHubService, make(options));
