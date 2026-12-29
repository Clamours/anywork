import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as ElectronGlobalShortcut from "../electron/ElectronGlobalShortcut.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-computer-kill-switch",
);

export interface DesktopComputerKillSwitchOptions {
  readonly platform?: NodeJS.Platform;
}

/**
 * Avoids OS-reserved combinations (Windows Ctrl+Shift+Esc opens Task Manager;
 * macOS Cmd+Opt+Esc opens Force Quit) and only holds a global shortcut while
 * a desktop automation lease is actively running.
 */
export function resolveKillSwitchAccelerators(platform: NodeJS.Platform): ReadonlyArray<string> {
  if (platform === "darwin") {
    return ["Command+Shift+Escape", "Command+Control+Shift+Escape"];
  }
  return ["Control+Alt+Shift+Escape", "Control+Shift+F12"];
}

export const listen = Effect.fn("DesktopComputerKillSwitch.listen")(function* (
  options: DesktopComputerKillSwitchOptions = {},
) {
  const shortcuts = yield* ElectronGlobalShortcut.ElectronGlobalShortcut;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const publisher = yield* DesktopTelemetryPublisher.DesktopTelemetryPublisher;

  const platform = options.platform ?? environment.platform;
  const candidates = resolveKillSwitchAccelerators(platform);

  const registeredRef = yield* Ref.make(Option.none<string>());
  const shortcutMutex = yield* Semaphore.make(1);
  // Bounded dropping queue coalesces key-repeat bursts while still allowing re-triggers
  // if the first stop did not disarm the active lease.
  const triggerQueue = yield* Queue.dropping<string>(1);

  const disarm = Effect.fn("DesktopComputerKillSwitch.disarm")(function* () {
    yield* shortcutMutex.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const previous = yield* Ref.getAndSet(registeredRef, Option.none());
          if (Option.isNone(previous)) return;
          yield* shortcuts.unregister(previous.value).pipe(
            Effect.tap(() =>
              logInfo("unregistered Computer Use global kill switch", {
                accelerator: previous.value,
              }),
            ),
            Effect.catch((error) =>
              logWarning("failed to unregister Computer Use global kill switch", {
                accelerator: previous.value,
                error: error.message,
              }),
            ),
          );
        }),
      ),
    );
  });

  const arm = Effect.fn("DesktopComputerKillSwitch.arm")(function* (activeAppName: string | null) {
    yield* shortcutMutex.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const existing = yield* Ref.get(registeredRef);
          if (Option.isSome(existing)) return;

          for (const accelerator of candidates) {
            const ok = yield* shortcuts
              .register(accelerator, () => {
                Queue.offerUnsafe(triggerQueue, accelerator);
              })
              .pipe(Effect.orElseSucceed(() => false));
            if (ok) {
              yield* Ref.set(registeredRef, Option.some(accelerator));
              yield* logInfo("registered Computer Use global kill switch", {
                accelerator,
                ...(activeAppName ? { activeAppName } : {}),
              });
              return;
            }
          }

          yield* logWarning("could not register any Computer Use global kill switch accelerator", {
            candidates: [...candidates],
          });
        }),
      ),
    );
  });

  const applyState = Effect.fn("DesktopComputerKillSwitch.applyState")(function* (
    state: DesktopTelemetryPublisher.ComputerAutomationActiveState,
  ) {
    if (state.active) {
      yield* arm(state.activeAppName);
    } else {
      yield* disarm();
    }
  });

  yield* Effect.addFinalizer(() => disarm());

  // Stay armed until the server confirms the active lease has cleared (which emits active=false
  // and calls disarm), so a dropped/failed stop still lets the user press the shortcut again.
  yield* Effect.forever(
    Queue.take(triggerQueue).pipe(
      Effect.flatMap((accelerator) =>
        Effect.gen(function* () {
          yield* logInfo("global kill switch triggered Computer Use emergency stop", {
            accelerator,
          });
          yield* publisher.publishComputerEmergencyStop(
            `Global emergency stop shortcut pressed (${accelerator})`,
          );
        }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : logWarning("failed to dispatch Computer Use emergency stop", {
              cause: String(cause),
            }),
      ),
    ),
  ).pipe(Effect.forkScoped);

  const { latest, changes } = yield* publisher.subscribeComputerAutomationState;
  yield* applyState(latest);
  yield* changes.pipe(
    Stream.runForEach(applyState),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : logWarning("Computer Use global kill switch state listener stopped unexpectedly", {
            cause: String(cause),
          }),
    ),
    Effect.forkScoped,
  );
});
