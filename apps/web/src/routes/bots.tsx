import { BotId, EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { BotsPage, type BotsDetailTab, type BotsRouteSearch } from "../components/work/BotsPage";
import { isBotsFeatureEnabled } from "../env";

function normalizeBotsTab(raw: unknown): BotsDetailTab | undefined {
  if (raw === "profile" || raw === "memory" || raw === "capabilities" || raw === "activity") {
    return raw;
  }
  return undefined;
}

function validateBotsSearch(raw: Record<string, unknown>): BotsRouteSearch {
  const result: {
    bot?: BotId;
    env?: EnvironmentId;
    tab?: BotsDetailTab;
    inspector?: "1";
    create?: "1";
    q?: string;
  } = {};
  if (typeof raw.bot === "string" && raw.bot.trim().length > 0) {
    result.bot = BotId.make(raw.bot.trim());
  }
  if (typeof raw.env === "string" && raw.env.trim().length > 0) {
    result.env = EnvironmentId.make(raw.env.trim());
  }
  const tab = normalizeBotsTab(raw.tab);
  if (tab !== undefined) {
    result.tab = tab;
  }
  if (raw.inspector === "1" || raw.inspector === true) {
    result.inspector = "1";
  }
  if (raw.create === "1" || raw.create === true) {
    result.create = "1";
  }
  if (typeof raw.q === "string" && raw.q.trim().length > 0) {
    result.q = raw.q.trim().slice(0, 200);
  }
  return result;
}

function BotsRouteView() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <BotsPage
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

export const Route = createFileRoute("/bots")({
  validateSearch: validateBotsSearch,
  beforeLoad: async ({ context }) => {
    if (!isBotsFeatureEnabled) {
      throw redirect({ to: "/", replace: true });
    }
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: BotsRouteView,
});
