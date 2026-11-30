import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/settings/projects")({
  beforeLoad: ({ search }) => {
    if (search.project) {
      throw redirect({
        to: "/projects/$projectKey",
        params: { projectKey: search.project },
        search: {
          tab: "settings",
          ...(search.machine ? { machine: search.machine } : {}),
          ...(search.checkout ? { checkout: search.checkout } : {}),
        },
        replace: true,
      });
    }
    throw redirect({ to: "/spaces", replace: true });
  },
  component: () => null,
});
