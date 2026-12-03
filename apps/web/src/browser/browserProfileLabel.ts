import { DEFAULT_BROWSER_PROFILE_ID, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

const DEFAULT_BROWSER_PROFILE_LABEL = msg("Default", {
  $context: "built-in browser profile name",
});
const INCOGNITO_BROWSER_PROFILE_LABEL = msg("Incognito", {
  $context: "built-in browser profile name",
});

export function browserProfileDisplayName(
  profile: { readonly id: string; readonly name: string },
  resolve: MessageResolver = m,
): string {
  switch (profile.id) {
    case DEFAULT_BROWSER_PROFILE_ID:
      return resolve(DEFAULT_BROWSER_PROFILE_LABEL);
    case INCOGNITO_BROWSER_PROFILE_ID:
      return resolve(INCOGNITO_BROWSER_PROFILE_LABEL);
    default:
      return profile.name;
  }
}
