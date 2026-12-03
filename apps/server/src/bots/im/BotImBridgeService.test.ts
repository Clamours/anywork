import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ServerActivation } from "../../serverActivation.ts";
import * as BotNotificationService from "../BotNotificationService.ts";
import * as BotService from "../BotService.ts";
import * as BotStore from "../BotStore.ts";
import * as BotImBridgeService from "./BotImBridgeService.ts";
import {
  FEISHU_FRAME_METHOD_DATA,
  decodeFeishuFrame,
  encodeFeishuFrame,
} from "./FeishuProtobuf.ts";

const makeBot = (id: string, slug: string, name: string, primaryThreadId: ThreadId) => ({
  id: BotId.make(id),
  slug: BotSlug.make(slug),
  name,
  description: "IM bridge bot",
  avatar: DEFAULT_BOT_AVATAR,
  status: "active" as const,
  homeProjectId: null,
  managedWorkspaceProjectId: null,
  primaryThreadId,
  lastReadAt: null,
  modelSelection: null,
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
  toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
  isolateNativeMcp: true,
  autoMemory: true,
  browserProfileId: null,
  createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
});

describe("BotImBridgeService", () => {
  it.effect(
    "bridges inbound IM chat, replies back on run completion, and resolves approval cards & commands",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread:bot_im_bridge");
        const runId = RunId.make("run:im_1");
        const approvalReqId = RuntimeRequestId.make("req:approval_1");
        const userInputReqId = RuntimeRequestId.make("req:input_1");

        const sentRequests: Array<{ readonly url: string; readonly body: string }> = [];
        const dispatchedCommands = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
        const latestUserMessageId = yield* Ref.make<MessageId | null>(null);
        const pendingRuntimeMode = yield* Ref.make<"none" | "approval" | "user_input">("none");

        const mockHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            const body =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            sentRequests.push({ url: request.url, body });
            if (request.url.includes("tenant_access_token")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({ code: 0, msg: "ok", tenant_access_token: "t-feishu-live" }),
                  { status: 200 },
                ),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ code: 0, ok: true }), { status: 200 }),
            );
          }),
        );

        const secrets = new Map<string, Uint8Array>();
        const mockSecretStore = Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: (name) => Effect.succeed(Option.fromUndefinedOr(secrets.get(name))),
            set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            getOrCreateRandom: () => Effect.die("unused"),
            remove: (name) => Effect.sync(() => void secrets.delete(name)),
          }),
        );

        const mockOrchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.empty,
          dispatch: (command: OrchestrationV2ServerCommand) =>
            Effect.gen(function* () {
              yield* Ref.update(dispatchedCommands, (items) => [...items, command]);
              if (command.type === "message.dispatch") {
                yield* Ref.set(latestUserMessageId, command.messageId);
              }
              return { sequence: 1 } as never;
            }),
        });

        const mockProjections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.gen(function* () {
              const userMessageId = yield* Ref.get(latestUserMessageId);
              const mode = yield* Ref.get(pendingRuntimeMode);
              const now = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
              return {
                runs: [
                  {
                    id: runId,
                    status: "completed",
                    userMessageId,
                  },
                ],
                messages: [
                  {
                    id: MessageId.make("msg:assistant_1"),
                    runId,
                    role: "assistant",
                    text: "All 42 tests passed on staging.",
                  },
                ],
                runtimeRequests:
                  mode === "approval"
                    ? [
                        {
                          id: approvalReqId,
                          nodeId: NodeId.make("node:1"),
                          providerTurnId: null,
                          nativeRequestRef: null,
                          kind: "command",
                          status: "pending",
                          responseCapability: {
                            type: "live",
                            providerSessionId: ProviderSessionId.make("sess:1"),
                          },
                          createdAt: now,
                          resolvedAt: null,
                        },
                      ]
                    : mode === "user_input"
                      ? [
                          {
                            id: userInputReqId,
                            nodeId: NodeId.make("node:1"),
                            providerTurnId: null,
                            nativeRequestRef: null,
                            kind: "user_input",
                            status: "pending",
                            responseCapability: {
                              type: "live",
                              providerSessionId: ProviderSessionId.make("sess:1"),
                            },
                            createdAt: now,
                            resolvedAt: null,
                          },
                        ]
                      : [],
                turnItems: [
                  {
                    id: TurnItemId.make("item:approval"),
                    type: "approval_request",
                    requestId: approvalReqId,
                    requestKind: "command",
                    prompt: "Run `pnpm deploy:staging`",
                    reason: "Deploy verified build",
                  },
                  {
                    id: TurnItemId.make("item:input"),
                    type: "user_input_request",
                    requestId: userInputReqId,
                    questions: [
                      {
                        id: "env",
                        header: "Target",
                        question: "Which environment should I deploy?",
                        options: [{ label: "staging", description: "Staging cluster" }],
                      },
                    ],
                  },
                ],
              } as never;
            }),
        });

        const mockBotService = Layer.mock(BotService.BotService)({
          openPrimaryThread: (input) =>
            Effect.succeed({
              botId: input.id,
              projectId: "proj:1" as never,
              threadId,
            }),
        });

        const baseLayer = Layer.mergeAll(
          BotStore.layer,
          BotNotificationService.layer.pipe(Layer.provide(BotStore.layer)),
        ).pipe(
          Layer.provideMerge(mockSecretStore),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, mockHttp)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        const fullLayer = BotImBridgeService.layer.pipe(
          Layer.provideMerge(baseLayer),
          Layer.provideMerge(mockBotService),
          Layer.provideMerge(mockOrchestrator),
          Layer.provideMerge(mockProjections),
          Layer.provideMerge(BotImBridgeService.defaultWebSocketFactoryLayer),
        );

        yield* Effect.gen(function* () {
          const store = yield* BotStore.BotStore;
          const notifications = yield* BotNotificationService.BotNotificationService;
          const bridge = yield* BotImBridgeService.BotImBridgeService;

          const bot = yield* store.upsert(makeBot("bot_im_bridge", "ops", "Ops Bot", threadId));
          yield* store.bindThread({ threadId, botId: bot.id, role: "primary" });
          const { channel } = yield* notifications.upsertChannel({
            botId: bot.id,
            name: "Feishu Ops",
            kind: "feishu",
            mode: "bidirectional",
            appId: "cli_ops",
            secretToken: "secret_ops",
            chatId: "oc_ops_chat",
            allowedSenderIds: ["ou_allowed"],
          });
          const [config] = yield* notifications.listBidirectionalConfigs();
          expect(config?.channelId).toBe(channel.id);

          // 1. Unauthorized sender is rejected fail-closed.
          const rejected = yield* bridge.handleInboundMessage({
            config: config!,
            incomingChatId: "oc_ops_chat",
            incomingSenderId: "ou_intruder",
            text: "rm -rf /",
          });
          expect(rejected).toBe(false);
          expect(yield* Ref.get(dispatchedCommands)).toHaveLength(0);

          // 2. Authorized inbound message dispatches to Bot primary thread.
          const accepted = yield* bridge.handleInboundMessage({
            config: config!,
            incomingChatId: "oc_ops_chat",
            incomingSenderId: "ou_allowed",
            text: "Check staging status",
            replyToMessageId: "om_inbound_1",
            dedupeKey: "ev_1",
          });
          expect(accepted).toBe(true);
          const cmdsAfterMsg = yield* Ref.get(dispatchedCommands);
          expect(cmdsAfterMsg).toHaveLength(1);
          expect(cmdsAfterMsg[0]?.type).toBe("message.dispatch");

          // 3. Completed run mirrors assistant reply back to Feishu reply endpoint.
          const completedEvent = {
            id: EventId.make("ev:run_done"),
            type: "run.updated",
            threadId,
            runId,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            occurredAt: DateTime.makeUnsafe("2026-12-01T10:01:00.000Z"),
            payload: { id: runId, status: "completed" },
          } as unknown as OrchestrationV2DomainEvent;
          yield* bridge.handleDomainEvent(completedEvent);

          const replyCall = sentRequests.find((r) => r.url.includes("/om_inbound_1/reply"));
          expect(replyCall).toBeDefined();
          expect(replyCall?.body).toContain("All 42 tests passed on staging.");

          // 4. Pending approval_request sends Feishu interactive approval card & resolves on button callback.
          yield* Ref.set(pendingRuntimeMode, "approval");
          const pendingApprovalEvent = {
            id: EventId.make("ev:req_approval"),
            type: "runtime-request.updated",
            threadId,
            runId,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            occurredAt: DateTime.makeUnsafe("2026-12-01T10:02:00.000Z"),
            payload: {
              id: approvalReqId,
              kind: "command",
              status: "pending",
            },
          } as unknown as OrchestrationV2DomainEvent;
          yield* bridge.handleDomainEvent(pendingApprovalEvent);

          const cardReq = sentRequests.find((r) => r.body.includes('"msg_type":"interactive"'));
          expect(cardReq).toBeDefined();
          const cardBody = JSON.parse(cardReq!.body) as { content: string };
          expect(cardBody.content).toContain("Run `pnpm deploy:staging`");
          const match = /t3a:s:[0-9a-f]+/.exec(cardBody.content);
          expect(match).not.toBeNull();

          const cbOutcome = yield* bridge.handleApprovalCallback({
            config: config!,
            incomingChatId: "oc_ops_chat",
            incomingSenderId: "ou_allowed",
            rawAction: match![0],
          });
          expect(cbOutcome.ok).toBe(true);
          expect(cbOutcome.decision).toBe("acceptForSession");

          // Double-clicking the same approval card fails safely without double-dispatching.
          const duplicateCb = yield* bridge.handleApprovalCallback({
            config: config!,
            incomingChatId: "oc_ops_chat",
            incomingSenderId: "ou_allowed",
            rawAction: match![0],
          });
          expect(duplicateCb.ok).toBe(false);

          // 5. Quick text `/approve` command also resolves a pending approval.
          yield* bridge.handleInboundMessage({
            config: config!,
            incomingChatId: "oc_ops_chat",
            incomingSenderId: "ou_allowed",
            text: "/approve",
            dedupeKey: "ev_approve_cmd",
          });

          // 6. Single-question pending user_input routes plain text reply directly as answers.
          yield* Ref.set(pendingRuntimeMode, "user_input");
          yield* bridge.handleInboundMessage({
            config: config!,
            incomingChatId: "oc_ops_chat",
            incomingSenderId: "ou_allowed",
            text: "staging",
            dedupeKey: "ev_input_answer",
          });

          const allCmds = yield* Ref.get(dispatchedCommands);
          const respondCmds = allCmds.filter((c) => c.type === "runtime-request.respond");
          expect(respondCmds).toHaveLength(3);
          expect(respondCmds[0]).toMatchObject({
            requestId: approvalReqId,
            decision: "acceptForSession",
          });
          expect(respondCmds[1]).toMatchObject({
            requestId: approvalReqId,
            decision: "accept",
          });
          expect(respondCmds[2]).toMatchObject({
            requestId: userInputReqId,
            answers: { env: "staging" },
          });
        }).pipe(Effect.provide(fullLayer));
      }),
  );

  it.effect(
    "runs Feishu pbbp2 WebSocket long-connection and Slack Socket Mode end-to-end with ACKs",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread:bot_ws");
        const feishuInboundDispatched = yield* Deferred.make<string>();
        const slackInboundDispatched = yield* Deferred.make<string>();
        const feishuAcked = yield* Deferred.make<Uint8Array>();
        const slackAcked = yield* Deferred.make<string>();

        const feishuEvents = yield* Queue.unbounded<
          BotImBridgeService.ImWebSocketEvent,
          Cause.Done
        >();
        const slackEvents = yield* Queue.unbounded<
          BotImBridgeService.ImWebSocketEvent,
          Cause.Done
        >();

        const mockWsFactory = Layer.succeed(
          BotImBridgeService.ImWebSocketFactory,
          BotImBridgeService.ImWebSocketFactory.of({
            connect: (url) =>
              Effect.sync(() => {
                if (url.includes("feishu")) {
                  return {
                    sendText: () => {},
                    sendBinary: (bytes) => {
                      const frame = decodeFeishuFrame(bytes);
                      if (frame.method === FEISHU_FRAME_METHOD_DATA) {
                        Deferred.doneUnsafe(feishuAcked, Exit.succeed(bytes));
                      }
                    },
                    close: () => {
                      Queue.endUnsafe(feishuEvents);
                    },
                    events: Stream.fromQueue(feishuEvents),
                  };
                }
                return {
                  sendText: (text) => {
                    Deferred.doneUnsafe(slackAcked, Exit.succeed(text));
                  },
                  sendBinary: () => {},
                  close: () => {
                    Queue.endUnsafe(slackEvents);
                  },
                  events: Stream.fromQueue(slackEvents),
                };
              }),
          }),
        );

        const mockHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.url.includes("/callback/ws/endpoint")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    code: 0,
                    msg: "ok",
                    data: {
                      URL: "wss://ws.feishu.cn/ws?service_id=7",
                      ClientConfig: { PingInterval: 120 },
                    },
                  }),
                  { status: 200 },
                ),
              );
            }
            if (request.url.includes("/api/apps.connections.open")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({ ok: true, url: "wss://wss-primary.slack.com/link/?ticket=1" }),
                  { status: 200 },
                ),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ ok: true, code: 0 }), { status: 200 }),
            );
          }),
        );

        const secrets = new Map<string, Uint8Array>();
        const mockSecretStore = Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: (name) => Effect.succeed(Option.fromUndefinedOr(secrets.get(name))),
            set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            getOrCreateRandom: () => Effect.die("unused"),
            remove: (name) => Effect.sync(() => void secrets.delete(name)),
          }),
        );

        const mockOrchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.empty,
          dispatch: (command: OrchestrationV2ServerCommand) =>
            Effect.gen(function* () {
              if (command.type === "message.dispatch") {
                if (command.text === "hello from feishu") {
                  yield* Deferred.succeed(feishuInboundDispatched, command.text);
                } else if (command.text === "hello from slack") {
                  yield* Deferred.succeed(slackInboundDispatched, command.text);
                }
              }
              return { sequence: 1 } as never;
            }),
        });

        const mockProjections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed({ runs: [], messages: [], runtimeRequests: [], turnItems: [] } as never),
        });

        const mockBotService = Layer.mock(BotService.BotService)({
          openPrimaryThread: (input) =>
            Effect.succeed({ botId: input.id, projectId: "proj:1" as never, threadId }),
        });

        const baseLayer = Layer.mergeAll(
          BotStore.layer,
          BotNotificationService.layer.pipe(Layer.provide(BotStore.layer)),
        ).pipe(
          Layer.provideMerge(mockSecretStore),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, mockHttp)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        const fullLayer = BotImBridgeService.layer.pipe(
          Layer.provideMerge(baseLayer),
          Layer.provideMerge(mockBotService),
          Layer.provideMerge(mockOrchestrator),
          Layer.provideMerge(mockProjections),
          Layer.provideMerge(mockWsFactory),
          Layer.provideMerge(Layer.succeed(ServerActivation, Effect.void)),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const store = yield* BotStore.BotStore;
            const notifications = yield* BotNotificationService.BotNotificationService;
            const bridge = yield* BotImBridgeService.BotImBridgeService;

            const bot = yield* store.upsert(makeBot("bot_ws", "ws-bot", "WS Bot", threadId));
            yield* notifications.upsertChannel({
              botId: bot.id,
              name: "Feishu WS",
              kind: "feishu",
              mode: "bidirectional",
              appId: "cli_ws",
              secretToken: "sec_ws",
              chatId: "oc_ws",
            });
            yield* notifications.upsertChannel({
              botId: bot.id,
              name: "Slack WS",
              kind: "slack",
              mode: "bidirectional",
              chatId: "C_WS",
              secretToken: "xoxb-ws",
              appToken: "xapp-ws",
            });

            yield* bridge.start();

            // Simulate Feishu open + binary pbbp2 im.message.receive_v1 event.
            yield* Queue.offer(feishuEvents, { _tag: "open" });
            const feishuEventPayload = new TextEncoder().encode(
              JSON.stringify({
                schema: "2.0",
                header: { event_id: "fev_1", event_type: "im.message.receive_v1" },
                event: {
                  sender: { sender_type: "user", sender_id: { open_id: "ou_1" } },
                  message: {
                    message_id: "om_ws_1",
                    chat_id: "oc_ws",
                    message_type: "text",
                    content: JSON.stringify({ text: "@_user_1 hello from feishu" }),
                  },
                },
              }),
            );
            yield* Queue.offer(feishuEvents, {
              _tag: "binary",
              data: encodeFeishuFrame({
                seqId: 11n,
                logId: 22n,
                service: 7,
                method: FEISHU_FRAME_METHOD_DATA,
                headers: [
                  { key: "type", value: "event" },
                  { key: "message_id", value: "om_ws_1" },
                ],
                payload: feishuEventPayload,
              }),
            });

            // Simulate Slack Socket Mode open + events_api message.
            yield* Queue.offer(slackEvents, { _tag: "open" });
            yield* Queue.offer(slackEvents, {
              _tag: "text",
              data: JSON.stringify({
                envelope_id: "env_slack_1",
                type: "events_api",
                payload: {
                  event_id: "Ev01",
                  event: {
                    type: "app_mention",
                    channel: "C_WS",
                    user: "U_1",
                    text: "<@U_BOT> hello from slack",
                    ts: "1700000000.0001",
                  },
                },
              }),
            });

            const [feishuText, slackText, ackedBytes, ackedSlack] = yield* Effect.all([
              Deferred.await(feishuInboundDispatched),
              Deferred.await(slackInboundDispatched),
              Deferred.await(feishuAcked),
              Deferred.await(slackAcked),
            ]);

            expect(feishuText).toBe("hello from feishu");
            expect(slackText).toBe("hello from slack");
            expect(decodeFeishuFrame(ackedBytes).seqId).toBe(11n);
            expect(JSON.parse(ackedSlack)).toEqual({ envelope_id: "env_slack_1" });
          }),
        ).pipe(Effect.provide(fullLayer));
      }),
  );
});
