import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { T } from "gt-react";

import { ProjectHomeView, type ProjectHomeSearch } from "../components/projectHome/ProjectHomeView";
import { normalizeFilePath } from "../components/projectHome/projectHomeModel";
import { useProjectHomeTarget } from "../components/projectHome/useProjectHomeTarget";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";

function ProjectHomePage() {
  const { projectKey } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const targetState = useProjectHomeTarget(projectKey);

  const onNavigateSearch = (update: (previous: ProjectHomeSearch) => ProjectHomeSearch) => {
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey },
      search: (previous: ProjectHomeSearch) => update(previous),
      replace: true,
    });
  };

  if (targetState.status === "loading") {
    return <SidebarInset className="h-svh min-h-0 md:h-dvh" />;
  }
  if (targetState.status === "redirect") {
    return (
      <Navigate
        to="/projects/$projectKey"
        params={{ projectKey: targetState.projectKey }}
        search={search}
        replace
      />
    );
  }
  if (targetState.status === "missing") {
    return (
      <SidebarInset className="h-svh min-h-0 md:h-dvh">
        <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            <T>This project is not available.</T>
          </p>
          <Button variant="outline" size="sm" onClick={() => void navigate({ to: "/" })}>
            <T>Go home</T>
          </Button>
        </div>
      </SidebarInset>
    );
  }
  return (
    <ProjectHomeView
      target={targetState.target}
      search={search}
      filePath={normalizeFilePath(search.file)}
      onNavigateSearch={onNavigateSearch}
    />
  );
}

export const Route = createFileRoute("/projects/$projectKey")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  validateSearch: (raw: Record<string, unknown>): ProjectHomeSearch => ({
    ...(raw.tab === "overview" || raw.tab === "settings" ? { tab: raw.tab } : {}),
    ...(typeof raw.file === "string" && raw.file !== "" ? { file: raw.file.slice(0, 1024) } : {}),
    ...(typeof raw.machine === "string" && raw.machine !== ""
      ? { machine: raw.machine.slice(0, 256) }
      : {}),
    ...(typeof raw.checkout === "string" && raw.checkout !== ""
      ? { checkout: raw.checkout.slice(0, 1024) }
      : {}),
  }),
  component: ProjectHomePage,
});
