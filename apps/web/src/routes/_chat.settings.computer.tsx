import { createFileRoute } from "@tanstack/react-router";
import { ComputerUseSettingsPanel } from "../components/settings/ComputerUseSettingsPanel";

export const Route = createFileRoute("/_chat/settings/computer")({
  component: ComputerUseSettingsPanel,
});
