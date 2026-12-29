import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Electron from "electron";

export class ElectronGlobalShortcutError extends Schema.TaggedError<ElectronGlobalShortcutError>()(
  "ElectronGlobalShortcutError",
  {
    operation: Schema.Literals(["register", "unregister"]),
    accelerator: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} global shortcut '${this.accelerator}'.`;
  }
}

export class ElectronGlobalShortcut extends Context.Service<
  ElectronGlobalShortcut,
  {
    readonly register: (
      accelerator: string,
      callback: () => void,
    ) => Effect.Effect<boolean, ElectronGlobalShortcutError>;
    readonly unregister: (accelerator: string) => Effect.Effect<void, ElectronGlobalShortcutError>;
  }
>()("@t3tools/desktop/electron/ElectronGlobalShortcut") {}

/** @public */
export const make = ElectronGlobalShortcut.of({
  register: Effect.fn("ElectronGlobalShortcut.register")(function (accelerator, callback) {
    return Effect.try({
      try: () =>
        Electron.app.isReady() ? Electron.globalShortcut.register(accelerator, callback) : false,
      catch: (cause) =>
        new ElectronGlobalShortcutError({
          operation: "register",
          accelerator,
          cause,
        }),
    });
  }),
  unregister: Effect.fn("ElectronGlobalShortcut.unregister")(function (accelerator) {
    return Effect.try({
      try: () => {
        if (!Electron.app.isReady()) return;
        Electron.globalShortcut.unregister(accelerator);
      },
      catch: (cause) =>
        new ElectronGlobalShortcutError({
          operation: "unregister",
          accelerator,
          cause,
        }),
    });
  }),
});

export const layer = Layer.succeed(ElectronGlobalShortcut, make);
