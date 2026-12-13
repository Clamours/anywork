import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2RpcSchemas,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerConfig,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RpcClient from "effect/rpc/RpcClient";
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError";
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { isActiveThreadStatus } from "../shared/protocol.ts";
import { AnyworkClient } from "./anyworkClient.ts";

const MOCK_SERVER_CONFIG: ServerConfig = {
  environment: {
    environmentId: EnvironmentId.make("env-test"),
    label: "Test AnyWork Server",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.1.0",
    capabilities: { repositoryIdentity: true, modelCatalogRefresh: true, threadStop: true },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
  },
  cwd: "/workspace/repo",
  keybindingsConfigPath: "/tmp/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [
    {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-12T06:00:00.000Z",
      models: [
        {
          slug: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          shortName: "Sonnet 4.6",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-12T06:00:00.000Z",
      models: [
        {
          slug: "gpt-5.3-codex",
          name: "GPT-5.3 Codex",
          shortName: "GPT-5.3 Codex",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/tmp/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
};

const WIRE_SERVER_CONFIG = Schema.encodeSync(Schema.toCodecJson(ServerConfig))(MOCK_SERVER_CONFIG);
const encodeWireThreadStreamItem = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2RpcSchemas.subscribeThread.output),
);

interface RecordedRequest {
  readonly tag: string;
  readonly payload: unknown;
}

/**
 * Builds a scoped in-memory RpcClient.Protocol that immediately fails sends if its Layer scope
 * has already closed (catching the Effect.provide(protocolLayer) premature-close bug).
 */
function makeScopedTestProtocolLayer(options: {
  readonly onRequest: (
    request: Extract<FromClientEncoded, { readonly _tag: "Request" }>,
    emit: (message: FromServerEncoded) => void,
  ) => void;
  readonly onFinalized?: () => void;
}): Layer.Layer<RpcClient.Protocol> {
  return Layer.effect(
    RpcClient.Protocol,
    Effect.gen(function* () {
      const serialization = yield* RpcSerialization.RpcSerialization;
      let closed = false;
      const incoming = yield* Queue.unbounded<{
        readonly clientId: number;
        readonly message: FromServerEncoded;
      }>();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true;
          options.onFinalized?.();
        }).pipe(Effect.andThen(Queue.shutdown(incoming))),
      );

      return yield* RpcClient.Protocol.make((writeResponse) =>
        Effect.gen(function* () {
          yield* Effect.forkScoped(
            Effect.forever(
              Queue.take(incoming).pipe(
                Effect.flatMap(({ clientId, message }) => writeResponse(clientId, message)),
              ),
            ),
          );
          return {
            supportsAck: true,
            supportsTransferables: false,
            codecFor: serialization.codecFor,
            send: (clientId, request) => {
              if (closed) {
                return Effect.fail(
                  new RpcClientError({
                    reason: new RpcClientDefect({
                      message: "Protocol scope was already closed before send",
                      cause: "scope_closed",
                    }),
                  }),
                );
              }
              if (request._tag === "Request") {
                options.onRequest(request, (message) => {
                  if (!closed) {
                    Queue.offerUnsafe(incoming, { clientId, message });
                  }
                });
              }
              return Effect.void;
            },
          };
        }),
      );
    }),
  ).pipe(Layer.provide(RpcSerialization.layerJson));
}

function exitSuccess(requestId: string | number, value: unknown): FromServerEncoded {
  return {
    _tag: "Exit",
    requestId,
    exit: { _tag: "Success", value },
  };
}

function chunkResponse(
  requestId: string | number,
  values: readonly [unknown, ...Array<unknown>],
): FromServerEncoded {
  return {
    _tag: "Chunk",
    requestId,
    values,
  };
}

function makeWireShellSnapshot(threads: ReadonlyArray<Record<string, unknown>>) {
  return {
    kind: "snapshot",
    snapshot: {
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [
        {
          id: "proj-1",
          title: "Repo",
          workspaceRoot: "/workspace/repo",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-12-12T06:00:00.000Z",
          updatedAt: "2026-12-12T06:00:00.000Z",
        },
      ],
      threads,
      archivedThreads: [],
    },
  };
}

function makeWireThreadShell(input: {
  readonly id: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly status?: string;
}) {
  return {
    id: input.id,
    projectId: "proj-1",
    title: `Thread ${input.id}`,
    providerInstanceId: input.providerInstanceId,
    modelSelection: {
      instanceId: input.providerInstanceId,
      model: input.model,
    },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      rootThreadId: input.id,
      parentThreadId: null,
      relationshipToParent: null,
      sideChat: false,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: null,
    activeRunId: null,
    status: input.status ?? "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: "2026-12-12T06:00:00.000Z",
    updatedAt: "2026-12-12T06:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
  };
}

describe("AnyworkClient", () => {
  it("keeps scoped RPC protocol alive, streams shell state, sends auto-intent follow-ups, stops gracefully, switches per-thread providers, and handles reconnects cleanly", async () => {
    const requests: Array<RecordedRequest> = [];
    const removedThreads: Array<ThreadId> = [];
    let emitShellEvent: ((item: unknown) => void) | null = null;
    let sessionCount = 0;
    let finalizedCount = 0;

    const shellLoaded = Promise.withResolvers<void>();
    const threadSubscribed = Promise.withResolvers<void>();
    const modelSwitchDispatched = Promise.withResolvers<void>();
    const reconnected = Promise.withResolvers<void>();
    const removedNotified = Promise.withResolvers<void>();

    const claudeThreadId = ThreadId.make("thread-claude");
    const codexThreadId = ThreadId.make("thread-codex");
    let failNextLaunch = true;

    const client = new AnyworkClient({
      getConnectionParams: async () => ({
        serverOrigin: "http://127.0.0.1:3774",
        configuredServerOrigin: "",
        discoveredOrigin: "http://127.0.0.1:3774",
        credential: "tok-valid",
        hasStoredToken: true,
        workspaceRoot: "/workspace/repo",
      }),
      storage: {
        getStoredModelSelection: () => null,
        saveStoredModelSelection: () => undefined,
        getStoredRuntimeMode: () => null,
        saveStoredRuntimeMode: () => undefined,
        getStoredProjectId: () => null,
        saveStoredProjectId: () => undefined,
        saveExchangedToken: async () => undefined,
      },
      authenticate: async () => ({
        ok: true,
        wsTicket: "ticket-1",
        bearerToken: "tok-valid",
        exchangedNewToken: false,
      }),
      createProtocolLayer: () => {
        sessionCount += 1;
        return makeScopedTestProtocolLayer({
          onFinalized: () => {
            finalizedCount += 1;
          },
          onRequest: (request, emit) => {
            requests.push({ tag: request.tag, payload: request.payload });
            if (request.tag === WS_METHODS.serverGetConfig) {
              emit(exitSuccess(request.id, WIRE_SERVER_CONFIG));
              return;
            }
            if (request.tag === WS_METHODS.subscribeServerConfig) {
              emit(chunkResponse(request.id, [{ type: "snapshot", config: WIRE_SERVER_CONFIG }]));
              return;
            }
            if (request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
              const shellReqId = request.id;
              emitShellEvent = (item) => emit(chunkResponse(shellReqId, [item]));
              emit(
                chunkResponse(shellReqId, [
                  makeWireShellSnapshot([
                    makeWireThreadShell({
                      id: claudeThreadId,
                      providerInstanceId: "claudeAgent",
                      model: "claude-sonnet-4-6",
                      status: "running",
                    }),
                    makeWireThreadShell({
                      id: codexThreadId,
                      providerInstanceId: "codex",
                      model: "gpt-5.3-codex",
                      status: "idle",
                    }),
                  ]),
                  // Metadata-only project repository-identity enrichment refresh intentionally
                  // carries `threads: []` and must NEVER clear existing threads or projects.
                  {
                    ...makeWireShellSnapshot([]),
                    resolvedRepositoryIdentityRoots: ["/workspace/repo"],
                  },
                ]),
              );
              return;
            }
            if (request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
              const payload = request.payload as { readonly threadId: string };
              const tid = ThreadId.make(payload.threadId);
              const now = DateTime.makeUnsafe("2026-12-12T06:00:00.000Z");
              const wireSnapshot = encodeWireThreadStreamItem({
                kind: "snapshot",
                snapshotSequence: 1,
                projection: {
                  thread: {
                    id: tid,
                    projectId: ProjectId.make("proj-1"),
                    title: `Subscribed ${payload.threadId}`,
                    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("claudeAgent"),
                      model: "claude-sonnet-4-6",
                    },
                    runtimeMode: "auto-accept-edits",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: null,
                    lineage: {
                      rootThreadId: tid,
                      parentThreadId: null,
                      relationshipToParent: null,
                      sideChat: false,
                    },
                    forkedFrom: null,
                    activeProviderThreadId: null,
                    createdBy: "user",
                    creationSource: "web",
                    createdAt: now,
                    updatedAt: now,
                    lastVisitedAt: now,
                    archivedAt: null,
                    deletedAt: null,
                  },
                  runs: [],
                  attempts: [],
                  nodes: [],
                  subagents: [],
                  providerSessions: [],
                  providerThreads: [],
                  providerTurns: [],
                  runtimeRequests: [],
                  messages: [],
                  plans: [],
                  turnItems: [],
                  checkpointScopes: [],
                  checkpoints: [],
                  contextHandoffs: [],
                  contextTransfers: [],
                  visibleTurnItems: [],
                  updatedAt: now,
                },
              });
              emit(chunkResponse(request.id, [wireSnapshot]));
              return;
            }
            if (request.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
              emit(exitSuccess(request.id, { sequence: requests.length }));
              const cmd = request.payload as { readonly type?: string };
              if (cmd.type === "provider.switch" || cmd.type === "thread.model-selection.set") {
                modelSwitchDispatched.resolve();
              }
              return;
            }
            if (request.tag === ORCHESTRATION_V2_WS_METHODS.launchThread && failNextLaunch) {
              failNextLaunch = false;
              emit({
                _tag: "Exit",
                requestId: request.id,
                exit: {
                  _tag: "Failure",
                  cause: [
                    {
                      _tag: "Die",
                      defect: { name: "Error", message: "Simulated launch failure" },
                    },
                  ],
                },
              });
              return;
            }
            if (request.tag === ORCHESTRATION_V2_WS_METHODS.forceStopThread) {
              emit(exitSuccess(request.id, { stopped: true }));
            }
          },
        });
      },
      onStateChange: () => {
        const snap = client.getSharedSnapshot();
        if (snap.connectionStatus === "connected") {
          if (sessionCount === 1 && snap.projects.length === 1 && snap.threads.length === 2) {
            shellLoaded.resolve();
          }
          if (client.getThreadViewState(claudeThreadId).title === `Subscribed ${claudeThreadId}`) {
            threadSubscribed.resolve();
          }
          if (sessionCount === 2 && snap.projects.length === 1) {
            reconnected.resolve();
          }
        }
      },
      onThreadRemoved: (threadId) => {
        removedThreads.push(threadId);
        removedNotified.resolve();
      },
      log: () => undefined,
    });

    try {
      client.start();
      await shellLoaded.promise;

      // Scoped protocol must remain open during active session (finalizedCount === 0).
      expect(finalizedCount).toBe(0);
      expect(client.getSharedSnapshot().connectionStatus).toBe("connected");
      expect(client.getSharedSnapshot().configuredServerOrigin).toBe("");
      expect(client.getSharedSnapshot().boundProjectId).toBe("proj-1");
      expect(client.getActiveRunningCount()).toBe(1);
      expect(client.hasThread(claudeThreadId)).toBe(true);
      expect(client.hasThread(ThreadId.make("nonexistent"))).toBe(false);
      expect(isActiveThreadStatus("preparing")).toBe(true);
      expect(isActiveThreadStatus("waiting")).toBe(true);
      expect(isActiveThreadStatus("idle")).toBe(false);

      // Failed launchThread must clean up optimistic subscription instead of leaking it.
      await expect(
        client.sendMessage({ threadId: null, text: "First turn", attachments: [] }),
      ).rejects.toThrow();

      // Existing-thread sendMessage includes deliveryIntent: "auto".
      await client.sendMessage({
        threadId: claudeThreadId,
        text: "Steer or queue follow-up",
        attachments: [],
      });
      const dispatchedCommands = () =>
        requests
          .filter((r) => r.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand)
          .map((r) => r.payload as OrchestrationV2Command);

      expect(dispatchedCommands().at(-1)).toMatchObject({
        type: "message.dispatch",
        threadId: claudeThreadId,
        deliveryIntent: "auto",
      });

      // stopRun uses graceful thread.stop when capability is enabled, never forceStopThread.
      await client.stopRun(claudeThreadId);
      expect(dispatchedCommands().at(-1)).toMatchObject({
        type: "thread.stop",
        threadId: claudeThreadId,
      });
      expect(requests.some((r) => r.tag === ORCHESTRATION_V2_WS_METHODS.forceStopThread)).toBe(
        false,
      );

      // selectModel compares against the TARGET thread's provider, not global selectedModel.
      client.selectModel(codexThreadId, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      });
      await modelSwitchDispatched.promise;
      expect(dispatchedCommands().at(-1)).toMatchObject({
        type: "provider.switch",
        threadId: codexThreadId,
      });

      // Bind a live thread subscription and verify rename + archive clear both allThreads and threadSubs.
      client.bindPaneThread("sidebar", claudeThreadId);
      await threadSubscribed.promise;

      // renameThread immediately updates local thread summary and subscribed view state.
      await client.renameThread(claudeThreadId, "Renamed Claude Thread");
      expect(client.getThreadSummary(claudeThreadId)?.title).toBe("Renamed Claude Thread");
      expect(client.getThreadViewState(claudeThreadId).title).toBe("Renamed Claude Thread");
      expect(dispatchedCommands().at(-1)).toMatchObject({
        type: "thread.metadata.update",
        threadId: claudeThreadId,
        title: "Renamed Claude Thread",
      });

      // archiveThread immediately removes the archived thread from allThreads AND threadSubs.
      await client.archiveThread(claudeThreadId);
      expect(client.hasThread(claudeThreadId)).toBe(false);
      expect(client.getSharedSnapshot().threads.some((t) => t.id === claudeThreadId)).toBe(false);
      expect(dispatchedCommands().at(-1)).toMatchObject({
        type: "thread.archive",
        threadId: claudeThreadId,
      });

      // Shell thread.removed event notifies onThreadRemoved so panes can unbind.
      expect(emitShellEvent).not.toBeNull();
      emitShellEvent!({
        kind: "thread.removed",
        sequence: 2,
        location: "active",
        threadId: codexThreadId,
      });
      await removedNotified.promise;
      expect(removedThreads).toContain(codexThreadId);

      // Reconnecting closes session 1 cleanly and opens session 2 without clobbering activeClient.
      client.reconnect();
      await reconnected.promise;
      expect(client.getSharedSnapshot().connectionStatus).toBe("connected");
      expect(sessionCount).toBe(2);
      expect(finalizedCount).toBe(1);
    } finally {
      client.dispose();
    }
  });
});
