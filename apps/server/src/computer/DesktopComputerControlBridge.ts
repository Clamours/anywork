import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ComputerAutomationBroker from "./ComputerAutomationBroker.ts";

const DEFAULT_SHORTCUT_EMERGENCY_STOP_REASON = "Global emergency stop shortcut pressed";

interface PublishedActiveState {
  readonly active: boolean;
  readonly activeAppName: string | null;
}

const run = Effect.gen(function* () {
  const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
  const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  const publishedRef = yield* Ref.make<PublishedActiveState>({
    active: false,
    activeAppName: null,
  });
  const syncMutex = yield* Semaphore.make(1);

  const syncActiveState = Effect.fn("DesktopComputerControlBridge.syncActiveState")(function* (
    next: PublishedActiveState,
  ) {
    yield* syncMutex.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(publishedRef);
        if (current.active === next.active && current.activeAppName === next.activeAppName) {
          return;
        }
        // Only commit publishedRef after the control write succeeds so transient failures retry.
        yield* receiver.setComputerAutomationActive(next.active, next.activeAppName).pipe(
          Effect.tap(() => Ref.set(publishedRef, next)),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Failed to publish Computer Use active state to desktop host", {
                  active: next.active,
                  activeAppName: next.activeAppName,
                  cause: String(cause),
                }),
          ),
        );
      }),
    );
  });

  yield* Effect.addFinalizer(() => syncActiveState({ active: false, activeAppName: null }));

  const stateStream = yield* broker.subscribeState;
  yield* stateStream.pipe(
    Stream.runForEach((snapshot) =>
      syncActiveState({
        active: snapshot.activeLease !== null,
        activeAppName: snapshot.activeLease?.appName ?? null,
      }),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning("Computer Use desktop state bridge stopped unexpectedly", {
            cause: String(cause),
          }),
    ),
    Effect.forkScoped,
  );

  yield* receiver.computerEmergencyStops.pipe(
    Stream.runForEach((event) =>
      broker.emergencyStop({ reason: event.reason ?? DEFAULT_SHORTCUT_EMERGENCY_STOP_REASON }).pipe(
        Effect.tap(() =>
          Effect.logInfo("Desktop global kill switch triggered Computer Use emergency stop"),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to handle desktop Computer Use emergency stop", {
                cause: String(cause),
              }),
        ),
      ),
    ),
    Effect.forkScoped,
  );
}).pipe(Effect.withSpan("DesktopComputerControlBridge.run"));

export const layer = Layer.effectDiscard(run);
