import { normalizeCustomizeTab, type CustomizeTab } from "@t3tools/client-runtime/customize-skills";
import { PLUGIN_ID_PATTERN, type EnvironmentId, type PluginId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { CustomizePage, type CustomizeRouteSearch } from "../components/work/CustomizePage";

function validateCustomizeSearch(raw: Record<string, unknown>): CustomizeRouteSearch {
  const result: {
    tab?: CustomizeTab;
    q?: string;
    env?: EnvironmentId;
    pkg?: PluginId;
  } = {};
  const tab = normalizeCustomizeTab(raw.tab);
  if (tab !== undefined) {
    result.tab = tab;
  }
  if (typeof raw.q === "string" && raw.q.trim().length > 0) {
    result.q = raw.q.trim().slice(0, 200);
  }
  if (typeof raw.env === "string" && raw.env.trim().length > 0) {
    result.env = raw.env.trim() as EnvironmentId;
  }
  if (typeof raw.pkg === "string" && PLUGIN_ID_PATTERN.test(raw.pkg.trim())) {
    result.pkg = raw.pkg.trim() as PluginId;
  }
  return result;
}

function CustomizeRouteView() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <CustomizePage
      search={search}
      onSearchChange={(next) => {
        void navigate({
          search: next,
          replace: true,
        });
      }}
    />
  );
}

export const Route = createFileRoute("/customize")({
  validateSearch: validateCustomizeSearch,
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    const rawTab = new URLSearchParams(location.searchStr).get("tab");
    if (rawTab === "integrations") {
      throw redirect({ to: "/settings/connections", replace: true });
    }
  },
  component: CustomizeRouteView,
});
