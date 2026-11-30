import { EnvironmentId } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { T, useGT } from "gt-react";
import { LayersIcon } from "lucide-react";

import { useEnvironments } from "../../state/environments";
import { ProjectSettingsPanel } from "../settings/ProjectSettingsPanel";
import { SettingsScopeProvider, useSettingsScope } from "../settings/SettingsScopeContext";
import { SettingsPageContainer } from "../settings/settingsLayout";
import {
  ALL_CHECKOUTS_VALUE,
  ALL_ENVIRONMENTS_VALUE,
  selectCheckoutAxis,
  selectEnvironmentAxis,
  settingsScopeCheckoutChoices,
  settingsScopeCheckoutLabel,
  settingsScopeEnvironmentLabel,
} from "../settings/settingsScopeAxis";
import { Button } from "../ui/button";
import { WorkBreadcrumbFilter } from "../work/WorkPageChrome";

function ProjectHomeSettingsBody(props: {
  readonly projectKey: string;
  readonly onOpenInstructionsFile?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { search: value, scope, groups, selectScope } = useSettingsScope();
  const { environments } = useEnvironments();

  const selectedGroup = groups.find((group) => group.projectKey === props.projectKey) ?? null;
  const memberEnvironmentIds = selectedGroup
    ? new Set(selectedGroup.memberProjects.map((member) => member.environmentId))
    : new Set<EnvironmentId>();
  const memberEnvironments = environments.filter((environment) =>
    memberEnvironmentIds.has(environment.environmentId),
  );
  const checkouts = selectedGroup ? settingsScopeCheckoutChoices(selectedGroup, value) : [];

  const showScopeBar =
    memberEnvironments.length > 1 ||
    checkouts.length > 0 ||
    value.machine !== undefined ||
    value.checkout !== undefined;

  const selectedEnvironment = value.machine
    ? environments.find((environment) => environment.environmentId === value.machine)
    : undefined;
  const environmentLabel = selectedEnvironment
    ? settingsScopeEnvironmentLabel(selectedEnvironment, environments)
    : value.machine
      ? gt("Unavailable environment")
      : gt("All environments");

  const selectedCheckout = value.checkout
    ? checkouts.find((member) => member.physicalProjectKey === value.checkout)
    : undefined;
  const checkoutLabel = selectedCheckout
    ? settingsScopeCheckoutLabel(selectedCheckout, checkouts)
    : value.checkout
      ? gt("Unavailable checkout")
      : gt("All checkouts");

  const scopeBar = showScopeBar ? (
    <div className="flex flex-wrap items-center gap-2 px-3 text-sm text-muted-foreground sm:px-4">
      <span className="shrink-0">
        <T>Scope</T>
      </span>
      {memberEnvironments.length > 1 || value.machine !== undefined ? (
        <WorkBreadcrumbFilter
          value={value.machine ?? ALL_ENVIRONMENTS_VALUE}
          label={environmentLabel}
          ariaLabel={gt("Environment scope")}
          separateFirst
          options={[
            { value: ALL_ENVIRONMENTS_VALUE, label: gt("All environments") },
            ...memberEnvironments.map((environment) => ({
              value: environment.environmentId,
              label: settingsScopeEnvironmentLabel(environment, environments),
            })),
          ]}
          onValueChange={(next) => selectScope(selectEnvironmentAxis(value, next))}
        />
      ) : null}
      {checkouts.length > 0 ? (
        <WorkBreadcrumbFilter
          value={value.checkout ?? ALL_CHECKOUTS_VALUE}
          label={checkoutLabel}
          ariaLabel={gt("Checkout scope")}
          separateFirst
          options={[
            { value: ALL_CHECKOUTS_VALUE, label: gt("All checkouts") },
            ...checkouts.map((member) => ({
              value: member.physicalProjectKey,
              label: fileBasename(member.workspaceRoot),
            })),
          ]}
          onValueChange={(next) =>
            selectScope(
              selectCheckoutAxis(
                value,
                checkouts.find((member) => member.physicalProjectKey === next) ?? null,
              ),
            )
          }
        />
      ) : null}
    </div>
  ) : null;

  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer hideScopeSentence>
        {scopeBar}
        <div className="flex flex-col items-start gap-3 px-3 sm:px-4">
          <p className="text-sm text-muted-foreground">{scope.message}</p>
          {value.machine || value.checkout ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
            >
              <LayersIcon className="size-3.5" aria-hidden />
              <T>Show all environments</T>
            </Button>
          ) : null}
        </div>
      </SettingsPageContainer>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ProjectSettingsPanel
        projectKey={props.projectKey}
        environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
        checkoutKey={value.checkout ?? null}
        unavailable={unavailable}
        hideScopeSentence
        headerContent={scopeBar}
        onOpenInstructionsFile={props.onOpenInstructionsFile}
      />
    </div>
  );
}

export function ProjectHomeSettingsTab(props: {
  readonly projectKey: string;
  readonly machine?: string | undefined;
  readonly checkout?: string | undefined;
  readonly onScopeChange: (next: {
    readonly machine?: string | undefined;
    readonly checkout?: string | undefined;
  }) => void;
  readonly onOpenInstructionsFile?: (() => void) | undefined;
}) {
  return (
    <SettingsScopeProvider
      search={{
        project: props.projectKey,
        ...(props.machine ? { machine: props.machine } : {}),
        ...(props.checkout ? { checkout: props.checkout } : {}),
      }}
      onChange={(next) =>
        props.onScopeChange({
          machine: next.machine,
          checkout: next.checkout,
        })
      }
    >
      <ProjectHomeSettingsBody
        projectKey={props.projectKey}
        onOpenInstructionsFile={props.onOpenInstructionsFile}
      />
    </SettingsScopeProvider>
  );
}
