import { type BotId, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ThreadWatchStore from "../../../bots/ThreadWatchStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotToolkit } from "./tools.ts";

function botMcpFailure(
  code: OrchestratorMcpFailure["code"],
  message: string,
): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code, message });
}

const makeHandlers = Effect.gen(function* () {
  const memoryOpt = yield* Effect.serviceOption(BotMemoryService.BotMemoryService);
  const botServiceOpt = yield* Effect.serviceOption(BotService.BotService);
  const watchStoreOpt = yield* Effect.serviceOption(ThreadWatchStore.ThreadWatchStore);
  const notifyBotChanged = (botId?: BotId) =>
    Option.isSome(botServiceOpt)
      ? botServiceOpt.value.notifyChanged(botId).pipe(Effect.ignore)
      : Effect.void;

  return {
    bot_soul_update: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(memoryOpt)) {
          return yield* botMcpFailure("orchestration_error", "Bot memory service is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const botId = scope.thread?.botId;
        if (botId === undefined || !scope.capabilities.has("bot-memory")) {
          return yield* botMcpFailure(
            "invalid_request",
            "bot_soul_update is only available inside a persistent Bot thread.",
          );
        }
        const saved = yield* memoryOpt.value
          .writeSoul(botId, input.soul)
          .pipe(
            Effect.mapError((error) =>
              botMcpFailure(
                error.code === "secret_detected" || error.code === "invalid_input"
                  ? "invalid_request"
                  : "orchestration_error",
                error.message,
              ),
            ),
          );
        yield* notifyBotChanged(botId);
        return {
          updatedAt: saved.updatedAt,
          chars: saved.soul.length,
        };
      }),
    ),

    bot_memory_update: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(memoryOpt)) {
          return yield* botMcpFailure("orchestration_error", "Bot memory service is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const botId = scope.thread?.botId;
        if (botId === undefined || !scope.capabilities.has("bot-memory")) {
          return yield* botMcpFailure(
            "invalid_request",
            "bot_memory_update is only available inside a persistent Bot thread.",
          );
        }
        const written = yield* memoryOpt.value
          .writeFact({
            botId,
            scope: input.scope,
            tier: input.tier,
            content: input.content,
            source: "agent",
            ...(scope.thread?.threadId !== undefined ? { threadId: scope.thread.threadId } : {}),
            ...(input.replacesFactId !== undefined ? { replacesFactId: input.replacesFactId } : {}),
          })
          .pipe(
            Effect.mapError((error) =>
              botMcpFailure(
                error.code === "secret_detected" || error.code === "invalid_input"
                  ? "invalid_request"
                  : "orchestration_error",
                error.message,
              ),
            ),
          );
        yield* notifyBotChanged(botId);
        return written;
      }),
    ),

    bot_memory_delete: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(memoryOpt)) {
          return yield* botMcpFailure("orchestration_error", "Bot memory service is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const botId = scope.thread?.botId;
        if (botId === undefined || !scope.capabilities.has("bot-memory")) {
          return yield* botMcpFailure(
            "invalid_request",
            "bot_memory_delete is only available inside a persistent Bot thread.",
          );
        }
        const deleted = yield* memoryOpt.value
          .deleteFact({
            botId,
            scope: input.scope,
            tier: input.tier,
            factId: input.factId,
          })
          .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", error.message)));
        if (deleted.removed) {
          yield* notifyBotChanged(botId);
        }
        return deleted;
      }),
    ),

    bot_memory_recall: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(memoryOpt)) {
          return yield* botMcpFailure("orchestration_error", "Bot memory service is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const botId = scope.thread?.botId;
        if (botId === undefined || !scope.capabilities.has("bot-memory")) {
          return yield* botMcpFailure(
            "invalid_request",
            "bot_memory_recall is only available inside a persistent Bot thread.",
          );
        }
        const facts = yield* memoryOpt.value
          .recall({
            botId,
            query: input.query,
            ...(input.scope !== undefined ? { scope: input.scope } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          })
          .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", error.message)));
        return { facts };
      }),
    ),

    t3_thread_watch: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(watchStoreOpt)) {
          return yield* botMcpFailure("orchestration_error", "Thread watch store is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const callerThreadId = scope.thread?.threadId;
        if (callerThreadId === undefined) {
          return yield* botMcpFailure(
            "thread_credential_required",
            "t3_thread_watch requires an active AnyWork thread session.",
          );
        }
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const targetShell = yield* threads
          .getThreadShell(input.threadId)
          .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", String(error))));
        if (targetShell === null || targetShell.deletedAt !== null) {
          return yield* botMcpFailure(
            "thread_not_found",
            `Thread '${input.threadId}' was not found.`,
          );
        }
        const watch = yield* watchStoreOpt.value
          .create({
            watcherThreadId: callerThreadId,
            watchedThreadId: input.threadId,
            watchedProjectId: targetShell.projectId,
            ...(input.triggers !== undefined ? { triggers: input.triggers } : {}),
            ...(input.note !== undefined ? { note: input.note } : {}),
          })
          .pipe(
            Effect.mapError((error) =>
              botMcpFailure(
                error.code === "invalid_input" ? "invalid_request" : "orchestration_error",
                error.message,
              ),
            ),
          );
        yield* notifyBotChanged(scope.thread?.botId);
        return { watch };
      }),
    ),

    t3_thread_unwatch: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(watchStoreOpt)) {
          return yield* botMcpFailure("orchestration_error", "Thread watch store is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const callerThreadId = scope.thread?.threadId;
        if (callerThreadId === undefined) {
          return yield* botMcpFailure(
            "thread_credential_required",
            "t3_thread_unwatch requires an active AnyWork thread session.",
          );
        }
        if (input.watchId === undefined && input.threadId === undefined) {
          return yield* botMcpFailure(
            "invalid_request",
            "Provide either watchId or threadId to cancel a thread watch.",
          );
        }
        if (input.watchId !== undefined) {
          const watchOpt = yield* watchStoreOpt.value
            .getById(input.watchId)
            .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", error.message)));
          if (Option.isNone(watchOpt) || watchOpt.value.watcherThreadId !== callerThreadId) {
            return { cancelledCount: 0 };
          }
          const cancelled = yield* watchStoreOpt.value
            .cancel(input.watchId)
            .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", error.message)));
          if (cancelled) yield* notifyBotChanged(scope.thread?.botId);
          return { cancelledCount: cancelled ? 1 : 0 };
        }
        const cancelledCount = yield* watchStoreOpt.value
          .cancelByThreads({
            watcherThreadId: callerThreadId,
            watchedThreadId: input.threadId!,
          })
          .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", error.message)));
        if (cancelledCount > 0) yield* notifyBotChanged(scope.thread?.botId);
        return { cancelledCount };
      }),
    ),

    t3_thread_watch_list: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        if (Option.isNone(watchStoreOpt)) {
          return yield* botMcpFailure("orchestration_error", "Thread watch store is unavailable.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const callerThreadId = scope.thread?.threadId;
        if (callerThreadId === undefined) {
          return yield* botMcpFailure(
            "thread_credential_required",
            "t3_thread_watch_list requires an active AnyWork thread session.",
          );
        }
        const watches = yield* watchStoreOpt.value
          .list({
            watcherThreadId: callerThreadId,
            ...(input.includeInactive !== undefined
              ? { includeInactive: input.includeInactive }
              : {}),
          })
          .pipe(Effect.mapError((error) => botMcpFailure("orchestration_error", error.message)));
        return { watches };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof BotToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(BotToolkit, makeHandlers);
