import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";

class DesktopKillSwitchShortcutError extends Schema.TaggedError<DesktopKillSwitchShortcutError>()(
  "DesktopKillSwitchShortcutError",
  {
    operation: Schema.Literals(["register", "unregister"]),
    accelerator: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} global kill switch shortcut '${this.accelerator}'.`;
  }
}

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-computer-kill-switch",
);

export interface ComputerKillSwitchShortcuts {
  readonly register: (accelerator: string, callback: () => void) => boolean;
  readonly unregister: (accelerator: string) => void;
}

export interface DesktopComputerKillSwitchOptions {
  readonly shortcuts?: ComputerKillSwitchShortcuts;
  readonly platform?: NodeJS.Platform;
}

const defaultShortcuts: ComputerKillSwitchShortcuts = {
  register: (accelerator, callback) => Electron.globalShortcut.register(accelerator, callback),
  unregister: (accelerator) => {
    Electron.globalShortcut.unregister(accelerator);
  },
};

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
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const publisher = yield* DesktopTelemetryPublisher.DesktopTelemetryPublisher;
  const shortcuts = options.shortcuts ?? defaultShortcuts;
  const platform = options.platform ?? environment.platform;
  const candidates = resolveKillSwitchAccelerators(platform);

  const registeredRef = yield* Ref.make(Option.none<string>());
  const triggerQueue = yield* Queue.unbounded<string>();

  const disarm = Effect.fn("DesktopComputerKillSwitch.disarm")(function* () {
    const previous = yield* Ref.getAndSet(registeredRef, Option.none());
    if (Option.isNone(previous)) return;
    yield* Effect.try({
      try: () => {
        shortcuts.unregister(previous.value);
      },
      catch: (cause) =>
        new DesktopKillSwitchShortcutError({
          operation: "unregister",
          accelerator: previous.value,
          cause,
        }),
    }).pipe(
      Effect.tap(() =>
        logInfo("unregistered Computer Use global kill switch", {
          accelerator: previous.value,
        }),
      ),
      Effect.catch((error) =>
        logWarning("failed to unregister Computer Use global kill switch", {
          accelerator: previous.value,
          error: String(error),
        }),
      ),
    );
  });

  const arm = Effect.fn("DesktopComputerKillSwitch.arm")(function* (activeAppName: string | null) {
    const existing = yield* Ref.get(registeredRef);
    if (Option.isSome(existing)) return;

    for (const accelerator of candidates) {
      const ok = yield* Effect.try({
        try: () =>
          shortcuts.register(accelerator, () => {
            Queue.offerUnsafe(triggerQueue, accelerator);
          }),
        catch: (cause) =>
          new DesktopKillSwitchShortcutError({
            operation: "register",
            accelerator,
            cause,
          }),
      }).pipe(Effect.orElseSucceed(() => false));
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

  yield* Effect.forever(
    Queue.take(triggerQueue).pipe(
      Effect.flatMap((accelerator) =>
        Effect.gen(function* () {
          yield* disarm();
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
