import type { DesktopBridge, DesktopOfficeAddinState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { m } from "../i18n/messages";

type DesktopOfficeAddinBridge = DesktopBridge["officeAddin"];

class DesktopOfficeAddinUnavailableError extends Schema.TaggedError<DesktopOfficeAddinUnavailableError>()(
  "DesktopOfficeAddinUnavailableError",
  {},
) {
  override get message(): string {
    return m(msg("Microsoft Office add-in setup is unavailable."));
  }
}

class DesktopOfficeAddinLoadError extends Schema.TaggedError<DesktopOfficeAddinLoadError>()(
  "DesktopOfficeAddinLoadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return m(msg("Failed to load Microsoft Office add-in state."));
  }
}

export function getDesktopOfficeAddinBridge(): DesktopOfficeAddinBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.officeAddin;
}

const loadDesktopOfficeAddinState = Effect.fn("loadDesktopOfficeAddinState")(function* () {
  const bridge = getDesktopOfficeAddinBridge();
  if (!bridge) {
    return yield* new DesktopOfficeAddinUnavailableError();
  }
  return yield* Effect.tryPromise({
    try: (): Promise<DesktopOfficeAddinState> => bridge.getState(),
    catch: (cause) => new DesktopOfficeAddinLoadError({ cause }),
  });
});

export const desktopOfficeAddinStateAtom = Atom.make(loadDesktopOfficeAddinState()).pipe(
  Atom.keepAlive,
  Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
  Atom.withLabel("desktop:office-addin:load"),
);

export function refreshDesktopOfficeAddinState(): void {
  appAtomRegistry.refresh(desktopOfficeAddinStateAtom);
}
