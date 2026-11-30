import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { ScheduledWorkspacePage } from "../components/work/ScheduledWorkspacePage";

interface ScheduledRouteSearch {
  readonly environmentId?: EnvironmentId;
  readonly taskId?: ScheduledTaskId;
  readonly spaceId?: ProjectId;
}

function validateScheduledSearch(raw: Record<string, unknown>): ScheduledRouteSearch {
  const result: {
    environmentId?: EnvironmentId;
    taskId?: ScheduledTaskId;
    spaceId?: ProjectId;
  } = {};
  if (typeof raw.environmentId === "string" && raw.environmentId.trim().length > 0) {
    result.environmentId = EnvironmentId.make(raw.environmentId.trim());
  }
  if (typeof raw.taskId === "string" && raw.taskId.trim().length > 0) {
    result.taskId = ScheduledTaskId.make(raw.taskId.trim());
  }
  if (typeof raw.spaceId === "string" && raw.spaceId.trim().length > 0) {
    result.spaceId = ProjectId.make(raw.spaceId.trim());
  }
  return result;
}

function ScheduledRouteView() {
  const search = Route.useSearch();
  return (
    <ScheduledWorkspacePage
      initialEnvironmentId={search.environmentId}
      initialTaskId={search.taskId}
      initialProjectId={search.spaceId}
    />
  );
}

export const Route = createFileRoute("/scheduled")({
  validateSearch: validateScheduledSearch,
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: ScheduledRouteView,
});
