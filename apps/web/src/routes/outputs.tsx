import { createFileRoute, redirect } from "@tanstack/react-router";

import { OutputsLibraryPage } from "../components/work/OutputsLibraryPage";

export const Route = createFileRoute("/outputs")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: OutputsLibraryPage,
});
