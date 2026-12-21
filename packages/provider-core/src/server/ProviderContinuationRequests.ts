import {
  type OrchestrationV2Notification,
  MessageId,
  ProviderDriverKind,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

export interface ProviderContinuationRequest {
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly driver: ProviderDriverKind;
  readonly detail: string | null;
  readonly notification?: OrchestrationV2Notification;
  readonly delegatedCompletion?: {
    readonly parentRunId: RunId;
    readonly generation: number;
    readonly messageId: MessageId;
  };
  /** adapter_buffered (default) ingests existing CLI output; message_text delivers app-owned wake text. */
  readonly delivery?: "adapter_buffered" | "message_text";
  readonly messageId?: MessageId;
  readonly dispatchIfCurrent?: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>;
  readonly clearIfCurrent?: () => Effect.Effect<void>;
  /** Called when the run this request dispatched ends without starting, such as a cancelled queued run. */
  readonly onRunEndedWithoutStarting?: () => Effect.Effect<void>;
  /** Waits for provider events published before this request to finish persisting before dispatching. */
  readonly awaitPriorEvents?: Effect.Effect<void>;
}

export interface ProviderEventDeliveryAck {
  readonly activate: () => void;
  readonly ack: (event: object) => void;
  readonly close: () => void;
}

export interface ProviderEventDeliveryBarrier extends ProviderEventDeliveryAck {
  readonly track: <E extends object>(event: E) => E;
  readonly captureBarrier: () => Effect.Effect<void>;
}

/**
 * Tracks events pushed onto an adapter's event queue so continuation wakes on the separate
 * continuation queue can wait until prior provider events have finished persisting.
 */
export function makeEventDeliveryBarrier(): ProviderEventDeliveryBarrier {
  let active = false;
  let closed = false;
  let nextSeq = 0;
  const seqByEvent = new WeakMap<object, number>();
  const inFlight = new Set<number>();
  const waiters = new Set<{ readonly targetSeq: number; readonly resolve: () => void }>();

  const flushWaiters = () => {
    if (closed || !active) {
      for (const waiter of Array.from(waiters)) {
        waiters.delete(waiter);
        waiter.resolve();
      }
      return;
    }
    const first = inFlight.values().next();
    const minInFlight = first.done ? Infinity : first.value;
    for (const waiter of Array.from(waiters)) {
      if (waiter.targetSeq < minInFlight) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  };

  return {
    activate: () => {
      if (!closed) {
        active = true;
      }
    },
    track: <E extends object>(event: E): E => {
      if (!active || closed) return event;
      const seq = ++nextSeq;
      seqByEvent.set(event, seq);
      inFlight.add(seq);
      return event;
    },
    ack: (event: object) => {
      const seq = seqByEvent.get(event);
      if (seq === undefined) return;
      seqByEvent.delete(event);
      inFlight.delete(seq);
      flushWaiters();
    },
    close: () => {
      closed = true;
      inFlight.clear();
      flushWaiters();
    },
    captureBarrier: () => {
      if (!active || closed) return Effect.void;
      const targetSeq = nextSeq;
      return Effect.suspend(() => {
        if (!active || closed) return Effect.void;
        const first = inFlight.values().next();
        if (first.done || targetSeq < first.value) return Effect.void;
        return Effect.callback<void>((resume) => {
          if (!active || closed) {
            resume(Effect.void);
            return;
          }
          const currentFirst = inFlight.values().next();
          if (currentFirst.done || targetSeq < currentFirst.value) {
            resume(Effect.void);
            return;
          }
          const waiter = {
            targetSeq,
            resolve: () => resume(Effect.void),
          };
          waiters.add(waiter);
          return Effect.sync(() => {
            waiters.delete(waiter);
          });
        });
      });
    },
  };
}

/** The default drops requests; share the live layer with the worker that drains them. */
export class ProviderContinuationRequests extends Context.Reference<{
  readonly offer: (request: ProviderContinuationRequest) => Effect.Effect<void>;
  readonly take: Effect.Effect<ProviderContinuationRequest>;
}>("@t3tools/provider-core/server/ProviderContinuationRequests", {
  defaultValue: () => ({ offer: () => Effect.void, take: Effect.never }),
}) {}

export const layer = Layer.effect(
  ProviderContinuationRequests,
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<ProviderContinuationRequest>();
    return {
      offer: Effect.fn("ProviderContinuationRequests.offer")(function (
        request: ProviderContinuationRequest,
      ) {
        return Queue.offer(queue, request).pipe(Effect.asVoid);
      }),
      take: Queue.take(queue),
    };
  }),
);
