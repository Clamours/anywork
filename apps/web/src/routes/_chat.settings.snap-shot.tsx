import { createFileRoute, redirect } from "@tanstack/react-router";

import { clearSnapShotSetupResume } from "../lib/snapShotSetupResume";

export const Route = createFileRoute("/_chat/settings/snap-shot")({
  beforeLoad: () => {
    clearSnapShotSetupResume();
    throw redirect({ to: "/settings/general", replace: true });
  },
  component: () => null,
});
