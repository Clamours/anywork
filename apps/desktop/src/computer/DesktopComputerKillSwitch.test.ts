import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronGlobalShortcut from "../electron/ElectronGlobalShortcut.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import { listen, resolveKillSwitchAccelerators } from "./DesktopComputerKillSwitch.ts";

describe("DesktopComputerKillSwitch", () => {
  it("picks non-reserved emergency stop accelerators per platform", () => {
    const mac = resolveKillSwitchAccelerators("darwin");
    assert.deepEqual(mac, ["Command+Shift+Escape", "Command+Control+Shift+Escape"]);

    const win = resolveKillSwitchAccelerators("win32");
    assert.notInclude(win, "Control+Shift+Escape");
    assert.deepEqual(win, ["Control+Alt+Shift+Escape", "Control+Shift+F12"]);
  });

  it.effect(
    "arms only while desktop automation is active, stays armed until inactive so retries work, and disarms on release or scope close",
    () =>
      Effect.gen(function* () {
        const changes =
          yield* PubSub.unbounded<DesktopTelemetryPublisher.ComputerAutomationActiveState>();
        const emergencyStopReasons: Array<string | undefined> = [];
        const firstStopTriggered = yield* Deferred.make<void>();
        const secondStopTriggered = yield* Deferred.make<void>();
        const registered = new Map<string, () => void>();
        const registerCalls: Array<string> = [];
        const unregisterCalls: Array<string> = [];
        const firstArmed = yield* Deferred.make<void>();
        const secondArmed = yield* Deferred.make<void>();
        const disarmedAfterInactive = yield* Deferred.make<void>();
        let failPrimary = true;

        const shortcuts = ElectronGlobalShortcut.ElectronGlobalShortcut.of({
          register: (accelerator, callback) =>
            Effect.sync(() => {
              registerCalls.push(accelerator);
              if (failPrimary && accelerator === "Command+Shift+Escape") {
                return false;
              }
              registered.set(accelerator, callback);
              if (registered.size === 1) {
                if (failPrimary) {
                  Deferred.doneUnsafe(firstArmed, Exit.void);
                } else {
                  Deferred.doneUnsafe(secondArmed, Exit.void);
                }
              }
              return true;
            }),
          unregister: (accelerator) =>
            Effect.sync(() => {
              unregisterCalls.push(accelerator);
              registered.delete(accelerator);
              if (accelerator === "Command+Control+Shift+Escape") {
                Deferred.doneUnsafe(disarmedAfterInactive, Exit.void);
              }
            }),
        });

        const publisher = DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
          latest: Effect.succeedNone,
          changes: Stream.empty,
          encoded: Stream.empty,
          handleControlForSource: () => Effect.void,
          removeControlSource: () => Effect.void,
          publishUpdateReport: () => Effect.void,
          updateRequests: Stream.empty,
          updateCommits: Stream.empty,
          updateCancellations: Stream.empty,
          subscribeComputerAutomationState: Effect.gen(function* () {
            const sub = yield* PubSub.subscribe(changes);
            return {
              latest: { active: false, activeAppName: null },
              changes: Stream.fromSubscription(sub),
            };
          }),
          publishComputerEmergencyStop: (reason) =>
            Effect.sync(() => {
              emergencyStopReasons.push(reason);
              if (emergencyStopReasons.length === 1) {
                Deferred.doneUnsafe(firstStopTriggered, Exit.void);
              } else if (emergencyStopReasons.length === 2) {
                Deferred.doneUnsafe(secondStopTriggered, Exit.void);
              }
            }),
        });

        const scope = yield* Scope.make();
        yield* listen({ platform: "darwin" }).pipe(
          Effect.provideService(ElectronGlobalShortcut.ElectronGlobalShortcut, shortcuts),
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          Effect.provideService(DesktopTelemetryPublisher.DesktopTelemetryPublisher, publisher),
          Scope.provide(scope),
        );

        // Idle initially: zero global shortcuts registered.
        assert.equal(registerCalls.length, 0);

        // Becoming active registers fallback when primary fails.
        yield* PubSub.publish(changes, { active: true, activeAppName: "Notes" });
        yield* Deferred.await(firstArmed);
        assert.deepEqual(registerCalls, ["Command+Shift+Escape", "Command+Control+Shift+Escape"]);

        // Pressing the shortcut dispatches emergency stop AND stays armed until server confirms inactive.
        const fallbackCallback = registered.get("Command+Control+Shift+Escape");
        assert.isDefined(fallbackCallback);
        fallbackCallback!();
        yield* Deferred.await(firstStopTriggered);
        assert.isTrue(registered.has("Command+Control+Shift+Escape"));
        assert.equal(emergencyStopReasons.length, 1);
        assert.include(emergencyStopReasons[0] ?? "", "Command+Control+Shift+Escape");

        // Pressing again while still active dispatches a second emergency stop (recovery if first dropped).
        fallbackCallback!();
        yield* Deferred.await(secondStopTriggered);
        assert.equal(emergencyStopReasons.length, 2);

        // Once automation becomes inactive, the shortcut disarms.
        yield* PubSub.publish(changes, { active: false, activeAppName: null });
        yield* Deferred.await(disarmedAfterInactive);
        assert.equal(registered.size, 0);
        assert.include(unregisterCalls, "Command+Control+Shift+Escape");

        // Re-arming when primary succeeds, then closing scope while still armed unregisters cleanly.
        failPrimary = false;
        yield* PubSub.publish(changes, { active: true, activeAppName: "Finder" });
        yield* Deferred.await(secondArmed);
        assert.isTrue(registered.has("Command+Shift+Escape"));

        yield* Scope.close(scope, Exit.void);
        assert.equal(registered.size, 0);
        assert.include(unregisterCalls, "Command+Shift+Escape");
      }),
  );
});
