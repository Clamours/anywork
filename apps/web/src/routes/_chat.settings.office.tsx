import { createFileRoute } from "@tanstack/react-router";
import { OfficeSettingsPanel } from "../components/settings/IntegrationsSettings";

export const Route = createFileRoute("/_chat/settings/office")({
  component: OfficeSettingsPanel,
});
