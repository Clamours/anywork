import { useGT } from "gt-react";

import { DatabaseStorageNotice } from "./DatabaseStorageNotice";
import { DataMigrationSection } from "./DataMigrationSection";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { SettingsPageContainer } from "./settingsLayout";
import { StorageUsageSection } from "./StorageUsageSection";

export function StorageSettingsPanel() {
  const gt = useGT();
  const { scope, connectedEnvironments } = useSettingsScope();
  if (scope.kind === "project" || scope.kind === "checkout") {
    return (
      <SettingsPageContainer>
        <SettingsScopeNotice target="environment">
          {gt(
            "Storage usage and cleanup apply to a machine. Choose an environment to inspect disk usage and clean up files.",
          )}
        </SettingsScopeNotice>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <StorageUsageSection />
      <DatabaseStorageNotice
        environments={connectedEnvironments.filter(
          (environment) =>
            environment.serverConfig?.environment.capabilities.databaseStorage === true,
        )}
      />
      <DataMigrationSection />
    </SettingsPageContainer>
  );
}
