import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { isElectron } from "~/env";
import {
  desktopOfficeAddinStateAtom,
  getDesktopOfficeAddinBridge,
  refreshDesktopOfficeAddinState,
} from "~/state/desktopOfficeAddin";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { officeEnvironment } from "~/state/office";
import { useEnvironmentQuery } from "~/state/query";
import { m } from "../../i18n/messages";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function formatDetectedApps(
  apps: ReadonlyArray<{ readonly hostApp: string; readonly appInstalled: boolean }>,
): string {
  const labels = apps
    .filter((entry) => entry.appInstalled)
    .map((entry) =>
      entry.hostApp === "excel" ? "Excel" : entry.hostApp === "word" ? "Word" : "PowerPoint",
    );
  return labels.join(", ");
}

export function OfficeAddinSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const resolve = useMessages();
  const bridge = getDesktopOfficeAddinBridge();
  const desktopQuery = useEnvironmentQuery(bridge ? desktopOfficeAddinStateAtom : null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryHttpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);
  const manifestHref = primaryHttpBaseUrl
    ? `${primaryHttpBaseUrl.replace(/\/+$/u, "")}/api/office-addin/manifest.xml`
    : "/api/office-addin/manifest.xml";
  const hostsQuery = useEnvironmentQuery(
    primaryEnvironmentId
      ? officeEnvironment.hosts({ environmentId: primaryEnvironmentId, input: {} })
      : null,
  );
  const [pending, setPending] = useState(false);

  const desktopState = bridge ? desktopQuery.data : undefined;
  const connectedHosts = hostsQuery.data?.hosts ?? [];
  const installed = (desktopState?.installedCount ?? 0) > 0;
  const loadingDesktop = bridge !== undefined && desktopQuery.isPending && !desktopState;
  const busy = pending || loadingDesktop;
  const showDesktopInstallButton =
    bridge !== undefined && (desktopState?.supported === true || loadingDesktop);

  const runAction = (action: "install" | "uninstall") => {
    if (!bridge || pending) return;
    setPending(true);
    const promise = action === "install" ? bridge.install() : bridge.uninstall();
    void promise
      .then(() => {
        refreshDesktopOfficeAddinState();
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title:
              action === "install"
                ? gt("Installed AnyWork for Microsoft Office")
                : gt("Removed AnyWork for Microsoft Office"),
            description:
              action === "install"
                ? gt(
                    "Restart Microsoft Excel, Word, or PowerPoint and open the AnyWork task pane from the Home ribbon.",
                  )
                : gt("The local Microsoft Office sideload manifest was removed."),
          }),
        );
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title:
              action === "install"
                ? gt("Could not install Microsoft Office add-in")
                : gt("Could not remove Microsoft Office add-in"),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, m) ?? error.message)
                : m(msg("Something went wrong.")),
          }),
        );
      })
      .finally(() => setPending(false));
  };

  const detectedLabel = desktopState ? formatDetectedApps(desktopState.apps) : "";
  const connectedSummary =
    connectedHosts.length > 0
      ? connectedHosts.length === 1
        ? resolve(msg("1 active Office host connected."))
        : resolve(msg("{count} active Office hosts connected.", { count: connectedHosts.length }))
      : null;

  const baseDescription =
    isElectron && !bridge
      ? resolve(
          msg(
            "Restart the updated desktop app to enable one-click Microsoft Office add-in installation.",
          ),
        )
      : desktopQuery.error
        ? resolve(msg("Could not check local Microsoft Office installation state."))
        : desktopState?.supported
          ? installed
            ? detectedLabel
              ? resolve(
                  msg(
                    "Sideloaded for {apps}. Open the AnyWork task pane from the ribbon to collaborate live.",
                    { apps: detectedLabel },
                  ),
                )
              : resolve(
                  msg(
                    "Sideloaded for Microsoft Office. Open the AnyWork task pane from the ribbon.",
                  ),
                )
            : detectedLabel
              ? resolve(
                  msg(
                    "Detected {apps}. Install the AnyWork side pane to edit spreadsheets, documents, and decks alongside your agent.",
                    { apps: detectedLabel },
                  ),
                )
              : resolve(
                  msg(
                    "Install the AnyWork task pane into Microsoft Office (Excel, Word, PowerPoint) so agents can inspect and edit files live.",
                  ),
                )
          : resolve(
              msg(
                "Download manifest.xml to sideload the AnyWork task pane in Microsoft Office on desktop or the web.",
              ),
            );

  const descriptionParts = [
    baseDescription,
    connectedSummary,
    desktopState?.message ?? null,
  ].filter((part): part is string => Boolean(part));

  return (
    <SettingsRow
      {...searchableSetting("microsoft-office-addin")}
      description={descriptionParts.join(" ")}
      control={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            render={
              <a href={manifestHref} download="anywork-office.xml">
                <T>Download manifest</T>
              </a>
            }
          />
          {desktopQuery.error && bridge ? (
            <Button size="sm" variant="outline" onClick={refreshDesktopOfficeAddinState}>
              <T>Retry</T>
            </Button>
          ) : null}
          {showDesktopInstallButton ? (
            <Button
              size="sm"
              variant={installed ? "outline" : "default"}
              disabled={busy}
              onClick={() => runAction(installed ? "uninstall" : "install")}
            >
              {installed
                ? resolve(
                    msg("Remove", { $context: "verb, uninstalls the Microsoft Office add-in" }),
                  )
                : resolve(
                    msg("Install", { $context: "verb, installs the Microsoft Office add-in" }),
                  )}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
