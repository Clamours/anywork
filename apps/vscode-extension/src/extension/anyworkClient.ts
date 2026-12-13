import * as NodeCrypto from "node:crypto";
import {
  applyServerProviderDeltas,
  ChatAttachmentId,
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProjectId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
  type ChatAttachment,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type ProviderApprovalDecision,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type RuntimeRequestId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import NodeWebSocket from "ws";

import {
  buildAvailableModelOptions,
  deriveProviderEntries,
  resolveCompatibleRuntimeMode,
  resolveInitialModelSelection,
} from "../shared/modelOptions.logic.ts";
import {
  isActiveThreadStatus,
  type ChatMessageView,
  type ConnectionStatus,
  type ProjectSummary,
  type SkillSummary,
  type ThreadListItem,
  type ThreadViewState,
  type VscodeModelFavorite,
  type VscodeModelOption,
} from "../shared/protocol.ts";
import {
  authenticateAnyworkConnection,
  buildAnyworkSocketUrl,
  type AnyworkAuthResult,
} from "./authClient.ts";
import {
  applyDomainEventToAccumulator,
  buildThreadViewState,
  createAccumulatorFromSnapshot,
  createEmptyThreadViewState,
  type ThreadProjectionAccumulator,
} from "./threadProjection.logic.ts";
import { deriveInitialThreadTitle, matchProjectForWorkspaceRoot } from "./workspaceBridge.logic.ts";

const makeProtocolClient = RpcClient.make(WsRpcGroup);
type AnyworkWsClient = Effect.Success<typeof makeProtocolClient>;

class ClientBridgeError extends Schema.TaggedError<
  ClientBridgeError,
  { readonly brand: unique symbol }
>()("ClientBridgeError", {
  message: Schema.String,
  kind: Schema.Literals(["auth_required", "unreachable"]),
}) {}

function isClientBridgeError(error: unknown): error is ClientBridgeError {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error as { readonly _tag?: unknown })._tag === "ClientBridgeError"
  );
}

function randomId(prefix: string): string {
  return `${prefix}-${NodeCrypto.randomBytes(8).toString("hex")}`;
}

function toThreadListItem(thread: OrchestrationV2ThreadShell): ThreadListItem {
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    status: thread.status,
    updatedAt: DateTime.formatIso(thread.updatedAt),
    isSideChat: thread.lineage.sideChat === true,
    parentThreadId: thread.lineage.parentThreadId,
    hasPendingRequest: thread.pendingRuntimeRequest !== null,
    providerInstanceId: thread.providerInstanceId,
    model: thread.modelSelection.model,
  };
}

function sortThreadsDescending(
  threads: ReadonlyArray<ThreadListItem>,
): ReadonlyArray<ThreadListItem> {
  return [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

interface ActiveThreadSubscription {
  readonly threadId: ThreadId;
  accumulator: ThreadProjectionAccumulator | null;
  optimisticMessages: Array<ChatMessageView>;
  expandedOutputs: Map<string, string>;
  fiber: Fiber.Fiber<void, never> | null;
}

export interface AnyworkClientStorage {
  readonly getStoredModelSelection: () => ModelSelection | null;
  readonly saveStoredModelSelection: (selection: ModelSelection) => void;
  readonly getStoredRuntimeMode: () => RuntimeMode | null;
  readonly saveStoredRuntimeMode: (mode: RuntimeMode) => void;
  readonly getStoredProjectId: () => string | null;
  readonly saveStoredProjectId: (projectId: ProjectId) => void;
  readonly saveExchangedToken: (token: string) => Promise<void>;
}

export interface AnyworkClientOptions {
  readonly getConnectionParams: () => Promise<{
    readonly serverOrigin: string;
    readonly configuredServerOrigin?: string;
    readonly discoveredOrigin: string | null;
    readonly credential: string | null;
    readonly hasStoredToken: boolean;
    readonly workspaceRoot: string | null;
  }>;
  readonly storage: AnyworkClientStorage;
  readonly onStateChange: () => void;
  readonly onThreadRemoved?: (threadId: ThreadId) => void;
  readonly log: (line: string) => void;
  readonly authenticate?: (input: {
    readonly serverOrigin: string;
    readonly credential: string | null;
  }) => Promise<AnyworkAuthResult>;
  readonly createProtocolLayer?: (
    socketUrl: string,
  ) => Layer.Layer<RpcClient.Protocol, Socket.SocketError>;
}

export interface SharedAnyworkSnapshot {
  readonly connectionStatus: ConnectionStatus;
  readonly serverOrigin: string;
  readonly configuredServerOrigin: string;
  readonly discoveredOrigin: string | null;
  readonly hasStoredToken: boolean;
  readonly environmentLabel: string;
  readonly errorMessage: string | null;
  readonly projects: ReadonlyArray<ProjectSummary>;
  readonly boundProjectId: ProjectId | null;
  readonly threads: ReadonlyArray<ThreadListItem>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings | null;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly availableModels: ReadonlyArray<VscodeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly modelFavorites: ReadonlyArray<VscodeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly skills: ReadonlyArray<SkillSummary>;
}

const nodeWebSocketConstructorLayer = Layer.succeed(
  Socket.WebSocketConstructor,
  (url, protocols) =>
    new NodeWebSocket(
      url,
      protocols as string | Array<string> | undefined,
    ) as unknown as globalThis.WebSocket,
);

const makeScopedRpcClient = Effect.fn("AnyworkClient.makeScopedRpcClient")(function* <E>(
  protocolLayer: Layer.Layer<RpcClient.Protocol, E>,
) {
  // Build the socket protocol into the caller's Scope so the WebSocket stays open for the
  // lifetime of the session (`Effect.provide(layer)` would close the socket immediately).
  const protocolContext = yield* Layer.build(protocolLayer);
  return yield* makeProtocolClient.pipe(Effect.provideContext(protocolContext));
});

export class AnyworkClient {
  private readonly options: AnyworkClientOptions;
  private disposed = false;
  private sessionGeneration = 0;
  private connectionFiber: Fiber.Fiber<void, never> | null = null;
  private activeClient: AnyworkWsClient | null = null;
  private activeBearerToken: string | null = null;

  private connectionStatus: ConnectionStatus = "connecting";
  private serverOrigin = "";
  private configuredServerOrigin = "";
  private discoveredOrigin: string | null = null;
  private hasStoredToken = false;
  private environmentLabel = "AnyWork Server";
  private errorMessage: string | null = null;

  private projects: Array<ProjectSummary> = [];
  private boundProjectId: ProjectId | null = null;
  private allThreads: Map<ThreadId, ThreadListItem> = new Map();
  private providers: ReadonlyArray<ServerProvider> = [];
  private serverSettings: ServerSettings | null = null;
  private managedPolicy: ManagedPolicySummary | null = null;
  private availableModels: ReadonlyArray<VscodeModelOption> = [];
  private selectedModel: ModelSelection | null = null;
  private modelFavorites: ReadonlyArray<VscodeModelFavorite> = [];
  private runtimeMode: RuntimeMode = "auto-accept-edits";
  private interactionMode: ProviderInteractionMode = "default";
  private canRefreshModelCatalog = false;
  private canThreadStop = false;
  private skills: ReadonlyArray<SkillSummary> = [];

  private readonly paneBindings = new Map<string, ThreadId | null>();
  private readonly threadSubs = new Map<ThreadId, ActiveThreadSubscription>();

  constructor(options: AnyworkClientOptions) {
    this.options = options;
    this.selectedModel = options.storage.getStoredModelSelection();
    const storedMode = options.storage.getStoredRuntimeMode();
    if (storedMode) {
      this.runtimeMode = storedMode;
    }
  }

  start(): void {
    if (this.disposed) return;
    this.restartConnectionLoop();
  }

  reconnect(): void {
    if (this.disposed) return;
    this.restartConnectionLoop();
  }

  getSharedSnapshot(): SharedAnyworkSnapshot {
    const projectThreads = this.boundProjectId
      ? [...this.allThreads.values()].filter((t) => t.projectId === this.boundProjectId)
      : [...this.allThreads.values()];
    return {
      connectionStatus: this.connectionStatus,
      serverOrigin: this.serverOrigin,
      configuredServerOrigin: this.configuredServerOrigin,
      discoveredOrigin: this.discoveredOrigin,
      hasStoredToken: this.hasStoredToken,
      environmentLabel: this.environmentLabel,
      errorMessage: this.errorMessage,
      projects: this.projects,
      boundProjectId: this.boundProjectId,
      threads: sortThreadsDescending(projectThreads),
      providers: this.providers,
      serverSettings: this.serverSettings,
      managedPolicy: this.managedPolicy,
      availableModels: this.availableModels,
      selectedModel: this.selectedModel,
      modelFavorites: this.modelFavorites,
      runtimeMode: this.runtimeMode,
      interactionMode: this.interactionMode,
      skills: this.skills,
    };
  }

  hasThread(threadId: ThreadId): boolean {
    return this.allThreads.has(threadId) || this.threadSubs.get(threadId)?.accumulator != null;
  }

  getThreadSummary(threadId: ThreadId): ThreadListItem | null {
    return this.allThreads.get(threadId) ?? null;
  }

  getActiveRunningCount(): number {
    let count = 0;
    for (const thread of this.allThreads.values()) {
      if (isActiveThreadStatus(thread.status)) {
        count += 1;
      }
    }
    return count;
  }

  hasAnyPendingApproval(): boolean {
    for (const thread of this.allThreads.values()) {
      if (thread.hasPendingRequest) return true;
    }
    for (const sub of this.threadSubs.values()) {
      if (!sub.accumulator) continue;
      if (
        sub.accumulator.runtimeRequests.some(
          (req) =>
            req.status === "pending" &&
            (req.responseCapability.type === "live" || req.responseCapability.type === "message"),
        )
      ) {
        return true;
      }
    }
    return false;
  }

  getThreadViewState(
    threadId: ThreadId | null,
    meta?: { readonly isSideChat?: boolean; readonly parentThreadId?: ThreadId | null },
  ): ThreadViewState {
    const allThreadItems = sortThreadsDescending([...this.allThreads.values()]);
    if (!threadId) {
      const parentTitle =
        meta?.parentThreadId != null
          ? (this.allThreads.get(meta.parentThreadId)?.title ?? null)
          : null;
      return createEmptyThreadViewState({
        projectId: this.boundProjectId,
        modelSelection: this.selectedModel,
        runtimeMode: this.runtimeMode,
        interactionMode: this.interactionMode,
        ...(meta?.isSideChat !== undefined ? { isSideChat: meta.isSideChat } : {}),
        ...(meta?.parentThreadId !== undefined ? { parentThreadId: meta.parentThreadId } : {}),
        parentThreadTitle: parentTitle,
      });
    }

    const sub = this.threadSubs.get(threadId);
    if (sub?.accumulator) {
      return buildThreadViewState({
        accumulator: sub.accumulator,
        optimisticUserMessages: sub.optimisticMessages,
        expandedOutputs: sub.expandedOutputs,
        allThreads: allThreadItems,
      });
    }

    const shellItem = this.allThreads.get(threadId);
    const parentId = shellItem?.parentThreadId ?? meta?.parentThreadId ?? null;
    const parentTitle = parentId ? (this.allThreads.get(parentId)?.title ?? null) : null;
    const isSideChat = shellItem?.isSideChat ?? meta?.isSideChat ?? false;
    const familyRootId = isSideChat ? (parentId ?? threadId) : threadId;
    const sideChats = allThreadItems.filter(
      (item) => item.isSideChat && item.parentThreadId === familyRootId,
    );

    return {
      ...createEmptyThreadViewState({
        projectId: shellItem?.projectId ?? this.boundProjectId,
        modelSelection: this.selectedModel,
        runtimeMode: this.runtimeMode,
        interactionMode: this.interactionMode,
        isSideChat,
        parentThreadId: parentId,
        parentThreadTitle: parentTitle,
      }),
      threadId,
      title: shellItem?.title ?? (isSideChat ? "Side Question" : "Loading thread..."),
      sideChats,
      messages: sub?.optimisticMessages ?? [],
      isRunning: isActiveThreadStatus(shellItem?.status),
    };
  }

  bindPaneThread(paneId: string, threadId: ThreadId | null): void {
    const previous = this.paneBindings.get(paneId) ?? null;
    this.paneBindings.set(paneId, threadId);
    if (previous && previous !== threadId) {
      this.cleanupUnusedSubscription(previous);
    }
    if (threadId) {
      this.ensureThreadSubscribed(threadId);
    }
    this.notify();
  }

  unbindPane(paneId: string): void {
    const previous = this.paneBindings.get(paneId) ?? null;
    this.paneBindings.delete(paneId);
    if (previous) {
      this.cleanupUnusedSubscription(previous);
    }
  }

  selectProject(projectId: ProjectId): void {
    this.boundProjectId = projectId;
    this.options.storage.saveStoredProjectId(projectId);
    this.recomputeProviderCatalog();
    this.notify();
  }

  async createProjectForWorkspace(
    workspaceRoot: string,
    title: string,
  ): Promise<ProjectSummary | null> {
    if (!this.activeClient) return null;
    const projectId = ProjectId.make(randomId("proj"));
    const created = await Effect.runPromise(
      this.activeClient[WS_METHODS.projectsMutate]({
        type: "project.create",
        commandId: CommandId.make(randomId("cmd")),
        projectId,
        title: title.trim() || "Workspace",
        workspaceRoot,
      }),
    );
    const summary: ProjectSummary = {
      id: created.id,
      title: created.title,
      workspaceRoot: created.workspaceRoot,
    };
    this.projects = [summary, ...this.projects.filter((p) => p.id !== summary.id)];
    this.boundProjectId = summary.id;
    this.options.storage.saveStoredProjectId(summary.id);
    this.recomputeProviderCatalog();
    this.notify();
    return summary;
  }

  async sendMessage(input: {
    readonly threadId: ThreadId | null;
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly interactionMode?: ProviderInteractionMode;
    readonly defaultTitle?: string;
    readonly autoCreateWorkspaceRoot?: string | null;
    readonly autoCreateWorkspaceName?: string | null;
  }): Promise<{ readonly threadId: ThreadId }> {
    const client = this.activeClient;
    if (!client) {
      throw new Error("Not connected to AnyWork server.");
    }

    let projectId = this.boundProjectId;
    if (!projectId && input.autoCreateWorkspaceRoot) {
      const created = await this.createProjectForWorkspace(
        input.autoCreateWorkspaceRoot,
        input.autoCreateWorkspaceName || "Workspace",
      );
      projectId = created?.id ?? null;
    }

    if (!input.threadId && !projectId) {
      throw new Error("Select or create an AnyWork project before sending a message.");
    }

    const messageId = MessageId.make(randomId("msg"));
    const commandId = CommandId.make(randomId("cmd"));
    const nowIso = new Date().toISOString();
    const optimistic: ChatMessageView = {
      id: messageId,
      role: "user",
      text: input.text,
      streaming: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      attachments: input.attachments.map((att) => ({
        id: att.id,
        type: att.type === "image" ? "image" : "file",
        name: att.name,
        sizeBytes: att.sizeBytes,
      })),
      activities: [],
    };

    if (!input.threadId) {
      const newThreadId = ThreadId.make(randomId("vscode-thread"));
      const selection = this.selectedModel;
      if (!selection) {
        throw new Error("No provider model is available. Configure a provider in AnyWork first.");
      }
      const activeProvider = this.providers.find((p) => p.instanceId === selection.instanceId);
      const compatibleMode = resolveCompatibleRuntimeMode({
        runtimeMode: this.runtimeMode,
        supportedRuntimeModes: activeProvider?.supportedRuntimeModes,
        managedPolicy: this.managedPolicy,
      }).mode;

      const sub = this.getOrCreateSub(newThreadId);
      sub.optimisticMessages.push(optimistic);

      const title =
        input.defaultTitle?.trim() ||
        deriveInitialThreadTitle({
          composedText: input.text,
        });

      try {
        await Effect.runPromise(
          client[ORCHESTRATION_V2_WS_METHODS.launchThread]({
            commandId,
            creationSource: "web",
            threadId: newThreadId,
            projectId: projectId!,
            title,
            generateTitle: true,
            modelSelection: selection,
            runtimeMode: compatibleMode,
            interactionMode: input.interactionMode ?? this.interactionMode,
            workspaceStrategy: { type: "root" },
            initialMessage: {
              messageId,
              text: input.text,
              attachments: [...input.attachments],
            },
          }),
        );
      } catch (error) {
        this.threadSubs.delete(newThreadId);
        this.notify();
        throw error;
      }

      this.allThreads.set(newThreadId, {
        id: newThreadId,
        projectId: projectId!,
        title,
        status: "running",
        updatedAt: nowIso,
        isSideChat: false,
        parentThreadId: null,
        hasPendingRequest: false,
        providerInstanceId: selection.instanceId,
        model: selection.model,
      });
      this.ensureThreadSubscribed(newThreadId);
      this.notify();
      return { threadId: newThreadId };
    }

    const sub = this.getOrCreateSub(input.threadId);
    sub.optimisticMessages.push(optimistic);
    this.notify();

    try {
      await Effect.runPromise(
        client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "message.dispatch",
          commandId,
          createdBy: "user",
          creationSource: "web",
          threadId: input.threadId,
          messageId,
          text: input.text,
          attachments: [...input.attachments],
          deliveryIntent: "auto",
          dispatchMode: { type: "start_immediately" },
        }),
      );
      return { threadId: input.threadId };
    } catch (error) {
      sub.optimisticMessages = sub.optimisticMessages.filter((m) => m.id !== messageId);
      this.notify();
      throw error;
    }
  }

  async stopRun(threadId: ThreadId): Promise<void> {
    const client = this.activeClient;
    if (!client) return;

    const commandId = CommandId.make(randomId("cmd"));
    if (this.canThreadStop) {
      const stoppedGracefully = await Effect.runPromise(
        client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.stop",
          commandId,
          threadId,
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      );
      if (stoppedGracefully) return;
    } else {
      const sub = this.threadSubs.get(threadId);
      const activeRun = sub?.accumulator?.runs
        ? [...sub.accumulator.runs].reverse().find((run) => isActiveThreadStatus(run.status))
        : undefined;
      if (activeRun) {
        const interrupted = await Effect.runPromise(
          client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "run.interrupt",
            commandId,
            threadId,
            runId: activeRun.id,
          }).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        );
        if (interrupted) return;
      }
    }

    await Effect.runPromise(
      client[ORCHESTRATION_V2_WS_METHODS.forceStopThread]({ threadId }).pipe(Effect.ignore),
    );
  }

  async forkSideChat(input: {
    readonly sourceThreadId: ThreadId;
    readonly title?: string;
  }): Promise<ThreadId> {
    const client = this.activeClient;
    if (!client) {
      throw new Error("Not connected to AnyWork server.");
    }
    const targetThreadId = ThreadId.make(randomId("side"));
    await Effect.runPromise(
      client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.fork",
        commandId: CommandId.make(randomId("cmd")),
        createdBy: "user",
        creationSource: "web",
        sourceThreadId: input.sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      }),
    );

    const parent = this.allThreads.get(input.sourceThreadId);
    const nowIso = new Date().toISOString();
    if (parent) {
      this.allThreads.set(targetThreadId, {
        id: targetThreadId,
        projectId: parent.projectId,
        title: input.title?.trim() || "Side Question",
        status: "idle",
        updatedAt: nowIso,
        isSideChat: true,
        parentThreadId: input.sourceThreadId,
        hasPendingRequest: false,
        providerInstanceId: parent.providerInstanceId,
        model: parent.model,
      });
    }
    this.ensureThreadSubscribed(targetThreadId);
    this.notify();
    return targetThreadId;
  }

  async mergeSideChat(sideThreadId: ThreadId): Promise<boolean> {
    const client = this.activeClient;
    if (!client) return false;
    const sub = this.threadSubs.get(sideThreadId);
    const parentId =
      sub?.accumulator?.parentThreadId ?? this.allThreads.get(sideThreadId)?.parentThreadId ?? null;
    if (!parentId) return false;
    const latestRun = sub?.accumulator?.runs
      ? [...sub.accumulator.runs].reverse().find((run) => run.status === "completed")
      : undefined;
    if (!latestRun) return false;

    await Effect.runPromise(
      client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.merge_back",
        commandId: CommandId.make(randomId("cmd")),
        createdBy: "user",
        creationSource: "web",
        sourceThreadId: sideThreadId,
        targetThreadId: parentId,
        sourcePoint: { type: "run", runId: latestRun.id },
      }),
    );
    return true;
  }

  async renameThread(threadId: ThreadId, title: string): Promise<void> {
    const trimmed = title.trim();
    if (!this.activeClient || !trimmed) return;
    await Effect.runPromise(
      this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.metadata.update",
        commandId: CommandId.make(randomId("cmd")),
        threadId,
        title: trimmed,
      }),
    );
    const existing = this.allThreads.get(threadId);
    if (existing) {
      this.allThreads.set(threadId, { ...existing, title: trimmed });
    }
    const sub = this.threadSubs.get(threadId);
    if (sub?.accumulator) {
      sub.accumulator = { ...sub.accumulator, title: trimmed };
    }
    this.notify();
  }

  async archiveThread(threadId: ThreadId): Promise<void> {
    if (!this.activeClient) return;
    await Effect.runPromise(
      this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.archive",
        commandId: CommandId.make(randomId("cmd")),
        threadId,
      }),
    );
    this.allThreads.delete(threadId);
    this.removeThreadSubscription(threadId);
    this.notify();
  }

  async deleteThread(threadId: ThreadId): Promise<void> {
    if (!this.activeClient) return;
    await Effect.runPromise(
      this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.delete",
        commandId: CommandId.make(randomId("cmd")),
        threadId,
      }),
    );
    this.allThreads.delete(threadId);
    this.removeThreadSubscription(threadId);
    this.notify();
  }

  selectModel(threadId: ThreadId | null, selection: ModelSelection): void {
    const threadPreviousInstance = threadId
      ? (this.threadSubs.get(threadId)?.accumulator?.modelSelection?.instanceId ??
        this.allThreads.get(threadId)?.providerInstanceId ??
        this.selectedModel?.instanceId)
      : this.selectedModel?.instanceId;
    this.selectedModel = selection;
    this.options.storage.saveStoredModelSelection(selection);
    const nextProvider = this.providers.find((p) => p.instanceId === selection.instanceId);
    this.runtimeMode = resolveCompatibleRuntimeMode({
      runtimeMode: this.runtimeMode,
      supportedRuntimeModes: nextProvider?.supportedRuntimeModes,
      managedPolicy: this.managedPolicy,
    }).mode;
    this.notify();

    if (this.activeClient && threadId) {
      const commandType =
        threadPreviousInstance === selection.instanceId
          ? ("thread.model-selection.set" as const)
          : ("provider.switch" as const);
      void Effect.runPromise(
        this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: commandType,
          commandId: CommandId.make(randomId("cmd")),
          threadId,
          modelSelection: selection,
        }).pipe(Effect.ignore),
      );
    }
  }

  async toggleFavoriteModel(instanceId: ProviderInstanceId, model: string): Promise<void> {
    const exists = this.modelFavorites.some(
      (entry) => entry.provider === instanceId && entry.model === model,
    );
    const nextFavorite = !exists;
    this.modelFavorites = nextFavorite
      ? [...this.modelFavorites, { provider: instanceId, model }]
      : this.modelFavorites.filter(
          (entry) => entry.provider !== instanceId || entry.model !== model,
        );
    this.notify();
    if (!this.activeClient) return;
    const updated = await Effect.runPromise(
      this.activeClient[WS_METHODS.serverUpdateSettings]({
        patch: {
          setModelFavorites: [{ provider: instanceId, model, favorite: nextFavorite }],
        },
      }).pipe(Effect.orElseSucceed(() => null)),
    );
    if (updated) {
      this.serverSettings = updated;
      this.recomputeProviderCatalog();
      this.notify();
    }
  }

  selectRuntimeMode(threadId: ThreadId | null, mode: RuntimeMode): void {
    const activeProvider = this.providers.find(
      (p) => p.instanceId === this.selectedModel?.instanceId,
    );
    const compatible = resolveCompatibleRuntimeMode({
      runtimeMode: mode,
      supportedRuntimeModes: activeProvider?.supportedRuntimeModes,
      managedPolicy: this.managedPolicy,
    });
    if (compatible.isModeDenied(mode)) return;
    this.runtimeMode = compatible.mode;
    this.options.storage.saveStoredRuntimeMode(compatible.mode);
    this.notify();

    if (this.activeClient && threadId) {
      void Effect.runPromise(
        this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(randomId("cmd")),
          threadId,
          runtimeMode: this.runtimeMode,
        }).pipe(Effect.ignore),
      );
    }
  }

  selectInteractionMode(threadId: ThreadId | null, mode: ProviderInteractionMode): void {
    this.interactionMode = mode;
    this.notify();
    if (this.activeClient && threadId) {
      void Effect.runPromise(
        this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.interaction-mode.set",
          commandId: CommandId.make(randomId("cmd")),
          threadId,
          interactionMode: mode,
        }).pipe(Effect.ignore),
      );
    }
  }

  refreshModelCatalog(): void {
    if (!this.activeClient || !this.canRefreshModelCatalog) return;
    void Effect.runPromise(
      this.activeClient[WS_METHODS.serverRefreshProviders]({ modelCatalogOnly: true }).pipe(
        Effect.ignore,
      ),
    );
  }

  async respondApproval(input: {
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly decision: ProviderApprovalDecision;
    readonly feedback?: string;
  }): Promise<void> {
    if (!this.activeClient) return;
    await Effect.runPromise(
      this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "runtime-request.respond",
        commandId: CommandId.make(randomId("cmd")),
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
        ...(input.feedback ? { feedback: input.feedback } : {}),
      }),
    );
  }

  async respondUserInput(input: {
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly answers: Record<string, string | ReadonlyArray<string>>;
  }): Promise<void> {
    if (!this.activeClient) return;
    await Effect.runPromise(
      this.activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "runtime-request.respond",
        commandId: CommandId.make(randomId("cmd")),
        threadId: input.threadId,
        requestId: input.requestId,
        answers: input.answers,
      }),
    );
  }

  async loadTurnItemOutput(threadId: ThreadId, itemId: string): Promise<void> {
    if (!this.activeClient) return;
    const sub = this.threadSubs.get(threadId);
    if (!sub) return;
    const result = await Effect.runPromise(
      this.activeClient[ORCHESTRATION_V2_WS_METHODS.getTurnItem]({
        threadId,
        itemId: TurnItemId.make(itemId),
      }).pipe(Effect.orElseSucceed(() => null)),
    );
    const item = result?.item;
    if (!item) return;
    if (item.type === "command_execution" && typeof item.output === "string") {
      sub.expandedOutputs.set(itemId, item.output);
      this.notify();
    } else if (item.type === "dynamic_tool" && item.output !== undefined) {
      const serialized =
        typeof item.output === "string" ? item.output : JSON.stringify(item.output, null, 2);
      sub.expandedOutputs.set(itemId, serialized);
      this.notify();
    }
  }

  async uploadAttachment(input: {
    readonly name: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
  }): Promise<ChatAttachment> {
    const client = this.activeClient;
    if (!client) {
      throw new Error("Not connected to AnyWork server.");
    }
    if (input.bytes.byteLength === 0) {
      throw new Error(`Cannot upload empty file "${input.name}".`);
    }
    const normalizedMime = (input.mimeType || "application/octet-stream").trim().toLowerCase();
    const isImage = /^image\/(png|jpeg|gif|webp)$/.test(normalizedMime);
    const maxBytes = isImage
      ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
    if (input.bytes.byteLength > maxBytes) {
      throw new Error(
        `"${input.name}" exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB attachment limit.`,
      );
    }
    const minted = await Effect.runPromise(
      client[WS_METHODS.attachmentsCreateUploadUrl](
        isImage
          ? {
              type: "image",
              name: input.name,
              mimeType: normalizedMime as "image/png" | "image/jpeg" | "image/gif" | "image/webp",
              sizeBytes: input.bytes.byteLength,
            }
          : {
              type: "file",
              name: input.name,
              mimeType: normalizedMime,
              sizeBytes: input.bytes.byteLength,
            },
      ),
    );

    const uploadUrl = `${this.serverOrigin.replace(/\/+$/, "")}${minted.relativeUrl}`;
    const headers: Record<string, string> = {
      "Content-Type": normalizedMime,
    };
    if (this.activeBearerToken) {
      headers.Authorization = `Bearer ${this.activeBearerToken}`;
    }
    const uploadRes = await fetch(uploadUrl, {
      method: "POST",
      headers,
      body: Buffer.from(input.bytes),
    });
    if (!uploadRes.ok) {
      await Effect.runPromise(
        client[WS_METHODS.attachmentsDelete]({ attachmentId: minted.attachmentId }).pipe(
          Effect.ignore,
        ),
      );
      throw new Error(`Attachment upload failed (HTTP ${uploadRes.status}).`);
    }

    return isImage
      ? {
          type: "image",
          id: ChatAttachmentId.make(minted.attachmentId),
          name: input.name,
          mimeType: normalizedMime as "image/png" | "image/jpeg" | "image/gif" | "image/webp",
          sizeBytes: input.bytes.byteLength,
        }
      : {
          type: "file",
          id: ChatAttachmentId.make(minted.attachmentId),
          name: input.name,
          mimeType: normalizedMime,
          sizeBytes: input.bytes.byteLength,
        };
  }

  async deleteAttachment(attachmentId: string): Promise<void> {
    if (!this.activeClient) return;
    await Effect.runPromise(
      this.activeClient[WS_METHODS.attachmentsDelete]({ attachmentId }).pipe(Effect.ignore),
    );
  }

  dispose(): void {
    this.disposed = true;
    this.sessionGeneration += 1;
    this.interruptAllThreadSubscriptions();
    if (this.connectionFiber) {
      void Effect.runPromise(Fiber.interrupt(this.connectionFiber));
      this.connectionFiber = null;
    }
    this.activeClient = null;
  }

  private notify(): void {
    if (!this.disposed) {
      this.options.onStateChange();
    }
  }

  private getOrCreateSub(threadId: ThreadId): ActiveThreadSubscription {
    let sub = this.threadSubs.get(threadId);
    if (!sub) {
      sub = {
        threadId,
        accumulator: null,
        optimisticMessages: [],
        expandedOutputs: new Map(),
        fiber: null,
      };
      this.threadSubs.set(threadId, sub);
    }
    return sub;
  }

  private removeThreadSubscription(threadId: ThreadId): void {
    const sub = this.threadSubs.get(threadId);
    if (!sub) return;
    if (sub.fiber) {
      void Effect.runPromise(Fiber.interrupt(sub.fiber));
      sub.fiber = null;
    }
    this.threadSubs.delete(threadId);
  }

  private cleanupUnusedSubscription(threadId: ThreadId): void {
    for (const boundId of this.paneBindings.values()) {
      if (boundId === threadId) return;
    }
    this.removeThreadSubscription(threadId);
  }

  private interruptAllThreadSubscriptions(): void {
    for (const sub of this.threadSubs.values()) {
      if (sub.fiber) {
        void Effect.runPromise(Fiber.interrupt(sub.fiber));
        sub.fiber = null;
      }
    }
  }

  private ensureThreadSubscribed(threadId: ThreadId): void {
    const sub = this.getOrCreateSub(threadId);
    if (!this.activeClient || sub.fiber) return;
    this.startThreadSubscription(this.activeClient, sub);
  }

  private resubscribeAllBoundThreads(client: AnyworkWsClient): void {
    const needed = new Set<ThreadId>();
    for (const threadId of this.paneBindings.values()) {
      if (threadId) needed.add(threadId);
    }
    for (const threadId of needed) {
      const sub = this.getOrCreateSub(threadId);
      if (sub.fiber) {
        void Effect.runPromise(Fiber.interrupt(sub.fiber));
        sub.fiber = null;
      }
      this.startThreadSubscription(client, sub);
    }
  }

  private startThreadSubscription(client: AnyworkWsClient, sub: ActiveThreadSubscription): void {
    const stream = client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
      threadId: sub.threadId,
    });
    let startedFiber: Fiber.Fiber<void, never> | null = null;
    startedFiber = Effect.runFork(
      Stream.runForEach(stream, (item) =>
        Effect.sync(() => {
          if (item.kind === "snapshot") {
            sub.accumulator = createAccumulatorFromSnapshot(item.projection);
            const serverMsgIds = new Set(item.projection.messages.map((m) => m.id));
            sub.optimisticMessages = sub.optimisticMessages.filter(
              (m) => !serverMsgIds.has(m.id as MessageId),
            );
            this.notify();
          } else if (item.kind === "event" && sub.accumulator) {
            sub.accumulator = applyDomainEventToAccumulator(sub.accumulator, item.event);
            if (item.event.type === "message.updated") {
              const incomingId = item.event.payload.id;
              sub.optimisticMessages = sub.optimisticMessages.filter((m) => m.id !== incomingId);
            }
            this.notify();
          }
        }),
      ).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.void;
          }
          return Effect.sync(() => {
            this.options.log(`Thread subscription ${sub.threadId} ended: ${Cause.pretty(cause)}`);
          });
        }),
        Effect.ensuring(
          Effect.sync(() => {
            if (startedFiber !== null && sub.fiber === startedFiber) {
              sub.fiber = null;
            }
          }),
        ),
      ),
    );
    sub.fiber = startedFiber;
  }

  private recomputeProviderCatalog(): void {
    const entries = deriveProviderEntries(this.providers, this.serverSettings, this.boundProjectId);
    this.availableModels = buildAvailableModelOptions(
      entries,
      this.serverSettings?.providerModelPreferences,
    );
    const resolved = resolveInitialModelSelection({
      availableModels: this.availableModels,
      storedSelection: this.selectedModel,
      serverDefault: this.serverSettings?.defaultModelSelection ?? null,
    });
    if (resolved) {
      this.selectedModel = resolved;
    }
    this.modelFavorites = this.serverSettings?.favorites ?? [];
    const activeProvider = this.providers.find(
      (provider) => provider.instanceId === this.selectedModel?.instanceId,
    );
    this.runtimeMode = resolveCompatibleRuntimeMode({
      runtimeMode: this.runtimeMode,
      supportedRuntimeModes: activeProvider?.supportedRuntimeModes,
      managedPolicy: this.managedPolicy,
    }).mode;

    const collectedSkills: Array<SkillSummary> = [];
    const seenSkills = new Set<string>();
    for (const entry of entries) {
      if (!entry.enabled) continue;
      for (const skill of entry.snapshot.skills) {
        if (!skill.enabled || skill.userInvocable === false) continue;
        if (seenSkills.has(skill.name)) continue;
        seenSkills.add(skill.name);
        collectedSkills.push({
          name: skill.name,
          description: skill.shortDescription || skill.description || "",
          providerLabel: entry.displayName,
        });
      }
    }
    this.skills = collectedSkills;
  }

  private restartConnectionLoop(): void {
    this.sessionGeneration += 1;
    const generation = this.sessionGeneration;
    const previousFiber = this.connectionFiber;
    this.connectionFiber = null;
    this.interruptAllThreadSubscriptions();
    this.activeClient = null;
    this.connectionStatus = "connecting";
    this.errorMessage = null;
    this.notify();

    const self = this;
    const loop: Effect.Effect<void, never> = Effect.gen(function* () {
      if (previousFiber) {
        yield* Fiber.interrupt(previousFiber);
      }
      if (self.disposed || self.sessionGeneration !== generation) return;

      let backoffMs = 1_000;
      while (!self.disposed && self.sessionGeneration === generation) {
        const outcome = yield* Effect.exit(
          self.runSingleSession(generation, () => {
            backoffMs = 1_000;
          }),
        );
        if (self.disposed || self.sessionGeneration !== generation) return;

        if (outcome._tag === "Failure") {
          if (Cause.hasInterruptsOnly(outcome.cause)) {
            return;
          }
          const failure = Cause.squash(outcome.cause);
          if (isClientBridgeError(failure) && failure.kind === "auth_required") {
            self.connectionStatus = "auth_required";
            self.errorMessage = failure.message;
            self.notify();
            return;
          }
          self.connectionStatus = "disconnected";
          self.errorMessage =
            failure instanceof Error ? failure.message : Cause.pretty(outcome.cause);
          self.options.log(`Connection dropped: ${self.errorMessage}`);
          self.notify();
        } else {
          self.connectionStatus = "connecting";
          self.notify();
        }

        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(backoffMs * 2, 15_000);
      }
    });

    this.connectionFiber = Effect.runFork(loop);
  }

  private runSingleSession(generation: number, onConnected: () => void) {
    const self = this;
    const isCurrentGeneration = () => !self.disposed && self.sessionGeneration === generation;
    return Effect.gen(function* () {
      const params = yield* Effect.promise(() => self.options.getConnectionParams());
      if (!isCurrentGeneration()) return;
      self.serverOrigin = params.serverOrigin;
      self.configuredServerOrigin = params.configuredServerOrigin?.trim() ?? "";
      self.discoveredOrigin = params.discoveredOrigin;
      self.hasStoredToken = params.hasStoredToken;
      self.connectionStatus = "connecting";
      self.notify();

      const authenticate = self.options.authenticate ?? authenticateAnyworkConnection;
      const auth = yield* Effect.promise(() =>
        authenticate({
          serverOrigin: params.serverOrigin,
          credential: params.credential,
        }),
      );
      if (!isCurrentGeneration()) return;

      if (!auth.ok) {
        return yield* new ClientBridgeError({
          kind: auth.kind,
          message: auth.message,
        });
      }

      self.activeBearerToken = auth.bearerToken;
      if (auth.exchangedNewToken && auth.bearerToken) {
        yield* Effect.promise(() => self.options.storage.saveExchangedToken(auth.bearerToken!));
        if (!isCurrentGeneration()) return;
        self.hasStoredToken = true;
      }

      const socketUrl = buildAnyworkSocketUrl({
        serverOrigin: params.serverOrigin,
        ...(auth.wsTicket ? { wsTicket: auth.wsTicket } : {}),
      });

      const protocolLayer: Layer.Layer<RpcClient.Protocol, Socket.SocketError> = self.options
        .createProtocolLayer
        ? self.options.createProtocolLayer(socketUrl)
        : RpcClient.layerProtocolSocket({
            retryTransientErrors: false,
          }).pipe(
            Layer.provide(
              Socket.layerWebSocket(socketUrl, { openTimeout: "10 seconds" }).pipe(
                Layer.provide(nodeWebSocketConstructorLayer),
              ),
            ),
            Layer.provide(RpcSerialization.layerJson),
          );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const client = yield* makeScopedRpcClient(protocolLayer);
          if (!isCurrentGeneration()) return;
          self.activeClient = client;

          const config = yield* client[WS_METHODS.serverGetConfig]({});
          if (!isCurrentGeneration()) return;
          self.environmentLabel = config.environment.label || "AnyWork Server";
          self.providers = config.providers;
          self.serverSettings = config.settings;
          self.managedPolicy = config.managedPolicy ?? null;
          self.canRefreshModelCatalog =
            config.environment.capabilities.modelCatalogRefresh === true;
          self.canThreadStop = config.environment.capabilities.threadStop === true;
          if (self.options.storage.getStoredRuntimeMode() === null) {
            self.runtimeMode = config.settings.defaultRuntimeMode ?? "auto-accept-edits";
          }
          self.recomputeProviderCatalog();

          self.connectionStatus = "connected";
          self.errorMessage = null;
          onConnected();
          self.notify();

          self.resubscribeAllBoundThreads(client);

          yield* Effect.forkChild(
            Stream.runForEach(
              client[WS_METHODS.subscribeServerConfig]({ providerStatusDeltas: true }),
              (configEvent) =>
                Effect.sync(() => {
                  if (!isCurrentGeneration()) return;
                  if (configEvent.type === "snapshot") {
                    self.environmentLabel =
                      configEvent.config.environment.label || "AnyWork Server";
                    self.providers = configEvent.config.providers;
                    self.serverSettings = configEvent.config.settings;
                    self.managedPolicy = configEvent.config.managedPolicy ?? null;
                    self.canRefreshModelCatalog =
                      configEvent.config.environment.capabilities.modelCatalogRefresh === true;
                    self.canThreadStop =
                      configEvent.config.environment.capabilities.threadStop === true;
                    self.recomputeProviderCatalog();
                    self.notify();
                  } else if (configEvent.type === "providerStatuses") {
                    self.providers = configEvent.payload.providers;
                    self.recomputeProviderCatalog();
                    self.notify();
                  } else if (configEvent.type === "providerStatusDeltas") {
                    self.providers = applyServerProviderDeltas(
                      self.providers,
                      configEvent.payload.providers,
                    );
                    self.recomputeProviderCatalog();
                    self.notify();
                  } else if (configEvent.type === "settingsUpdated") {
                    self.serverSettings = configEvent.payload.settings;
                    self.recomputeProviderCatalog();
                    self.notify();
                  }
                }),
            ).pipe(Effect.ignore),
          );

          yield* Stream.runForEach(
            client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}),
            (shellItem) =>
              Effect.sync(() => {
                if (!isCurrentGeneration()) return;
                if (shellItem.kind === "snapshot") {
                  if (shellItem.resolvedRepositoryIdentityRoots !== undefined) {
                    // Metadata-only project repository-identity enrichment refresh intentionally
                    // carries `threads: []` and only the enriched projects; preserve active state.
                    return;
                  }
                  self.projects = shellItem.snapshot.projects.map((p) => ({
                    id: p.id,
                    title: p.title,
                    workspaceRoot: p.workspaceRoot,
                  }));
                  self.allThreads.clear();
                  for (const thread of shellItem.snapshot.threads) {
                    if (thread.archivedAt !== null) continue;
                    self.allThreads.set(thread.id, toThreadListItem(thread));
                  }
                  const matched = matchProjectForWorkspaceRoot(
                    params.workspaceRoot,
                    self.projects,
                    self.options.storage.getStoredProjectId(),
                  );
                  self.boundProjectId = matched?.id ?? null;
                  self.recomputeProviderCatalog();
                  self.notify();
                } else if (shellItem.kind === "project.updated") {
                  const next: ProjectSummary = {
                    id: shellItem.project.id,
                    title: shellItem.project.title,
                    workspaceRoot: shellItem.project.workspaceRoot,
                  };
                  self.projects = [
                    next,
                    ...self.projects.filter((project) => project.id !== next.id),
                  ];
                  if (!self.boundProjectId) {
                    const matched = matchProjectForWorkspaceRoot(
                      params.workspaceRoot,
                      self.projects,
                      self.options.storage.getStoredProjectId(),
                    );
                    self.boundProjectId = matched?.id ?? null;
                  }
                  self.notify();
                } else if (shellItem.kind === "project.removed") {
                  self.projects = self.projects.filter(
                    (project) => project.id !== shellItem.projectId,
                  );
                  if (self.boundProjectId === shellItem.projectId) {
                    self.boundProjectId = self.projects[0]?.id ?? null;
                  }
                  self.notify();
                } else if (shellItem.kind === "thread.updated") {
                  if (shellItem.location === "archive" || shellItem.thread.archivedAt !== null) {
                    self.allThreads.delete(shellItem.thread.id);
                    self.removeThreadSubscription(shellItem.thread.id);
                    self.options.onThreadRemoved?.(shellItem.thread.id);
                  } else {
                    self.allThreads.set(shellItem.thread.id, toThreadListItem(shellItem.thread));
                  }
                  self.notify();
                } else if (shellItem.kind === "thread.removed") {
                  self.allThreads.delete(shellItem.threadId);
                  self.removeThreadSubscription(shellItem.threadId);
                  self.options.onThreadRemoved?.(shellItem.threadId);
                  self.notify();
                }
              }),
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (self.sessionGeneration === generation) {
                self.interruptAllThreadSubscriptions();
                self.activeClient = null;
              }
            }),
          ),
        ),
      );
    });
  }
}
