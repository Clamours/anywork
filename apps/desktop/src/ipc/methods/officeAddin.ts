import {
  DesktopOfficeAddinInstallInputSchema,
  DesktopOfficeAddinStateSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopOfficeAddinSetup from "../../app/DesktopOfficeAddinSetup.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getOfficeAddinState = makeIpcMethod({
  channel: IpcChannels.OFFICE_ADDIN_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopOfficeAddinStateSchema,
  handler: Effect.fn("desktop.ipc.officeAddin.getState")(function* () {
    return yield* (yield* DesktopOfficeAddinSetup.DesktopOfficeAddinSetup).state;
  }),
});

export const installOfficeAddin = makeIpcMethod({
  channel: IpcChannels.OFFICE_ADDIN_INSTALL_CHANNEL,
  payload: Schema.UndefinedOr(DesktopOfficeAddinInstallInputSchema),
  result: DesktopOfficeAddinStateSchema,
  handler: Effect.fn("desktop.ipc.officeAddin.install")(function* (input) {
    return yield* (yield* DesktopOfficeAddinSetup.DesktopOfficeAddinSetup).install(input);
  }),
});

export const uninstallOfficeAddin = makeIpcMethod({
  channel: IpcChannels.OFFICE_ADDIN_UNINSTALL_CHANNEL,
  payload: Schema.Void,
  result: DesktopOfficeAddinStateSchema,
  handler: Effect.fn("desktop.ipc.officeAddin.uninstall")(function* () {
    return yield* (yield* DesktopOfficeAddinSetup.DesktopOfficeAddinSetup).uninstall;
  }),
});
