import type { ProjectScript } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

/** @public */
export function projectScriptMenuLabel(
  script: ProjectScript,
  resolve: MFunctionType = mFallback,
): string {
  const name = script.name;
  if (script.runOnWorktreeCreate) return resolve(msg("{name} (setup)", { name }));
  return name;
}
