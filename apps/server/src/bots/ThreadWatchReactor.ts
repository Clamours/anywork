import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type ThreadId,
  type ThreadWatchRecord,
  type ThreadWatchTrigger,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as BotStore from "./BotStore.ts";
import * as ThreadWatchStore from "./ThreadWatchStore.ts";

interface WatchSignal {
  readonly watchedThreadId: ThreadId;
  readonly trigger: ThreadWatchTrigger;
  readonly eventKey: string;
  readonly summary: string;
  readonly deactivateOnDeliver: boolean;
}

function extractWatchSignal(event: OrchestrationV2DomainEvent): WatchSignal | null {
  if (event.type === "run.updated") {
    const { id, status } = event.payload;
    if (status === "completed") {
      return {
        watchedThreadId: event.threadId,
        trigger: "completed",
        eventKey: `run:${id}:completed`,
        summary: `Watched thread ${event.threadId} completed run ${id}.`,
        deactivateOnDeliver: true,
      };
    }
    if (status === "failed") {
      return {
        watchedThreadId: event.threadId,
        trigger: "failed",
        eventKey: `run:${id}:failed`,
        summary: `Watched thread ${event.threadId} failed during run ${id}.`,
        deactivateOnDeliver: true,
      };
    }
    return null;
  }

  if (event.type === "runtime-request.updated" && event.payload.status === "pending") {
    const request = event.payload;
    return {
      watchedThreadId: event.threadId,
      trigger: "needs_input",
      eventKey: `request:${request.id}:pending`,
      summary: `Watched thread ${event.threadId} is waiting for input/approval (request ${request.id}, kind ${request.kind}).`,
      deactivateOnDeliver: false,
    };
  }

  return null;
}

function buildWakeMessage(input: {
  readonly watch: ThreadWatchRecord;
  readonly signal: WatchSignal;
  readonly watchedTitle: string | undefined;
}): string {
  const titlePart =
    input.watchedTitle !== undefined && input.watchedTitle.trim().length > 0
      ? ` ("${input.watchedTitle.trim()}")`
      : "";
  const lines = [
    `[Thread Watch Notification: ${input.signal.trigger}]`,
    `${input.signal.summary}${titlePart}`,
    `Watched threadId: ${input.watch.watchedThreadId}`,
  ];
  if (input.watch.note !== null && input.watch.note.length > 0) {
    lines.push(`Watch note: ${input.watch.note}`);
  }
  if (input.signal.trigger === "needs_input") {
    lines.push(
      `Inspect the thread with \`t3_thread_read\` or check pending requests with \`t3_pending_request\`.`,
    );
  } else {
    lines.push(
      `Read the latest output with \`t3_thread_read\` (threadId: "${input.watch.watchedThreadId}") and continue your workflow.`,
    );
  }
  return lines.join("\n");
}

export class ThreadWatchReactor extends Context.Service<
  ThreadWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/bots/ThreadWatchReactor") {}

const make = Effect.fn("ThreadWatchReactor.make")(function* (options: {
  readonly allowBotWatchers: boolean;
}) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const watches = yield* ThreadWatchStore.ThreadWatchStore;
  const botStoreOpt = yield* Effect.serviceOption(BotStore.BotStore);

  const handle: ThreadWatchReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      const signal = extractWatchSignal(event);
      if (signal === null) return;

      const activeWatches = yield* watches.listActiveByWatchedThread(signal.watchedThreadId);
      if (activeWatches.length === 0) return;

      const watchedThread = yield* projections
        .getThread(signal.watchedThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const watchedTitle = watchedThread?.title;

      for (const watch of activeWatches) {
        if (!watch.triggers.includes(signal.trigger)) continue;

        const watcherThread = yield* projections
          .getThread(watch.watcherThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (
          watcherThread === null ||
          watcherThread.deletedAt !== null ||
          watcherThread.archivedAt !== null
        ) {
          yield* watches.cancel(watch.id).pipe(Effect.ignore);
          continue;
        }

        if (Option.isSome(botStoreOpt)) {
          const watcherBotOpt = yield* botStoreOpt.value
            .resolveBotForThread(watch.watcherThreadId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(watcherBotOpt)) {
            if (watcherBotOpt.value.status === "archived") {
              yield* watches.cancel(watch.id).pipe(Effect.ignore);
              continue;
            }
            if (!options.allowBotWatchers || watcherBotOpt.value.status === "paused") {
              continue;
            }
          }
        }

        const claimed = yield* watches.claimNotification({
          watchId: watch.id,
          eventKey: signal.eventKey,
          deactivate: signal.deactivateOnDeliver,
        });
        if (!claimed) continue;

        const text = buildWakeMessage({ watch, signal, watchedTitle });
        yield* engine
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`server:thread-watch:${watch.id}:${signal.eventKey}`),
            threadId: watch.watcherThreadId,
            messageId: MessageId.make(`message:thread-watch:${watch.id}:${signal.eventKey}`),
            senderThreadId: watch.watchedThreadId,
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("ThreadWatchReactor failed to wake watcher thread", {
                watchId: watch.id,
                watcherThreadId: watch.watcherThreadId,
                watchedThreadId: watch.watchedThreadId,
                cause,
              }),
            ),
          );
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("ThreadWatchReactor event handling failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: ThreadWatchReactor["Service"]["start"] = Effect.fn("ThreadWatchReactor.start")(
    function* () {
      const runners = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) => {
          const signal = extractWatchSignal(event);
          if (signal === null) return Effect.void;
          return runners.run(signal.watchedThreadId, handle(event));
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("ThreadWatchReactor domain event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return ThreadWatchReactor.of({ start, handle });
});

export const layer = Layer.effect(ThreadWatchReactor, make({ allowBotWatchers: true }));
export const layerWithoutBotWatchers = Layer.effect(
  ThreadWatchReactor,
  make({ allowBotWatchers: false }),
);
