import { createFileRoute, redirect } from "@tanstack/react-router";
import { validateScheduledTasksSearch } from "../components/settings/scheduledTasksSettings.logic";

export const Route = createFileRoute("/_chat/settings/scheduled-tasks")({
  validateSearch: validateScheduledTasksSearch,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/scheduled",
      search: {
        ...(search.environmentId ? { environmentId: search.environmentId } : {}),
        ...(search.taskId ? { taskId: search.taskId } : {}),
      },
      replace: true,
    });
  },
  component: () => null,
});
